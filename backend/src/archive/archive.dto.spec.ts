import { describe, expect, it } from 'vitest';

import { chatE2eeTooBig, startUploadSchema } from './archive.dto.js';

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

describe('startUploadSchema, purpose chat_e2ee (Backend-53)', () => {
  const chatId = '44444444-4444-4444-8444-444444444444';
  const MB = 1024 * 1024;
  const e2ee = { ...base, purpose: 'chat_e2ee', chatId, filename: 'encrypted', contentType: 'application/octet-stream' };

  it('takes ciphertext of any chat kind, with the chat', () => {
    for (const kind of ['image', 'video', 'audio', 'document']) expect(fields({ ...e2ee, kind })).toEqual([]);
    expect(fields({ ...e2ee, chatId: undefined })).toEqual(['chatId']);
  });

  it('is application/octet-stream only, and never names a memory or vault', () => {
    expect(fields({ ...e2ee, contentType: 'image/jpeg' })).toEqual(['contentType']);
    expect(fields({ ...e2ee, memoryId })).toEqual(['memoryId']);
  });

  it('keeps the D-21 sizes per kind', () => {
    expect(chatE2eeTooBig('image', 16 * MB)).toBeNull();
    expect(chatE2eeTooBig('image', 16 * MB + 1)).toBe('a photo may not exceed 16 MB');
    expect(chatE2eeTooBig('document', 100 * MB)).toBeNull();
    expect(chatE2eeTooBig('document', 101 * MB)).toBe('a document may not exceed 100 MB');
    expect(fields({ ...e2ee, kind: 'video', bytes: 101 * MB })).toEqual(['bytes']);
  });
});
