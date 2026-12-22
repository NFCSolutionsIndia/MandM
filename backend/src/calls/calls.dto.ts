import { z } from 'zod';

import { CALL_TYPE } from '../shared/enums.js';

/** `POST /chats/{id}/calls { type }` (Backend-48). */
export const startCallSchema = z.object({
  type: z.enum(CALL_TYPE),
});

/** `GET /calls?cursor=&limit=30`: my call history, newest first. */
export const callHistorySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type StartCallDto = z.infer<typeof startCallSchema>;
export type CallHistoryDto = z.infer<typeof callHistorySchema>;

/** How a call went for one person, in their history and in the chat line. */
export type CallOutcome = 'answered' | 'cancelled' | 'declined' | 'missed';

/**
 * A call as one person saw it (Backend-48 history):
 *   outgoing: answered if anyone answered, else declined / missed as it
 *             ended, else cancelled (I hung up first, or my phone dropped).
 *   incoming: answered if I joined, declined if I said no, else missed.
 */
export function callOutcome(c: {
  outgoing: boolean;
  answered: boolean;
  endReason: string | null;
  myState: string;
  iJoined: boolean;
}): CallOutcome {
  if (c.outgoing) {
    if (c.answered) return 'answered';
    if (c.endReason === 'declined') return 'declined';
    if (c.endReason === 'missed') return 'missed';
    return 'cancelled';
  }
  if (c.iJoined) return 'answered';
  if (c.myState === 'declined') return 'declined';
  return 'missed';
}
