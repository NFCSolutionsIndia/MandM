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
      case 'MM409':
        throw new ConflictException(message);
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
  return 'chat';
}
