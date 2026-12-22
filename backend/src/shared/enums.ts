import { z } from 'zod';

/**
 * Domain enumerations — the single source of truth.
 *
 * Declared once, here, and consumed in three places:
 *
 *   1. the database, as `CHECK` constraints generated from these arrays
 *   2. the API, as Zod validation on request bodies
 *   3. the generated Swift and Kotlin clients, via the OpenAPI document
 *
 * A `CHECK` constraint and a TypeScript union that disagree produce the worst
 * kind of bug: the row inserts fine and then fails a `switch` that has no branch
 * for it, at runtime, on real user data. Retyping these values anywhere else is
 * how that happens, so nothing else may declare them.
 */

/**
 * What a vault is for.
 *
 * `legacy` is not a synonym for `shared`: it marks a vault built to be handed
 * over, which changes what the product is allowed to do with it — it cannot be
 * silently purged with the owner's account, and it is the only type that expects
 * to outlive the person who created it.
 */
export const VAULT_TYPE = ['personal', 'shared', 'legacy'] as const;

/** What a member may do inside a vault. Ordered least to most privileged. */
export const VAULT_ROLE = ['viewer', 'contributor', 'admin', 'owner'] as const;

/**
 * The lifecycle of a capsule.
 *
 * Note what is absent: there is no `posthumous` state. Delivery triggered by a
 * death is a product and legal question the system deliberately does not model.
 */
export const CAPSULE_STATE = [
  'draft',
  'sealed',
  'delivering',
  'delivered',
  'opened',
  'cancelled',
  'failed',
] as const;

/** What causes a capsule to open. */
export const UNLOCK_KIND = ['datetime', 'milestone', 'manual'] as const;

/**
 * How precisely a memory's date is known.
 *
 * A scanned 1974 wedding photograph has a *year*, not a timestamp. Without this
 * column an imported archive either lies about its dates or collapses them all
 * into the upload date — and that single distinction is the difference between
 * a real family archive and a broken one.
 */
export const OCCURRED_PRECISION = ['exact', 'day', 'month', 'year'] as const;

/**
 * What kind of file a media asset is.
 *
 * Three values, not four: a voice note is `audio`, and a text-only memory is
 * a memory with no media assets at all rather than one with a `text` asset.
 * The distinction matters because every value here implies a transcode
 * pipeline, a thumbnail strategy and a player — and text implies none of them.
 *
 * `document` (Backend-43): a file sent in a chat (PDF, Office, zip, a photo
 * "as file"). Chat uploads only; never transcoded, never in a memory.
 */
export const MEDIA_KIND = ['image', 'video', 'audio', 'document'] as const;

/**
 * What a media asset is FOR, which decides what it belongs to (BE-33):
 *
 *   memory  part of a memory (`memory_id`), the archive itself
 *   reply   a recipient's reply attachment (`reply_recipient_id`, BE-26)
 *   avatar  a person's photo, belonging to nothing but its uploader. Never in
 *           the timeline, search or memory counts, which all reach media
 *           through a memory.
 *   chat    a photo, video or voice note sent in a chat (`conversation_id`,
 *           Backend-38): readable by its uploader and by whoever can read a
 *           message it is attached to. Never in Media Hub, timeline or search.
 */
export const MEDIA_PURPOSE = ['memory', 'reply', 'avatar', 'chat', 'status'] as const;

/**
 * Where a media asset is in the derivative pipeline.
 *
 * `skipped` is not a failure: a 90 KB JPEG needs no transcode, and conflating
 * that with `failed` would make the retry sweep chase work that was never
 * required.
 */
export const TRANSCODE_STATUS = [
  'pending',
  'processing',
  'ready',
  'failed',
  'skipped',
] as const;

/**
 * Whether a row written offline has reached the server cleanly.
 *
 * The apps write locally first and sync afterwards, so a memory can exist on
 * a device before it exists here. `conflict` is the state that must never be
 * resolved silently — two edits to the same memory are a question for the
 * person, not for a last-write-wins rule.
 */
export const SYNC_STATE = ['synced', 'pending', 'conflict'] as const;

/** How an album came to exist. */
export const ALBUM_TYPE = ['manual', 'event', 'shared'] as const;

/**
 * The lifecycle of a resumable upload.
 *
 * `aborted` and `expired` are separate because only one of them is the
 * user’s doing, and the storage cleanup differs: an aborted multipart upload
 * is cancelled immediately, an expired one is swept.
 */
export const UPLOAD_STATUS = [
  'pending',
  'uploading',
  'completed',
  'aborted',
  'expired',
] as const;

/**
 * How a person came to be tagged in a memory.
 *
 * `auto` means a model proposed it, and such a row is a *suggestion* until
 * `confirmed_at` is set. Never collapse the two: a wrong automatic tag that
 * presents itself as fact is how a product tells somebody their late father
 * is in a photograph he is not in.
 */
export const MEMORY_MEMBER_SOURCE = ['manual', 'auto'] as const;

/** Who can see a memory. */
export const MEMORY_VISIBILITY = [
  'private',
  'vault',
  'link',
  'recipients',
] as const;

/** What kind of occasion an event marks. */
export const EVENT_TYPE = [
  'birthday',
  'anniversary',
  'festival',
  'custom',
] as const;

/**
 * How an event repeats.
 *
 * A rule, not rows. A yearly birthday does NOT materialise fifty future
 * occurrences — occurrences are computed from `event_date` plus this column, and
 * `event_reminders.last_fired_for_year` is the one small integer that
 * replaces a table of stored occurrences.
 */
export const RECURRENCE = ['none', 'yearly', 'monthly'] as const;

/**
 * Where a reminder or notification is delivered.
 *
 * `sms` is Release 2 — adding a value to a CHECK constraint is one cheap
 * migration, which is the reason these are varchar + CHECK rather than native
 * PostgreSQL enum types.
 */
export const NOTIFICATION_CHANNEL = ['push', 'email'] as const;

/**
 * How a capsule reaches somebody.
 *
 * A different vocabulary from NOTIFICATION_CHANNEL, and deliberately so. A
 * reminder is for a user who has the app; a capsule must reach a recipient who
 * may have no account, no app, and an email address that changed twice since
 * it was sealed.
 *
 * `sms` and `whatsapp` are accepted by the schema although Release 1 delivers
 * only push and email. A recipient states a preference at seal time, which may
 * be decades before delivery — recording a preference we cannot yet honour
 * costs nothing, and discarding it loses information we cannot recover later.
 */
export const DELIVERY_CHANNEL = [
  'push',
  'email',
  'sms',
  'whatsapp',
] as const;

/**
 * What happened to one delivery attempt.
 *
 * `delivered` is the provider saying it arrived. `acknowledged` is the
 * recipient proving it: they opened the link. Only the second one closes the
 * promise, which is why they cannot be the same value.
 */
export const DELIVERY_STATUS = [
  'queued',
  'sent',
  'delivered',
  'bounced',
  'failed',
  'acknowledged',
] as const;

/**
 * The lifecycle of a background job.
 *
 * `dead` is terminal and deliberately separate from `failed`: a failed job will
 * be retried, a dead one has exhausted its retries and needs a person. For a
 * capsule delivery, a job reaching `dead` is a Sev-0 page, not a log line.
 */
export const JOB_STATE = [
  'pending',
  'claimed',
  'running',
  'completed',
  'failed',
  'dead',
] as const;

/**
 * Every kind of work the system schedules.
 *
 * Constrained rather than free text, because a typo in a job kind produces a
 * row that no worker ever claims — and the one that matters here would be a
 * capsule that silently never arrives.
 */
export const JOB_KIND = [
  'capsule_delivery',
  'on_this_day',
  'recap',
  'reassurance',
  'contact_refresh',
  'retention_purge',
  'integrity_sweep',
  'export_assembly',
  'search_index',
  'chat_push',
  'chat_invite_push',
  // Backend-48: ends a call nobody answered, 45 s after it started.
  'call_timeout',
  // Backend-49: the ringing push (woken at once by NOTIFY), and "Missed call" when it ends.
  'call_ring_push',
  'call_missed_push',
] as const;

/** What kind of thing a share link points at. */
export const SHARE_RESOURCE = ['memory', 'album'] as const;

/**
 * What the holder of a share link may do.
 *
 * Ordered least to most. `contribute` lets somebody add to a shared album
 * without an account, which is how a wedding album collects photographs from
 * forty guests who will never sign up.
 */
export const SHARE_PERMISSION = ['view', 'comment', 'contribute'] as const;

/**
 * Every kind of notification the product sends.
 *
 * Split by whether a user may switch it off. That split is not a preference —
 * it is a property of the type, enforced in the schema rather than trusted to
 * the code that writes preference rows.
 */
export const NOTIFICATION_TYPE = [
  'capsule_delivered',
  'capsule_opened',
  'capsule_reply',
  'occasion_reminder',
  'on_this_day',
  'memory_added',
  'vault_invite',
  'storage_warning',

  // Non-suppressible, below.
  'capsule_failed',
  'security_alert',
  'billing',
] as const;

/**
 * The notifications a user may NOT switch off.
 *
 * A delivery FAILURE is here while a delivery confirmation is not, and that
 * asymmetry is the point: somebody whose capsule did not arrive must find out
 * while they can still do something about it.
 *
 * The UI shows these locked, with the reason — never as a toggle that appears
 * broken.
 */
export const NON_SUPPRESSIBLE_NOTIFICATIONS = [
  'capsule_failed',
  'security_alert',
  'billing',
] as const;

/**
 * Where a subscription is in its billing life.
 *
 * `past_due` and `cancelled` are both states in which the product keeps
 * every promise already sealed. Billing status gates what a user may create
 * next; it never reaches backwards into obligations they have already made to
 * other people.
 */
export const SUBSCRIPTION_STATUS = [
  'trialing',
  'active',
  'past_due',
  'cancelled',
  'expired',
] as const;

/** Which processor holds the money. */
export const PAYMENT_GATEWAY = ['stripe', 'razorpay'] as const;

/** What a payment was for. */
export const PAYMENT_SUBJECT = [
  'order',
  'subscription',
  'group_gift',
] as const;

/**
 * The life of one payment.
 *
 * `authorized` and `captured` are separate because they are separate at the
 * gateway, and collapsing them would make a hold indistinguishable from a
 * charge — which is the difference between money reserved and money taken.
 */
export const PAYMENT_STATUS = [
  'created',
  'authorized',
  'captured',
  'failed',
  'refunded',
  'disputed',
] as const;

/**
 * AI features a plan may enable. All Release 2.
 *
 * Rows rather than boolean columns, because the set changes and a join table
 * absorbs a new feature without a migration touching every subscription row.
 */
export const AI_FEATURE = [
  'semantic_search',
  'transcription',
  'auto_titles',
  'face_grouping',
] as const;

/**
 * Who performed an audited action.
 *
 * `recipient` is its own actor type because somebody opening a capsule has
 * no account — they are not a `user`, and recording them as `system` would
 * lose the only trace that a real person read it.
 */
export const AUDIT_ACTOR = [
  'user',
  'recipient',
  'system',
  'admin',
] as const;

/** The things a report or a moderation flag can be about. */
export const MODERATION_SUBJECT = [
  'memory',
  'media_asset',
  'capsule',
  'capsule_reply',
  'share',
  'user',
] as const;

/** Where a moderation flag came from. */
export const MODERATION_SOURCE = ['auto', 'report'] as const;

/** How urgent a flag is. Drives the SLA, which is a deadline not a hope. */
export const MODERATION_SEVERITY = [
  'low',
  'medium',
  'high',
  'critical',
] as const;

/** Where a report or flag is in review. */
export const REVIEW_STATE = [
  'open',
  'reviewing',
  'actioned',
  'dismissed',
] as const;

/**
 * Whether a moderation decision is being contested.
 *
 * `overturned` exists because a wrong takedown must be correctable. A
 * moderation system with no appeal state is one that treats its own mistakes
 * as final, and the material here is irreplaceable.
 */
export const APPEAL_STATE = [
  'none',
  'requested',
  'upheld',
  'overturned',
] as const;

/** The modules an admin role can be granted access to. */
export const ADMIN_MODULE = [
  'users',
  'vaults',
  'content',
  'capsules',
  'moderation',
  'billing',
  'support',
  'flags',
  'audit',
] as const;

/**
 * What an admin role may do within a module.
 *
 * `read_content` is separate from `read` on purpose: listing that a vault
 * exists and opening what is inside it are different powers, and conflating
 * them would make every support agent capable of reading family photographs.
 */
export const ADMIN_ACTION = [
  'read',
  'read_content',
  'write',
  'delete',
  'export',
] as const;

/** Subscription tiers. */
export const PLAN = ['free', 'premium', 'family'] as const;

/** Which push service holds the device token. */
export const PUSH_PROVIDER = ['apns', 'fcm'] as const;

/** Which platform a device runs. There is no `web` — see section 42. */
export const DEVICE_PLATFORM = ['ios', 'android'] as const;

/** A chat with one other person, or a named group (Backend-36). */
export const CHAT_KIND = ['direct', 'group'] as const;

/** A chat member's role: an admin may rename the group and add or remove people. */
export const CHAT_ROLE = ['admin', 'member'] as const;

/**
 * What a chat message carries (Backend-36). `system` is written by the
 * server only: "Asha created the group", "Ravi left".
 *
 * Backend-43: `document` and `audio` carry a file; `contact`, `location`
 * and `memory` carry their card in `messages.meta`.
 */
export const MESSAGE_KIND = [
  'text', 'photo', 'video', 'voice', 'system',
  'document', 'audio', 'contact', 'location', 'memory',
] as const;

/** A Status update (Backend-45): a photo, a video (at most 30 s) or text on a colour. */
export const STATUS_KIND = ['photo', 'video', 'text'] as const;

/** The 12 background colours of a text Status (Backend-45). The app maps each token to its colour. */
export const STATUS_BACKGROUND = [
  'teal', 'green', 'blue', 'navy', 'purple', 'plum',
  'pink', 'red', 'orange', 'amber', 'brown', 'charcoal',
] as const;

/** The 5 fonts of a text Status (Backend-45). The app maps each token to a typeface. */
export const STATUS_FONT = ['sans', 'serif', 'mono', 'script', 'bold'] as const;

/**
 * Who sees my Status (Backend-45, D-20): my contacts, my contacts except some,
 * or only some of them. Fixed on each update when it is posted.
 */
export const STATUS_PRIVACY_MODE = ['contacts', 'except', 'only'] as const;

/** Why a user reports another (Backend-42). */
export const REPORT_REASON = ['spam', 'harassment', 'inappropriate', 'other'] as const;

/** A report waits for a person to review it (Admin, later). */
export const REPORT_STATUS = ['open', 'reviewed'] as const;

/** A request to chat with someone (Backend-39), or an invite into a group. */
export const CHAT_REQUEST_KIND = ['direct', 'group'] as const;

/**
 * `open` until the recipient accepts or the sender cancels. A recipient who
 * deletes it only hides it (D-19): it stays open for the sender.
 */
export const CHAT_REQUEST_STATUS = ['open', 'accepted', 'cancelled'] as const;

/** A voice or video call in a chat (Backend-48, D-23). */
export const CALL_TYPE = ['voice', 'video'] as const;

/** `ringing` until someone besides the caller joins, then `ongoing`, then `ended`. */
export const CALL_STATUS = ['ringing', 'ongoing', 'ended'] as const;

/**
 * Why a call ended (Backend-48). `completed`: someone answered.
 * `cancelled`: the caller hung up before anyone did. `declined`: everyone
 * called said no. `missed`: nobody answered within 45 s. `failed`: LiveKit
 * closed the room before anyone answered (a phone died while ringing).
 */
export const CALL_END_REASON = ['completed', 'cancelled', 'declined', 'missed', 'failed'] as const;

/** One person in a call: still ringing, in it, gone, said no, or never answered. */
export const CALL_PARTICIPANT_STATE = ['ringing', 'joined', 'left', 'declined', 'missed'] as const;

// ─── Zod schemas, derived ────────────────────────────────────────────────────

export const vaultTypeSchema = z.enum(VAULT_TYPE);
export const vaultRoleSchema = z.enum(VAULT_ROLE);
export const capsuleStateSchema = z.enum(CAPSULE_STATE);
export const unlockKindSchema = z.enum(UNLOCK_KIND);
export const occurredPrecisionSchema = z.enum(OCCURRED_PRECISION);
export const mediaKindSchema = z.enum(MEDIA_KIND);
export const transcodeStatusSchema = z.enum(TRANSCODE_STATUS);
export const syncStateSchema = z.enum(SYNC_STATE);
export const albumTypeSchema = z.enum(ALBUM_TYPE);
export const uploadStatusSchema = z.enum(UPLOAD_STATUS);
export const memoryMemberSourceSchema = z.enum(MEMORY_MEMBER_SOURCE);
export const memoryVisibilitySchema = z.enum(MEMORY_VISIBILITY);
export const eventTypeSchema = z.enum(EVENT_TYPE);
export const recurrenceSchema = z.enum(RECURRENCE);
export const notificationChannelSchema = z.enum(NOTIFICATION_CHANNEL);
export const deliveryChannelSchema = z.enum(DELIVERY_CHANNEL);
export const deliveryStatusSchema = z.enum(DELIVERY_STATUS);
export const jobStateSchema = z.enum(JOB_STATE);
export const jobKindSchema = z.enum(JOB_KIND);
export const shareResourceSchema = z.enum(SHARE_RESOURCE);
export const sharePermissionSchema = z.enum(SHARE_PERMISSION);
export const notificationTypeSchema = z.enum(NOTIFICATION_TYPE);
export const subscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUS);
export const paymentGatewaySchema = z.enum(PAYMENT_GATEWAY);
export const paymentSubjectSchema = z.enum(PAYMENT_SUBJECT);
export const paymentStatusSchema = z.enum(PAYMENT_STATUS);
export const aiFeatureSchema = z.enum(AI_FEATURE);
export const auditActorSchema = z.enum(AUDIT_ACTOR);
export const moderationSubjectSchema = z.enum(MODERATION_SUBJECT);
export const moderationSourceSchema = z.enum(MODERATION_SOURCE);
export const moderationSeveritySchema = z.enum(MODERATION_SEVERITY);
export const reviewStateSchema = z.enum(REVIEW_STATE);
export const appealStateSchema = z.enum(APPEAL_STATE);
export const adminModuleSchema = z.enum(ADMIN_MODULE);
export const adminActionSchema = z.enum(ADMIN_ACTION);
export const planSchema = z.enum(PLAN);
export const pushProviderSchema = z.enum(PUSH_PROVIDER);
export const devicePlatformSchema = z.enum(DEVICE_PLATFORM);

// ─── TypeScript types, derived ───────────────────────────────────────────────

export type VaultType = (typeof VAULT_TYPE)[number];
export type VaultRole = (typeof VAULT_ROLE)[number];
export type CapsuleState = (typeof CAPSULE_STATE)[number];
export type UnlockKind = (typeof UNLOCK_KIND)[number];
export type OccurredPrecision = (typeof OCCURRED_PRECISION)[number];
export type MediaKind = (typeof MEDIA_KIND)[number];
export type TranscodeStatus = (typeof TRANSCODE_STATUS)[number];
export type SyncState = (typeof SYNC_STATE)[number];
export type AlbumType = (typeof ALBUM_TYPE)[number];
export type UploadStatus = (typeof UPLOAD_STATUS)[number];
export type MemoryMemberSource = (typeof MEMORY_MEMBER_SOURCE)[number];
export type MemoryVisibility = (typeof MEMORY_VISIBILITY)[number];
export type EventType = (typeof EVENT_TYPE)[number];
export type Recurrence = (typeof RECURRENCE)[number];
export type NotificationChannel = (typeof NOTIFICATION_CHANNEL)[number];
export type DeliveryChannel = (typeof DELIVERY_CHANNEL)[number];
export type DeliveryStatus = (typeof DELIVERY_STATUS)[number];
export type JobState = (typeof JOB_STATE)[number];
export type JobKind = (typeof JOB_KIND)[number];
export type ShareResource = (typeof SHARE_RESOURCE)[number];
export type SharePermission = (typeof SHARE_PERMISSION)[number];
export type NotificationType = (typeof NOTIFICATION_TYPE)[number];
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUS)[number];
export type PaymentGateway = (typeof PAYMENT_GATEWAY)[number];
export type PaymentSubject = (typeof PAYMENT_SUBJECT)[number];
export type PaymentStatus = (typeof PAYMENT_STATUS)[number];
export type AiFeature = (typeof AI_FEATURE)[number];
export type AuditActor = (typeof AUDIT_ACTOR)[number];
export type ModerationSubject = (typeof MODERATION_SUBJECT)[number];
export type ModerationSource = (typeof MODERATION_SOURCE)[number];
export type ModerationSeverity = (typeof MODERATION_SEVERITY)[number];
export type ReviewState = (typeof REVIEW_STATE)[number];
export type AppealState = (typeof APPEAL_STATE)[number];
export type AdminModule = (typeof ADMIN_MODULE)[number];
export type AdminAction = (typeof ADMIN_ACTION)[number];
export type Plan = (typeof PLAN)[number];
export type PushProvider = (typeof PUSH_PROVIDER)[number];
export type DevicePlatform = (typeof DEVICE_PLATFORM)[number];

/**
 * Every enum, by the column that holds it.
 *
 * The migration generator emits a `CHECK` from each entry, and a parity test
 * reads the constraints back out of `information_schema` and compares them to
 * these arrays — so drift fails CI rather than reaching a user.
 */
export const ENUMS = Object.freeze({
  vault_type: VAULT_TYPE,
  vault_role: VAULT_ROLE,
  capsule_state: CAPSULE_STATE,
  unlock_kind: UNLOCK_KIND,
  occurred_precision: OCCURRED_PRECISION,
  media_kind: MEDIA_KIND,
  transcode_status: TRANSCODE_STATUS,
  sync_state: SYNC_STATE,
  album_type: ALBUM_TYPE,
  upload_status: UPLOAD_STATUS,
  memory_member_source: MEMORY_MEMBER_SOURCE,
  memory_visibility: MEMORY_VISIBILITY,
  event_type: EVENT_TYPE,
  recurrence: RECURRENCE,
  notification_channel: NOTIFICATION_CHANNEL,
  delivery_channel: DELIVERY_CHANNEL,
  delivery_status: DELIVERY_STATUS,
  job_state: JOB_STATE,
  job_kind: JOB_KIND,
  share_resource: SHARE_RESOURCE,
  share_permission: SHARE_PERMISSION,
  notification_type: NOTIFICATION_TYPE,
  subscription_status: SUBSCRIPTION_STATUS,
  payment_gateway: PAYMENT_GATEWAY,
  payment_subject: PAYMENT_SUBJECT,
  payment_status: PAYMENT_STATUS,
  ai_feature: AI_FEATURE,
  audit_actor: AUDIT_ACTOR,
  moderation_subject: MODERATION_SUBJECT,
  moderation_source: MODERATION_SOURCE,
  moderation_severity: MODERATION_SEVERITY,
  review_state: REVIEW_STATE,
  appeal_state: APPEAL_STATE,
  admin_module: ADMIN_MODULE,
  admin_action: ADMIN_ACTION,
  plan: PLAN,
  push_provider: PUSH_PROVIDER,
  device_platform: DEVICE_PLATFORM,
  chat_kind: CHAT_KIND,
  chat_role: CHAT_ROLE,
  message_kind: MESSAGE_KIND,
  chat_request_kind: CHAT_REQUEST_KIND,
  chat_request_status: CHAT_REQUEST_STATUS,
  report_reason: REPORT_REASON,
  report_status: REPORT_STATUS,
});
