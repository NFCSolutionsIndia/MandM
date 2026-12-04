import type { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { MailDeliveryError, MailService } from './mail.service.js';

/**
 * The capsule delivery email (BE-23), with the SMTP transport replaced.
 *
 * Checks what the email says and what it must not say, and that an SMTP
 * refusal surfaces as a coded MailDeliveryError rather than a bare throw.
 */

const LINK = 'https://example.test/open/SECRET-TOKEN-VALUE';

function service(sendMail: ReturnType<typeof vi.fn>, host = 'smtp.zeptomail.in') {
  const env: Record<string, unknown> = {
    MAIL_FROM: 'Moments & Memories <noreply@example.test>',
    NODE_ENV: 'production',
    SMTP_HOST: host,
    SMTP_PORT: 587,
    SMTP_USERNAME: 'emailapikey',
    SMTP_PASSWORD: 'secret',
  };
  const config = {
    get: (key: string) => env[key],
  } as unknown as ConfigService<Env, true>;

  const mail = new MailService(config);
  // Swap the real nodemailer transport for the mock; nothing leaves the test.
  (mail as unknown as { smtp: unknown }).smtp = { sendMail };
  // Keep a failing send's error log out of the test output.
  (mail as unknown as { logger: { error: () => void; log: () => void } }).logger = {
    error: () => {},
    log: () => {},
  };
  return mail;
}

const email = {
  to: 'aarti@example.com',
  recipientName: 'Aarti',
  senderName: 'Meera <script>',
  capsuleTitle: 'For your eighteenth',
  link: LINK,
};

describe('MailService.sendCapsuleDelivery', () => {
  it('sends from MAIL_FROM with the sender in the subject and returns the message id', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: '<m1@zeptomail.in>' });
    const mail = service(sendMail);

    await expect(mail.sendCapsuleDelivery(email)).resolves.toEqual({
      messageId: '<m1@zeptomail.in>',
    });

    const sent = sendMail.mock.calls[0][0];
    expect(sent.from).toBe('Moments & Memories <noreply@example.test>');
    expect(sent.to).toBe('aarti@example.com');
    expect(sent.subject).toBe('Meera <script> left you a message');
    expect(sent.text).toContain('For your eighteenth');
    expect(sent.text).toContain(LINK);
    expect(sent.html).toContain(`href="${LINK}"`);
    expect(sent.html).toContain('Open your capsule');
    // Escaped in HTML: a sender's name is user input.
    expect(sent.html).not.toContain('<script>');
    expect(sent.html).toContain('Meera &lt;script&gt;');
  });

  it('records the provider as zeptomail for the ZeptoMail SMTP host', () => {
    expect(service(vi.fn()).provider).toBe('zeptomail');
    expect(service(vi.fn(), 'smtp.example.com').provider).toBe('smtp');
  });

  it('turns an SMTP auth failure into a coded error', async () => {
    const refusal = Object.assign(new Error('Invalid login: 535 Authentication failed'), {
      code: 'EAUTH',
      responseCode: 535,
    });
    const mail = service(vi.fn().mockRejectedValue(refusal));

    const error = await mail.sendCapsuleDelivery(email).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MailDeliveryError);
    expect((error as MailDeliveryError).code).toBe('smtp_eauth');
  });

  it('uses the SMTP response code when there is no error code', async () => {
    const refusal = Object.assign(new Error('Mailbox unavailable'), { responseCode: 550 });
    const mail = service(vi.fn().mockRejectedValue(refusal));

    const error = await mail.sendCapsuleDelivery(email).catch((e: unknown) => e);

    expect((error as MailDeliveryError).code).toBe('smtp_550');
  });

  it('falls back to a kind greeting and sender when names are missing', async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm' });
    await service(sendMail).sendCapsuleDelivery({
      ...email,
      recipientName: null,
      senderName: null,
      capsuleTitle: null,
    });

    const sent = sendMail.mock.calls[0][0];
    expect(sent.subject).toBe('Someone who loves you left you a message');
    expect(sent.text.startsWith('Hello,')).toBe(true);
  });
});
