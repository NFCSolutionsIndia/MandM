import { describe, expect, it } from 'vitest';

import { editMessageSchema, isOneEmoji, reactionSchema } from './chats.dto.js';

describe('Backend-54: one emoji per reaction', () => {
  it('takes the app bar and composed emoji: skin tones, ZWJ families, flags, keycaps', () => {
    for (const e of ['👍', '❤️', '😂', '😮', '😢', '🙏', '👍🏽', '👨‍👩‍👧', '🇮🇳', '1️⃣', '#️⃣', '🏳️‍🌈', '❤']) {
      expect(isOneEmoji(e), e).toBe(true);
    }
  });

  it('refuses text, digits, two emoji, spaces and empty', () => {
    for (const e of ['', 'a', 'ok', '1', '#', '👍👍', '👍 ', ' ', '❤️❤️', '<3', '👍a', '\u200d']) {
      expect(isOneEmoji(e), JSON.stringify(e)).toBe(false);
    }
    expect(reactionSchema.safeParse({ emoji: 'yes' }).success).toBe(false);
    expect(reactionSchema.safeParse({ emoji: '🎉' }).success).toBe(true);
  });

  it('edits with the same text rules as sending: trimmed, 1..4000', () => {
    expect(editMessageSchema.parse({ body: '  Hi there  ' }).body).toBe('Hi there');
    expect(editMessageSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(editMessageSchema.safeParse({ body: 'x'.repeat(4001) }).success).toBe(false);
  });
});
