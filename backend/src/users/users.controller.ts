import { Body, Controller, Get, Patch, Query } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  changeUsernameSchema,
  updateProfileSchema,
  usernameAvailableQuerySchema,
  type ChangeUsernameDto,
  type UpdateProfileDto,
  type UsernameAvailableQueryDto,
} from './users.dto.js';
import { UsersService } from './users.service.js';

/** The signed-in user's own account (BE-03). Every route needs a session. */
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** `GET /users/me` — includes `username`, and when it may next be changed. */
  @Get('me')
  async me() {
    return this.users.me();
  }

  /**
   * `PATCH /users/me { name?, avatarMediaId?, timezone?, locale? }` (Backend-40)
   * → 200 with the same body as `GET /users/me` | 422 invalid. Username has
   * its own route below; email and phone cannot be changed here.
   */
  @Patch('me')
  async updateProfile(
    @Body(new ZodValidationPipe(updateProfileSchema, 422)) body: UpdateProfileDto,
  ) {
    return this.users.updateProfile(body);
  }

  /**
   * `GET /users/username-available?u=aarav.k`
   * → `{ username, available, reason?, message?, suggestions }`
   */
  @Get('username-available')
  async available(
    @Query(new ZodValidationPipe(usernameAvailableQuerySchema))
    query: UsernameAvailableQueryDto,
  ) {
    return this.users.availability(query.u);
  }

  /** `PATCH /users/me/username` → 200 | 409 taken | 422 invalid or reserved | 429 too soon. */
  @Patch('me/username')
  async changeUsername(
    @Body(new ZodValidationPipe(changeUsernameSchema, 422)) body: ChangeUsernameDto,
  ) {
    return this.users.changeUsername(body.username);
  }
}
