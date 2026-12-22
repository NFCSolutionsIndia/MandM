import { createSign, sign as cryptoSign } from 'node:crypto';
import { connect, type ClientHttp2Session } from 'node:http2';

import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';

import type { Env } from '../../config/env.schema.js';
import { DbService } from '../../db/db.service.js';

/** What a push says. Never the capsule's content, never a link token. */
export interface PushMessage {
  title: string;
  body: string;
  /** In-app route, e.g. `mm://received-capsules/{id}`. */
  link: string;
  /**
   * Notifications with the same key replace each other instead of stacking
   * (chats, Backend-38: one notification per chat). Absent = each one shows.
   */
  collapseKey?: string;
  /** The app icon badge (chats: total unread). Absent = left as it is. */
  badge?: number;
  /** Extra string fields the app reads (Backend-49: `kind`, `callId`). Never a token or a phone number. */
  data?: Record<string, string>;
}

/**
 * A data-only push (Backend-49): no notification, the app decides what to
 * show (the full-screen incoming call). High priority, and dropped by the
 * provider after `ttlSeconds`, so a phone that comes online later does not
 * ring for a call that is long over.
 */
export interface DataPush {
  data: Record<string, string>;
  ttlSeconds: number;
  /**
   * For devices registered straight with APNs, which cannot wake the app with
   * data alone: an alert to show instead (same expiry). Absent: skipped there.
   */
  apnsAlert?: PushMessage;
}

type Device = { id: string; device_token: string; push_provider: string; bundle_id: string | null };

/**
 * One device's answer.
 *   sent     the provider accepted it
 *   dead     the provider says the token will never work again: forget it
 *   failed   anything else (network, 5xx, quota): count it, keep the token
 *   skipped  that provider is not configured here
 */
export type PushOutcome = 'sent' | 'dead' | 'failed' | 'skipped';

export interface PushSummary {
  sent: number;
  dead: number;
  failed: number;
  skipped: number;
}

/** Consecutive failures after which a token is no longer tried. */
export const DEVICE_FAILURE_LIMIT = 10;

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const pem = (v: string | undefined) => (v ? v.replace(/\\n/g, '\n') : undefined);
const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/**
 * Push to a user's phones (BE-31): FCM HTTP v1 for Android (and any iOS build
 * that registers through Firebase), APNs token auth for iOS.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Push is an extra. It never decides whether a capsule was delivered.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The email or SMS attempt is the delivery and the record. This tells a phone
 * that has the app that something arrived, and every failure here is logged
 * and absorbed: `sendToUser` does not throw.
 *
 * Dead tokens are forgotten the moment the provider says so (FCM
 * `UNREGISTERED`, APNs 410 / `BadDeviceToken`); other failures count up in
 * `failure_count` and a token past the limit is no longer tried.
 *
 * No SDK: FCM is one HTTPS POST with an OAuth token minted from the service
 * account, APNs is one HTTP/2 POST with a signed JWT. Both tokens are cached.
 */
@Injectable()
export class PushService implements OnModuleDestroy {
  private readonly logger = new Logger(PushService.name);

  private readonly fcm: { projectId: string; clientEmail: string; privateKey: string } | null;
  private readonly apns: {
    keyId: string;
    teamId: string;
    privateKey: string;
    bundleId: string;
    host: string;
  } | null;

  private fcmToken: { value: string; expiresAt: number } | null = null;
  private apnsJwt: { value: string; issuedAt: number } | null = null;
  private apnsSession: ClientHttp2Session | null = null;

  constructor(
    private readonly db: DbService,
    config: ConfigService<Env, true>,
  ) {
    const projectId = config.get('FCM_PROJECT_ID', { infer: true });
    const clientEmail = config.get('FCM_CLIENT_EMAIL', { infer: true });
    const fcmKey = pem(config.get('FCM_PRIVATE_KEY', { infer: true }));
    this.fcm =
      projectId && clientEmail && fcmKey ? { projectId, clientEmail, privateKey: fcmKey } : null;

    const keyId = config.get('APNS_KEY_ID', { infer: true });
    const teamId = config.get('APNS_TEAM_ID', { infer: true });
    const apnsKey = pem(config.get('APNS_PRIVATE_KEY', { infer: true }));
    const bundleId = config.get('APNS_BUNDLE_ID', { infer: true });
    const production = config.get('APNS_PRODUCTION', { infer: true });
    this.apns =
      keyId && teamId && apnsKey && bundleId
        ? {
            keyId,
            teamId,
            privateKey: apnsKey,
            bundleId,
            host: production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com',
          }
        : null;
  }

  get configured() {
    return { fcm: this.fcm !== null, apns: this.apns !== null };
  }

  onModuleDestroy() {
    this.apnsSession?.close();
  }

  /** Push to every live device of one user. Never throws. */
  async sendToUser(userId: string, message: PushMessage): Promise<PushSummary> {
    return this.fanOut(userId, (d) =>
      d.push_provider === 'apns'
        ? this.sendApns(d.device_token, d.bundle_id, message)
        : this.sendFcm(d.device_token, message),
    );
  }

  /** Backend-49: a data-only, high-priority push to every live device of one user. Never throws. */
  async sendDataToUser(userId: string, push: DataPush): Promise<PushSummary> {
    return this.fanOut(userId, async (d) => {
      if (d.push_provider !== 'apns') return this.sendFcmData(d.device_token, push);
      if (!push.apnsAlert) return 'skipped';
      return this.sendApns(d.device_token, d.bundle_id, push.apnsAlert, push.ttlSeconds);
    });
  }

  private async fanOut(userId: string, send: (d: Device) => Promise<PushOutcome>): Promise<PushSummary> {
    const summary: PushSummary = { sent: 0, dead: 0, failed: 0, skipped: 0 };

    let devices: Device[];
    try {
      devices = (
        await this.db.workerTx((tx) =>
          tx.execute<Device>(sql`
            SELECT id, device_token, push_provider, bundle_id
              FROM devices
             WHERE user_id = ${userId} AND failure_count < ${DEVICE_FAILURE_LIMIT}
          `),
        )
      ).rows;
    } catch (error) {
      this.logger.warn(`push: could not read devices: ${(error as Error).message}`);
      return summary;
    }

    for (const d of devices) {
      let outcome: PushOutcome;
      try {
        outcome = await send(d);
      } catch (error) {
        this.logger.warn(`push to device ${d.id} failed: ${(error as Error).message}`);
        outcome = 'failed';
      }

      summary[outcome]++;
      await this.record(d.id, outcome);
    }

    return summary;
  }

  private async record(deviceId: string, outcome: PushOutcome): Promise<void> {
    try {
      await this.db.workerTx(async (tx) => {
        if (outcome === 'sent') {
          await tx.execute(sql`
            UPDATE devices SET failure_count = 0, last_success_at = now() WHERE id = ${deviceId}`);
        } else if (outcome === 'dead') {
          await tx.execute(sql`SELECT app_forget_device(${deviceId})`);
        } else if (outcome === 'failed') {
          await tx.execute(sql`
            UPDATE devices SET failure_count = failure_count + 1 WHERE id = ${deviceId}`);
        }
      });
      if (outcome === 'dead') this.logger.log(`push: forgot dead device ${deviceId}`);
    } catch (error) {
      this.logger.warn(`push: could not record ${outcome} for ${deviceId}: ${(error as Error).message}`);
    }
  }

  // ── FCM HTTP v1 ─────────────────────────────────────────────────────────

  async sendFcm(token: string, message: PushMessage): Promise<PushOutcome> {
    if (!this.fcm) {
      this.logger.log(`push (fcm not configured) would send: ${message.title} → ${message.link}`);
      return 'skipped';
    }

    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${this.fcm.projectId}/messages:send`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await this.fcmAccessToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data: { ...message.data, link: message.link },
            android: {
              priority: 'high',
              ...(message.collapseKey
                ? { collapse_key: message.collapseKey, notification: { tag: message.collapseKey } }
                : {}),
            },
            apns: {
              ...(message.collapseKey ? { headers: { 'apns-collapse-id': message.collapseKey } } : {}),
              payload: {
                aps: { sound: 'default', ...(message.badge !== undefined ? { badge: message.badge } : {}) },
              },
            },
          },
        }),
      },
    );

    return this.fcmOutcome(res);
  }

  /** Backend-49: FCM data message, priority high, TTL; no notification block. */
  async sendFcmData(token: string, push: DataPush): Promise<PushOutcome> {
    if (!this.fcm) {
      this.logger.log(`push (fcm not configured) would send data: ${push.data.kind ?? '?'}`);
      return 'skipped';
    }
    const expiration = Math.floor(Date.now() / 1000) + push.ttlSeconds;
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${this.fcm.projectId}/messages:send`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await this.fcmAccessToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token,
            data: push.data,
            android: { priority: 'high', ttl: `${push.ttlSeconds}s` },
            // iOS builds on Firebase: a background push (Apple requires priority 5 for those).
            apns: {
              headers: {
                'apns-push-type': 'background',
                'apns-priority': '5',
                'apns-expiration': String(expiration),
              },
              payload: { aps: { 'content-available': 1 } },
            },
          },
        }),
      },
    );
    return this.fcmOutcome(res);
  }

  private async fcmOutcome(res: Response): Promise<PushOutcome> {
    if (res.ok) return 'sent';

    const text = await res.text().catch(() => '');
    if (res.status === 404 || text.includes('UNREGISTERED')) return 'dead';
    // A token FCM cannot parse is as dead as an unregistered one.
    if (res.status === 400 && /registration token/i.test(text)) return 'dead';

    this.logger.warn(`fcm ${res.status}: ${text.slice(0, 300)}`);
    return 'failed';
  }

  private async fcmAccessToken(): Promise<string> {
    const fcm = this.fcm!;
    if (this.fcmToken && this.fcmToken.expiresAt > Date.now() + 60_000) {
      return this.fcmToken.value;
    }

    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
      JSON.stringify({
        iss: fcm.clientEmail,
        scope: FCM_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: now,
        exp: now + 3600,
      }),
    )}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(fcm.privateKey);
    const assertion = `${unsigned}.${b64url(signature)}`;

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!res.ok) {
      throw new Error(`google oauth ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.fcmToken = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  // ── APNs (token auth, HTTP/2) ───────────────────────────────────────────

  /** `ttlSeconds` (Backend-49): APNs drops it after that instead of delivering it late. */
  async sendApns(
    token: string,
    bundleId: string | null,
    message: PushMessage,
    ttlSeconds?: number,
  ): Promise<PushOutcome> {
    if (!this.apns) {
      this.logger.log(`push (apns not configured) would send: ${message.title} → ${message.link}`);
      return 'skipped';
    }

    const { status, body } = await this.apnsRequest(
      token,
      bundleId ?? this.apns.bundleId,
      {
        aps: {
          alert: { title: message.title, body: message.body },
          sound: 'default',
          ...(message.badge !== undefined ? { badge: message.badge } : {}),
        },
        ...message.data,
        link: message.link,
      },
      message.collapseKey,
      ttlSeconds !== undefined ? Math.floor(Date.now() / 1000) + ttlSeconds : undefined,
    );

    if (status === 200) return 'sent';

    let reason = '';
    try {
      reason = (JSON.parse(body) as { reason?: string }).reason ?? '';
    } catch {
      // not JSON
    }
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') return 'dead';

    this.logger.warn(`apns ${status}: ${reason || body.slice(0, 200)}`);
    return 'failed';
  }

  /** One HTTP/2 POST to APNs. Separate so tests can stand in for Apple. */
  protected apnsRequest(
    token: string,
    topic: string,
    payload: unknown,
    collapseId?: string,
    expiration?: number,
  ): Promise<{ status: number; body: string }> {
    const apns = this.apns!;

    if (!this.apnsSession || this.apnsSession.closed || this.apnsSession.destroyed) {
      this.apnsSession = connect(apns.host);
      this.apnsSession.on('error', (e) => this.logger.warn(`apns session: ${e.message}`));
      this.apnsSession.unref();
    }

    return new Promise((resolve, reject) => {
      const req = this.apnsSession!.request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${this.apnsToken()}`,
        'apns-topic': topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        ...(collapseId ? { 'apns-collapse-id': collapseId.slice(0, 64) } : {}),
        ...(expiration !== undefined ? { 'apns-expiration': String(expiration) } : {}),
        'content-type': 'application/json',
      });
      let status = 0;
      let body = '';
      req.setEncoding('utf8');
      req.setTimeout(10_000, () => req.close());
      req.on('response', (h) => (status = Number(h[':status'])));
      req.on('data', (chunk: string) => (body += chunk));
      req.on('end', () => resolve({ status, body }));
      req.on('error', reject);
      req.end(JSON.stringify(payload));
    });
  }

  /** APNs wants a fresh token at most hourly and refuses one older than that. */
  private apnsToken(): string {
    const apns = this.apns!;
    const now = Math.floor(Date.now() / 1000);
    if (this.apnsJwt && now - this.apnsJwt.issuedAt < 50 * 60) return this.apnsJwt.value;

    const unsigned = `${b64url(JSON.stringify({ alg: 'ES256', kid: apns.keyId }))}.${b64url(
      JSON.stringify({ iss: apns.teamId, iat: now }),
    )}`;
    const signature = cryptoSign('sha256', Buffer.from(unsigned), {
      key: apns.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const value = `${unsigned}.${b64url(signature)}`;
    this.apnsJwt = { value, issuedAt: now };
    return value;
  }
}
