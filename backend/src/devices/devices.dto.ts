import { z } from 'zod';

import { DEVICE_PLATFORM, PUSH_PROVIDER } from '../shared/enums.js';

/**
 * `POST /me/devices` (BE-31). The app sends this after sign-in and whenever
 * the OS hands it a new token.
 *
 * APNs is iOS only. FCM may be either: an iOS build that routes through
 * Firebase registers an FCM token.
 */
export const registerDeviceSchema = z
  .object({
    token: z.string().trim().min(16).max(512),
    pushProvider: z.enum(PUSH_PROVIDER),
    platform: z.enum(DEVICE_PLATFORM),
    appVersion: z.string().trim().max(32).optional(),
    bundleId: z.string().trim().max(255).optional(),
    deviceModel: z.string().trim().max(512).optional(),
  })
  .refine((v) => !(v.pushProvider === 'apns' && v.platform !== 'ios'), {
    path: ['pushProvider'],
    message: 'apns is for ios devices',
  });

export type RegisterDeviceDto = z.infer<typeof registerDeviceSchema>;
