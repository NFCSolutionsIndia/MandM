import type { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { MailDeliveryError, type MailService } from '../mail/mail.service.js';
import { DeliveryGateway, type DeliveryMessage } from './delivery.gateway.js';

/**
 * The delivery gateway, with MailService mocked (BE-23).
 *
 * No database and no SMTP: what is under test is the decision the gateway
 * makes — send, refuse, or fall back to the console — and that a provider's
 * refusal comes back as a recorded failure rather than a crash.
 */

const LINK = 'https://example.test/open/SECRET-TOKEN-VALUE';

function message(overrides: Partial<DeliveryMessage> = {}): DeliveryMessage {
  return {
    channel: 'email',
    recipientId: '01a2aaaa-0000-7000-8000-000000000001',
    capsuleId: '01a2bbbb-0000-7000-8000-000000000002',
    link: LINK,
    recipientName: 'Aarti',
    recipientEmail: 'aarti@example.com',
    senderName: 'Meera',
    capsuleTitle: 'For your eighteenth',
    ...overrides,
  };
}

function gatewayWith(
  mail: Partial<MailService> & { configured: boolean; provider?: string },
  nodeEnv: 'production' | 'development' = 'production',
) {
  const config = {
    get: (key: string) => (key === 'NODE_ENV' ? nodeEnv : undefined),
  } as unknown as ConfigService<Env, true>;
  return new DeliveryGateway(config, mail as MailService);
}

describe('DeliveryGateway · email', () => {
  it('sends through MailService and returns the SMTP message id', async () => {
    const sendCapsuleDelivery = vi
      .fn()
      .mockResolvedValue({ messageId: '<abc123@zeptomail.in>' });
    const gateway = gatewayWith({
      configured: true,
      provider: 'zeptomail',
      sendCapsuleDelivery,
    });

    const result = await gateway.send(message());

    expect(result).toEqual({ ok: true, providerMessageId: '<abc123@zeptomail.in>' });
    expect(sendCapsuleDelivery).toHaveBeenCalledWith({
      to: 'aarti@example.com',
      recipientName: 'Aarti',
      senderName: 'Meera',
      capsuleTitle: 'For your eighteenth',
      link: LINK,
    });
    expect(gateway.providerFor('email')).toBe('zeptomail');
  });

  it('never passes the sender’s note or media to the email', async () => {
    const sendCapsuleDelivery = vi.fn().mockResolvedValue({ messageId: 'm' });
    const gateway = gatewayWith({ configured: true, sendCapsuleDelivery });

    await gateway.send(message());

    const [arg] = sendCapsuleDelivery.mock.calls[0];
    expect(Object.keys(arg).sort()).toEqual(
      ['capsuleTitle', 'link', 'recipientName', 'senderName', 'to'].sort(),
    );
  });

  it('turns an SMTP refusal into a recorded failure with its error code', async () => {
    const gateway = gatewayWith({
      configured: true,
      sendCapsuleDelivery: vi
        .fn()
        .mockRejectedValue(new MailDeliveryError('smtp_eauth', 'Invalid login: 535')),
    });

    await expect(gateway.send(message())).resolves.toEqual({
      ok: false,
      errorCode: 'smtp_eauth',
    });
  });

  it('records an unexpected mail error as a failure, not a crash', async () => {
    const gateway = gatewayWith({
      configured: true,
      sendCapsuleDelivery: vi.fn().mockRejectedValue(new Error('socket hang up')),
    });

    await expect(gateway.send(message())).resolves.toEqual({
      ok: false,
      errorCode: 'mail_error',
    });
  });

  it('fails a recipient with no email address instead of sending', async () => {
    const sendCapsuleDelivery = vi.fn();
    const gateway = gatewayWith({ configured: true, sendCapsuleDelivery });

    await expect(gateway.send(message({ recipientEmail: null }))).resolves.toEqual({
      ok: false,
      errorCode: 'no_email_address',
    });
    expect(sendCapsuleDelivery).not.toHaveBeenCalled();
  });

  it('refuses in production when no mail transport is configured', async () => {
    const gateway = gatewayWith({ configured: false }, 'production');

    await expect(gateway.send(message())).rejects.toThrow(/Refusing to mark/);
  });

  it('falls back to the console in development with no transport', async () => {
    const gateway = gatewayWith({ configured: false }, 'development');

    const result = await gateway.send(message());

    expect(result.ok).toBe(true);
    expect(result.providerMessageId).toMatch(/^dev-/);
  });

  it('never logs the link when a send fails', async () => {
    const gateway = gatewayWith({
      configured: true,
      sendCapsuleDelivery: vi
        .fn()
        .mockRejectedValue(new MailDeliveryError('smtp_eauth', 'Invalid login')),
    });
    const logged: string[] = [];
    const logger = (gateway as unknown as { logger: Record<string, unknown> }).logger;
    for (const level of ['log', 'warn', 'error']) {
      logger[level] = (m: string) => logged.push(m);
    }

    await gateway.send(message());

    expect(logged.join('\n')).not.toContain('SECRET-TOKEN-VALUE');
  });
});

describe('DeliveryGateway · other channels', () => {
  it('sms and whatsapp fail honestly, even in production', async () => {
    const gateway = gatewayWith({ configured: true }, 'production');

    for (const channel of ['sms', 'whatsapp']) {
      await expect(gateway.send(message({ channel }))).resolves.toEqual({
        ok: false,
        errorCode: 'channel_not_implemented',
      });
    }
  });

  it('push still refuses in production', async () => {
    const gateway = gatewayWith({ configured: true }, 'production');

    await expect(gateway.send(message({ channel: 'push' }))).rejects.toThrow(
      /No push delivery provider/,
    );
  });
});
