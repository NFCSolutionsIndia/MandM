import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod.pipe.js';
import {
  addMembersSchema,
  chatMediaSchema,
  chatSearchSchema,
  contactsSchema,
  createGroupSchema,
  deleteChatSchema,
  deleteManySchema,
  deleteMessageSchema,
  editMessageSchema,
  listChatsSchema,
  listMessagesSchema,
  muteSchema,
  openDirectSchema,
  pointerSchema,
  reactionSchema,
  sendMessageSchema,
  setRoleSchema,
  starredSchema,
  updateGroupSchema,
  type AddMembersDto,
  type ChatMediaDto,
  type ChatSearchDto,
  type ContactsDto,
  type CreateGroupDto,
  type DeleteManyDto,
  type DeleteMessageDto,
  type EditMessageDto,
  type ListChatsDto,
  type ListMessagesDto,
  type MuteDto,
  type OpenDirectDto,
  type PointerDto,
  type ReactionDto,
  type SendMessageDto,
  type SetRoleDto,
  type StarredDto,
  type UpdateGroupDto,
} from './chats.dto.js';
import { ChatInfoService } from './chat-info.service.js';
import { ChatsService } from './chats.service.js';

/**
 * Chats (Backend-36, UserStory-13). Every route is for the signed-in user;
 * a chat they were never in is a 404, exactly like one that does not exist.
 */
@Controller('chats')
export class ChatsController {
  constructor(
    private readonly chats: ChatsService,
    private readonly info: ChatInfoService,
  ) {}

  /** `GET /chats?cursor=&limit=30`: newest message first. */
  @Get()
  async list(@Query(new ZodValidationPipe(listChatsSchema)) query: ListChatsDto) {
    return this.chats.list(query);
  }

  /** `GET /chats/contacts?q=`: people the caller may start a chat with (D-18). */
  @Get('contacts')
  async contacts(@Query(new ZodValidationPipe(contactsSchema)) query: ContactsDto) {
    return this.chats.contacts(query);
  }

  /** `POST /chats/direct { userId | email | phone }` → the one chat with that person. */
  @Post('direct')
  @HttpCode(HttpStatus.OK)
  async openDirect(@Body(new ZodValidationPipe(openDirectSchema)) body: OpenDirectDto) {
    return this.chats.openDirect(body);
  }

  /** `POST /chats/groups { title, memberIds, avatarMediaId? }` → 201. */
  @Post('groups')
  @HttpCode(HttpStatus.CREATED)
  async createGroup(@Body(new ZodValidationPipe(createGroupSchema)) body: CreateGroupDto) {
    return this.chats.createGroup(body);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.chats.get(id);
  }

  /**
   * `DELETE /chats/{id}?for=me` → 204 (Backend-44): clears it for me and drops
   * it from my list until a newer message arrives. A group: leave it first
   * (409 must_leave_first).
   */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteChat(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(deleteChatSchema)) _query: { for: 'me' },
  ) {
    await this.chats.clearChat(id, true);
  }

  /** `POST /chats/{id}/clear` → 204 (Backend-44): every message until now is gone for me only. */
  @Post(':id/clear')
  @HttpCode(HttpStatus.NO_CONTENT)
  async clear(@Param('id', ParseUUIDPipe) id: string) {
    await this.chats.clearChat(id, false);
  }

  /** `PATCH /chats/{id} { title?, avatarMediaId? }`: group admins. */
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateGroupSchema)) body: UpdateGroupDto,
  ) {
    return this.chats.updateGroup(id, body);
  }

  @Post(':id/members')
  @HttpCode(HttpStatus.OK)
  async addMembers(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(addMembersSchema)) body: AddMembersDto,
  ) {
    return this.chats.addMembers(id, body);
  }

  /** Remove someone (admin), or leave: `userId` = yourself. */
  @Delete(':id/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    await this.chats.removeMember(id, userId);
  }

  /**
   * Backend-47: `PATCH /chats/{id}/members/{userId} { role: "admin" | "member" }`
   * → 200 `{ chat }`. Admins only (403); a direct chat 400; not a member 404;
   * dismissing the last admin 409.
   */
  @Patch(':id/members/:userId')
  async setRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodValidationPipe(setRoleSchema)) body: SetRoleDto,
  ) {
    return this.chats.setRole(id, userId, body);
  }

  /** `PATCH /chats/{id}/mute { until: ISO | "always" | null }`. */
  @Patch(':id/mute')
  async mute(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(muteSchema)) body: MuteDto,
  ) {
    return this.chats.mute(id, body);
  }

  /** Backend-41: `GET /chats/{id}/info`, the contact info screen of a direct chat. */
  @Get(':id/info')
  async contactInfo(@Param('id', ParseUUIDPipe) id: string) {
    return this.info.info(id);
  }

  /** Backend-41: `GET /chats/{id}/media?type=media|links|docs&cursor=&limit=50`. */
  @Get(':id/media')
  async media(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(chatMediaSchema)) query: ChatMediaDto,
  ) {
    return this.info.media(id, query);
  }

  /** Backend-41: `GET /chats/{id}/messages/search?q=&cursor=&limit=30`. */
  @Get(':id/messages/search')
  async search(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(chatSearchSchema)) query: ChatSearchDto,
  ) {
    return this.info.search(id, query);
  }

  /** Backend-54: `GET /chats/{id}/messages/starred?cursor=&limit=30`: my starred messages in this chat. */
  @Get(':id/messages/starred')
  async starred(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(starredSchema)) query: StarredDto,
  ) {
    return this.chats.starred(query, id);
  }

  /** `GET /chats/{id}/messages?before=|after=|around=&limit=50` (around: Backend-41, "jump to"). */
  @Get(':id/messages')
  async messages(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(listMessagesSchema)) query: ListMessagesDto,
  ) {
    return this.chats.messages(id, query);
  }

  /** `POST /chats/{id}/messages`: 201, and the same message again for a repeated clientId. */
  @Post(':id/messages')
  @HttpCode(HttpStatus.CREATED)
  async send(
    @Param('id', ParseUUIDPipe) id: string,
    // Backend-43: a message that cannot be sent as given is 422.
    @Body(new ZodValidationPipe(sendMessageSchema, 422)) body: SendMessageDto,
  ) {
    return this.chats.send(id, body);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  async read(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(pointerSchema)) body: PointerDto,
  ) {
    return this.chats.markRead(id, body.upToMessageId);
  }

  @Post(':id/delivered')
  @HttpCode(HttpStatus.OK)
  async delivered(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(pointerSchema)) body: PointerDto,
  ) {
    return this.chats.markDelivered(id, body.upToMessageId);
  }
}

/** Backend-47: Info for a group co-member, even with no direct chat. */
@Controller('users')
export class UserProfileController {
  constructor(private readonly info: ChatInfoService) {}

  /** `GET /users/{id}/profile` → 200, or 404 for someone we share nothing with. */
  @Get(':id/profile')
  async profile(@Param('id', ParseUUIDPipe) id: string) {
    return this.info.profile(id);
  }
}

@Controller('messages')
export class MessagesController {
  constructor(private readonly chats: ChatsService) {}

  /**
   * `POST /messages/delete { ids: [1..100], for }` → 200 `{ deleted, failed }`
   * (Backend-44). "everyone" is all or nothing: 409 with `failed` otherwise.
   */
  @Post('delete')
  @HttpCode(HttpStatus.OK)
  async deleteMany(@Body(new ZodValidationPipe(deleteManySchema)) body: DeleteManyDto) {
    return this.chats.deleteMany(body);
  }

  /** Backend-54: `GET /messages/starred?cursor=&limit=30`: my starred messages, newest star first, with chatTitle. */
  @Get('starred')
  async starred(@Query(new ZodValidationPipe(starredSchema)) query: StarredDto) {
    return this.chats.starred(query);
  }

  /**
   * Backend-54: `PATCH /messages/{id} { body }` → 200 message. My text or
   * photo/video caption, within 15 minutes; 403 not_mine, 409
   * edit_window_passed / message_deleted, 400 for other kinds.
   */
  @Patch(':id')
  async edit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(editMessageSchema)) body: EditMessageDto,
  ) {
    return this.chats.editMessage(id, body);
  }

  /** Backend-54: `PUT /messages/{id}/reaction { emoji }` → 200 `{ reactions }`; replaces mine. */
  @Put(':id/reaction')
  async react(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(reactionSchema)) body: ReactionDto,
  ) {
    return this.chats.react(id, body.emoji);
  }

  /** Backend-54: `DELETE /messages/{id}/reaction` → 200 `{ reactions }`. */
  @Delete(':id/reaction')
  async unreact(@Param('id', ParseUUIDPipe) id: string) {
    return this.chats.react(id, null);
  }

  /** Backend-54: `GET /messages/{id}/reactions` → `{ items: [{ userId, name, avatarUrl, emoji }] }`. */
  @Get(':id/reactions')
  async reactions(@Param('id', ParseUUIDPipe) id: string) {
    return this.chats.reactionsList(id);
  }

  /** Backend-54: `PUT /messages/{id}/star` → 204 (private to me, idempotent). */
  @Put(':id/star')
  @HttpCode(HttpStatus.NO_CONTENT)
  async star(@Param('id', ParseUUIDPipe) id: string) {
    await this.chats.star(id);
  }

  /** Backend-54: `DELETE /messages/{id}/star` → 204 (idempotent). */
  @Delete(':id/star')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unstar(@Param('id', ParseUUIDPipe) id: string) {
    await this.chats.unstar(id);
  }

  /**
   * `GET /messages/{id}/memory` (Backend-43): the memory shared in a message,
   * read-only. 404 if the caller cannot read the message, 410 once the memory
   * is gone.
   */
  @Get(':id/memory')
  async memory(@Param('id', ParseUUIDPipe) id: string) {
    return this.chats.sharedMemory(id);
  }

  /** `DELETE /messages/{id}?for=me|everyone` → 204. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(deleteMessageSchema)) query: DeleteMessageDto,
  ) {
    await this.chats.deleteMessage(id, query.for);
  }
}
