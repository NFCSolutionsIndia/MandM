import { describe, expect, it } from 'vitest';

import type { StorageService } from '../storage/storage.service.js';
import { NO_COVER, signCover } from './capsule-cover.js';

const storage = {
  presignDownload: async (key: string) => ({ url: `signed:${key}`, expiresInSeconds: 300 }),
} as unknown as StorageService;

const failing = {
  presignDownload: async () => {
    throw new Error('R2 is down');
  },
} as unknown as StorageService;

describe('signCover', () => {
  it('signs a photo and its thumbnail', async () => {
    await expect(
      signCover(storage, { kind: 'image', storage_key: 'p', thumb_key: 'p.t', poster_key: null }),
    ).resolves.toEqual({ coverUrl: 'signed:p', coverThumbUrl: 'signed:p.t' });
  });

  it('uses the picture itself when no thumbnail has been made', async () => {
    await expect(
      signCover(storage, { kind: 'image', storage_key: 'p', thumb_key: null, poster_key: null }),
    ).resolves.toEqual({ coverUrl: 'signed:p', coverThumbUrl: 'signed:p' });
  });

  it('shows a video by its poster frame, never the video file', async () => {
    await expect(
      signCover(storage, { kind: 'video', storage_key: 'v', thumb_key: 'v.t', poster_key: 'v.p' }),
    ).resolves.toEqual({ coverUrl: 'signed:v.p', coverThumbUrl: 'signed:v.t' });

    // No poster and no thumbnail yet: nothing that is a picture to show.
    await expect(
      signCover(storage, { kind: 'video', storage_key: 'v', thumb_key: null, poster_key: null }),
    ).resolves.toEqual(NO_COVER);
  });

  it('is no cover when there is none, or when signing fails', async () => {
    await expect(signCover(storage, undefined)).resolves.toEqual(NO_COVER);
    await expect(
      signCover(failing, { kind: 'image', storage_key: 'p', thumb_key: null, poster_key: null }),
    ).resolves.toEqual(NO_COVER);
  });
});
