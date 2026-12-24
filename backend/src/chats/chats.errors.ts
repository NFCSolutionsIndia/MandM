import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';

import { rethrowAsHttp, sqlstate } from '../common/pg-errors.js';

/**
 * The chat functions in 0036 raise their own SQLSTATEs where the shared
 * mapping is too coarse (Backend-36). Everything else falls through to it:
 * 42501 → 404 (not a member, or no such chat; the same answer on purpose).
 */
export async function chatErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const message = messageOf(error);
    switch (sqlstate(error)) {
      case 'MM400':
        throw new BadRequestException({ message: 'Validation failed', errors: [{ field: fieldOf(message), message }] });
      case 'MM403':
        throw new ForbiddenException(message);
      case 'MMB03':
        throw chatBlocked();
      case 'MM409':
        throw new ConflictException(message);
      case 'MML09':
        // Backend-44: delete a group only after leaving it.
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'must_leave_first', message });
      // Backend-48: calls.
      case 'MMC09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'busy', message });
      case 'MMF09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'call_full', message });
      case 'MME09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'call_ended', message });
      // Backend-51: E2EE keys.
      case 'MMD09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'device_mismatch', message });
      case 'MMK09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'key_id_taken', message });
      // Backend-54: edit, reactions.
      case 'MMN03':
        throw new ForbiddenException({ statusCode: HttpStatus.FORBIDDEN, code: 'not_mine', message });
      case 'MMR03':
        throw new ForbiddenException({ statusCode: HttpStatus.FORBIDDEN, code: 'read_only', message });
      case 'MMW09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'edit_window_passed', message });
      case 'MMX09':
        throw new ConflictException({ statusCode: HttpStatus.CONFLICT, code: 'message_deleted', message });
      case 'MM429':
        throw new HttpException(
          { statusCode: HttpStatus.TOO_MANY_REQUESTS, message },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      default:
        rethrowAsHttp(error);
    }
  }
}

/**
 * Backend-42: a block between the two people, either way. The same answer
 * whichever of them blocked, so the app can show its own wording.
 */
export function chatBlocked(): ForbiddenException {
  return new ForbiddenException({
    statusCode: HttpStatus.FORBIDDEN,
    code: 'chat_blocked',
    message: 'You cannot message this person',
  });
}

function messageOf(error: unknown): string {
  const e = error as { cause?: { message?: string }; message?: string };
  return e.cause?.message ?? e.message ?? 'Not allowed';
}

/** The functions name the field in the message where there is one. */
function fieldOf(message: string): string {
  if (message.includes('memberIds') || message.includes('group needs') || message.includes('at most 50')) {
    return 'memberIds';
  }
  if (message.includes('userIds')) return 'userIds';
  // Backend-51: "keys: ...", "deviceId: ...".
  const named = /^(keys|deviceId|body|emoji|messageId): /.exec(message);
  if (named) return named[1]!;
  return 'chat';
}
