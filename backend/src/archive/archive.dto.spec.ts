import { describe, expect, it } from 'vitest';

import { startUploadSchema } from './archive.dto.js';

const base = {
  filename: 'a.jpg',
  contentType: 'image/jpeg',
  bytes: 1000,
  kind: 'image',
  clientId: '11111111-1111-4111-8111-111111111111',
};
const memoryId = '22222222-2222-4222-8222-222222222222';

const fields = (input: Record<string, unknown>) => {
  const r = startUploadSchema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
};

describe('startUploadSchema (BE-33)', () => {
  it('is a memory upload by default, as before, and needs the memory', () => {
    const r = startUploadSchema.parse({ ...base, memoryId });
    expect(r.purpose).toBe('memory');
    expect(fields(base)).toEqual(['memoryId']);
  });

  it('accepts a small image as an avatar, with no memory', () => {
    expect(fields({ ...base, purpose: 'avatar' })).toEqual([]);
    expect(fields({ ...base, purpose: 'avatar', contentType: 'image/heic' })).toEqual([]);
  });

  it('refuses an avatar that is not a small still image, or that names a memory', () => {
    expect(fields({ ...base, purpose: 'avatar', kind: 'video', contentType: 'video/mp4' })).toEqual([
      'kind',
      'contentType',
    ]);
    expect(fields({ ...base, purpose: 'avatar', bytes: 10 * 1024 * 1024 + 1 })).toEqual(['bytes']);
    expect(fields({ ...base, purpose: 'avatar', memoryId })).toEqual(['memoryId']);
  });

  it('takes vaultId for avatars only', () => {
    const vaultId = '33333333-3333-4333-8333-333333333333';
    expect(fields({ ...base, purpose: 'avatar', vaultId })).toEqual([]);
    expect(fields({ ...base, memoryId, vaultId })).toEqual(['vaultId']);
  });
});
