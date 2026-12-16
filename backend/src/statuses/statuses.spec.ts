import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { startUploadSchema } from '../archive/archive.dto.js';
import type { DbService } from '../db/db.service.js';
import type { StorageService } from '../storage/storage.service.js';
import { STATUS_CLEANUP_EVERY_MS, StatusCleanup } from '../worker/status-cleanup.js';
import { postStatusSchema, statusPrivacySchema } from './statuses.dto.js';

const fields = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.success ? [] : r.error!.issues.map((i) => i.path.join('.'));

describe('postStatusSchema (Backend-45)', () => {
  const clientId = randomUUID();
  const mediaId = randomUUID();

  it('accepts a text update of up to 700 characters, emoji counting as one', () => {
    expect(postStatusSchema.safeParse({ clientId, kind: 'text', text: '👋🏽'.repeat(350) }).success).toBe(true);
    expect(fields(postStatusSchema.safeParse({ clientId, kind: 'text', text: 'a'.repeat(701) }))).toEqual(['text']);
    expect(fields(postStatusSchema.safeParse({ clientId, kind: 'text', text: '   ' }))).toEqual(['text']);
  });

  it('keeps media and caption off a text update, and text styling off a photo or video', () => {
    expect(fields(postStatusSchema.safeParse({ clientId, kind: 'text', text: 'hi', mediaId, caption: 'c' })))
      .toEqual(['mediaId', 'caption']);
    expect(fields(postStatusSchema.safeParse({ clientId, kind: 'video', text: 'x', font: 'serif' })))
      .toEqual(['mediaId', 'text', 'font']);
    expect(postStatusSchema.safeParse({ clientId, kind: 'photo', mediaId, caption: 'Lunch' }).success).toBe(true);
  });

  it('accepts only the 12 backgrounds and 5 fonts', () => {
    expect(postStatusSchema.safeParse({ clientId, kind: 'text', text: 'x', background: 'plum', font: 'mono' }).success)
      .toBe(true);
    expect(fields(postStatusSchema.safeParse({ clientId, kind: 'text', text: 'x', background: '#ff0000' })))
      .toEqual(['background']);
  });
});

describe('statusPrivacySchema (Backend-45)', () => {
  it('takes a mode and at most 500 people', () => {
    expect(statusPrivacySchema.parse({ mode: 'contacts' })).toEqual({ mode: 'contacts', userIds: [] });
    const many = Array.from({ length: 501 }, () => randomUUID());
    expect(statusPrivacySchema.safeParse({ mode: 'only', userIds: many }).success).toBe(false);
    expect(statusPrivacySchema.safeParse({ mode: 'everyone', userIds: [] }).success).toBe(false);
  });
});

describe('Status uploads (Backend-45)', () => {
  const start = (o: object) =>
    startUploadSchema.safeParse({
      purpose: 'status', filename: 'a.jpg', contentType: 'image/jpeg', bytes: 1000, kind: 'image',
      clientId: randomUUID(), ...o,
    });

  it('takes photos up to 16 MB and videos up to 64 MB', () => {
    expect(start({}).success).toBe(true);
    expect(start({ bytes: 16 * 1024 * 1024 + 1 }).success).toBe(false);
    expect(start({ kind: 'video', contentType: 'video/mp4', filename: 'a.mp4', bytes: 64 * 1024 * 1024 }).success)
      .toBe(true);
    expect(start({ kind: 'video', contentType: 'video/mp4', filename: 'a.mp4', bytes: 64 * 1024 * 1024 + 1 }).success)
      .toBe(false);
  });

  it('refuses other kinds, and vault or memory ids', () => {
    expect(start({ kind: 'audio', contentType: 'audio/mpeg' }).success).toBe(false);
    expect(start({ vaultId: randomUUID() }).success).toBe(false);
    expect(start({ memoryId: randomUUID() }).success).toBe(false);
  });
});

describe('StatusCleanup (Backend-45)', () => {
  it('sweeps at most once every 15 minutes and removes the returned files', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ storage_key: 'k1' }, { storage_key: 'k2' }] });
    const db = { workerTx: (fn: (tx: unknown) => unknown) => fn({ execute }) } as unknown as DbService;
    const remove = vi.fn().mockResolvedValue(undefined);
    const storage = { configured: true, remove } as unknown as StorageService;
    const job = new StatusCleanup(db, storage);

    const t = 1_000_000_000;
    expect(await job.run(t)).toBe(true);
    expect(remove.mock.calls.map((c) => c[0])).toEqual(['k1', 'k2']);
    expect(await job.run(t + STATUS_CLEANUP_EVERY_MS - 1)).toBe(false);
    expect(await job.run(t + STATUS_CLEANUP_EVERY_MS)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('keeps going when a file cannot be removed', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ storage_key: 'k1' }, { storage_key: 'k2' }] });
    const db = { workerTx: (fn: (tx: unknown) => unknown) => fn({ execute }) } as unknown as DbService;
    const remove = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    const job = new StatusCleanup(db, { configured: true, remove } as unknown as StorageService);
    expect(await job.sweep(new Date())).toEqual(['k1', 'k2']);
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
