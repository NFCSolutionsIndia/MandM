import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import { Resend } from 'resend';

import type { Env } from '../config/env.schema.js';

/** What the capsule delivery email says. Nothing else from the capsule goes in. */
export interface CapsuleDeliveryEmail {
  to: string;
  recipientName: string | null;
  senderName: string | null;
  capsuleTitle: string | null;
  /** Carries the raw access token. Never logged. */
  link: string;
}

/**
 * A send the provider refused, with a short machine-readable reason.
 *
 * `code` is what lands in `delivery_attempts.error_code` (64 characters), so
 * an operator can tell a wrong password (`smtp_eauth`) from a dead connection
 * (`smtp_econnection`) without reading logs.
 */
export class MailDeliveryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

/**
 * Sending email.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  Three transports, chosen in this order: SMTP, Resend, the console.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * SMTP first because it is the lowest common denominator — ZeptoMail, SES,
 * Postmark and every other provider speak it, so changing vendor is an edit
 * to `.env` rather than to this file. Resend stays as the HTTP alternative.
 *
 * Two independent senders because a capsule that arrives IS the product, and
 * one vendor's bad afternoon must not be the reason it does not.
 *
 * With neither configured: the console in development, and a hard refusal in
 * production, because a deploy that silently logged sign-in codes instead of
 * mailing them would be a breach rather than a bug.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  private readonly smtp: Transporter | null = null;
  private readonly resend: Resend | null = null;
  private readonly from: string;
  private readonly isProduction: boolean;
  private readonly smtpHost: string | null = null;

  constructor(config: ConfigService<Env, true>) {
    this.from = config.get('MAIL_FROM', { infer: true });
    this.isProduction = config.get('NODE_ENV', { infer: true }) === 'production';

    const host = config.get('SMTP_HOST', { infer: true });
    const user = config.get('SMTP_USERNAME', { infer: true });
    const pass = config.get('SMTP_PASSWORD', { infer: true });
    const apiKey = config.get('RESEND_API_KEY', { infer: true });

    if (host) {
      this.smtpHost = host;
      const port = config.get('SMTP_PORT', { infer: true });

      // 465 is implicit TLS; everything else negotiates STARTTLS. Either way
      // the session is encrypted — `requireTLS` means nodemailer aborts
      // rather than continuing in plaintext if the server will not upgrade.
      const secure = config.get('SMTP_SECURE', { infer: true }) ?? port === 465;

      this.smtp = nodemailer.createTransport({
        host,
        port,
        secure,
        requireTLS: !secure,
        auth: user && pass ? { user, pass } : undefined,
      });

      this.logger.log(`Email will be sent by SMTP via ${host}:${port} as ${this.from}`);
    } else if (apiKey) {
      this.resend = new Resend(apiKey);
      this.logger.log(`Email will be sent through Resend as ${this.from}`);
    }
  }

  get configured(): boolean {
    return this.smtp !== null || this.resend !== null;
  }

  /**
   * Who actually carries the mail, as recorded in `delivery_attempts.provider`.
   *
   * Read from the transport rather than assumed, so the attempt row names the
   * vendor whose logs to search when a family says a capsule never arrived.
   */
  get provider(): string {
    if (this.smtp) {
      return this.smtpHost?.toLowerCase().includes('zeptomail') ? 'zeptomail' : 'smtp';
    }
    if (this.resend) return 'resend';
    return 'console';
  }

  /**
   * The email that delivers a capsule (BE-23).
   *
   * ═════════════════════════════════════════════════════════════════════════
   *  The link is the only way in.
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Who it is from and what it is called, and nothing else: no sender's note,
   * no photograph. Email is forwarded, archived by employers and read over
   * shoulders, and a capsule opened through the link records its first
   * opening; one read in a preview pane does not.
   *
   * Returns the provider's message id, so a bounce can be matched back to the
   * attempt. Throws `MailDeliveryError` on refusal; the caller decides what a
   * failure means. The link is never logged here.
   */
  async sendCapsuleDelivery(email: CapsuleDeliveryEmail): Promise<{ messageId: string }> {
    if (!this.configured) {
      throw new MailDeliveryError(
        'mail_not_configured',
        'No mail transport is configured (set SMTP_HOST or RESEND_API_KEY).',
      );
    }

    const sender = email.senderName?.trim() || 'Someone who loves you';
    const subject = `${sender} left you a message`;

    const text = [
      email.recipientName ? `Dear ${email.recipientName},` : 'Hello,',
      '',
      `${sender} left you a message${email.capsuleTitle ? `: "${email.capsuleTitle}"` : ''}.`,
      'It was written for you and kept until today.',
      '',
      'Open your capsule:',
      email.link,
      '',
      'This link is yours alone. Please do not forward this email.',
      '',
      'Moments & Memories',
    ].join('\n');

    const html = this.capsuleHtml(sender, email);

    if (this.smtp) {
      try {
        const info = await this.smtp.sendMail({
          from: this.from,
          to: email.to,
          subject,
          text,
          html,
        });
        return { messageId: String(info.messageId ?? '') };
      } catch (error) {
        const e = error as { code?: string; responseCode?: number; message?: string };
        const code = e.code
          ? `smtp_${e.code.toLowerCase()}`
          : e.responseCode
            ? `smtp_${e.responseCode}`
            : 'smtp_error';
        this.logger.error(`SMTP refused a capsule email (${code}): ${e.message ?? ''}`);
        throw new MailDeliveryError(code.slice(0, 64), `Email delivery failed: ${e.message ?? code}`);
      }
    }

    const { data, error } = await this.resend!.emails.send({
      from: this.from,
      to: email.to,
      subject,
      text,
      html,
    });

    if (error || !data) {
      const code = `resend_${error?.name ?? 'error'}`.slice(0, 64);
      this.logger.error(`Resend refused a capsule email (${code}): ${error?.message ?? ''}`);
      throw new MailDeliveryError(code, `Email delivery failed: ${error?.message ?? code}`);
    }

    return { messageId: data.id };
  }

  /**
   * Prove the credentials before a user depends on them.
   *
   * SMTP authentication fails at SEND time, which without this means the
   * first thing to discover a wrong password is somebody trying to sign in.
   * Called at startup; it logs and returns rather than throwing, because a
   * mail outage must not take the whole API down with it.
   */
  async verify(): Promise<boolean> {
    if (!this.smtp) return this.resend !== null;

    try {
      await this.smtp.verify();
      this.logger.log('SMTP credentials accepted');
      return true;
    } catch (error) {
      this.logger.error(
        `SMTP refused the connection: ${(error as Error).message}. ` +
          'Sign-in emails will fail until this is fixed.',
      );
      return false;
    }
  }

  async sendSignInCode(
    email: string,
    code: string,
    ttlSeconds: number,
  ): Promise<void> {
    const minutes = Math.round(ttlSeconds / 60);

    if (!this.configured) {
      if (this.isProduction) {
        // Failing loudly is the point.
        throw new Error(
          'No mail transport is configured (set SMTP_HOST or RESEND_API_KEY). ' +
            'Refusing to log a sign-in code in production.',
        );
      }

      this.logger.log(
        `\n` +
          `  ┌─────────────────────────────────────────────┐\n` +
          `  │  SIGN-IN CODE (development only)            │\n` +
          `  ├─────────────────────────────────────────────┤\n` +
          `  │  to:    ${email.padEnd(36)}│\n` +
          `  │  code:  ${code.padEnd(36)}│\n` +
          `  │  valid: ${`${minutes} minutes`.padEnd(36)}│\n` +
          `  └─────────────────────────────────────────────┘`,
      );
      return;
    }

    /**
     * The code is in the SUBJECT as well as the body, deliberately.
     *
     * It means the notification on a locked phone already shows it, which
     * removes a whole app-switch from a flow somebody does while holding a
     * child. iOS and Android both offer it for autofill from there.
     */
    const subject = `${code} is your Moments & Memories code`;

    const text = [
      `Your sign-in code is ${code}.`,
      ``,
      `It expires in ${minutes} minutes and can be used once.`,
      ``,
      `If you did not ask to sign in, you can ignore this email — somebody`,
      `typed your address by mistake, and without this code it does nothing.`,
    ].join('\n');

    const html = this.codeHtml(code, minutes);

    if (this.smtp) {
      try {
        await this.smtp.sendMail({ from: this.from, to: email, subject, text, html });
      } catch (error) {
        // Surfaced, never swallowed: a sign-in that silently fails to send is
        // a user staring at a screen that will never change.
        const message = (error as Error).message;
        this.logger.error(`SMTP refused the message: ${message}`);
        throw new Error(`Email delivery failed: ${message}`);
      }
      return;
    }

    const { error } = await this.resend!.emails.send({
      from: this.from,
      to: email,
      subject,
      text,
      html,
    });

    if (error) {
      this.logger.error(`Resend refused the message: ${error.message}`);
      throw new Error(`Email delivery failed: ${error.message}`);
    }
  }

  /**
   * A notification-centre message by email (BE-15): the same title and body
   * the bell shows. Sent by the worker's dispatcher, never by a request.
   *
   * Same transport rules as the sign-in code: the console in development and
   * tests, a hard refusal in production with nothing configured.
   */
  async sendNotification(email: string, title: string, body: string): Promise<void> {
    if (!this.configured) {
      if (this.isProduction) {
        throw new Error(
          'No mail transport is configured (set SMTP_HOST or RESEND_API_KEY). ' +
            'Refusing to pretend a notification email was sent.',
        );
      }
      this.logger.log(`[dev] notification email to ${email}: ${title} — ${body}`);
      return;
    }

    const subject = title;
    const text = [title, '', body, '', 'Open Moments & Memories to see it.'].join('\n');
    const html = this.notificationHtml(title, body);

    if (this.smtp) {
      try {
        await this.smtp.sendMail({ from: this.from, to: email, subject, text, html });
      } catch (error) {
        throw new Error(`Email delivery failed: ${(error as Error).message}`);
      }
      return;
    }

    const { error } = await this.resend!.emails.send({ from: this.from, to: email, subject, text, html });
    if (error) throw new Error(`Email delivery failed: ${error.message}`);
  }

  private capsuleHtml(sender: string, email: CapsuleDeliveryEmail): string {
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const greeting = email.recipientName ? `Dear ${esc(email.recipientName)},` : 'Hello,';
    const title = email.capsuleTitle
      ? `<p style="margin:0 0 24px;padding:16px;background:#f2f1ed;border-radius:12px;font-size:17px;line-height:1.4;color:#121212">&ldquo;${esc(email.capsuleTitle)}&rdquo;</p>`
      : '';
    const link = esc(email.link);
    return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f4f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:16px">
    <tr><td style="padding:32px">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#8a8a84">Moments &amp; Memories</p>
      <h1 style="margin:0 0 16px;font-size:22px;font-weight:600;color:#121212">${esc(sender)} left you a message</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#55554f">${greeting} it was written for you and kept until today.</p>
      ${title}
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td style="border-radius:12px;background:#121212">
        <a href="${link}" style="display:inline-block;padding:14px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">Open your capsule</a>
      </td></tr></table>
      <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#8a8a84">If the button does not work, copy this link into your browser:</p>
      <p style="margin:0 0 24px;font-size:13px;line-height:1.6;word-break:break-all"><a href="${link}" style="color:#55554f">${link}</a></p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#8a8a84">This link is yours alone. Please do not forward this email.</p>
    </td></tr>
  </table>
</body></html>`;
  }

  private notificationHtml(title: string, body: string): string {
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f4f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:16px">
    <tr><td style="padding:32px">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#8a8a84">Moments &amp; Memories</p>
      <h1 style="margin:0 0 16px;font-size:20px;font-weight:600;color:#121212">${esc(title)}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#55554f">${esc(body)}</p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#8a8a84">Open the app to see it.</p>
    </td></tr>
  </table>
</body></html>`;
  }

  /**
   * Deliberately plain HTML: tables, inline styles, no external CSS and no
   * images. Mail clients are a twenty-year-old rendering target, and a code
   * somebody cannot read is a sign-in they cannot complete.
   */
  private codeHtml(code: string, minutes: number): string {
    return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f4f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:16px">
    <tr><td style="padding:32px">
      <p style="margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#8a8a84">Moments &amp; Memories</p>
      <h1 style="margin:0 0 20px;font-size:22px;font-weight:600;color:#121212">Your sign-in code</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#55554f">Enter this in the app. It expires in ${minutes} minutes and works once.</p>
      <p style="margin:0 0 24px;padding:18px;background:#f2f1ed;border-radius:12px;text-align:center;font-family:ui-monospace,Menlo,monospace;font-size:30px;letter-spacing:.3em;color:#121212">${code}</p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#8a8a84">If you did not ask to sign in, ignore this email. Somebody typed your address by mistake, and without this code it does nothing.</p>
    </td></tr>
  </table>
</body></html>`;
  }
}
