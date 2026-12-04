import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { MailDeliveryError, MailService } from '../mail/mail.service.js';

export interface SendResult {
  ok: boolean;
  providerMessageId?: string;
  errorCode?: string;
}

/**
 * One message to one recipient.
 *
 * `link` carries the raw access token. The worker minted it moments ago, stored
 * only its hash, and this object is the only place the raw value lives. It
 * goes into the message and is never logged in production or written anywhere.
 *
 * The rest is what the email may say: who it is for, who it is from and what
 * it is called. Deliberately NOT the sender's note or any media; the link is
 * the only way in.
 */
export interface DeliveryMessage {
  channel: string;
  recipientId: string;
  capsuleId: string;
  link: string;
  recipientName: string | null;
  recipientEmail: string | null;
  senderName: string | null;
  capsuleTitle: string | null;
}

/**
 * Where a capsule actually goes.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Email is real (BE-23). The other channels say honestly that they are not.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   email           MailService, the same ZeptoMail SMTP transport that sends
 *                   sign-in codes. One transport, not a second client.
 *   sms, whatsapp   `channel_not_implemented` (BE-28), so a capsule addressed
 *                   that way stays visibly undelivered and the sender is told.
 *   push            unchanged: the development console only (BE-31).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Never "delivered" without a send.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * With no transport configured, development logs the link (the console IS the
 * inbox locally) and production THROWS. A deploy that marked capsules
 * delivered without sending anything would be the single worst bug this
 * product could have; better every job fails loudly than a family is quietly
 * told their message arrived.
 */
@Injectable()
export class DeliveryGateway {
  private readonly logger = new Logger(DeliveryGateway.name);
  private readonly isProduction: boolean;

  constructor(
    config: ConfigService<Env, true>,
    private readonly mail: MailService,
  ) {
    this.isProduction =
      config.get('NODE_ENV', { infer: true }) === 'production';
  }

  providerFor(channel: string): string {
    switch (channel) {
      case 'email':
        return this.mail.provider;
      case 'push':
        return 'apns';
      case 'sms':
      case 'whatsapp':
        return 'pending';
      default:
        return 'unknown';
    }
  }

  async send(message: DeliveryMessage): Promise<SendResult> {
    const { channel } = message;

    // Channels the product has not built yet fail honestly rather than
    // reporting success, so a capsule addressed by SMS stays visibly
    // undelivered and its sender hears "couldn't deliver".
    if (channel === 'sms' || channel === 'whatsapp') {
      return { ok: false, errorCode: 'channel_not_implemented' };
    }

    if (channel === 'email' && this.mail.configured) {
      return this.sendEmail(message);
    }

    if (this.isProduction) {
      throw new Error(
        `No ${channel} delivery provider is configured. Refusing to mark a ` +
          'capsule delivered without sending it.',
      );
    }

    return this.logInstead(message);
  }

  private async sendEmail(message: DeliveryMessage): Promise<SendResult> {
    if (!message.recipientEmail) {
      // Not retryable in any useful sense, but recorded as a failure so the
      // sender is told and can correct the address.
      return { ok: false, errorCode: 'no_email_address' };
    }

    try {
      const { messageId } = await this.mail.sendCapsuleDelivery({
        to: message.recipientEmail,
        recipientName: message.recipientName,
        senderName: message.senderName,
        capsuleTitle: message.capsuleTitle,
        link: message.link,
      });
      return { ok: true, providerMessageId: messageId || undefined };
    } catch (error) {
      // An SMTP refusal is an outcome, not a crash: returned, so the attempt
      // is recorded `failed`, retried tomorrow, and the sender is told.
      const code =
        error instanceof MailDeliveryError ? error.code : 'mail_error';
      this.logger.warn(
        `Capsule ${message.capsuleId.slice(0, 13)} email to recipient ` +
          `${message.recipientId.slice(0, 13)} failed: ${code}`,
      );
      return { ok: false, errorCode: code };
    }
  }

  /** Development only: the console stands in for the inbox. */
  private logInstead(message: DeliveryMessage): SendResult {
    const { channel, recipientId, capsuleId, link } = message;

    // The full link, credential included, because locally this is how you open
    // a capsule you delivered. `send()` never reaches this in production.
    this.logger.log(
      `[dev] would send capsule ${capsuleId.slice(0, 13)} to recipient ` +
        `${recipientId.slice(0, 13)} over ${channel}\n` +
        `      link: ${link}`,
    );

    return {
      ok: true,
      providerMessageId: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };
  }
}
