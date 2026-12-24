# Team Tasks — Moments & Memories

> **Task ID names:** BE-xx = Backend-xx, MOB-xx = Mobile-xx, ADM-xx = Admin-xx; older code, commits and portal tickets use the short form.

> **Living document.** Each new screenshot, requirement or decision updates this file, and gets a line in the [Changelog](#9-changelog) at the bottom.
> If a task here disagrees with older planning docs (`phase-*/`, `00_PROJECT_PLAN.md`), this file wins for the work listed in it.

|                        |                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Milestone**          | **#2611.02**                                                                                                                                                                                                            |
| **Current feature**    | People (members): required by milestone capsules                                                                                                                                                                        |
| **Also in this round** | App version API · sessions (access/refresh/idle) · OTP over email or phone · usernames · search · upcoming moments · **calendar · notifications** (designs of 2026-11-17, see SCREEN_API_MAP.md)                        |
| **Next milestone**     | **MandM-Release-2 (#2612.01)**: capsule delivery to the recipient and all other open backend work, as user stories with backend and mobile tasks. See [§5b](#5b-mandm-release-2-user-stories-backend-and-mobile-tasks). |
| **Last updated**       | 2026-12-16                                                                                                                                                                                                              |

**Team**

| Person                       | Role      | Owns in this round                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Akshara** (Akshara Peraka) | Backend   | Sign-in and sessions: tokens, idle logout, OTP channels, SMS, usernames, admin users API. Also built People, Events, app version and upcoming moments (moved from Omsai). **Now also:** capsule delivery to the recipient (Backend-22 media in open link, Backend-23 delivery email, Backend-24 public open page). |
| **Omsai**                    | Backend   | Notification producers (BE-15), search speed (BE-17), occasion preparation (BE-14), holidays (BE-16). Search itself is done.                                                                                                                                                                                       |
| **saig**                     | Mobile    | App-version gate, sign-in screens, token handling, profile/username, Calendar month and Jump to, Notifications                                                                                                                                                                                                     |
| **saib**                     | Mobile    | People screens, capsule person picker, Home "upcoming moments", Search screen, Calendar list                                                                                                                                                                                                                       |
| **Naveen**                   | Admin web | App-version management, users and sessions pages, sign-in settings                                                                                                                                                                                                                                                 |

---

## 1. How to use this document

### Every task is written as a ticket

Each task in [§5](#5-tickets) follows the field order of the ticket form, so it can be copied in field by field:

| Ticket field               | What goes in it                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Summary**                | `[ID] title`, for example `[BE-01] Access token (1 day) + refresh token (30 days) + 7-day idle logout`. Keeping the ID in the summary links the ticket back to this doc. |
| **Description**            | The copy block under **Description**. It is plain text, written to read correctly in a plain text box.                                                                   |
| **Assign To**              | The owner named in the ticket card                                                                                                                                       |
| **Reproducibility**        | Leave at **Have not tried** (or N/A if the list has it). These are build tasks, not bugs.                                                                                |
| **Severity**               | **Low** for build tasks. Severity is for bugs.                                                                                                                           |
| **Priority**               | From the card: **High** = Wave 1 and other tasks depend on it, **Normal** = Wave 2, **Low** = nice to have                                                               |
| **Steps To Reproduce**     | Used as **How to test**: the steps a reviewer follows to check the work is done                                                                                          |
| **Additional Information** | Dependencies, open decisions, the migration slot and files to read                                                                                                       |
| **Attach Tags**            | From the card, comma-separated                                                                                                                                           |
| **Estimate**               | From the card, in `hh:mm` using 15-minute steps. The form allows **23:45 at most**, so any task bigger than that is split into separate tickets.                         |
| **Task Type**              | **Task**                                                                                                                                                                 |
| **Worked Hours**           | 0 at creation. The developer updates it.                                                                                                                                 |
| **Upload Files**           | Any screenshot the task was based on (see §8)                                                                                                                            |

### Other rules

- **Task IDs** are permanent. **New tasks use the full names:** `Backend-` = backend, `Mobile-` = mobile, `Admin-` = admin web, `UserStory-` = user story (from MandM-Release-2 on). Tasks created before that keep their short IDs (`BE-`, `MOB-`, `ADM-`); the line at the top of this file maps one to the other. Numbers continue across both forms (`BE-21` is followed by `Backend-22`). Never reuse a number. If a task is dropped, mark it `dropped` and leave it in the file.
- **Status values:** `todo` · `in progress` · `in review` · `done` · `blocked` · `dropped`. The ticket tool is the live status. [§7](#7-status-board) mirrors it for anyone reading this doc.
- **Contract first.** Every backend ticket starts by adding its requests and example responses to the Postman collection in `Docs/development/Moments & Memories/` (one YAML file per request and example; environments are `Docs/development/M&M — local.environment.yaml` and `… — production.environment.yaml`), before any code is written. Mobile and admin build against those examples from day 1, so they are not waiting on the backend.
- **Done means:** code merged, tests passing in CI, the Postman examples match the real responses, and the "How to test" steps have been run by someone other than the author.
- **New requirement or screenshot?** Send it to the lead. Every ticket it affects gets edited here (and in the tool), and the change is logged in §9.

---

## 2. What exists today (checked against the code on 2026-11-13)

> This table records the starting point on 2026-11-13. For what has been built since, see [§7 Status board](#7-status-board). As of 2026-11-17, items 1, 2, 3, 5 and 7 and the People API are built.

| #   | Requirement                                   | Status           | What is there now                                                                                                                                                                                                                                      |
| --- | --------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | App-version API, separate for iOS and Android | ❌ Not built     | `devices.app_version` stores each device's version. There is no table of latest or minimum versions and no endpoint.                                                                                                                                   |
| 2   | Log out after 7 days of inactivity            | ❌ Not built     | A session lasts 30 days and every request extends it (`app_touch_session`). An idle user stays signed in for up to 30 days.                                                                                                                            |
| 3   | Access token 1 day, refresh token 30 days     | ⚠️ Partly built  | There is one opaque session token with a 30-day rolling lifetime (`sessions` table, `POST /auth/verify`). There is no refresh token and no 1-day access token.                                                                                         |
| 4   | OTP by email or phone, chosen in `.env`       | ⚠️ Email only    | Email OTP works: 6 digits, 10-minute expiry, 5 attempts, 5 codes per hour. `users.phone` exists as a column, but there is no SMS sending, no phone OTP and no `.env` switch. `users.email` is NOT NULL, so a phone-only account cannot be created yet. |
| 5   | Unique auto-generated username                | ❌ Not built     | `users` has no username column.                                                                                                                                                                                                                        |
| 6   | Search: people, chats, moments                | ❌ Not built     | Groundwork exists: `memories.search_text` with full-text and trigram indexes (migration 0004). **There is no chat feature anywhere in the backend.**                                                                                                   |
| 7   | Upcoming moments (5 items)                    | ❌ Not built     | The data to build it from exists: `capsules.unlock_at` and member/event birthdays and anniversaries.                                                                                                                                                   |
| —   | **People (members)**                          | ⚠️ Database only | The `members` table, its row-level security and `test/people.e2e-spec.ts` exist. There is **no API**. `capsules.milestone_member_id` and `capsule_recipients.member_id` already point at `members`.                                                    |

---

## 3. Decisions needed before these tasks start

Tickets marked **⛔ blocked** in §7 are waiting on these. Each one has a recommended default. If nobody objects, the default stands.

| ID       | Question                                                                                                                                                                                            | Recommended default                                                                                                                                                                                                                                                                                       | Blocks                 |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| **D-1**  | Is the 30-day refresh lifetime **rolling** (each refresh issues a new 30-day token, so an active user is never logged out) or **absolute** (everyone signs in again every 30 days, however active)? | ✅ **Decided: rolling** (built in BE-01, migration 0019). A 7-day idle limit already logs out inactive users.                                                                                                                                                                                             | BE-01                  |
| **D-2**  | Keep **opaque tokens** (a database row, revocable instantly) or switch access tokens to **JWT**?                                                                                                    | ✅ **Decided: opaque, for both tokens** (built in BE-01). The API already checks the session on every request for row-level security, so a JWT saves nothing and loses instant "sign out that device".                                                                                                    | BE-01                  |
| **D-3**  | When **both** email and phone OTP are enabled, does the user **pick one**, or must they **verify both** at sign-up?                                                                                 | **Pick one.** The other can be added and verified later from Profile.                                                                                                                                                                                                                                     | BE-02, MOB-02          |
| **D-4**  | Which **SMS provider** sends phone OTPs?                                                                                                                                                            | **MSG91** for India (DLT-registered template), with Twilio as an option for other countries. Needs a company account and a registered sender ID before go-live.                                                                                                                                           | BE-09                  |
| **D-5**  | Can a user **change** their auto-generated username?                                                                                                                                                | ✅ **Decided: yes**, at most once every 14 days (`USERNAME_CHANGE_DAYS`), with an availability check. Built in BE-03.                                                                                                                                                                                     | BE-03, MOB-03          |
| **D-6**  | In search, does **"people"** mean only **my saved members**, or also **other app users found by username** (like Instagram)?                                                                        | ✅ **Decided by the Search design (2026-11-17): my members only.** The People row shows a saved person ("Dad · Mike Carter · Austin, TX · 18 memories"), not an app user. Built in BE-07.                                                                                                                 | BE-07, MOB-06          |
| **D-7**  | **"Chats"** does not exist in the product yet. What is a chat?                                                                                                                                      | ✅ **Search part decided by the design:** its chips are All · People · Memories · **Dates**, with no Chats, so search has no chats section. ❓ **Still open:** the bottom nav has a **Chats** tab, and no chat feature is specified.                                                                      | BE-07, MOB-06          |
| **D-8**  | What counts as an **upcoming moment**?                                                                                                                                                              | Sealed capsules I sent that have not opened yet, plus upcoming birthdays and anniversaries of my people and my own events. Soonest first, 5 items. ✅ **Built with this default** in BE-06 (types: capsule, birthday, anniversary, event). Revisit only if the Home screenshot shows something different. | BE-06, MOB-05          |
| **D-9**  | Mobile split: are iOS (Swift) and Android (Kotlin) **separate codebases**?                                                                                                                          | If separate: **saig = iOS, saib = Android**, and each MOB ticket is created **twice**, once per platform, with the summary suffixed `(iOS)` / `(Android)`. If shared: one ticket each, split by feature as in §5.                                                                                         | all MOB                |
| **D-10** | What is an occasion's **preparation**? Home and Calendar show chips "✓ Voice note", "Card — not yet", "✓ Video", "Family video 4/7", "No gift" and buttons "Record voice", "Her wishlist".          | No default: this is a new model. Which items exist, whether they belong to the occasion or the person, and what "done" means all need a product answer. Nothing is built.                                                                                                                                 | BE-14, BE-19, BE-20    |
| **D-11** | **Built-in public holidays** ("St. Patrick's Day"): which countries, which data source, can a user hide them?                                                                                       | Until decided, only holidays the user adds (events of type `festival`) appear as `holiday`.                                                                                                                                                                                                               | BE-16                  |
| **D-12** | Calendar "Jump to": does **"5 dates"** count every date, or every day that has one?                                                                                                                 | Both are returned (`count`, `days`); the app shows whichever design picks.                                                                                                                                                                                                                                | MOB-09                 |
| **D-13** | "**3 moments coming up this week**": the next 7 days, or the calendar week (Sun–Sat)?                                                                                                               | ✅ **Built as the next 7 days** (`counts.next7Days`, named for what it is). Changing it is a new field, not a change.                                                                                                                                                                                     | BE-13, MOB-05          |
| **D-14** | Do **quiet hours** silence everything?                                                                                                                                                              | ✅ **Built:** they apply to every type a user may switch off. Failed deliveries, security and billing still come through.                                                                                                                                                                                 | BE-12                  |
| **D-15** | Where is the recipient's **"open capsule" page** hosted, and on which public domain (this becomes `OPEN_LINK_BASE_URL`)?                                                                            | A public route in the existing Next.js app (`admin/`) that needs no sign-in, on its own public domain (not the admin domain), e.g. `https://<domain>/open/{token}`.                                                                                                                                       | Backend-23, Backend-24 |
| **D-16** | How is a capsule **recipient matched to a user account**, so it appears in their app?                                                                                                               | A verified email or phone that equals the recipient's, or the user opens the link while signed in and confirms "save to my account". Never before delivery.                                                                                                                                               | Backend-30, Backend-31 |
| **D-17** | **Media Hub**: does it show only the photos and videos **I uploaded**, or everything in memories **I can see** (including shared family vaults)? Can a user download or delete from Media Hub?      | Everything in memories I can see (row-level security decides). View only in this release; delete stays on the memory.                                                                                                                                                                                     | Backend-34, Mobile-19  |
| **D-18** | **Chats** (closes the open half of D-7): who can I chat with: only people in my family vaults, or any MandM user whose phone/email I have? 1-to-1 only, or groups too? End-to-end encrypted (like WhatsApp, server cannot read messages) or encrypted in transit and at rest only? Can a message be deleted for everyone, and for how long? | Family members who share a vault with me, plus any MandM user I invite by verified email/phone. 1-to-1 and groups (up to 50). Encrypted in transit and at rest, not end-to-end (E2E would rule out search, backup restore and moderation, and adds ~3 weeks). **Encryption part replaced by D-24 (2026-12-22):** end-to-end before public launch. Delete for everyone within 1 hour. | Backend-36…38, Mobile-21…23 |
| **D-19** | **Find people and chat requests** (extends D-18): can anyone find me? Can a request carry a message? Who can be added to a group? What does a sender see if I don't accept? Is there a limit on requests? | **Decided by the lead 2026-12-15, "like Instagram":** anyone in the app can find anyone by **username**. Someone outside my shared vaults can only send a **chat request**, with no message; once I accept, both of us can message. Family who share a vault (and verified email/phone invites, D-18) still chat directly with no request. Groups work like Instagram. A request I don't accept **stays open**: the sender keeps seeing "Requested", is never told it was ignored or deleted, and cannot send a second one. One open request per pair, until it is accepted. **Confirmed 2026-12-22:** a phone number or email is never shown anywhere in the app; people are known only by name and @username, as on Instagram. | Backend-39, Mobile-24 |
| **D-20** | **Status** (24-hour updates, like WhatsApp): where does it live in the app? Who sees my Status by default? Can someone turn off "seen by" (view receipts)? How long are Status files kept after the 24 hours? | A row of Status rings at the **top of the Chats tab** (the bottom bar is full). Default audience **My contacts** = family who share a vault + people I am connected with (D-18/D-19), with "except…" and "only share with…". Views always recorded and shown to the author (no opt-out in this release). Files deleted **at expiry**; nothing kept. | Backend-45, Backend-46, Mobile-31, Mobile-32 |
| **D-21** | **Chat attachments**: which document types and sizes? When I share a **memory** in a chat, what can the other members see? | Documents and audio up to **100 MB**; office files, PDF, text, CSV, ZIP allowed; executables (apk, exe, …) refused. A shared memory is viewable **read-only, through that message only**, by members of the chat (they get no access to the vault); if the memory is deleted the card shows "no longer available". | Backend-43, Mobile-28, Mobile-29 |
| **D-22** | **Block and report** (raised in Backend-39 as recommended, not decided): build it in this release? What does a blocked person see when they message me? | **Yes**, because anyone can find anyone by username (D-19). Blocked person gets a plain "can't send" error; loses my photo, About, last seen and Status; cannot request me or add me to groups. Reports go to an admin list (admin page later). | Backend-42, Mobile-26 |
| **D-23** | **Voice and video calls** (like Instagram): 1-to-1 and groups? How many on a group video call? Who can call me? Which service? Recording? | **Decided by the lead 2026-12-22:** voice and video, 1-to-1 and groups, up to **8** on video. Only people I may message (D-19) and have not blocked (D-22). Built on **LiveKit** (WebRTC): develop and test on the **free LiveKit Cloud plan**, move to **our own LiveKit server before public launch** (Backend-50). No recording. Phone numbers never shown. | Backend-48…50, Mobile-35…37 |
| **D-24** | **End-to-end encryption** (replaces the encryption answer of D-18): when, and with which library? | **Decided by the lead 2026-12-22:** chats and calls become end-to-end encrypted **before public launch, right after calls**. Library **vodozemac** (Olm for 1-to-1, Megolm for groups; Apache-2.0, audited, used in production by Matrix apps) rather than OpenMLS (built for very large groups, needs ordered group commits) or libsignal (AGPL). One phone per account; older messages stay as they are; Status stays not end-to-end. From now on no new feature may read message text on the server. | Backend-51…53, Mobile-38…43 |

---

## 4. Order of work

```text
Wave 0 (days 1–2)   Decisions D-1…D-9 · Postman contracts for every BE ticket
                    · mobile and admin start against the Postman examples

Wave 1  ✅ done      BE-04 People API            BE-01 Sessions
                    BE-05 App version           BE-03 Usernames
                    BE-10 Events API            (all built by Akshara)

Wave 2              BE-06 Upcoming ✅ (Akshara)  BE-02 OTP channels (Akshara)
                    BE-07 Search (Omsai)        BE-09 SMS provider (Akshara)
                                                BE-08 Admin users & sessions API (Akshara)

Mobile and admin run alongside: each switches from Postman examples
to the real API as soon as its backend ticket is "done".
```

### Migration rule (important)

Everyone commits to `main`, and every green push to `main` deploys and migrates `mm_prod`. **Only one migration may be in flight at a time**, in this order:

| Slot | Migration                                                                                                                | Owner           | Ticket        | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | --------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | `app_versions` table                                                                                                     | Akshara         | BE-05         | ✅ merged as `0020_app_versions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2    | Sessions: refresh token, access expiry, `last_active_at`                                                                 | Akshara         | BE-01         | ✅ merged as `0019_access_and_refresh_tokens`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3    | `users.username` plus a backfill for existing users                                                                      | Akshara         | BE-03         | ✅ merged as `0018_usernames` + `0021_username_rules`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4    | OTP channel and phone: generalise `email_otps`, make `users.email` nullable, unique phone                                | Akshara         | BE-02         | next free number (after 0022)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5    | Indexes for upcoming moments and search, if `EXPLAIN` shows they are needed                                              | Akshara / Omsai | BE-06 / BE-07 | ✅ upcoming merged as `0022_upcoming_moments`; search still open                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6    | `app_open_capsule` returns media (function replacement, no table change)                                                 | Akshara         | Backend-22    | ✅ merged as `0027_open_capsule_media`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 6a   | `capsule_replies` read policy narrowed to the capsule owner (policy only, no table change)                               | Akshara         | Backend-25    | `0028_replies_owner_only`, not yet merged; slots 7–10 take the numbers after it                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 7    | `capsules.cover_media_id`, excluded from `capsule_freeze()`                                                              | Akshara         | Backend-32    | `0033_capsule_cover`, not yet merged (after 0032). `capsule_freeze()` is unchanged: it lists the columns it guards, so the new column is already outside it. Adds `app_capsule_cover()` (SECURITY INVOKER, so RLS applies) and re-creates `app_received_capsules()` with cover columns (DROP + CREATE because the return type changes; grant restated). Needs the database reviewer                                                                                                                                            |
| 8    | Avatar uploads: `media_assets` without a memory (or a separate avatar table)                                             | Akshara         | Backend-33    | `0034_avatar_uploads`, not yet merged (after 0033). Chose a column, not a table: `media_assets.purpose` (`memory` / `reply` / `avatar`) with `ck_media_owner_by_purpose` replacing `ck_media_one_owner`; existing reply rows backfilled to `reply` before the CHECK. `upload_sessions.intended_avatar_vault_id`. `app_open_upload_complete()` re-created to insert `purpose = 'reply'`. `media_read` narrowed: an avatar is readable by its uploader only. Needs the database reviewer                                         |
| 9    | Reply media uploaded by token                                                                                            | Akshara         | Backend-26    | `0029_reply_media`, not yet merged (after 0028). `media_assets.memory_id` nullable + `reply_recipient_id`, CHECK exactly one; token upload functions; `app_post_reply` checks the mediaId; `media_read` hides reply media from non-senders. Needs the database reviewer                                                                                                                                                                                                                                                        |
| 9a   | `app_reschedule_capsule_delivery()` moves a sealed capsule's job to its new `unlock_at` (function only, no table change) | Akshara         | Backend-27    | `0030_reschedule_delivery`, not yet merged (after 0029). The ticket said "no migration", but `mm_app` may only INSERT into `scheduled_jobs` (0005), so the move needs a SECURITY DEFINER function. It takes only the capsule id, sets `run_at` to the capsule's own date, and only the owner can call it. Needs the database reviewer                                                                                                                                                                                          |
| 10   | `capsule_recipients.user_id` + recipient read functions                                                                  | Akshara         | Backend-30    | `0031_received_capsules`, not yet merged (after 0030). Built on the D-16 proposal (verified email/phone after delivery, or "save to my account" with the link); confirm D-16 before merging. No new policy: SECURITY DEFINER functions keyed on the session user, delivered/opened only. Needs the database reviewer                                                                                                                                                                                                           |
| 10a  | `app_register_device()` (token moves to the signed-in user) + `app_forget_device()` for the worker                       | Akshara         | Backend-31    | `0032_register_device`, not yet merged (after 0031). Functions only. Needs the database reviewer                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 11   | Media Hub index on `media_assets`, only if `EXPLAIN` shows one is needed                                                 | Akshara         | Backend-34    | `0039_media_hub_speed`, not yet merged (after 0038). The 10,000-asset e2e measured ~400 ms on the first real run: every file of the vault went through the row policies before the top 61 were kept. Now `ix_media_hub (vault_id, COALESCE(captured_at, created_at) DESC, id DESC) WHERE purpose = 'memory' AND deleted_at IS NULL`, the page reads each vault newest-first and stops after one page (36 ms, plan 9.7 ms), and the summary counts through `app_media_hub_count()`, which checks the caller's vaults once instead of per row. Needs the database reviewer |
| 12   | `app_received_media()`: photos and videos in capsules delivered to the caller                                            | Akshara         | Backend-35    | `0035_media_hub_capsules`, not yet merged (after 0034). Function only (SECURITY DEFINER keyed on the session user, like 0031/0033): linked recipient, delivered/opened capsules, memory media not deleted, one row per file. No table, column or policy change. Needs the database reviewer |
| 13   | Chats: `conversations`, `conversation_members`, `messages`, `message_hidden` with RLS by membership window; `media_assets.purpose` gains `chat` | Akshara         | Backend-36, 37, 38 | `0036_chats` (tables, policies, `app_chat_*` functions; receipts are per-member read/delivered pointers, not a receipts table) and `0037_chat_media` (`media_assets.conversation_id`, `purpose = chat`, `media_read` for chat files, `chat_push` jobs, worker read policies, `app_chat_touch_seen()`), not yet merged (after 0035). Needs the database reviewer (new tables and policies) |
| 14   | Chat requests: `chat_requests`, `chat_connections` (no API read access: functions only), `app_chat_request*`, `app_user_search()` with a byte-wise username index; groups invite people who are not allowed; `app_chat_can_reach` follows D-19 | Akshara         | Backend-39    | `0038_chat_requests`, not yet merged (after 0037). New tables and functions; drops and re-creates `app_chat_create_group` / `app_chat_add_members` with new return types. Needs the database reviewer |
| 15   | Contact info: `users.about`, `users.about_updated_at`, `messages.links` (+ backfill), trigram index on `messages.body` | Akshara         | Backend-41    | `0040_chat_info`, built. Needs the database reviewer (backfill and index build time) |
| 15a  | Block and report: `user_blocks`, `user_reports`; `app_chat_can_reach()` and `app_user_search()` honour blocks | Akshara         | Backend-42    | `0041_user_blocks`, built on the D-22 defaults. Needs the database reviewer |
| 16   | Chat message kinds `document`, `audio`, `contact`, `location`, `memory`: `messages.meta`, `media_assets.file_name`, `app_chat_shared_memory()` | Akshara         | Backend-43    | `0042_chat_kinds`, built, not yet merged (after 0041). Also `app_chat_memory_cards()`, `app_chat_contact_cards()`; `app_chat_delete_for_everyone()` (copied from 0037) now clears `meta` too. Needs the database reviewer |
| 16a  | Clear / delete chat for me and reply snapshots: `conversation_members.cleared_at`, `hidden_at`, `messages.reply_snapshot`; bulk `app_chat_delete_for_everyone()` | Akshara         | Backend-44    | `0043_chat_clear_reply`, built, not yet merged (after 0042). `app_chat_window()` starts at `cleared_at`; `app_chat_list()` (copied from 0036) uses it and leaves out deleted chats; new `app_chat_clear()`, `app_chat_reply_quotes()`; `app_chat_can_reach()` now granted to the API. New SQLSTATE MML09 → 409 `must_leave_first`. Needs the database reviewer |
| 17   | Status: `statuses`, `status_audience`, `status_privacy`, `status_privacy_list`, `status_mutes`, `status_views`, `messages.status_snapshot`, `media_assets.purpose = status` | Akshara         | Backend-45, 46 | Backend-45 part: `0044_statuses`, built on the D-20 defaults, not yet merged (after 0043). Tables `statuses`, `status_audience`, `status_privacy`, `status_privacy_list`, `status_mutes`; `media_assets.purpose = status`, `upload_sessions.intended_status_vault_id`; `media_read` gains a Status branch; functions `app_status_contacts()`, `app_status_set_audience()`, `app_status_delete()`, `app_status_cleanup()` (worker). `status_views` and `messages.status_snapshot` follow with Backend-46. Needs the database reviewer |
| 18   | Group admin roles and member profiles (functions only, no table change): `app_chat_set_role()`, `app_chat_member_relations()`, `app_user_profile()` | Akshara         | Backend-47    | `0045_chat_member_role`, built, not yet merged (after 0044). `app_chat_set_role()` locks the conversation row, checks the caller is a group admin (MM403), refuses the last admin (MM409), writes `made_admin` / `dismissed_admin`. The two read functions return relation, direct chat and About per member, and the profile of a co-member; a block either way hides photo, About and groups. Needs the database reviewer |
| 19   | Calls: `calls`, `call_participants` with RLS by chat membership | Akshara         | Backend-48    | `0046_calls`, built, not yet merged (after 0045). Tables `calls`, `call_participants` (read-only to the API; policies through `app_call_visible()`: current chat members and anyone the call rang); `scheduled_jobs.kind` gains `call_timeout`. Every write through SECURITY DEFINER functions: `app_call_start()` (D-19/D-22 checks, busy with advisory locks, join a group call in progress), `app_call_accept()`, `app_call_decline()`, `app_call_end()`, `app_call_timeout()` (worker), `app_call_webhook()` (no-user only, after the signature check); `app_call_finish()` writes the one call line. New SQLSTATEs MMC09 / MMF09 / MME09 → 409 busy / call_full / call_ended. Needs the database reviewer |
| 19a  | Calls ring at once: `scheduled_jobs.kind` gains `call_ring_push`, `call_missed_push` (functions otherwise) | Akshara         | Backend-49    | `0047_call_push`, built, not yet merged (after 0046). Redefines `app_call_start()` (a group call no longer rings anyone with a block either way with the caller; queues `call_ring_push` and `NOTIFY mm_jobs`), `app_call_finish()` / `app_call_timeout()` (queue `call_missed_push` with exactly the people who missed it; timeout now also returns them), `app_call_webhook()` (returns chat, change and who to tell). New `app_call_queue_job()` (no grant), worker-only reads `app_call_ring_targets()`, `app_call_missed_targets()` (block either way, mute), `app_call_audience()`. Needs the database reviewer |
| 20   | E2EE: `e2ee_devices`, `e2ee_one_time_keys`, `e2ee_to_device`; `conversations.e2ee_since`; `messages.ciphertext`, `algorithm`, `sender_device`, `session_id` | Akshara         | Backend-51, Backend-52 | Keys part: `0048_e2ee_keys`, built, not yet merged (after 0047). Tables `e2ee_devices` (one row per account: device, identity and signing key, device signature, fallback key, `keys_changed_at`) and `e2ee_one_time_keys`, RLS on and no table privileges for `mm_app` / `mm_worker` / `mm_admin`: everything through SECURITY DEFINER functions `app_e2ee_put_keys()` (a new device or new keys deletes the old one-time keys and moves `keys_changed_at`), `app_e2ee_add_one_time_keys()` (at most 500 stored), `app_e2ee_one_time_key_count()`, `app_e2ee_claim()` (D-19 or a shared chat, no block either way; deletes one key with `FOR UPDATE SKIP LOCKED`, else the fallback key), `app_e2ee_keys()`, `app_e2ee_key_audience()`, `app_e2ee_my_device()`; `app_e2ee_may_use()` has no grant. New SQLSTATEs MMD09 / MMK09 → 409 device_mismatch / key_id_taken. Messages part (`e2ee_to_device`, `conversations.e2ee_since`, `messages.*`) follows with Backend-52. Needs the database reviewer |
| 20a  | E2EE media: `media_assets.encrypted`, `upload_sessions.encrypted` | Akshara         | Backend-53    | `0049_e2ee_media`, built, not yet merged (after 0048). Two boolean columns (default false) and two checks: `ck_media_encrypted` (an encrypted file is `purpose = 'chat'`, `mime` application/octet-stream, `transcode_status` skipped, no `file_name`, and never a thumb, preview, poster or blurhash) and `ck_upload_encrypted` (only for chat uploads). No policy or function change: an encrypted file is a chat file, so `media_read`, expiry and clear chat apply unchanged. Needs the database reviewer |
| 21   | Reactions and stars: `message_reactions`, `message_stars`; `app_chat_edit_message()` | Akshara         | Backend-54    | `0050_message_reactions_stars`, built, not yet merged (after 0049). Tables `message_reactions` (PK message, user; read through the messages policy, written only by `app_chat_react()`) and `message_stars` (own rows only, and only on a message I can read). `app_chat_edit_message()` (mine, text or photo/video caption, live member, no block, within the window; the links trigger re-reads URLs) and `app_chat_react()`. Trigger `trg_messages_drop_extras` drops reactions and stars when a message is deleted for everyone, whichever function does it. New SQLSTATEs MMN03 / MMR03 → 403 not_mine / read_only, MMW09 / MMX09 → 409 edit_window_passed / message_deleted. Needs the database reviewer |

Before merging a migration: pull `main`, regenerate if another migration landed, run it on **local Docker** (never on `mm_prod` by hand), and have the database reviewer (or the database agent, §6) check its row-level security, grants and backfill.

---

## 5. Tickets

> Backend-22 to Backend-24 and all new backend tasks for the next release are in [§5b](#5b-mandm-release-2-user-stories-backend-and-mobile-tasks).

All tickets: **Milestone #2611.02 · Task Type: Task · Reproducibility: Have not tried · Severity: Low · Worked Hours: 0.** Only the fields that differ are listed in each card.

### Backend — Akshara

---

#### BE-01 · Access token (1 day) + refresh token (30 days) + 7-day idle logout

> **Status: ✅ done 2026-11-13** by Akshara, commit `5b465bd`. Migration `0019_access_and_refresh_tokens`. Decisions D-1 (rolling) and D-2 (opaque) applied. Tests in `backend/test/auth.e2e-spec.ts`, Postman folder `1 · Mobile API — sign in`.

| Summary                                                                      | Assign To      | Priority | Estimate | Tags                              |
| ---------------------------------------------------------------------------- | -------------- | -------- | -------- | --------------------------------- |
| `[BE-01] Access token (1 day) + refresh token (30 days) + 7-day idle logout` | Akshara Peraka | High     | 16:00    | `backend,auth,sessions,migration` |

**Description**

```text
Goal
Replace the single 30-day session token with two tokens: an access token that lasts 1 day and a refresh token that lasts 30 days. A session with no activity for 7 days is ended.

Background
Today POST /auth/verify returns one opaque token. It is valid for 30 days, and every request extends it (app_touch_session), so an idle user stays signed in for up to 30 days. Tokens stay opaque (database rows, revocable instantly), not JWT. See decision D-2.

Changes
1. Migration (slot 2): add these columns to sessions: access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at, last_active_at, rotated_at.
2. app_resolve_session accepts the ACCESS token only, and only while:
   - access_expires_at > now()
   - last_active_at > now() - 7 days
3. Update last_active_at at most once per hour per session, so there is no write on every request. Retire the 30-day extension in app_touch_session.
4. New endpoint POST /api/v1/auth/refresh (public). Each call returns a NEW access token and a NEW refresh token, and the old refresh token stops working.
   If an already-rotated refresh token is used again, treat it as stolen and revoke the whole session.
5. Add to config/env.schema.ts: ACCESS_TOKEN_HOURS (default 24), REFRESH_TOKEN_DAYS (default 30), SESSION_IDLE_DAYS (default 7). No other code reads them from process.env.

API
POST /api/v1/auth/verify   (existing; the response changes, a breaking change)
-> 200 {
     "accessToken": "...",  "accessExpiresAt": "2026-11-14T10:00:00Z",
     "refreshToken": "...", "refreshExpiresAt": "2026-12-13T10:00:00Z",
     "isNewAccount": true,
     "user": { "id": "...", "username": "aarav.k", "name": "..." }
   }

POST /api/v1/auth/refresh  { "refreshToken": "..." }
-> 200 same shape as /verify, without isNewAccount
-> 401 refresh token expired, idle over 7 days, revoked or reused. The client must log out.

Every authenticated endpoint keeps returning a plain 401 for every failure.
Client rule: on a 401, call /auth/refresh once and retry. If the refresh also returns 401, log out.

Acceptance criteria
- An access token is rejected 24 h after issue, and a refresh then works.
- A session with no request and no refresh for 7 days is rejected for both access and refresh.
- A refresh token used twice: the second use returns 401 AND the session is revoked.
- With rolling refresh (D-1), a user who is active every day is never logged out.
- sign-out and sign-out-others still take effect on the very next request.
- e2e tests move timestamps instead of sleeping.
- Postman: verify and refresh examples. The collection stores the tokens automatically for later requests.
```

**Steps To Reproduce** (how to test)

```text
1. POST /api/v1/auth/request-code, then /auth/verify. Expect accessToken + refreshToken in the response.
2. GET /api/v1/auth/me with the access token. Expect 200.
3. In local Docker, set access_expires_at to the past for that session. Repeat step 2: expect 401.
4. POST /auth/refresh with the refresh token. Expect a new pair. Step 2 with the new access token: expect 200.
5. POST /auth/refresh again with the OLD refresh token. Expect 401, and step 2 with the newest token now also returns 401 (session revoked).
6. New session: set last_active_at to 8 days ago. Expect /auth/me and /auth/refresh both to return 401.
7. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: decisions D-1 (rolling vs absolute) and D-2 (opaque vs JWT).
Migration slot 2. Wait until slot 1 (BE-05) is merged.
Read first: backend/src/auth/*, migration 0009 (app_resolve_session, app_touch_session), backend/src/db/schema/identity.ts (sessions).
Breaking change for /auth/verify. Tell saig (MOB-02, MOB-07) when the Postman examples are updated.
```

---

#### BE-02 · OTP channel switch (email / phone) + phone accounts

| Summary                                               | Assign To      | Priority | Estimate | Tags                         |
| ----------------------------------------------------- | -------------- | -------- | -------- | ---------------------------- |
| `[BE-02] OTP over email or phone, switchable in .env` | Akshara Peraka | Normal   | 14:00    | `backend,auth,otp,migration` |

**Description**

```text
Goal
Sign-in codes can go to email or to a phone number. Which channels are on is set in .env, with no code change.

Changes
1. .env: AUTH_OTP_CHANNELS=email,phone (comma list, at least one). Declare it in env.schema.ts.
2. Migration (slot 4):
   - Generalise email_otps into a codes table with channel ('email'|'phone') and destination (an email address or an E.164 phone number).
   - Keep the existing rules: hashed code, 10-minute expiry, 5 attempts, 5 sends per hour per destination, one live code per destination.
   - users.email becomes nullable. Add a unique index on users.phone and a check that at least one of email or phone is set.
3. A phone sign-in finds or creates the account by phone.
4. New endpoint GET /api/v1/auth/config (public) so the app knows what to show.
5. Sending SMS is ticket BE-09. Until then, phone codes go through the "console" provider (printed to the log in development only).

API
GET /api/v1/auth/config
-> 200 { "otpChannels": ["email","phone"], "codeLength": 6, "resendAfterSeconds": 60 }

POST /api/v1/auth/request-code
  { "channel": "email", "email": "a@x.com" }
  { "channel": "phone", "phone": "+919876543210" }
-> 202 (always the same response, as today)
-> 400 if the channel is disabled in .env

POST /api/v1/auth/verify
  { "channel": "phone", "phone": "+919876543210", "code": "123456" }

Acceptance criteria
- With AUTH_OTP_CHANNELS=email, the phone channel returns 400 and /auth/config lists only email. The reverse also holds.
- Phone numbers are validated as E.164 and stored normalised.
- The rate limit and attempt limit apply to phone exactly as they do to email.
- The response never reveals whether an email or phone number has an account.
```

**Steps To Reproduce** (how to test)

```text
1. Set AUTH_OTP_CHANNELS=email and restart. GET /auth/config: expect only "email".
   Request a code with channel "phone": expect 400.
2. Set AUTH_OTP_CHANNELS=email,phone and restart. GET /auth/config: expect both.
3. Request a phone code for +919876543210. Read the code from the console log and verify it: expect tokens, and a new user with phone set and email empty.
4. Request 6 codes within an hour for the same number: the 6th sends nothing, and the response is still 202.
5. Enter a wrong code 5 times, then the right code: expect 401.
6. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: D-3 (pick one vs verify both), BE-01 (the verify response shape).
Migration slot 4, after BE-03.
Read first: backend/src/auth/auth.service.ts, backend/src/db/schema/auth.ts (email_otps), migration 0009 (app_issue_email_code, app_redeem_email_code).
The SMS provider is a separate ticket: BE-09.
```

---

#### BE-09 · SMS provider integration for phone OTP

| Summary                                                       | Assign To      | Priority | Estimate | Tags                   |
| ------------------------------------------------------------- | -------------- | -------- | -------- | ---------------------- |
| `[BE-09] SMS provider integration (SmsService) for phone OTP` | Akshara Peraka | Normal   | 08:00    | `backend,auth,otp,sms` |

**Description**

```text
Goal
Actually deliver phone sign-in codes by SMS.

Changes
1. SmsService beside MailService, with providers: msg91 | twilio | console.
2. .env: SMS_PROVIDER plus each provider's keys (e.g. MSG91_AUTH_KEY, MSG91_TEMPLATE_ID, MSG91_SENDER_ID). Declare them all in env.schema.ts.
3. In production, refuse to boot if "phone" is in AUTH_OTP_CHANNELS while SMS_PROVIDER=console. This mirrors the existing mail rule.
4. The SMS text uses the DLT-registered template (India). The code is never logged in production.
5. A provider failure is logged with the provider's error code. The API response stays 202.

Acceptance criteria
- A real SMS arrives on a test number using the company account.
- Unit tests mock the provider HTTP call for both success and failure.
- Boot fails with a clear message for phone + console in production.
```

**Steps To Reproduce** (how to test)

```text
1. Set SMS_PROVIDER=msg91 with test keys and restart.
2. POST /auth/request-code with channel "phone" and your own number: an SMS arrives within 30 seconds.
3. Set NODE_ENV=production, SMS_PROVIDER=console, AUTH_OTP_CHANNELS=email,phone: the app refuses to start, and the error names SMS_PROVIDER.
```

**Additional Information**

```text
Depends on: D-4 (which provider), BE-02.
Needs from management: an MSG91 (or Twilio) account, a DLT entity, a sender ID and an approved template. These can take days, so request them now.
No migration.
```

---

#### BE-03 · Unique auto-generated username

> **Status: ✅ done 2026-11-15** by Akshara, commits `5b465bd` and `3a94f46`. Migrations `0018_usernames` and `0021_username_rules`. D-5 = yes, once every 14 days. Code in `backend/src/users/`, tests in `backend/test/users.e2e-spec.ts`, Postman folder `1c · Mobile API — username`.

| Summary                                                 | Assign To      | Priority | Estimate | Tags                      |
| ------------------------------------------------------- | -------------- | -------- | -------- | ------------------------- |
| `[BE-03] Unique auto-generated username for every user` | Akshara Peraka | High     | 10:00    | `backend,users,migration` |

**Description**

```text
Goal
Every user gets a unique username, generated automatically when sign-up succeeds (like Instagram).

Rules
- users.username: citext, unique, 3-30 characters, only a-z 0-9 . _
- It cannot start or end with "." and cannot contain "..".
- Reserved names are rejected: admin, support, mm, api, help, root, ... (keep the list in one constant).

Changes
1. Migration (slot 3): add users.username, backfill a username for every existing user, then set NOT NULL.
2. Generate it INSIDE the same database function that creates the account, so no user ever exists without one.
   Base it on the email local part or the name, falling back to "user". Lowercase it, strip invalid characters and truncate.
   If the result is taken, append random digits and retry.
3. Return username in /auth/verify (user object) and in GET /users/me.

API
GET   /api/v1/users/me                           -> includes "username"
GET   /api/v1/users/username-available?u=aarav.k
-> 200 { "available": false, "suggestions": ["aarav.k1","aarav.k_","aaravk"] }
PATCH /api/v1/users/me/username  { "username": "aarav.k" }   (only if D-5 = yes)
-> 200 | 409 taken | 422 invalid | 429 changed too recently

Acceptance criteria
- Every new account has a username the moment /auth/verify returns, including phone accounts.
- 1,000 sign-ups with the same email local part all succeed with distinct usernames (e2e test).
- Reserved and invalid names are rejected. Comparison is case-insensitive.
```

**Steps To Reproduce** (how to test)

```text
1. Sign up with aarav@x.com: the response includes user.username = "aarav".
2. Sign up with aarav@y.com: the username is "aarav" plus digits, not "aarav".
3. GET /users/username-available?u=ADMIN: available false.
4. (If D-5 = yes) PATCH a valid new name: 200. PATCH again immediately: 429.
5. After the migration on local Docker: SELECT count(*) FROM users WHERE username IS NULL returns 0.
```

**Additional Information**

```text
Depends on: D-5 (editable or not). It doesn't depend on D-5 for generation, so generation can start now.
Migration slot 3, after BE-01.
Read first: migration 0009 (app_redeem_email_code creates the user), backend/src/db/schema/identity.ts.
```

---

#### BE-08 · Admin API: users and sessions

| Summary                                              | Assign To      | Priority | Estimate | Tags                     |
| ---------------------------------------------------- | -------------- | -------- | -------- | ------------------------ |
| `[BE-08] Admin API: users search and session revoke` | Akshara Peraka | Normal   | 08:00    | `backend,admin,sessions` |

**Description**

```text
Goal
Endpoints for the admin panel's Users pages (ADM-02).

API (admin realm, runs as mm_admin, returns no vault content)
GET  /api/v1/admin/v1/users?q=&cursor=
     Searches by email, phone or username. Returns id, username, email, phone, sign-in channels used, created date, last active date and plan.
GET  /api/v1/admin/v1/users/:id/sessions
     Returns device / user agent, created date, last active date, expiry and revoked flag.
POST /api/v1/admin/v1/users/:id/sessions/revoke-all
     Ends every session for that user. Writes an audit log row (who, when, which user).

Acceptance criteria
- A non-admin token gets 401/403.
- revoke-all: the user's next mobile request returns 401.
- Each call is recorded in the audit log.
```

**Steps To Reproduce** (how to test)

```text
1. Sign in to the admin panel (email + TOTP).
2. GET /admin/v1/users?q=aarav: the user is listed with a username.
3. GET .../sessions: shows the session opened from the phone.
4. POST .../revoke-all, then call /auth/me with that phone's token: 401.
```

**Additional Information**

```text
Depends on: BE-01 (session columns), BE-03 (username).
Read first: backend/src/admin/* (admin auth, mm_admin rules).
No migration expected. If one is needed, it takes the next free slot.
```

---

### Backend — Akshara (moved from Omsai): People, Events, app version, upcoming moments

---

#### BE-04 · People (members) API ← the main feature in this round

> **Status: ✅ done 2026-11-17** by Akshara, commit `f2b3fd8`. Code in `backend/src/people/members.*`, tests in `backend/test/people.api.e2e-spec.ts`, Postman folder `1e · Mobile API — people`.

| Summary                                                    | Assign To      | Priority | Estimate | Tags                      |
| ---------------------------------------------------------- | -------------- | -------- | -------- | ------------------------- |
| `[BE-04] People (members) API: create, list, edit, delete` | Akshara Peraka | High     | 14:00    | `backend,people,capsules` |

**Description**

```text
Goal
The People API. Milestone capsules ("open when Aarav turns 18") need a person with a birthday, and capsule recipients can be people too.

API
GET    /api/v1/members?q=&cursor=&limit=20        (sorted by name)
POST   /api/v1/members
  { "name": "Aarav", "relationship": "son", "birthday": "2012-05-04",
    "birthdayPrecision": "day", "anniversary": null,
    "phone": "+91...", "email": "...", "notes": "...", "avatarMediaId": null }
GET    /api/v1/members/:id     (includes upcoming occasions and capsule counts)
PATCH  /api/v1/members/:id
DELETE /api/v1/members/:id
-> 409 { "reason": "member_has_capsules", "capsuleIds": [...] }
   if a milestone capsule or a pending delivery depends on this person

Rules
- relationship is one of: mother, father, son, daughter, spouse, partner, brother, sister, grandparent, grandchild, friend, other.
  Free text is allowed only with "other". Confirm the list against the People screen designs.
- A milestone capsule may reference a member only if that member's birthday is known to the DAY.
  The capsule endpoints must check this and return 422 otherwise.
- The owner comes from the session (row-level security). It is never taken from the request body.

Acceptance criteria
- Full create, read, update and delete with cursor paging.
- User A can never see user B's people (extend test/people.e2e-spec.ts).
- Deleting a person who has a sealed milestone capsule returns 409, not a database error.
- Sealing a milestone capsule for a person with no birthday, or only a year, returns 422.
- Postman examples exist for every endpoint.
```

**Steps To Reproduce** (how to test)

```text
1. As user A, POST /members (Aarav, son, birthday 2012-05-04, precision day): 201.
2. GET /members?q=aar: Aarav is listed.
3. As user B, GET /members/<Aarav id>: 404.
4. As user A, create a milestone capsule for Aarav (turns 18) and seal it. Then DELETE /members/<Aarav id>: 409 listing the capsule id.
5. Create a person with birthdayPrecision "year". A milestone capsule for them returns 422 on seal.
6. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: nothing. Start first.
No migration needed (the table, row-level security and tests already exist).
Read first: backend/src/db/schema/people.ts, backend/src/db/schema/promises.ts (milestone_member_id, capsule_recipients.member_id), backend/src/capsules/*, test/people.e2e-spec.ts.
Publish the Postman examples on day 1. saib (MOB-04, MOB-08) builds against them.
```

---

#### BE-05 · App version API (iOS and Android separately)

> **Status: ✅ done 2026-11-14** by Akshara, commit `b2d7051`. Migration `0020_app_versions`. Code in `backend/src/app-version/` and `backend/src/admin/app-versions.controller.ts`, tests in `backend/test/app-versions.e2e-spec.ts`, Postman folder `1b · Mobile API — app version`.

| Summary                                                 | Assign To      | Priority | Estimate | Tags                                  |
| ------------------------------------------------------- | -------------- | -------- | -------- | ------------------------------------- |
| `[BE-05] App version API, separate for iOS and Android` | Akshara Peraka | High     | 08:00    | `backend,app-version,admin,migration` |

**Description**

```text
Goal
The mobile app asks the server whether it is up to date, and whether it must update. iOS and Android are tracked separately. The admin panel edits the values.

Changes
1. Migration (slot 1): an app_versions table with one row per platform:
   platform ('ios'|'android'), latest_version, min_supported_version, store_url, release_notes, updated_by, updated_at.
2. Versions are x.y.z and are compared numerically, not as text (1.10.0 is newer than 1.9.0).

API
GET /api/v1/app-version/ios?current=1.2.0        (public; no login needed)
GET /api/v1/app-version/android?current=1.2.0
-> 200 {
     "platform": "ios",
     "latestVersion": "1.4.0",
     "minSupportedVersion": "1.3.0",
     "updateAvailable": true,     // current < latest
     "forceUpdate": true,         // current < minSupported
     "storeUrl": "https://apps.apple.com/...",
     "releaseNotes": "..."
   }

GET /api/v1/admin/v1/app-versions              (admin; both platforms)
PUT /api/v1/admin/v1/app-versions/:platform    (admin; audit-logged)
-> 422 if minSupported > latest, or a version is not x.y.z

Acceptance criteria
- 1.10.0 counts as newer than 1.9.0.
- An unknown platform returns 404. A missing "current" returns the data with both flags false.
- Cache-Control allows caching for 5 minutes.
- Every admin change writes an audit log row: who, what, old and new values.
```

**Steps To Reproduce** (how to test)

```text
1. PUT /admin/v1/app-versions/ios { latest 1.4.0, minSupported 1.3.0, storeUrl, notes }: 200.
2. GET /app-version/ios?current=1.2.0: updateAvailable true, forceUpdate true.
3. GET /app-version/ios?current=1.3.5: updateAvailable true, forceUpdate false.
4. GET /app-version/ios?current=1.4.0: both false.
5. GET /app-version/windows: 404.
6. PUT with minSupported 2.0.0 and latest 1.4.0: 422.
```

**Additional Information**

```text
Depends on: nothing. Start first.
Migration slot 1. Merge it first so the other migrations can follow.
Used by: MOB-01 (saig), ADM-01 (Naveen). Publish the Postman examples on day 1.
```

---

#### BE-06 · Upcoming moments (5 items, for the Home screen)

> **Status: ✅ done 2026-11-16** by Akshara, commit `cb4256f`. Migration `0022_upcoming_moments`. Built with the D-8 default. Code in `backend/src/moments/`, tests in `backend/test/moments.e2e-spec.ts`, Postman folder `1d · Mobile API — home (upcoming moments)`.

| Summary                                           | Assign To      | Priority | Estimate | Tags                           |
| ------------------------------------------------- | -------------- | -------- | -------- | ------------------------------ |
| `[BE-06] Upcoming moments API (5 items for Home)` | Akshara Peraka | Normal   | 10:00    | `backend,home,capsules,people` |

**Description**

```text
Goal
The Home screen shows the next 5 upcoming moments.

API
GET /api/v1/moments/upcoming?limit=5      (default 5, max 20)
-> 200 { "items": [
     { "type": "capsule",  "id": "...", "title": "For Aarav at 18",
       "date": "2030-05-04", "daysLeft": 1268,
       "person": { "id": "...", "name": "Aarav", "avatarUrl": "..." } },
     { "type": "birthday", "id": "<memberId>", "title": "Mom's birthday",
       "date": "2026-11-20", "daysLeft": 7, "person": { ... } }
   ] }
type is one of: capsule, birthday, anniversary, event.

Sources (pending decision D-8)
- Sealed, undelivered capsules I own: unlock_at, or the milestone date worked out from the member's birthday.
- The next birthday or anniversary of each of my people.
- My upcoming events.

Rules
- Dates are calculated in the user's timezone (users.timezone).
- A 29 February birthday falls on 28 February in non-leap years.
- Sorted by date ascending, ties broken by type then title. Returns exactly "limit" items or fewer.

Acceptance criteria
- Timezone edge cases are tested (a user in Asia/Kolkata at 23:30 UTC).
- An empty account returns items: [].
- The query does not scan every member (check with EXPLAIN).
```

**Steps To Reproduce** (how to test)

```text
1. Seed: a person with a birthday in 7 days, a person with a birthday in 40 days, a capsule unlocking in 3 days, an event in 10 days, and 3 more far-off items.
2. GET /moments/upcoming: exactly 5 items, in the order 3, 7, 10, 40 days, ...
3. A new account with no data: items [].
4. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: D-8 (what counts as a moment; the Home screenshot settles it), BE-04.
May need migration slot 5 for an index. Check EXPLAIN first.
Used by: MOB-05 (saib).
```

---

#### BE-10 · Events API (occasions: birthdays, anniversaries, festivals, custom)

> **Status: ✅ done 2026-11-17** by Akshara, commit `f2b3fd8` (together with BE-04). This ticket was added afterwards so the work is tracked. Code in `backend/src/people/events.*`, tests in `backend/test/people.api.e2e-spec.ts`, Postman folder `1f · Mobile API — events`.

| Summary                                                    | Assign To      | Priority | Estimate | Tags                         |
| ---------------------------------------------------------- | -------------- | -------- | -------- | ---------------------------- |
| `[BE-10] Events API: create, list, edit, archive, restore` | Akshara Peraka | High     | 08:00    | `backend,people,events,home` |

**Description**

```text
Goal
The user's own occasions (a birthday, an anniversary, a festival, or anything custom), optionally linked to people. Upcoming moments (BE-06) reads them.

API
GET    /api/v1/events?type=&memberId=&q=&archived=false&cursor=&limit=20   (sorted by date)
POST   /api/v1/events
  { "title": "Mom & Dad's anniversary", "type": "anniversary", "eventDate": "1995-02-14",
    "recurrence": "yearly", "allDay": true, "notes": "...", "memberIds": ["...", "..."] }
GET    /api/v1/events/:id        (includes the linked people)
PATCH  /api/v1/events/:id        (send at least one field)
DELETE /api/v1/events/:id        -> 204, archives the event (it is not deleted)
POST   /api/v1/events/:id/restore -> 200, brings an archived event back

Rules
- type: birthday | anniversary | festival | custom (default custom).
- recurrence: none | yearly | monthly (default none). Occurrences are calculated from eventDate. They are not stored as rows.
- eventDate must be a real date, YYYY-MM-DD.
- memberIds: up to 20 people, with no repeats, and all must be the caller's own people (otherwise 422).
- The owner comes from the session (row-level security). It is never taken from the request body.

Acceptance criteria
- Create, read, update, archive and restore, with cursor paging and filters.
- User A can never see or link user B's events or people.
- Archived events are hidden from the default list and from upcoming moments, and come back on restore.
```

**Steps To Reproduce** (how to test)

```text
1. POST /events (anniversary, yearly, linked to two of your people): 201, and the response lists both people.
2. GET /events?type=anniversary: the event is listed.
3. POST /events with a memberId that belongs to another user: 422.
4. DELETE /events/<id>: 204. GET /events: gone. GET /events?archived=true: listed.
5. POST /events/<id>/restore: 200, and it is back in the default list.
6. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: BE-04 (people to link).
No migration (the events and event_members tables already existed).
Used by: BE-06 (upcoming moments). Mobile and admin screens for events are not ticketed yet. Add them when the designs arrive.
```

---

### Backend — search

---

#### BE-07 · Search: people, chats, moments

> **Status: ✅ done 2026-11-17** by Subbu (lead, with Claude), as part of the screen-coverage work. The Search design settled D-6 and D-7, and it differs from this card: the sections are **people, memories, dates** (no chats). The actual contract is `GET /search` in [SCREEN_API_MAP.md](SCREEN_API_MAP.md) §2 S3 and Postman folder `1h · Mobile API — search`. Code in `backend/src/search/`, tests in `backend/test/screens.e2e-spec.ts`. The card below is kept as written. Speed at 10,000+ memories is ticket BE-17.

| Summary                                       | Assign To | Priority | Estimate | Tags             |
| --------------------------------------------- | --------- | -------- | -------- | ---------------- |
| `[BE-07] Search API: people, memories, dates` | Subbu     | Normal   | 12:00    | `backend,search` |

**Description**

```text
Goal
One search endpoint for the Search screen, returning people, chats and moments in sections.

API
GET /api/v1/search?q=aar&types=people,moments,chats&limit=5
-> 200 {
     "people":  { "items": [ { "id","name","relationship","avatarUrl" } ], "nextCursor": "..." },
     "moments": { "items": [ { "id","type":"memory|capsule","title","date","thumbnailUrl" } ], "nextCursor": null },
     "chats":   { "items": [], "nextCursor": null }
   }
GET /api/v1/search?q=aar&types=people&cursor=...    ("See all" on one tab)

Rules
- q: at least 2 characters (otherwise 422), at most 100.
- People: trigram match on member name (scope pending D-6).
- Moments: the existing memories.search_text full-text and trigram indexes, plus capsule titles.
- Chats: always [] until D-7 is decided. The shape stays fixed so mobile will not need to change later.
- Row-level security limits results to what the caller can see. Do not add any owner filter that comes from the request.

Acceptance criteria
- Under 300 ms p95 on 10,000 memories (EXPLAIN ANALYZE on seed data).
- User A never sees user B's results.
- q of 1 character returns 422.
```

**Steps To Reproduce** (how to test)

```text
1. Seed: a person "Aarav", a memory titled "Aarav's first day at school", a capsule titled "For Aarav at 18".
2. GET /search?q=aar: Aarav in people, the memory and the capsule in moments, chats [].
3. GET /search?q=aar&types=people: only the people section.
4. GET /search?q=a: 422.
5. As another user, GET /search?q=aar: all sections empty.
```

**Additional Information**

```text
Depends on: D-6 (people scope), D-7 (chats), BE-04.
Read first: migration 0004 (search_text, pg_trgm, the tsvector index).
May need migration slot 5 for a trigram index on members.name.
Used by: MOB-06 (saib).
```

---

### Backend — screen coverage (designs of 2026-11-17)

> Source: the Home, Notifications, Search and Calendar designs, audited screen by screen in [SCREEN_API_MAP.md](SCREEN_API_MAP.md). BE-11 to BE-13 are built. BE-14 to BE-21 are the gaps that remain.

---

#### BE-11 · Calendar API: month, year, list, "Jump to"

> **Status: ✅ done 2026-11-17** by Subbu (with Claude). Code in `backend/src/calendar/`, Postman folder `1g · Mobile API — calendar`, tests in `backend/test/screens.e2e-spec.ts`.

| Summary                                                         | Assign To | Priority | Estimate | Tags                                      |
| --------------------------------------------------------------- | --------- | -------- | -------- | ----------------------------------------- |
| `[BE-11] Calendar API: occurrences by range, per-month summary` | Subbu     | High     | 12:00    | `backend,calendar,people,events,capsules` |

**Description**

```text
Goal
The Calendar tab (month grid, year view, list view with chips and search, "Jump to" sheet).

API
GET /api/v1/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&types=&q=
-> 200 { from, to, today, items: [ { type, source, id, title, date, daysLeft, turns,
                                     recurrence, capsuleState, person{ id, name, nickname,
                                     displayName, location, avatarUrl, deceased } } ] }
   types: birthday | anniversary | event | holiday | capsule (comma list; absent = all)
   at most 366 days; to before from, a missing bound, a bad date or an unknown type -> 400
GET /api/v1/calendar/summary?year=2026&types=
-> 200 { year, today, months: [ { month, count, days, byType } x 12 ] }

Rules (shared with upcoming moments, so the screens never disagree)
- Birthdays known only to the month or year are not placed.
- Yearly and monthly events repeat; nothing repeats before it first happened.
- 29 February falls on 28 February in common years. Dates are days in the user's timezone.
- holiday = my events of type festival (no built-in catalogue yet: BE-16).
- Capsules: sealed, delivering, delivered, opened (not drafts, cancelled or failed).
```

**Steps To Reproduce** (how to test)

```text
1. Add people with birthdays in March, a yearly festival event, a monthly event and a sealed capsule.
2. GET /calendar?from=2026-03-01&to=2026-03-31: every date in order, with turns on birthdays.
3. GET /calendar?...&types=birthday&q=birthday: only birthdays.
4. GET /calendar/summary?year=2026: 12 months; March count and days match step 2.
5. GET /calendar?from=2026-01-01&to=2027-01-02: 400.
```

**Additional Information**

```text
Performance: about 60-120 ms for a month or a year with 500 people and 200 events (local).
It was 2.5-3 s before PostgreSQL JIT was switched off for these queries (common/no-jit.ts).
Open: D-12 (does "5 dates" mean count or days). Both are returned.
```

---

#### BE-12 · Notification centre API

> **Status: ✅ done 2026-11-17** by Subbu (with Claude). Code in `backend/src/notifications/`, Postman folder `1i · Mobile API — notifications`.

| Summary                                                             | Assign To | Priority | Estimate | Tags                    |
| ------------------------------------------------------------------- | --------- | -------- | -------- | ----------------------- |
| `[BE-12] Notifications: list, unread count, mark read, quiet hours` | Subbu     | High     | 08:00    | `backend,notifications` |

**Description**

```text
Goal
The Notifications screen and Home's bell dot.

API
GET    /api/v1/notifications?cursor=&limit=20&unread=false   newest first, keyset-paged
       items: id, type, title, body, actor{memberId, name, avatarUrl}, deepLink, read, readAt, createdAt, data
GET    /api/v1/notifications/unread-count                     -> { unread }
POST   /api/v1/notifications/:id/read                         -> 204 (idempotent; not mine -> 404)
POST   /api/v1/notifications/read-all                         -> { updated }
GET    /api/v1/notifications/preferences                      -> { quietHours, types[] }
PUT    /api/v1/notifications/preferences/quiet-hours  { "start": "22:00", "end": "07:00" }
DELETE /api/v1/notifications/preferences/quiet-hours

Rules
- The app only reads and marks read. Rows are created by background jobs (BE-15).
- payload contract for those jobs: { title, body, memberId (the avatar), actorName, ...extras }.
  Missing title -> a default per type.
- Quiet hours apply to every type a user may switch off (D-14).
```

**Steps To Reproduce** (how to test)

```text
1. Insert notifications for your user (no job creates them yet). GET /notifications: newest first.
2. GET /notifications/unread-count: matches. POST /:id/read twice: 204 both times.
3. POST /read-all: { updated: n }; unread-count is 0.
4. PUT quiet hours 22:00-07:00; GET preferences shows them; DELETE clears them.
```

**Additional Information**

```text
Without BE-15 the screen works but is empty in real use.
The Settings screen (per-type switches) is not designed yet; the switches are listed but not editable (P-10).
```

---

#### BE-13 · People and Home fields: nickname, location, memory count, avatar, week count

> **Status: ✅ done 2026-11-17** by Subbu (with Claude). Migration `0023_member_nickname_location` (additive, nullable).

| Summary                                                                                 | Assign To | Priority | Estimate | Tags                            |
| --------------------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------- |
| `[BE-13] Nickname, location, memoryCount, users/me avatar, upcoming counts/turns/types` | Subbu     | High     | 06:00    | `backend,people,home,migration` |

**Description**

```text
Goal
The fields the designs show that the APIs did not return.

Changes (all additive)
- members.nickname ("Mom", <= 64) and members.location ("Austin, TX", <= 120): accepted by
  POST/PATCH /members; returned with displayName (nickname or name) and memoryCount.
  GET /members?q= also matches the nickname.
- GET /users/me: + avatarUrl, + timezone.
- GET /moments/upcoming: + ?types= (Home's "Sending soon" uses types=capsule),
  + counts.next7Days ("3 moments coming up this week", D-13), + turns (age or years),
  + person.nickname / displayName / location. Titles use the nickname when set.
```

**Steps To Reproduce** (how to test)

```text
1. POST /members { name: "Linda Carter", nickname: "Mom", location: "Austin, TX", birthday }.
2. GET /moments/upcoming: "Mom's birthday", turns, person.location; counts.next7Days.
3. GET /moments/upcoming?types=capsule: capsules only.
4. GET /users/me: avatarUrl and timezone present.
```

**Additional Information**

```text
Migration 0023 takes the next free migration slot. It has no backfill.
```

---

#### BE-14 · Occasion preparation (voice note, card, video, gift status)

| Summary                                                             | Assign To | Priority | Estimate | Tags                                             |
| ------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------------------------ |
| `[BE-14] Occasion preparation: items and their status per occasion` | Omsai     | Normal   | 16:00    | `backend,home,calendar,occasions,needs-decision` |

**Description**

```text
Goal
Home and Calendar show, for an upcoming occasion, what has been prepared:
"✓ Voice note", "Card — not yet", "✓ Video", "No gift", and the buttons "Record voice" and "Her wishlist".

Needed before building (D-10)
- Which preparation items exist (voice note, card, video, gift)? Can a user add others?
- Are they per occasion (Dad's 60th) or per person?
- What makes one "done": a recording attached, a capsule sealed, a gift bought?
- Does a voice note become a memory, or a capsule that is delivered on the day?

Likely shape (to confirm)
- A table linking an occasion (member birthday/anniversary for a year, or an event occurrence)
  to items with a kind and a status, and to the memory or capsule that fulfils it.
- GET /occasions/:key/preparation, POST/PATCH items; the prep summary returned inline in
  GET /moments/upcoming and GET /calendar items.
```

**Steps To Reproduce** (how to test)

```text
To be written once D-10 is decided.
```

**Additional Information**

```text
Blocked by D-10. Related: BE-19 (family video) and BE-20 (gift / wishlist) are parts of the same chips.
```

---

#### BE-15 · Notification producers (the jobs that create notifications)

> **Status: 🔧 built 2026-11-18, e2e not yet run.** Code in `backend/src/worker/notifications/`, migration `0026_notification_producers`, tests `test/notifications.worker.e2e-spec.ts` (needs `TEST_WORKER_DATABASE_URL`) and `notification-copy.spec.ts`. Push stays queued in `notifications.pending_channels` for PHASE-07; email goes out now for `capsule_failed` and for event reminders set to email. The automatic channel switch itself is the PHASE-05 delivery ladder: the "switched automatically" note appears whenever `delivery_attempts` shows another channel failed first.

| Summary                                                                 | Assign To | Priority | Estimate | Tags                           |
| ----------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------ |
| `[BE-15] Worker: create notifications (reminders, replies, deliveries)` | Omsai     | High     | 16:00    | `backend,worker,notifications` |

**Description**

```text
Goal
Fill the notification centre (BE-12). Today nothing writes to the notifications table.

Producers, in the worker (role mm_worker may INSERT notifications)
- occasion_reminder: "Dad turns 60 in 6 days" from event_reminders / member birthdays.
- capsule_reply: "Mom loved your video" when a recipient replies (capsule_replies).
- capsule_delivered: "Delivered to Grandma by email", including a fallback note
  ("Text didn't go through, we switched automatically") from delivery_attempts.
- capsule_failed (not suppressible).

Each row: payload { title, body, memberId?, actorName?, ...extras }, deep_link, and
channels_sent once push or email has gone out. Respect notification_preferences and quiet hours.
```

**Steps To Reproduce** (how to test)

```text
1. Seal a capsule to a person and let the worker deliver it locally: a capsule_delivered row appears.
2. Reply as the recipient: a capsule_reply row with the person's memberId.
3. A birthday 6 days away: one occasion_reminder, not one per run.
```

**Additional Information**

```text
Push sending itself is PHASE-07 (APNs/FCM). Writing the rows does not wait for it.
Never run the dev worker against mm_prod: it marks capsules delivered without sending.
```

---

#### BE-16 · Built-in public holidays

| Summary                                                   | Assign To | Priority | Estimate | Tags                              |
| --------------------------------------------------------- | --------- | -------- | -------- | --------------------------------- |
| `[BE-16] Holiday catalogue for the calendar (by country)` | Omsai     | Low      | 08:00    | `backend,calendar,needs-decision` |

**Description**

```text
Goal
"St. Patrick's Day · Tue, Mar 17" without the user adding it.
Needs D-11: which countries (user's locale? a setting?), which data source (bundled list or a
licensed API), and whether a user can hide holidays. Output: holiday items in GET /calendar,
/calendar/summary and search "dates", type "holiday", with source "holiday".
```

**Steps To Reproduce** (how to test)

```text
To be written once D-11 is decided.
```

**Additional Information**

```text
Blocked by D-11.
```

---

#### BE-17 · Fast memory search at scale

| Summary                                                                   | Assign To | Priority | Estimate | Tags                                  |
| ------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------------- |
| `[BE-17] Indexed memory search: maintain search_text, RLS-friendly query` | Omsai     | Normal   | 12:00    | `backend,search,database,performance` |

**Description**

```text
Goal
GET /search under 300 ms with 10,000+ memories. Today it is ~900 ms end to end locally,
~410 ms of that in the memories query.

Findings
- Row-level security calls app_vault_role() for every memory row before ILIKE can filter.
- memories.search_text is never written by any code, so its indexes are empty.
- Its trigram index cannot be used by app queries anyway: ILIKE is not leakproof, so
  PostgreSQL will not apply it before the RLS check.
- A set-based query (join on vault_members) without RLS measured 209 ms.

Proposal (needs the database review)
1. Keep search_text current (title, note, tagged people's names and nicknames, place):
   trigger or service, plus a backfill.
2. A SECURITY DEFINER function returning matching memory ids for the current user via a
   vault_members join (equivalent to the memories_read policy), using a full-text index.
3. Fetch the final rows through RLS as today.
```

**Steps To Reproduce** (how to test)

```text
1. The scale test in backend/test/screens.e2e-spec.ts ("at scale"): search "All" < 300 ms.
2. Search still never returns another family's memories, or memories from a revoked vault membership.
```

**Additional Information**

```text
Security-sensitive: the function must match memories_read exactly (revoked_at IS NULL).
```

---

#### BE-18 · Trusted people (legacy) invitations

| Summary                                                    | Assign To | Priority | Estimate | Tags                       |
| ---------------------------------------------------------- | --------- | -------- | -------- | -------------------------- |
| `[BE-18] Trusted person requests: invite, accept, decline` | —         | Low      | 16:00    | `backend,legacy,release-3` |

**Description**

```text
Notification "Olivia asked you to be a trusted person for her memories" with Accept / Not now.
This is the Legacy Vault / nominees feature (PHASE-12, Release 3). Needs its own spec:
what a trusted person can do, when, and how they are verified.
```

**Steps To Reproduce** (how to test)

```text
To be written with the Release 3 spec.
```

**Additional Information**

```text
Not in Release 1. Listed so the design is not lost.
```

---

#### BE-19 · Collaborative family video (clip contributions)

| Summary                                                                       | Assign To | Priority | Estimate | Tags                                       |
| ----------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------------------ |
| `[BE-19] Family video: invite contributors, collect clips, progress (4 of 7)` | —         | Low      | 20:00    | `backend,capsules,collaboration,release-2` |

**Description**

```text
"Jake added a clip to Dad's video · 5 of 7 clips are in" and the "Family video 4/7" chip.
Collaborative capsules are Release 2 (PHASE-11, "Together"). Needs a spec for inviting
contributors (with or without accounts), uploads into someone else's capsule, and completion.
```

**Steps To Reproduce** (how to test)

```text
To be written with the Release 2 spec.
```

**Additional Information**

```text
Part of D-10 (the preparation chips).
```

---

#### BE-20 · Wishlist and gifts

| Summary                                   | Assign To | Priority | Estimate | Tags                               |
| ----------------------------------------- | --------- | -------- | -------- | ---------------------------------- |
| `[BE-20] Person wishlist and gift status` | —         | Low      | 16:00    | `backend,people,gifting,release-3` |

**Description**

```text
"Her wishlist" button and "No gift" / "gift not picked yet". Gifting is Release 3
(PHASE-12 commerce). A simple wishlist per person (free-text items, links) could come earlier
if the product wants it; that is part of D-10.
```

**Steps To Reproduce** (how to test)

```text
To be written once scoped.
```

**Additional Information**

```text
Part of D-10.
```

---

#### BE-21 · AI Helper

| Summary                                                       | Assign To | Priority | Estimate | Tags                   |
| ------------------------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[BE-21] AI Helper: natural-language questions over memories` | —         | Low      | 20:00    | `backend,ai,release-2` |

**Description**

```text
The centre nav button "AI Helper" and Search's "Ask AI Helper: Show Dad's best moments".
Release 2 AI layer (PHASE-11, MOD-11-03), priced as AI credits (blueprint §17.2). Needs its
own spec: data it may read, model, cost per question, privacy.
```

**Steps To Reproduce** (how to test)

```text
To be written with the Release 2 spec.
```

**Additional Information**

```text
Not in Release 1.
```

---

### Mobile — saig

> If D-9 = separate codebases, create each MOB ticket **twice**, `(iOS)` assigned to saig and `(Android)` assigned to saib, with the same estimate each.

---

#### MOB-01 · App version check and force update

| Summary                                                      | Assign To | Priority | Estimate | Tags                 |
| ------------------------------------------------------------ | --------- | -------- | -------- | -------------------- |
| `[MOB-01] App version check: force update and update banner` | saig      | High     | 06:00    | `mobile,app-version` |

**Description**

```text
Goal
The app checks its version against the server and forces an update when it is too old.

Behaviour
1. On launch and on return to the foreground (at most once an hour), call:
   GET /api/v1/app-version/{ios|android}?current=<build version>
2. forceUpdate = true: show a full-screen blocking screen with one "Update" button that opens storeUrl. It cannot be dismissed (no back, no swipe).
3. updateAvailable = true only: show a dismissible banner "A new version is available". Remember the dismissal for that version only.
4. If the network fails, do not block the app.

Acceptance criteria
- All three states shown against the Postman mock or the real API.
- Back button / swipe cannot get past the force-update screen.
```

**Steps To Reproduce** (how to test)

```text
1. Admin sets minSupported above the installed version: the app opens to the blocking screen, and Update opens the store.
2. Admin sets minSupported below and latest above the installed version: a banner appears. Dismiss it, relaunch: no banner.
3. Admin raises latest again: the banner returns.
4. Airplane mode, launch: the app works normally.
```

**Additional Information**

```text
Depends on: the BE-05 contract (Postman examples). Can start now.
```

---

#### MOB-02 · Sign-in and OTP screens (channel driven by server)

| Summary                                                        | Assign To | Priority | Estimate | Tags              |
| -------------------------------------------------------------- | --------- | -------- | -------- | ----------------- |
| `[MOB-02] Sign-in and OTP screens, channels from /auth/config` | saig      | High     | 12:00    | `mobile,auth,otp` |

**Description**

```text
Goal
The login screen shows email, phone, or a choice of the two, depending on what the server allows. Never hard-coded.

Behaviour
1. Before showing login, call GET /api/v1/auth/config. Show:
   - otpChannels ["email"]          -> email field
   - otpChannels ["phone"]          -> phone field with a country code picker (outputs E.164, e.g. +919876543210)
   - otpChannels ["email","phone"]  -> a toggle between the two (per D-3)
2. POST /auth/request-code with { channel, email | phone }.
3. OTP screen: 6 boxes (length from codeLength), SMS autofill (Android SMS Retriever, iOS one-time-code), a resend timer from resendAfterSeconds.
4. POST /auth/verify, then hand the tokens to MOB-07. isNewAccount = true goes to onboarding, otherwise to Home.
5. A 401 on verify shows "That code is not valid." Never more detail than that.

Acceptance criteria
- Switching AUTH_OTP_CHANNELS on the server changes the screen after an app restart, with no app release.
- Autofill works on a real device for SMS.
```

**Steps To Reproduce** (how to test)

```text
1. Server with email only: the login screen shows only email. Sign in end to end.
2. Server with email,phone: the toggle shows. Sign in by phone, and the code autofills from SMS.
3. Enter a wrong code: the error appears and you can retry.
4. Resend is disabled until the timer ends.
```

**Additional Information**

```text
Depends on: D-3, the BE-02 contract (/auth/config, channel field), the BE-01 contract (the verify response).
Token storage and refresh are a separate ticket: MOB-07.
```

---

#### MOB-07 · Token storage, refresh and 7-day idle logout

| Summary                                                           | Assign To | Priority | Estimate | Tags                   |
| ----------------------------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[MOB-07] Secure token storage, auto refresh on 401, idle logout` | saig      | High     | 10:00    | `mobile,auth,sessions` |

**Description**

```text
Goal
Keep the user signed in correctly: a 1-day access token, a 30-day refresh token, and logout after 7 days of inactivity.

Behaviour
1. Store both tokens in Keychain (iOS) / EncryptedSharedPreferences or Keystore (Android). Never in plain preferences or logs.
2. HTTP interceptor: send "Authorization: Bearer <accessToken>".
3. On a 401: make ONE call to POST /auth/refresh, then retry the original request.
   Concurrent requests must share the same refresh call (no parallel refreshes, because reusing a refresh token revokes the session).
4. If the refresh returns 401: clear the tokens and go to the login screen with the message "Please sign in again".
5. Save the time of the last API activity. On app open, if it was more than 7 days ago, go straight to login. (Convenience only; the server enforces this regardless.)
6. Sign out: call POST /auth/sign-out, then clear the tokens.

Acceptance criteria
- Firing 5 requests at once with an expired access token produces exactly 1 refresh call.
- Tokens are not readable from a backup or a log.
```

**Steps To Reproduce** (how to test)

```text
1. Sign in. Ask backend to expire the access token (local DB): the next screen loads normally (refresh happened silently).
2. Ask backend to revoke the session: the next request returns to login.
3. Open a screen that makes several API calls with an expired access token: the network log shows 1 refresh call.
4. Set the device clock 8 days ahead and open the app: login screen.
```

**Additional Information**

```text
Depends on: the BE-01 contract.
Coordinate with BE-01: the refresh token is single-use, so any parallel refresh logs the user out.
```

---

#### MOB-03 · Profile: username

| Summary                                      | Assign To | Priority | Estimate | Tags                   |
| -------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[MOB-03] Profile: show and change username` | saig      | Normal   | 06:00    | `mobile,profile,users` |

**Description**

```text
Goal
Show @username on the profile. If D-5 = yes, let the user change it.

Behaviour
1. Profile shows @username from GET /users/me.
2. (If D-5 = yes) The edit screen checks availability as you type (400 ms debounce) via GET /users/username-available, and shows suggestions as tappable chips.
3. Client-side rules match the server: 3-30 characters, a-z 0-9 . _, no leading/trailing dot, no "..". Input is lowercased automatically.
4. Errors: 409 "That username is taken", 422 "Only letters, numbers, . and _", 429 "You can change your username again on <date>".
```

**Steps To Reproduce** (how to test)

```text
1. A new account: the profile shows an auto-generated @username.
2. Type "ADMIN": shown as "admin", not available, with suggestions.
3. Choose a free name and save: the profile updates. Try again immediately: the 429 message appears.
```

**Additional Information**

```text
Depends on: D-5, the BE-03 contract.
```

---

### Mobile — saib

---

#### MOB-04 · People screens (list, add/edit, detail)

> **Update 2026-11-17:** add two fields to add/edit person: **"What do you call them?"** (`nickname`, e.g. Mom) and **City** (`location`). Lists and cards lead with `displayName` (nickname or name) and show `name · location` under it. Person detail can show `memoryCount` ("18 memories"). BE-04 is live with these fields (BE-13).

| Summary                                                         | Assign To | Priority | Estimate | Tags            |
| --------------------------------------------------------------- | --------- | -------- | -------- | --------------- |
| `[MOB-04] People screens: list, add/edit person, person detail` | saib      | High     | 16:00    | `mobile,people` |

**Description**

```text
Goal
The People section of the app.

Screens
1. People list: a search box, alphabetical list with avatar, name and relationship, and an empty state with "Add your first person".
   GET /api/v1/members?q=&cursor= (infinite scroll).
2. Add / edit person: name (required), relationship (picker; "Other" opens free text), birthday with an "I only know the year" switch (sends birthdayPrecision "year"), anniversary, phone, email, photo, notes.
   POST /members, PATCH /members/:id.
3. Person detail: photo, details, upcoming occasions, capsules for this person. Edit and Delete buttons.
4. Delete: confirm first. On a 409 show "This person has N capsules waiting" with a link to those capsules.

Acceptance criteria
- All screens work against the Postman examples, then against the real API.
- Validation messages match the server's 422 responses.
```

**Steps To Reproduce** (how to test)

```text
1. Add Aarav (son, birthday 4 May 2012): appears in the list.
2. Search "aar": filters to Aarav.
3. Edit the relationship to "Other: nephew": saved and shown.
4. Delete a person who has a sealed milestone capsule: the 409 message with a link.
5. Delete a person with no capsules: removed from the list.
```

**Additional Information**

```text
Depends on: the BE-04 contract. Can start now.
Layouts: waiting for the People screen designs/screenshot (§8).
The capsule flow picker is a separate ticket: MOB-08.
```

---

#### MOB-08 · Capsule flow: choose person + milestone birthday

| Summary                                                              | Assign To | Priority | Estimate | Tags                     |
| -------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------ |
| `[MOB-08] Capsule flow: person picker and milestone birthday prompt` | saib      | High     | 06:00    | `mobile,people,capsules` |

**Description**

```text
Goal
When creating a capsule, choose a person as the recipient or as the milestone person.

Behaviour
1. A "Choose person" picker (search + list from GET /members) with "+ Add person" inline, which opens the add screen from MOB-04 and returns to the picker.
2. Milestone capsule (e.g. "when Aarav turns 18"): if the person has no full birthday (missing, or year only), ask for it right there and PATCH the person before continuing.
3. Show the calculated unlock date: "Opens on 4 May 2030".

Acceptance criteria
- A milestone capsule cannot be sealed from the app for a person without a full birthday.
```

**Steps To Reproduce** (how to test)

```text
1. Create a capsule and choose recipient Aarav from the picker.
2. Choose "Milestone: turns 18" for a person with only a birth year: the app asks for the full date, then shows "Opens on ...".
3. Use "+ Add person" from the picker: the new person is selected on return.
```

**Additional Information**

```text
Depends on: MOB-04, the BE-04 contract.
```

---

#### MOB-05 · Home: upcoming moments

> **Update 2026-11-17 (Home design):**
>
> - Header: greeting from `GET /users/me` (`name`, `avatarUrl`). The bell dot comes from `GET /notifications/unread-count`.
> - "3 moments coming up this week" = `counts.next7Days`.
> - "Up next" carousel: card title from `title` ("Mom's birthday"), or "Dad turns 60" from `person.displayName` + `turns`. Under it, `person.name · person.location`, the photo `person.avatarUrl`, and "Tue, Mar 17 · in 2 days" from `date` / `daysLeft`.
> - "Sending soon" row: `GET /moments/upcoming?types=capsule&limit=10`.
> - The prep chips (Voice note, Card), "Record voice" and "Her wishlist" have **no API yet** (BE-14, D-10). Hide them or show them disabled.
> - Estimate raised from 08:00 to 12:00.

| Summary                                           | Assign To | Priority | Estimate | Tags          |
| ------------------------------------------------- | --------- | -------- | -------- | ------------- |
| `[MOB-05] Home: upcoming moments cards (5 items)` | saib      | Normal   | 08:00    | `mobile,home` |

**Description**

```text
Goal
A row of upcoming moment cards on the Home screen.

Behaviour
1. GET /api/v1/moments/upcoming?limit=5.
2. A horizontal list of cards. Each card shows the type icon (capsule / birthday / anniversary / event), title, person avatar and the time left: "Today", "Tomorrow", "in 7 days", or the date when more than 30 days away.
3. Tapping a capsule opens the capsule. Tapping a birthday or anniversary opens the person.
4. Empty state: "Nothing coming up" with a "Create a capsule" button.
5. Refresh on pull-to-refresh and when returning to Home.
```

**Steps To Reproduce** (how to test)

```text
1. With seeded data: 5 cards in date order.
2. Tap a birthday card: the person opens.
3. A new account: the empty state with the button.
4. Add a person whose birthday is tomorrow, then return to Home: a "Tomorrow" card appears.
```

**Additional Information**

```text
Depends on: D-8, the BE-06 contract.
Layout: waiting for the Home screenshot (§8).
```

---

#### MOB-06 · Search screen

> **Update 2026-11-17 (Search design), which replaces the tabs below:** the chips are **All · People · Memories · Dates**. There is no Chats tab.
>
> - API: `GET /search?q=&types=people,memories,dates&limit=5`. For "See all", send one type with `cursor`.
> - People row: `displayName` · `name` · `location` · "`memoryCount` memories".
> - Memory card: `thumbnailUrl` plus a badge from `mediaKind`.
> - Date row: "Dad's 60th birthday" built from `person.displayName` + ordinal(`turns`), then `date` · `daysLeft`.
> - "Ask AI Helper" is not built (BE-21): hide it.
> - Recent searches stay on the device.

| Summary                                                       | Assign To | Priority | Estimate | Tags            |
| ------------------------------------------------------------- | --------- | -------- | -------- | --------------- |
| `[MOB-06] Search screen: All / People / Chats / Moments tabs` | saib      | Normal   | 12:00    | `mobile,search` |

**Description**

```text
Goal
The Search screen with tabs.

Behaviour
1. Tabs: All, People, Chats, Moments.
2. Search starts after 2 characters with a 300 ms debounce, and cancels the previous request when a new one starts.
3. "All": GET /search?q=&types=people,moments,chats&limit=5. Up to 5 per section, with "See all" switching to that tab.
4. Single tab: GET /search?q=&types=<tab>&cursor=..., with infinite scroll using nextCursor.
5. The Chats tab shows "Coming soon" while it returns [] (D-7).
6. Recent searches are stored on the device only. Clear them on sign-out.
```

**Steps To Reproduce** (how to test)

```text
1. Type "a": nothing is sent. Type "aa": results appear.
2. Type fast "aarav": the network log shows only the last request completing.
3. Tap "See all" on People: the People tab with paging.
4. The Chats tab shows "Coming soon".
```

**Additional Information**

```text
Depends on: D-6, D-7, the BE-07 contract.
```

---

### Mobile — new screens (designs of 2026-11-17)

---

#### MOB-09 · Calendar: month grid, year, "Jump to" sheet

| Summary                                                                    | Assign To | Priority | Estimate | Tags              |
| -------------------------------------------------------------------------- | --------- | -------- | -------- | ----------------- |
| `[MOB-09] Calendar tab: month grid, selected-day card, year view, Jump to` | saig      | High     | 16:00    | `mobile,calendar` |

**Description**

```text
Goal
The Calendar tab's Month and Year views and the "Jump to" sheet.

API
GET /api/v1/calendar?from=<first of month>&to=<last of month>
    -> { today, items[] }: put person.avatarUrl (or a type icon) on each item's date,
       ring "today", show a selected day's items in the card below the grid
GET /api/v1/calendar/summary?year=2026
    -> months[].count / days for "5 dates" under each month ("—" when 0)

Card: "Dad turns 60" = person.displayName + turns; "Sat, Mar 21"; "⟳ every year" when
recurrence = yearly; "in 6 days" from daysLeft. Holidays (type holiday) as the strip under the card.
Year picker and arrows load another range. The search icon opens the List view (MOB-11).
The prep chips under the card (Video, Family video 4/7, No gift) have no API yet (BE-14): leave them out.
```

**Steps To Reproduce** (how to test)

```text
1. Open Calendar: March shows avatars on birthdays and today ringed.
2. Tap the 21st: the card shows "Dad turns 60 · Sat, Mar 21 · every year · in 6 days".
3. Open Jump to: each month shows its number of dates; pick a month and Done goes to it.
4. Next/previous month and another year load correctly.
```

**Additional Information**

```text
Depends on: BE-11 (live). Open: D-12 (count or days for "N dates").
```

---

#### MOB-11 · Calendar: List view with chips and search

| Summary                                                                           | Assign To | Priority | Estimate | Tags              |
| --------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------------- |
| `[MOB-11] Calendar list: chips All/Birthdays/Holidays/Capsules, search, sections` | saib      | Normal   | 08:00    | `mobile,calendar` |

**Description**

```text
GET /api/v1/calendar?from=<today>&to=<31 Dec>&types=<chip>&q=<search box>
Chips: All = no types, Birthdays = birthday, Holidays = holiday, Capsules = capsule.
Search box: q (300 ms debounce). Group rows into "This month" / "Later this year" on the device.
Row: avatar, "Grandma Rose turns 85" (displayName + turns) or the title, "Sat, Mar 28 · in 13 days".
Tap: person (source person), event (source event) or capsule (source capsule).
```

**Steps To Reproduce** (how to test)

```text
1. List tab, chip Birthdays, type "birthday": only birthdays, soonest first, in two sections.
2. Chip Capsules: only capsules. Clear the search: all items.
```

**Additional Information**

```text
Depends on: BE-11 (live).
```

---

#### MOB-10 · Notifications screen and bell

| Summary                                                                    | Assign To | Priority | Estimate | Tags                   |
| -------------------------------------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[MOB-10] Notifications: list, read state, mark all read, quiet hours row` | saig      | Normal   | 10:00    | `mobile,notifications` |

**Description**

```text
API
GET  /api/v1/notifications?cursor=&limit=20   newest first; group Today / This week by createdAt
POST /api/v1/notifications/:id/read           on tap, then follow deepLink
POST /api/v1/notifications/read-all           "Mark all read"
GET  /api/v1/notifications/unread-count       Home's bell dot (refresh on app foreground)
GET  /api/v1/notifications/preferences        "Quiet hours 10 PM – 7 AM" row (null = off)

Row: actor.avatarUrl, title (bold), body (second line), time since createdAt, blue dot while read = false.
Accept / Not now (trusted person) and clip progress have no backend yet (BE-18, BE-19): ignore those types.
```

**Steps To Reproduce** (how to test)

```text
1. Ask backend to insert two notifications for your account (no job creates them yet: BE-15).
2. The bell shows a dot; the list shows both with dots; tap one: its dot goes.
3. Mark all read: all dots go; the bell dot goes.
```

**Additional Information**

```text
Depends on: BE-12 (live). The list is empty in real use until BE-15 ships.
The quiet-hours Settings screen is not designed yet (P-10 in SCREEN_API_MAP.md).
```

---

### Admin web — Naveen

---

#### ADM-01 · App versions page

| Summary                                               | Assign To | Priority | Estimate | Tags                |
| ----------------------------------------------------- | --------- | -------- | -------- | ------------------- |
| `[ADM-01] Admin: app versions page (iOS and Android)` | Naveen    | High     | 08:00    | `admin,app-version` |

**Description**

```text
Goal
Admins set the latest and minimum app versions for each platform.

Page
1. One card each for iOS and Android: latest version, minimum supported version, store URL, release notes.
2. A preview line: "Users below 1.3.0 will be forced to update."
3. On-screen validation: x.y.z format, minimum <= latest, store URL is https. Also show the API's 422 messages.
4. Raising the minimum version opens a confirmation dialog ("This forces every user below X to update"), because it blocks those users.
5. "Last changed by <admin> on <date>".

API: GET /api/v1/admin/v1/app-versions, PUT /api/v1/admin/v1/app-versions/:platform
```

**Steps To Reproduce** (how to test)

```text
1. Open App versions: both cards load.
2. Enter minimum 2.0.0 with latest 1.4.0: an error, and Save is disabled.
3. Raise minimum from 1.2.0 to 1.3.0: the confirmation dialog appears. Confirm and save.
4. Reload: the values persist, with "Last changed by" showing you.
```

**Additional Information**

```text
Depends on: the BE-05 contract. Can start now against Postman.
Read admin/AGENTS.md first (this Next.js version differs from the usual docs).
```

---

#### ADM-02 · Users and sessions pages

| Summary                                                         | Assign To | Priority | Estimate | Tags                   |
| --------------------------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[ADM-02] Admin: users list, user detail, sign out all devices` | Naveen    | Normal   | 12:00    | `admin,users,sessions` |

**Description**

```text
Goal
Admins find a user and can end all of their sessions.

Pages
1. Users table: search by email, phone or username. Columns: username, email, phone, sign-in channel, created date, last active date, plan. Cursor paging.
2. User detail: profile fields and a sessions table (device / user agent, created date, last active date, expires, status).
3. A "Sign out all devices" button with a confirmation dialog. After success, the sessions show as revoked.

API: GET /api/v1/admin/v1/users, GET /api/v1/admin/v1/users/:id/sessions, POST /api/v1/admin/v1/users/:id/sessions/revoke-all
```

**Steps To Reproduce** (how to test)

```text
1. Search a username: the user is found.
2. Open the user: their phone session is listed.
3. Sign out all devices and confirm: the sessions show as revoked, and the user's app returns to login.
```

**Additional Information**

```text
Depends on: the BE-08 contract.
```

---

#### ADM-03 · Sign-in settings (read-only)

| Summary                                              | Assign To | Priority | Estimate | Tags         |
| ---------------------------------------------------- | --------- | -------- | -------- | ------------ |
| `[ADM-03] Admin: sign-in settings panel (read-only)` | Naveen    | Low      | 02:00    | `admin,auth` |

**Description**

```text
Goal
Admins can see which OTP channels are enabled.

Page
A small panel showing the enabled channels (email / phone) from GET /api/v1/auth/config, with the note: "Changed in the server .env (AUTH_OTP_CHANNELS), not here."
```

**Steps To Reproduce** (how to test)

```text
1. Server with email only: the panel shows Email on, Phone off.
2. Change .env to email,phone and restart the server: the panel shows both on.
```

**Additional Information**

```text
Depends on: the BE-02 contract.
```

---

## 5b. MandM-Release-2: user stories, backend and mobile tasks

> **Milestone: MandM-Release-2 (#2612.01).** Choose **MandM-Release-2** in the Milestone field of every ticket below.
> Everything still open for the backend is listed here, grouped into **user stories**. Each story is a ticket of type **User Story**; its tasks are tickets of type **Task** under it.
> Backend task cards are written in full under each story. Mobile task cards (Mobile-12 to Mobile-19) follow the stories, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).
> **IDs in this milestone use full names:** `UserStory-01`, `Backend-22`, `Mobile-12`. Numbers carry on from §5, and an ID is never reused. Tasks carried over from #2611.02 keep their old portal IDs and are shown here as, for example, **Backend-02 (was BE-02)**.

### How a story is filled into the ticket tool

The story form has the same fields as the task form, in this order. Each story card below lists them the same way.

| Form field                 | What goes in it                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Summary**                | `[UserStory-xx] <short story title>` from the card                                                           |
| **Description**            | The card's **Description** block: the "As a … I want … so that …" text and its acceptance criteria           |
| **Assign To**              | From the card. A story is owned by the developer whose backend tasks it depends on.                          |
| **Reproducibility**        | **Have not tried**                                                                                           |
| **Severity**               | **Low**                                                                                                      |
| **Priority**               | From the card (the highest priority of its tasks)                                                            |
| **Milestone**              | **MandM-Release-2**                                                                                          |
| **Steps To Reproduce**     | The card's **Steps To Reproduce** block: how to check the whole story works end to end                       |
| **Additional Information** | The card's **Additional Information** block: its tasks with estimates, and what blocks it                    |
| **Attach Tags**            | From the card, comma-separated. Every story has `user-story`.                                                |
| **Estimate**               | **Leave empty.** The tasks carry the hours, and most stories add up to more than the 23:45 the field allows. |
| **Task Type**              | **User Story**. If the list has no such option, choose **Task** and keep `user-story` in the tags.           |
| **Worked Hours**           | 0                                                                                                            |
| **Upload Files**           | A design screenshot, if there is one                                                                         |

Then create each task under the story (Task Type **Task**, Milestone **MandM-Release-2**), with `[UserStory-xx]` added at the end of its **Additional Information** so the two are linked.

All tasks in this section (backend and mobile): **Milestone: MandM-Release-2 · Task Type: Task · Reproducibility: Have not tried · Severity: Low · Worked Hours: 0.**
All new backend tasks (Backend-22 to Backend-34) are assigned to **Akshara Peraka**. Mobile tasks (Mobile-12 to Mobile-19) have **Assign To = —** until the mobile owners are agreed.

### Story map

| Story                                                                        | Who it is for | Backend tasks                      | Mobile tasks                    | Blocked by             |
| ---------------------------------------------------------------------------- | ------------- | ---------------------------------- | ------------------------------- | ---------------------- |
| **UserStory-01** Recipient opens a capsule from the email                    | Recipient     | Backend-22, Backend-23, Backend-24 | none (web page)                 | D-15                   |
| **UserStory-02** Sender reads replies                                        | Sender        | Backend-25, Backend-26             | Mobile-12                       | Backend-24             |
| **UserStory-03** Sender changes the unlock date after sealing                | Sender        | Backend-27                         | Mobile-13                       | —                      |
| **UserStory-04** Capsule reaches people without email, or when email is down | Recipient     | Backend-28, Backend-29             | none                            | D-4, Backend-09        |
| **UserStory-05** Recipient who has the app sees capsules sent to them        | Recipient     | Backend-30, Backend-31             | Mobile-14, Mobile-15, Mobile-16 | D-16                   |
| **UserStory-06** Capsule cover photo on Home and Calendar                    | Sender        | Backend-32                         | Mobile-17                       | —                      |
| **UserStory-07** Add a person's photo straight from the camera or gallery    | Sender        | Backend-33                         | Mobile-18                       | —                      |
| **UserStory-12** Media Hub: every photo and video from my memories, by date  | Everyone      | Backend-34, Backend-35             | Mobile-19, Mobile-20, Mobile-33 | D-17 (default applies) |
| **UserStory-13** Chats: message family like on WhatsApp                      | Everyone      | Backend-36, Backend-37, Backend-38 | Mobile-21, Mobile-22, Mobile-23 | D-18                   |
| **UserStory-14** Find people by username and chat requests          | Everyone      | Backend-39                         | Mobile-24                       | —                      |
| **UserStory-15** Edit my profile: name, photo, time zone, language       | Everyone      | Backend-40                         | Mobile-25                       | —                      |
| **UserStory-16** Contact info: tap the name at the top of a chat           | Everyone      | Backend-41, Backend-42             | Mobile-26, Mobile-27            | D-22 (block/report only) |
| **UserStory-17** Share documents, audio, contacts, location and memories    | Everyone      | Backend-43                         | Mobile-28, Mobile-29            | D-21 (default applies) |
| **UserStory-18** Reply and delete like WhatsApp                              | Everyone      | Backend-44, Backend-54             | Mobile-30                       | —                      |
| **UserStory-19** Status: photos, videos and text for 24 hours                | Everyone      | Backend-45, Backend-46             | Mobile-31, Mobile-32            | D-20                   |
| **UserStory-20** Group members: Message, Info, Make admin, Remove     | Everyone      | Backend-47                         | Mobile-34                       | —                      |
| **UserStory-21** Voice and video calls, like Instagram                  | Everyone      | Backend-48, Backend-49, Backend-50 | Mobile-35, Mobile-36, Mobile-37 | D-23                   |
| **UserStory-22** End-to-end encrypted chats, before public launch       | Everyone      | Backend-51, Backend-52, Backend-53 | Mobile-38 … Mobile-43           | D-24, Mobile-38 spike  |
| **UserStory-08** Sign in with a phone number _(carried from #2611.02)_       | Everyone      | Backend-02, Backend-09             | Mobile-02 (phone part)          | D-3, D-4               |
| **UserStory-09** Prepare for an occasion _(carried)_                         | Sender        | Backend-14                         | card after D-10                 | D-10                   |
| **UserStory-10** Public holidays in the calendar _(carried)_                 | Everyone      | Backend-16                         | none                            | D-11                   |
| **UserStory-11** Search stays fast with a large archive _(carried)_          | Everyone      | Backend-17                         | none                            | DB review              |

Release 2 and 3 work (Backend-18 trusted people, Backend-19 family video, Backend-20 wishlist, Backend-21 AI Helper) stays in §5 and is **not** in this milestone.

### Status board (next milestone)

| Task       | Story        | Title                                                   | Owner   | Priority | Estimate | Status     | Blocked by                            |
| ---------- | ------------ | ------------------------------------------------------- | ------- | -------- | -------: | ---------- | ------------------------------------- |
| Backend-22 | UserStory-01 | Open link returns media (signed URLs)                   | Akshara | High     |    08:00 | todo       | —                                     |
| Backend-23 | UserStory-01 | Capsule delivery email (ZeptoMail) + OPEN_LINK_BASE_URL | Akshara | High     |    08:00 | todo       | D-15                                  |
| Backend-24 | UserStory-01 | Public "open capsule" page + reply box                  | Akshara | High     |    16:00 | todo       | D-15, Backend-22                      |
| Backend-25 | UserStory-02 | Sender's replies list API                               | Akshara | High     |    06:00 | todo       | —                                     |
| Backend-26 | UserStory-02 | Photo or voice note in a reply                          | Akshara | Normal   |    12:00 | todo       | Backend-24                            |
| Backend-27 | UserStory-03 | Move the scheduled delivery when the date changes       | Akshara | High     |    06:00 | todo       | —                                     |
| Backend-28 | UserStory-04 | SMS and WhatsApp delivery                               | Akshara | Normal   |    12:00 | ⛔ blocked | D-4, Backend-09                       |
| Backend-29 | UserStory-04 | Amazon SES fallback for delivery email                  | Akshara | Low      |    06:00 | todo       | Backend-23                            |
| Backend-30 | UserStory-05 | Received capsules for signed-in recipients              | Akshara | Normal   |    14:00 | ⛔ blocked | D-16                                  |
| Backend-31 | UserStory-05 | Device registration + push to recipients                | Akshara | Normal   |    10:00 | todo       | Backend-30, FCM/APNs keys             |
| Backend-32 | UserStory-06 | Capsule cover photo in Home, Calendar, lists            | Akshara | Normal   |    06:00 | todo       | —                                     |
| Backend-33 | UserStory-07 | Direct upload for a person's profile photo              | Akshara | Normal   |    08:00 | todo       | —                                     |
| Backend-34 | UserStory-12 | Media Hub API (photos and videos by date)               | Akshara | Normal   |    10:00 | todo       | — (D-17 default)                      |
| Backend-35 | UserStory-12 | Media Hub: Received and Sent (capsule photos/videos)    | Akshara | Normal   |    08:00 | todo       | Backend-34, Backend-30                |
| Backend-36 | UserStory-13 | Chats: data model + REST API (1-to-1 and groups)        | Akshara | Normal   |    16:00 | ⛔ blocked | D-18                                  |
| Backend-37 | UserStory-13 | Chats: real-time (WebSocket), ticks, typing, online     | Akshara | Normal   |    14:00 | ⛔ blocked | Backend-36, Redis on the server       |
| Backend-38 | UserStory-13 | Chats: photos, videos, voice notes + push               | Akshara | Normal   |    10:00 | ⛔ blocked | Backend-36, Backend-31                |
| Backend-39 | UserStory-14 | Chats: username search, chat requests, group invites    | Akshara | Normal   |    14:00 | todo       | Backend-36, Backend-37 (D-19 decided) |
| Backend-40 | UserStory-15 | Update profile API (`PATCH /users/me`)                  | Akshara | Normal   |    06:00 | in review  | —                                     |
| Backend-41 | UserStory-16 | Contact info, About, media/links/docs, search in chat   | Akshara | Normal   |    12:00 | in review  | DB review (slot 15)                   |
| Backend-42 | UserStory-16 | Block and report a user                                 | Akshara | Normal   |    08:00 | in review  | D-22 (built on defaults), DB review   |
| Backend-43 | UserStory-17 | Message kinds: document, audio, contact, location, memory | Akshara | Normal |    14:00 | in review  | D-21 (built on default), DB review    |
| Backend-44 | UserStory-18 | Reply privately, delete many, clear / delete chat       | Akshara | Normal   |    10:00 | in review  | DB review (slot 16a)                  |
| Backend-54 | UserStory-18 | Edit a message, emoji reactions, star messages          | Akshara | Normal   |    12:00 | in review  | DB review (slot 21)                   |
| Backend-45 | UserStory-19 | Status: post, feed, privacy, 24-hour expiry             | Akshara | Normal   |    16:00 | in review  | DB review (slot 17); D-20 confirm     |
| Backend-46 | UserStory-19 | Status: views, viewers, replies into chat, live events  | Akshara | Normal   |    10:00 | ⛔ blocked | Backend-45                            |
| Backend-47 | UserStory-20 | Make / dismiss group admin, member relation, profile    | Akshara | Normal   |    06:00 | in review  | DB review (slot 18)                   |
| Backend-48 | UserStory-21 | Calls: API, LiveKit tokens, call lines, history         | Akshara | Normal   |    14:00 | in review  | DB review (slot 19); LiveKit project  |
| Backend-49 | UserStory-21 | Calls: ringing (WebSocket + high-priority push)         | Akshara | Normal   |    08:00 | in review  | DB review (slot 19a); Backend-48      |
| Backend-50 | UserStory-21 | Own LiveKit server + TURN, before launch                | Akshara | Normal   |    08:00 | ⏸ deferred | Testing on LiveKit Cloud first        |
| Backend-51 | UserStory-22 | E2EE: key directory                                     | Akshara | Normal   |    12:00 | in review  | DB review (slot 20); Mobile-38 to confirm key formats |
| Backend-52 | UserStory-22 | E2EE: encrypted messages, push without text             | Akshara | Normal   |    16:00 | ⛔ blocked | Backend-51                            |
| Backend-53 | UserStory-22 | E2EE: encrypted chat media                              | Akshara | Normal   |    08:00 | in review  | DB review (slot 20a); Backend-52 sends them |
| Backend-02 | UserStory-08 | OTP email / phone via `.env`                            | Akshara | Normal   |    14:00 | ⛔ blocked | D-3                                   |
| Backend-09 | UserStory-08 | SMS provider integration                                | Akshara | Normal   |    08:00 | ⛔ blocked | D-4, Backend-02                       |
| Backend-14 | UserStory-09 | Occasion preparation                                    | Omsai   | Normal   |    16:00 | ⛔ blocked | D-10                                  |
| Backend-16 | UserStory-10 | Built-in holidays                                       | Omsai   | Low      |    08:00 | ⛔ blocked | D-11                                  |
| Backend-17 | UserStory-11 | Fast memory search at scale                             | Omsai   | Normal   |    12:00 | todo       | DB review                             |
| Mobile-12  | UserStory-02 | Replies on capsule detail                               | —       | High     |    08:00 | todo       | Backend-25 contract                   |
| Mobile-13  | UserStory-03 | Edit date on a sealed capsule                           | —       | High     |    04:00 | todo       | Backend-27 (release together)         |
| Mobile-14  | UserStory-05 | Received tab and capsule viewer                         | —       | Normal   |    16:00 | ⛔ blocked | Backend-30 (D-16), design             |
| Mobile-15  | UserStory-05 | App Links for `/open/{token}`                           | —       | Normal   |    06:00 | ⛔ blocked | D-15, Mobile-14, release signing      |
| Mobile-16  | UserStory-05 | Push notifications (FCM)                                | —       | Normal   |    10:00 | todo       | Backend-31 contract, Firebase project |
| Mobile-17  | UserStory-06 | Capsule covers + pick cover                             | —       | Normal   |    06:00 | todo       | Backend-32 contract                   |
| Mobile-18  | UserStory-07 | Person photo upload                                     | —       | Normal   |    06:00 | todo       | Backend-33 contract                   |
| Mobile-19  | UserStory-12 | Me → Media Hub (date-grouped grid + viewer)             | —       | Normal   |    12:00 | todo       | Backend-34 contract                   |
| Mobile-20  | UserStory-12 | Media Hub: Received / Sent chips                        | —       | Normal   |    06:00 | todo       | Backend-35 contract, Mobile-19        |
| Mobile-21  | UserStory-13 | Chats tab: chat list + conversation screen              | —       | Normal   |    20:00 | ⛔ blocked | D-18, Backend-36 contract             |
| Mobile-22  | UserStory-13 | Chats: live updates, ticks, typing, offline queue       | —       | Normal   |    14:00 | ⛔ blocked | Backend-37 contract, Mobile-21        |
| Mobile-23  | UserStory-13 | Chats: photo/video/voice messages + push to chat        | —       | Normal   |    12:00 | ⛔ blocked | Backend-38 contract, Mobile-16        |
| Mobile-24  | UserStory-14 | Chats: find people, requests, group invites             | —       | Normal   |    16:00 | ⛔ blocked | Backend-39 contract, Mobile-21        |
| Mobile-25  | UserStory-15 | Me → Edit profile (name, photo, time zone, language)    | —       | Normal   |    08:00 | todo       | Backend-40 contract                   |
| Mobile-26  | UserStory-16 | Contact info screen (tap the chat name)                 | —       | Normal   |    14:00 | todo       | Backend-41 contract                   |
| Mobile-27  | UserStory-16 | Media / links / docs tabs + search in chat              | —       | Normal   |    10:00 | todo       | Backend-41 contract, Mobile-26        |
| Mobile-28  | UserStory-17 | Attach sheet (8 tiles) + documents and audio            | —       | Normal   |    12:00 | todo       | Backend-43 contract                   |
| Mobile-29  | UserStory-17 | Share contact, location, memory                         | —       | Normal   |    14:00 | todo       | Backend-43 contract, Maps API key     |
| Mobile-30  | UserStory-18 | Swipe to reply, jump to quote, multi-select delete, clear/delete chat | — | Normal |    12:00 | todo       | Backend-44 contract                   |
| Mobile-31  | UserStory-19 | Status row + full-screen viewer                         | —       | Normal   |    16:00 | todo       | Backend-46 for views, reply, live     |
| Mobile-32  | UserStory-19 | Post status, privacy, viewers list                      | —       | Normal   |    16:00 | todo       | Mobile-31; Backend-46 for viewers     |
| Mobile-33  | UserStory-12 | Multiple photos/videos in one capsule memory            | —       | Normal   |    08:00 | todo       | Existing backend memory upload contract; no backend change |
| Mobile-34  | UserStory-20 | Group info: member sheet (Message, Info, admin, remove) | —       | Normal   |    08:00 | todo       | Backend-47 (built, Postman 1p)        |
| Mobile-35  | UserStory-21 | Calls: incoming/outgoing, ringing when app is closed    | —       | Normal   |    20:00 | ⛔ blocked | Backend-48, Backend-49 contracts      |
| Mobile-36  | UserStory-21 | Calls: in-call screen, controls, group grid             | —       | Normal   |    16:00 | ⛔ blocked | Mobile-35                             |
| Mobile-37  | UserStory-21 | Calls: buttons, call lines, join, call history          | —       | Normal   |    08:00 | ⛔ blocked | Mobile-35, Mobile-34                  |
| Mobile-38  | UserStory-22 | E2EE spike: vodozemac on Android                        | —       | Normal   |    08:00 | todo       | — (can run during calls)              |
| Mobile-39  | UserStory-22 | E2EE: device keys, Olm sessions                         | —       | Normal   |    24:00 | ⛔ blocked | Mobile-38, Backend-51 contract        |
| Mobile-40  | UserStory-22 | E2EE: all message kinds, notifications, local search    | —       | Normal   |    24:00 | ⛔ blocked | Mobile-39, Backend-52/53 contracts    |
| Mobile-41  | UserStory-22 | E2EE: group keys, rotate on member change               | —       | Normal   |    16:00 | ⛔ blocked | Mobile-40                             |
| Mobile-42  | UserStory-22 | E2EE: Verify security code, key-change notices          | —       | Normal   |    08:00 | ⛔ blocked | Mobile-39                             |
| Mobile-43  | UserStory-22 | E2EE: encrypted calls                                   | —       | Normal   |    08:00 | ⛔ blocked | Mobile-36, Mobile-39, Backend-50      |
| Mobile-02  | UserStory-08 | Sign-in and OTP screens (phone part)                    | saig    | High     |    12:00 | ⛔ blocked | D-3, Backend-02 contract              |

**Backend total:** 402:00 across 38 tasks: new work (Backend-22 to Backend-54, all on Akshara) 344:00, carried over from #2611.02 58:00.
**Mobile total:** 398:00 across 33 tasks: new work (Mobile-12 to Mobile-43) 386:00, carried over Mobile-02 12:00.
**Ready to start now:** backend Backend-22, Backend-25, Backend-27, Backend-32, Backend-33, Backend-34 (no blockers); mobile Mobile-12, Mobile-13, Mobile-17, Mobile-18, Mobile-19 against the Postman examples once those BE contracts are written, and Mobile-33 can start against the existing memory upload contract. Backend-23 and Backend-24 can be built against the dev link while D-15 is decided. Chats additions (2026-12-16): Backend-41, Backend-43 and Backend-44 can start now; Backend-42 waits for D-22 and the Status tasks for D-20.

---

### UserStory-01 · Recipient opens a capsule from the email

| Summary                                                                                            | Assign To      | Priority | Milestone       | Estimate | Tags                                               |
| -------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | -------------------------------------------------- |
| `[UserStory-01] Recipient gets the capsule by email and opens it on the web, with media and reply` | Akshara Peraka | High     | MandM-Release-2 | —        | `user-story,capsules,recipient,delivery,email,web` |

**Description**

```text
As a recipient,
I want an email on the unlock day with a link that opens the capsule, with all its photos,
videos and voice notes, and lets me reply,
so that I receive the message without installing an app or creating an account.

Acceptance criteria
- On the unlock day an email arrives: "<sender> left you a message".
- The link opens a web page on any phone or computer with the sender's note and every memory,
  including its media.
- The recipient can send a reply from the page, and the sender is notified.
- An unknown or early link shows one friendly "not available" page.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Create a capsule with a photo, a video and a voice-note memory; add your own email as recipient.
2. Seal it with the unlock time a few minutes ahead.
3. The email arrives at unlock time. Click "Open your capsule".
4. The web page shows the note and all three media, and they play.
5. Send a reply: the sender's app shows the reply notification.
6. Change one character of the link: the "not available" page shows.
```

**Additional Information**

```text
Tasks under this story: Backend-22 (08:00), Backend-23 (08:00), Backend-24 (16:00). Total 32:00.
Mobile: none (the recipient uses the web page).
Blocked by: D-15 (where the page is hosted). Email goes through ZeptoMail, which is already set up.
Estimate left empty: the tasks carry the hours, and the total is over the 23:45 limit.
```

The task cards for this story follow.

#### Backend-22 · Recipient open link returns the capsule's media

| Summary                                                                              | Assign To      | Priority | Estimate | Tags                                         |
| ------------------------------------------------------------------------------------ | -------------- | -------- | -------- | -------------------------------------------- |
| `[Backend-22] Open link: include photos, videos and audio with signed download URLs` | Akshara Peraka | High     | 08:00    | `backend,capsules,recipient,media,migration` |

**Description**

```text
Goal
A recipient who opens a capsule link gets everything the sender attached, not just text.

Today
GET /open/{token} returns app_open_capsule(...) from migration 0016. Each memory has
id, title, note, occurredAt and occurredPrecision only. No media_assets rows, no cover,
no URLs. Every other screen signs URLs with StorageService.presignDownload(), but the
open endpoint never calls it.

Changes
1. New migration (next free number, 0027 at time of writing): CREATE OR REPLACE
   app_open_capsule so each memory also returns
     - coverMediaId
     - media[]: id, kind (image | video | audio), mime, width, height, durationMs,
       blurhash, and the storage keys (storageKey, thumbKey, previewKey, posterKey)
   Skip deleted media (deleted_at IS NULL) and order it stably.
   Keep SECURITY DEFINER, the delivered/opened state check and the single flat NULL answer.
2. CapsulesService.open(): after the function returns, replace every storage key with a
   signed URL (presignDownload). Never return a raw storage key to the client.
   Response per media item: url, thumbUrl, previewUrl, posterUrl (null when the key is
   null), plus the metadata above. Add urlExpiresInSeconds once at the top level.
3. Signed URL lifetime: short (e.g. 1 hour). The page re-calls GET /open/{token} to get
   fresh URLs, so a forwarded or copied URL stops working.
4. Also return the sender's avatar URL if one exists (same signing).
5. Postman: update the GET /open/{token} example in "3b · Mobile API — capsules" first
   (contract first), then build.

Acceptance criteria
- A delivered capsule with an image, a video and an audio memory returns all three with
  working URLs. Opening each URL downloads the right file.
- A token for a capsule that is not delivered still returns 404 with the same body as a
  bad token.
- The JSON has no storage_key or bucket name anywhere.
- e2e test in backend/test/capsules.api.e2e-spec.ts covers media in the open response.
```

**Steps To Reproduce** (how to test)

```text
1. Locally: create a capsule with 1 photo memory and 1 video memory, add a recipient,
   seal it with an unlock time 1 minute ahead.
2. Wait for the worker. Copy the "[dev] would send ... link:" line from the server log.
3. GET that link: memories[].media[] lists both files, each with a url.
4. Open each url in a browser: the photo and the video play/download.
5. Search the response for "storage" or the bucket name: nothing is found.
6. GET /open/<random 43 chars>: 404, same body as before.
```

**Additional Information**

```text
Depends on: nothing. Do this first; Backend-24's page needs it.
Migration: yes, one (function replacement only, no table change). Take the next slot in §4.
Files: backend/src/db/migrations/0016_recipient_opens_capsule.sql (current function),
backend/src/capsules/capsules.service.ts open(), backend/src/storage/storage.service.ts.
Not in scope: media on replies (capsule_replies.media_asset_id) needs an anonymous upload
flow; that is Backend-26.
```

---

#### Backend-23 · Send the capsule link by email (ZeptoMail) and set OPEN_LINK_BASE_URL

| Summary                                                                                         | Assign To      | Priority | Estimate | Tags                                     |
| ----------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | ---------------------------------------- |
| `[Backend-23] Capsule delivery email through MailService (ZeptoMail SMTP) + OPEN_LINK_BASE_URL` | Akshara Peraka | High     | 08:00    | `backend,worker,capsules,email,delivery` |

**Description**

```text
Goal
When a capsule unlocks, the recipient actually receives an email with a link they can open.

Today
- Email already works: MailService sends sign-in codes through ZeptoMail over SMTP
  (SMTP_HOST=smtp.zeptomail.in, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD, MAIL_FROM).
  No new provider, account or domain setup is needed for this task.
- But capsule delivery does not use it. backend/src/worker/delivery.gateway.ts send() is a stub:
  - development: logs the link and reports success (the capsule is marked delivered and the
    sender is told so, but nothing was sent)
  - production: throws "No delivery provider is configured", so every job fails and retries
  - sms / whatsapp: fails with channel_not_implemented (stays that way in this ticket)

Changes
1. Email channel: DeliveryGateway.send() for channel "email" sends through the existing
   MailService (ZeptoMail SMTP). Add MailService.sendCapsuleDelivery(...). Do not create a
   new mail client or transport.
2. The gateway needs the recipient's email and name, plus the sender's name and the capsule
   title. Pass them in DeliveryMessage; the handler's recipients query already joins
   capsule_recipients and capsules.
3. Email content (HTML + plain text):
   - Subject: "<Sender name> left you a message" (or with the capsule title)
   - Body: who it is from, the title, one "Open your capsule" button -> the link.
   - Do NOT put the sender's note or any media in the email. The link is the only way in.
4. Return the SMTP message id (nodemailer's messageId) as providerMessageId, and record the
   provider as "zeptomail" (DeliveryGateway.providerFor('email') says "resend" today; fix it).
   An SMTP error returns ok:false with the error code, so the existing retry and the
   "couldn't deliver" notice work.
5. Remove the production refusal in DeliveryGateway for the email channel when MailService
   is configured. Keep refusing if no mail transport is configured (never mark delivered
   without sending). Development with no transport keeps today's console fallback.
6. OPEN_LINK_BASE_URL: set it in the production and local env files and in
   deploy/ docs. The value is the public page from Backend-24 (decision D-15), e.g.
   https://<public domain>/open. The worker already refuses to deliver without it in
   production; keep that.
7. Push channel: leave as is unless the recipient is a registered user with a device.
   Note it in the PR; it is not required here.
8. Never log the raw link/token in production (already the rule; keep it).

Acceptance criteria
- A sealed capsule addressed to a real email address arrives in that inbox at unlock time,
  sent through ZeptoMail, and its button opens the Backend-24 page.
- An SMTP failure (e.g. wrong SMTP_PASSWORD) leaves the attempt "failed" with an error_code,
  retries next day, and the sender gets "couldn't deliver".
- A retry sends a new link, and the earlier link stops working (token rotation, existing).
- Unit tests mock MailService for success and failure; the existing worker e2e still passes.
```

**Steps To Reproduce** (how to test)

```text
1. Use the existing ZeptoMail SMTP settings in backend/.env, and set
   OPEN_LINK_BASE_URL=<Backend-24 page URL>. Restart the API and worker.
2. Create a capsule, add yourself as recipient by email, seal with unlock 2 minutes ahead.
3. Within a few minutes the email arrives: correct sender name and title, no note text.
4. Click the button: the Backend-24 page opens and shows the capsule.
5. Sender's app: Notifications shows "delivered". delivery_attempts.provider is "zeptomail".
6. Set a wrong SMTP_PASSWORD and repeat: no email, delivery_attempts row is "failed"
   with an error_code, sender sees "couldn't deliver".
```

**Additional Information**

```text
Depends on: Backend-24 for the page the link opens (the email can be built and tested against
the dev API link first). Decision D-15 for the public domain.
Mail provider: ZeptoMail over SMTP is already configured and sending sign-in codes. Check that
the production MAIL_FROM sender is allowed for this kind of email in the ZeptoMail account
(transactional mail; ZeptoMail does not allow bulk/marketing mail).
No migration.
Files: backend/src/worker/delivery.gateway.ts, backend/src/worker/capsule-delivery.handler.ts,
backend/src/mail/mail.service.ts, backend/src/config/env.schema.ts.
Related tasks: Backend-29 (fallback provider), Backend-28 (SMS/WhatsApp), Backend-31 (push for registered recipients).
```

---

#### Backend-24 · Public "open capsule" web page with a reply box

| Summary                                                                        | Assign To      | Priority | Estimate | Tags                                   |
| ------------------------------------------------------------------------------ | -------------- | -------- | -------- | -------------------------------------- |
| `[Backend-24] Public web page to open a capsule and reply (no account needed)` | Akshara Peraka | High     | 16:00    | `backend,web,capsules,recipient,reply` |

**Description**

```text
Goal
The link in the email opens a readable page, on any phone or computer, with no app and no
account: the sender's message, their photos, videos and audio, and a box to reply.

Today
The link points at GET /api/v1/open/{token}, which returns raw JSON. No web page exists.

Changes
1. A public page at <OPEN_LINK_BASE_URL>/{token}. Where it lives is decision D-15.
   Default: served by the existing Next.js app under a public route that needs no admin
   sign-in, calling GET /api/v1/open/{token} and POST /api/v1/open/{token}/reply.
2. Page content, top to bottom:
   - From <sender name> (avatar if present), capsule title, delivered date
   - The sender's note
   - Each memory, in date order: title, date (respect occurredPrecision: "1974" not
     "1 Jan 1974"), note, then its media: images inline, video and audio with
     players (use posterUrl/thumbUrl from Backend-22)
   - Reply box: text, Send, then a "Sent" confirmation. Rate-limit friendly: disable the
     button while sending.
3. Signed URLs expire (Backend-22). If a media request fails, re-fetch GET /open/{token} once
   and retry, so a page left open still works.
4. Unknown, revoked or not-yet-delivered token: one friendly "This link is not available"
   page (do not say which case it is; the API already returns a flat 404).
5. Security and privacy:
   - noindex, nofollow (meta + X-Robots-Tag); no third-party scripts or analytics.
   - Referrer-Policy: no-referrer, so the token does not leak in the Referer header.
   - The token is never written to logs or analytics.
6. Mobile first: readable on a small phone; works on desktop.
7. Copy is warm and plain; the reader may be a child or grieving.

Acceptance criteria
- Clicking the link from a delivered email shows the whole capsule with working media
  on Android Chrome, iPhone Safari and desktop Chrome.
- A reply sent from the page creates a capsule_replies row and the sender gets the
  "reply" notification (Backend-15 producer).
- The first visit sets first_opened_at; later visits do not change it (already in the
  SQL function; verify end to end).
- Bad token shows the friendly page, never a stack trace or JSON.
```

**Steps To Reproduce** (how to test)

```text
1. Deliver a capsule with text, a photo, a video and an audio memory (Backend-22, Backend-23).
2. Open the link on a phone with no app installed and not signed in: everything shows,
   the video and audio play.
3. Leave the page open past the signed URL lifetime, then play a video: it still plays.
4. Type a reply and Send: "Sent" appears. The sender's app shows the reply notification.
5. Change one character of the token in the URL: the "not available" page appears.
6. View the page source / response headers: noindex and Referrer-Policy: no-referrer
   are present; there are no third-party scripts.
```

**Additional Information**

```text
Depends on: Backend-22 (media in the response). Backend-23 sends the link that opens this page.
Decision: D-15 (where the page is hosted and on which public domain).
No migration.
Files: backend/src/capsules/capsules.controller.ts (CapsuleOpenController, @Public),
admin/ (Next.js 16, if D-15 = default). Check CORS for the page's origin if it is not
same-origin with the API.
Related tasks: Backend-25 (sender's replies list), Backend-26 (media in replies), and UserStory-05 (Android
app links for /open/{token}).
```

---

### UserStory-02 · Sender reads replies

| Summary                                                                                        | Assign To      | Priority | Milestone       | Estimate | Tags                          |
| ---------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ----------------------------- |
| `[UserStory-02] Sender reads every reply to a delivered capsule, with any photo or voice note` | Akshara Peraka | High     | MandM-Release-2 | —        | `user-story,capsules,replies` |

**Description**

```text
As a sender,
I want to read every reply my recipients send, with any photo or voice note,
so that a capsule can start a conversation rather than end one.

Acceptance criteria
- Capsule detail shows each reply: who wrote it, when, the text and any media.
- A recipient can attach one photo or voice note to a reply from the web page.
- Only the capsule's owner can read its replies.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Deliver a capsule; reply twice from the web page, once with a photo.
2. Open the capsule in the app as the sender: both replies show, newest first; the photo opens.
3. Sign in as another user in the same vault: the replies are not visible.
```

**Additional Information**

```text
Tasks under this story: Backend-25 (06:00), Backend-26 (12:00), Mobile-12 (08:00). Total 26:00.
Depends on: UserStory-01 (replies are sent from its web page).
Estimate left empty: the tasks carry the hours.
```

The task cards for this story follow.

#### Backend-25 · Sender's replies list API

| Summary                                                             | Assign To      | Priority | Estimate | Tags                       |
| ------------------------------------------------------------------- | -------------- | -------- | -------- | -------------------------- |
| `[Backend-25] GET /capsules/{id}/replies: the sender reads replies` | Akshara Peraka | High     | 06:00    | `backend,capsules,replies` |

**Description**

```text
Goal
The sender can read replies in the app. Today a reply only reaches them as notification
text (worker/notifications/capsule-replies.producer.ts); there is no endpoint to list them.

Changes
1. GET /capsules/{id}/replies, owner only (row-level security, same as GET /capsules/{id}).
   Each item: id, recipient { id, name, memberId }, body, media (url, thumbUrl, kind,
   signed like every other screen), createdAt. Newest first, cursor pagination.
2. Add replyCount to GET /capsules/{id} and the capsule list.
3. The reply notification's deepLink still opens the capsule; the app then loads this list.
4. Postman first: folder "3b · Mobile API — capsules".

Acceptance criteria
- The owner sees all replies; another user in the same vault gets 404.
- Replies with media return a working signed URL and no storage key.
- e2e test for owner, non-owner and empty list.
```

**Steps To Reproduce** (how to test)

```text
1. Deliver a capsule and post two replies through POST /open/{token}/reply.
2. As the sender: GET /capsules/{id}/replies returns both, newest first, with the recipient's name.
3. As another user: the same call returns 404.
```

**Additional Information**

```text
Depends on: nothing (replies can already be posted). No migration expected.
Files: backend/src/capsules/, backend/src/db/schema/promises.ts (capsule_replies).
```

---

#### Backend-26 · Photo or voice note in a reply

| Summary                                                                           | Assign To      | Priority | Estimate | Tags                                       |
| --------------------------------------------------------------------------------- | -------------- | -------- | -------- | ------------------------------------------ |
| `[Backend-26] Reply with one photo or voice note, uploaded by token (no account)` | Akshara Peraka | Normal   | 12:00    | `backend,capsules,replies,media,migration` |

**Description**

```text
Goal
A recipient can attach one photo or voice note to their reply from the web page.

Today
capsule_replies.media_asset_id exists, but the recipient has no session and so cannot upload:
every upload (POST /uploads) needs a signed-in user, and media_assets.memory_id and owner_id
are NOT NULL.

Changes
1. POST /open/{token}/uploads and POST /open/{token}/uploads/{id}/complete: the token is the
   credential, through a SECURITY DEFINER function that checks the capsule is delivered or
   opened. Same direct-to-storage presigned flow as /uploads.
2. Limits: image or audio only, one per reply, size cap (e.g. 15 MB image, 5 minutes audio),
   a per-token rate limit.
3. Schema: let a media asset belong to a reply instead of a memory (nullable memory_id with a
   CHECK that exactly one owner is set, or a separate reply_media table). Decide with the
   database reviewer; keep RLS intact.
4. The asset is stored in the SENDER's vault and counts against the sender's storage.
5. POST /open/{token}/reply accepts mediaId only for an asset uploaded with the same token.
6. Backend-24 page: add the attach button.

Acceptance criteria
- A reply with a photo shows the photo in Backend-25's list.
- A mediaId uploaded with another token is refused.
- Oversized or wrong-type files are refused before upload.
```

**Steps To Reproduce** (how to test)

```text
1. Open a delivered capsule's web page, attach a photo, send the reply.
2. As the sender, GET /capsules/{id}/replies: the reply has the photo.
3. Call POST /open/{tokenA}/reply with a mediaId uploaded under tokenB: refused.
```

**Additional Information**

```text
Depends on: Backend-24 (the page), Backend-25 (to see the result).
Migration: yes. Take the next slot in §4.
```

---

### UserStory-03 · Sender changes the unlock date after sealing

| Summary                                                                                                               | Assign To      | Priority | Milestone       | Estimate | Tags                      |
| --------------------------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ------------------------- |
| `[UserStory-03] Sender changes a sealed capsule's unlock date while it is still editable, and delivery moves with it` | Akshara Peraka | High     | MandM-Release-2 | —        | `user-story,capsules,bug` |

**Description**

```text
As a sender,
I want to change the unlock date of a sealed capsule while it is still editable,
so that I can fix a wrong date without cancelling and starting again.

Acceptance criteria
- Inside the editable window, a new date is saved AND the delivery moves to that date.
- After the window closes, the date cannot be changed (as today).
- A capsule that is delivering or delivered can never be rescheduled.

Note: today the backend accepts the new date but the delivery keeps the old date (a bug).
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Seal a capsule with unlock tomorrow.
2. In the app, while "Editable until" is in the future, change the date to 5 minutes from now.
3. The capsule is delivered at the new time, not tomorrow.
4. After the editable window closes, the app no longer offers "Change date".
```

**Additional Information**

```text
Tasks under this story: Backend-27 (06:00), Mobile-13 (04:00). Total 10:00.
Release Backend-27 and Mobile-13 together: the app must not offer the change before the backend moves the delivery.
```

The task cards for this story follow.

#### Backend-27 · Move the scheduled delivery when the unlock date changes

| Summary                                                                                             | Assign To      | Priority | Estimate | Tags                          |
| --------------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | ----------------------------- |
| `[Backend-27] PATCH /capsules/{id}: changing unlockAt on a sealed capsule reschedules its delivery` | Akshara Peraka | High     | 06:00    | `backend,capsules,worker,bug` |

**Description**

```text
Goal
Fix a real bug: the date and the delivery can disagree.

Today
capsule_freeze() (migration 0005) allows unlock_at to change on a sealed capsule while
now() <= editable_until. CapsulesService.update() writes the new unlock_at, but the pending
scheduled_jobs row (kind capsule delivery, created by seal()) keeps its old run_at.
Result: an earlier new date is ignored until the old run_at; a later new date makes the
worker claim the job early, fail it as "in the future" and retry a day later.

Changes
1. In update(), in the same transaction: when the capsule is sealed and unlock_at changed,
   UPDATE the pending scheduled_jobs row's run_at to the new unlock_at. If no pending job
   exists (e.g. it was cancelled), create one, exactly as seal() does.
2. The new date must be in the future; editable_until must also shrink so it never outlives
   the new unlock (same LEAST rule seal() uses).
3. Refuse with 409 if the job is already running, or the capsule is delivering/delivered.
4. Audit log entry: capsule.rescheduled with old and new dates.
5. Notifications or reminders tied to the old date move with it (check Backend-15 producers).

Acceptance criteria
- Sealed capsule, editable window open: change the date to 5 minutes ahead; it is
  delivered at the new time, not the old one.
- After the window closes: 400, as today.
- e2e test for earlier, later and refused cases.
```

**Steps To Reproduce** (how to test)

```text
1. Create and seal a capsule with unlock tomorrow. Note scheduled_jobs.run_at.
2. PATCH unlockAt to 3 minutes from now. scheduled_jobs.run_at now equals it.
3. Wait: the capsule is delivered within the worker's tick after that time.
4. Repeat with a date further out: no delivery attempt happens before the new date.
```

**Additional Information**

```text
Depends on: nothing. No migration expected.
Files: backend/src/capsules/capsules.service.ts (update, seal),
backend/src/db/migrations/0005_freezing_ghost_rider.sql (capsule_freeze),
backend/src/worker/job-queue.service.ts.
```

---

### UserStory-04 · Capsule reaches people without email, or when email is down

| Summary                                                                                             | Assign To      | Priority | Milestone       | Estimate | Tags                                     |
| --------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ---------------------------------------- |
| `[UserStory-04] Capsule is delivered by SMS or WhatsApp, and email falls back to a second provider` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,delivery,sms,whatsapp,email` |

**Description**

```text
As a sender,
I want my capsule to reach someone by SMS or WhatsApp if that is how they are reachable,
and to still arrive if the email provider is having a bad day,
so that a capsule is never lost because of one channel.

Acceptance criteria
- A recipient with preferred channel SMS or WhatsApp receives the link on that channel.
- If ZeptoMail fails, the email is sent through a second provider (Amazon SES) before the attempt is marked failed.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Add a recipient by phone with channel SMS; seal with unlock in 2 minutes: the SMS arrives with the link.
2. Repeat with WhatsApp.
3. Break the ZeptoMail SMTP password and deliver to an email recipient: it still arrives, through SES.
```

**Additional Information**

```text
Tasks under this story: Backend-28 (12:00), Backend-29 (06:00). Total 18:00.
Mobile: none.
Blocked by: D-4 (SMS provider), Backend-09 (SmsService, was BE-09), DLT and WhatsApp template approvals, an SES account.
```

The task cards for this story follow.

#### Backend-28 · SMS and WhatsApp delivery

| Summary                                               | Assign To      | Priority | Estimate | Tags                                   |
| ----------------------------------------------------- | -------------- | -------- | -------- | -------------------------------------- |
| `[Backend-28] Capsule delivery over SMS and WhatsApp` | Akshara Peraka | Normal   | 12:00    | `backend,worker,delivery,sms,whatsapp` |

**Description**

```text
Goal
Replace channel_not_implemented in DeliveryGateway with real sending.

Changes
1. sms: send through SmsService (Backend-09) using a DLT-approved capsule template (India).
2. whatsapp: send through the chosen provider's WhatsApp Business API with an approved
   template that carries the link.
3. providerFor() returns the real provider name; errors map to error_code for retries.
4. Message text: sender name + link only. Never the note or media.
5. The recipient's phone is validated when the recipient is added (E.164).

Acceptance criteria
- A test number receives the SMS and the WhatsApp message, and the link opens Backend-24.
- A provider failure leaves the attempt failed with an error_code and retries next day.
```

**Steps To Reproduce** (how to test)

```text
1. Add a recipient with your phone and preferred channel sms. Seal with unlock in 2 minutes.
2. The SMS arrives with the link; the link opens the capsule page.
3. Repeat with whatsapp.
```

**Additional Information**

```text
Depends on: Backend-09 (SmsService), D-4 (provider), Backend-24 (page).
Needs from management: DLT template for the capsule message, WhatsApp Business account and template approval.
No migration.
```

---

#### Backend-29 · Amazon SES fallback for delivery email

| Summary                                                                     | Assign To      | Priority | Estimate | Tags                            |
| --------------------------------------------------------------------------- | -------------- | -------- | -------- | ------------------------------- |
| `[Backend-29] Delivery email falls back to Amazon SES when ZeptoMail fails` | Akshara Peraka | Low      | 06:00    | `backend,worker,email,delivery` |

**Description**

```text
Goal
One provider's outage must not stop a capsule (the plan in delivery.gateway.ts comments).

Changes
1. MailService: SES transport (SMTP credentials or the AWS SDK), configured by env.
2. For capsule delivery email: try ZeptoMail; on a provider error (not a bad address), try SES.
3. Record the provider that actually sent in delivery_attempts.provider.
4. Never send twice: only fall back when the first provider clearly did not accept the message.

Acceptance criteria
- With a broken ZeptoMail SMTP password and a working SES config, the email still arrives, and
  delivery_attempts.provider is "ses".
```

**Steps To Reproduce** (how to test)

```text
1. Set a wrong SMTP_PASSWORD (ZeptoMail) and valid SES settings. Deliver a capsule: it arrives via SES.
2. Remove SES settings too: the attempt is failed and retried, as in Backend-23.
```

**Additional Information**

```text
Depends on: Backend-23. Needs an AWS account with SES out of sandbox and a verified domain. No migration.
```

---

### UserStory-05 · Recipient who has the app sees capsules sent to them

| Summary                                                                                                       | Assign To      | Priority | Milestone       | Estimate | Tags                                          |
| ------------------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | --------------------------------------------- |
| `[UserStory-05] Recipient with the app sees received capsules, opens email links in the app, and gets a push` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,capsules,recipient,push,deeplink` |

**Description**

```text
As a recipient who uses the app,
I want capsules sent to me to appear in the app and to get a push notification when one unlocks,
so that I do not depend on finding an email.

Acceptance criteria
- A signed-in user whose verified email or phone matches a recipient sees that capsule in a
  "Received" list once it is delivered, never before.
- Tapping the email link on a phone with the app opens the capsule in the app.
- A push arrives on unlock for recipients who have the app; tapping it opens the capsule.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Send a capsule to the email of a test account that is signed in on a phone.
2. Before unlock: the Received list is empty.
3. At unlock: a push arrives; tapping it opens the capsule with all its media.
4. Tap the link in the email on the same phone: the app opens the capsule.
5. Reply from the app: the sender sees it.
```

**Additional Information**

```text
Tasks under this story: Backend-30 (14:00), Backend-31 (10:00), Mobile-14 (16:00), Mobile-15 (06:00), Mobile-16 (10:00). Total 56:00.
Blocked by: D-16 (how a recipient is matched to an account), D-15 (domain for app links),
Firebase project and APNs key, release signing for app links.
Estimate left empty: the tasks carry the hours, and the total is over the 23:45 limit.
```

The task cards for this story follow.

#### Backend-30 · Received capsules for signed-in recipients

| Summary                                                      | Assign To      | Priority | Estimate | Tags                                   |
| ------------------------------------------------------------ | -------------- | -------- | -------- | -------------------------------------- |
| `[Backend-30] GET /me/received-capsules and open by session` | Akshara Peraka | Normal   | 14:00    | `backend,capsules,recipient,migration` |

**Description**

```text
Goal
Link a recipient row to a user account so a capsule shows up in that user's app.

Changes
1. Matching rule (D-16): a recipient belongs to a user when the user's VERIFIED email or phone
   equals the recipient's, or when the user opens the capsule's link while signed in and
   confirms "save to my account".
2. capsule_recipients.user_id (nullable) set by that rule; a SECURITY DEFINER function or
   policy so the recipient can read only delivered/opened capsules addressed to them.
3. GET /me/received-capsules: delivered/opened capsules, sender name and avatar, title,
   deliveredAt, openedAt, cover (Backend-32).
4. GET /me/received-capsules/{id}: same content as GET /open/{token} (Backend-22), records opening.
5. POST /me/received-capsules/{id}/reply: same as the token reply.
6. A sealed but not yet delivered capsule is never visible to the recipient, not even its title.

Acceptance criteria
- A user whose email matches a recipient sees the capsule only after delivery.
- A user with an unverified matching email sees nothing.
- e2e tests for match by email, match by "save to my account", and early access refused.
```

**Steps To Reproduce** (how to test)

```text
1. Send a capsule to an email that has an account. Before unlock: received list is empty.
2. After delivery: the capsule is in the list and opens with its media.
3. Reply from the app: the sender gets the reply.
```

**Additional Information**

```text
Blocked by: D-16 (how a recipient is matched to an account).
Migration: yes. Take the next slot in §4. Needs the database reviewer for RLS.
```

---

#### Backend-31 · Device registration and push to recipients who have the app

| Summary                                                                                          | Assign To      | Priority | Estimate | Tags                           |
| ------------------------------------------------------------------------------------------------ | -------------- | -------- | -------- | ------------------------------ |
| `[Backend-31] Device registration API + push to a registered recipient on delivery (FCM / APNs)` | Akshara Peraka | Normal   | 10:00    | `backend,worker,push,delivery` |

**Description**

```text
Goal
Recipients matched to an account (Backend-30) get a push when their capsule arrives.

Changes
0. Device registration: POST /me/devices (token, pushProvider, platform, appVersion) and
   DELETE /me/devices/{id}. The devices table exists, but there is no endpoint today, so
   no app can register for push. The app (Mobile-16) calls it after sign-in and on sign-out.
1. PushService: FCM for Android, APNs for iOS, using the devices table's push tokens.
2. On delivery, for each recipient with a user_id: send a push in addition to their channel.
   The push carries mm://received-capsules/{id}, never the token or the content.
3. Dead push tokens are removed when the provider says so.
4. Push is an extra; the email/SMS attempt still decides "delivered".

Acceptance criteria
- A matched recipient's phone shows the push; tapping it opens the capsule in the app.
```

**Steps To Reproduce** (how to test)

```text
1. Sign in on a test phone as a matched recipient. Deliver a capsule to that user.
2. The push arrives; tapping it opens the capsule.
```

**Additional Information**

```text
Depends on: Backend-30. Needs Firebase project keys and an APNs key. No migration expected:
the devices table already has device_token, push_provider, platform and failure_count.
```

---

### UserStory-06 · Capsule cover photo on Home and Calendar

| Summary                                                                                            | Assign To      | Priority | Milestone       | Estimate | Tags                                |
| -------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ----------------------------------- |
| `[UserStory-06] Each capsule shows a cover photo on Home, in the Calendar and in the capsule list` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,capsules,home,calendar` |

**Description**

```text
As a sender,
I want each capsule to show a cover photo on Home, in the Calendar and in my capsule list,
so that I can recognise it at a glance.

Acceptance criteria
- A capsule shows the cover I picked, or the first memory's cover if I picked none.
- Capsules with no media show the existing placeholder.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Create a capsule with two photo memories: Home, Calendar and the list show the first photo.
2. Choose the second photo as cover: all three places show it after refresh.
3. A capsule with no photos shows the placeholder.
```

**Additional Information**

```text
Tasks under this story: Backend-32 (06:00), Mobile-17 (06:00). Total 12:00.
Needs one migration (slot 7).
```

The task cards for this story follow.

#### Backend-32 · Capsule cover photo in Home, Calendar and lists

| Summary                                                                                          | Assign To      | Priority | Estimate | Tags                                       |
| ------------------------------------------------------------------------------------------------ | -------------- | -------- | -------- | ------------------------------------------ |
| `[Backend-32] capsules.cover_media_id + coverUrl in upcoming moments, calendar and capsule APIs` | Akshara Peraka | Normal   | 06:00    | `backend,capsules,home,calendar,migration` |

**Description**

```text
Goal
Home and Calendar show a capsule's photo. Today capsules have no cover field and these APIs
return none.

Changes
1. Migration: capsules.cover_media_id (nullable, FK media_assets, ON DELETE SET NULL).
   Allowed to change even after sealing (it is presentation, not the message): exclude it
   from capsule_freeze().
2. PATCH /capsules/{id} accepts coverMediaId; it must be media from a memory in the capsule.
3. When cover_media_id is null, fall back to the first memory's cover (by occurred_at).
4. Return coverUrl / coverThumbUrl (signed) in: GET /capsules, GET /capsules/{id},
   upcoming moments (Backend-06), calendar occurrences (Backend-11).
5. Postman examples for each changed response.

Acceptance criteria
- Upcoming moments and calendar items of type capsule include a working coverThumbUrl.
- Setting a cover from outside the capsule is refused.
```

**Steps To Reproduce** (how to test)

```text
1. Create a capsule with a photo memory. GET /moments/upcoming: the capsule item has a cover URL.
2. PATCH coverMediaId to another photo in the capsule: the cover changes everywhere.
3. PATCH coverMediaId to a photo not in the capsule: 400.
```

**Additional Information**

```text
Migration: yes. Take the next slot in §4.
Files: capsules, moments and calendar services; 0005_freezing_ghost_rider.sql (capsule_freeze).
```

---

### UserStory-07 · Add a person's photo straight from the camera or gallery

| Summary                                                                                                  | Assign To      | Priority | Milestone       | Estimate | Tags                      |
| -------------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ------------------------- |
| `[UserStory-07] User sets a person's profile photo from the camera or gallery without creating a memory` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,people,media` |

**Description**

```text
As a user,
I want to set a person's profile photo by picking or taking a picture,
so that I do not have to create a memory first.

Acceptance criteria
- On the person form I pick a photo; it uploads and becomes the avatar.
- The photo does not appear as a memory in the timeline.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Edit a person and choose a photo from the gallery; save.
2. The photo shows in the People list, person detail and the capsule person picker.
3. The timeline has no new memory.
4. Remove the photo: the placeholder returns.
```

**Additional Information**

```text
Tasks under this story: Backend-33 (08:00), Mobile-18 (06:00). Total 14:00.
Needs one migration (slot 8).
```

The task cards for this story follow.

#### Backend-33 · Direct upload for a person's profile photo

| Summary                                                                | Assign To      | Priority | Estimate | Tags                             |
| ---------------------------------------------------------------------- | -------------- | -------- | -------- | -------------------------------- |
| `[Backend-33] Upload an avatar for a person without creating a memory` | Akshara Peraka | Normal   | 08:00    | `backend,people,media,migration` |

**Description**

```text
Goal
Today members.avatar_media_id must point at an existing media asset, and every media asset
must belong to a memory (media_assets.memory_id is NOT NULL). So the only way to set a photo is
to create a memory first.

Changes
1. Uploads gain a purpose: "memory" (today) or "avatar". An avatar asset has no memory.
   Schema: make media_assets.memory_id nullable with a CHECK (purpose = 'avatar' OR memory_id
   IS NOT NULL), or a separate avatar table. Decide with the database reviewer.
2. POST /uploads with purpose avatar: image only, small size cap, thumbnail generated.
3. PATCH /members/{id} with avatarMediaId accepts an avatar asset from the same vault.
4. Avatar assets never appear in the timeline, search or memory counts.
5. Replacing an avatar soft-deletes the old asset.
6. Optional, same pattern: users/me avatar if it has the same limitation.

Acceptance criteria
- A member's photo can be set with two calls (upload, then PATCH), no memory created.
- GET /members/{id} returns a working avatarUrl.
- The timeline and memory counts are unchanged.
```

**Steps To Reproduce** (how to test)

```text
1. POST /uploads purpose avatar, upload a JPEG, complete it.
2. PATCH /members/{id} with that avatarMediaId. GET the member: avatarUrl works.
3. GET the timeline: no new memory.
```

**Additional Information**

```text
Migration: yes. Take the next slot in §4.
Files: backend/src/archive/ (uploads), backend/src/people/members.service.ts (assertMedia),
backend/src/db/schema/archive.ts.
```

---

### UserStory-12 · Media Hub: every photo and video from my memories, by date

| Summary                                                                                               | Assign To      | Priority | Milestone       | Estimate | Tags                       |
| ----------------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | -------------------------- |
| `[UserStory-12] User sees all photos and videos shared in memories in one Media Hub, grouped by date` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,media,profile` |

**Description**

```text
As a user,
I want one place where every photo and video I have shared through my memories is kept, grouped by date,
so that I can find a picture without opening each memory.

Acceptance criteria
- The Me page has a new row "Media Hub", directly below "Change username".
- Media Hub shows the photos and videos from my memories as a grid, grouped under date headers
  (newest first), e.g. "Today", "Yesterday", "Fri, 6 Dec 2026".
- Filter chips: All · Photos · Videos.
- A video tile shows a play badge and its length.
- Tapping a tile opens it full screen; swiping moves to the next item; "Go to memory" opens the memory it came from.
- A new photo or video added to a memory appears in Media Hub without any extra step.
- Deleted memories and deleted media disappear from Media Hub.
- Profile photos (Backend-33), capsule-only media and reply media do not appear.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Create a memory today with 2 photos and 1 video. Open Me -> Media Hub: the 3 items are under "Today".
2. Create a memory with a photo taken last month: it appears under that date.
3. Tap Videos: only the video remains. Tap it: it plays full screen.
4. Tap "Go to memory": the right memory opens.
5. Delete the first memory: its 3 items are gone from Media Hub.
6. Set a person's profile photo: it does not appear in Media Hub.
```

**Additional Information**

```text
Tasks under this story: Backend-34 (10:00), Backend-35 (08:00), Mobile-19 (12:00), Mobile-20 (06:00). Total 36:00.
Backend-35 / Mobile-20 add Received and Sent: photos and videos that travelled in delivered capsules.
Open decision D-17 (whose media is shown). Built with the default until it is answered.
May need one migration (slot 11) for an index; check EXPLAIN first.
```

The task cards for this story follow. The mobile card is Mobile-19, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-34 · Media Hub API: memory photos and videos grouped by date

| Summary                                                                                      | Assign To      | Priority | Estimate | Tags                    |
| -------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | ----------------------- |
| `[Backend-34] Media Hub API: list memory photos and videos by date, with filters and paging` | Akshara Peraka | Normal   | 10:00    | `backend,media,profile` |

**Description**

```text
Goal
One endpoint that lists every photo and video attached to the caller's memories, newest first,
with the date each one belongs to, so the app can show them grouped by date.

API
GET /api/v1/media?type=all|photo|video&cursor=&limit=60   (default 60, max 120)
-> 200 {
     "items": [
       { "id": "...", "type": "photo", "date": "2026-12-06",
         "capturedAt": "2026-12-06T09:12:00Z", "createdAt": "2026-12-06T10:00:00Z",
         "thumbnailUrl": "...", "url": "...", "width": 3024, "height": 4032,
         "durationSeconds": null,
         "memory": { "id": "...", "title": "Aarav's first day at school" } }
     ],
     "nextCursor": "..."
   }
GET /api/v1/media/summary   -> { "total": 412, "photos": 380, "videos": 32 }

Rules
- Sources: media_assets that belong to a memory, upload complete, not deleted, and whose memory
  is not deleted. Never avatars (Backend-33), reply media (Backend-26) or capsule-only media.
- date = captured_at in the user's timezone (users.timezone); if captured_at is missing, created_at.
- Order: date desc, then captured/created time desc, then id. Keyset cursor on those values.
- url and thumbnailUrl are short-lived signed URLs, the same way memory detail returns them.
- Row-level security decides what is visible. No owner id from the request.
- Scope (D-17): default = every memory the caller can read (own and shared vaults).

Acceptance criteria
- Paging returns every item exactly once, also when several items share a timestamp.
- type=video returns only videos; durationSeconds is set for videos.
- User A never sees user B's media, or media from a vault they were removed from.
- An avatar uploaded with Backend-33 never appears.
- 60 items in under 300 ms with 10,000 media assets (EXPLAIN ANALYZE on seed data).
- Postman examples for both endpoints.
```

**Steps To Reproduce** (how to test)

```text
1. Create two memories (today: 2 photos + 1 video; last month: 1 photo with captured_at last month).
2. GET /media: 4 items, today's first, each with date, memory and working URLs.
3. GET /media?type=video: 1 item with durationSeconds.
4. GET /media?limit=2, then the nextCursor: 4 distinct items over two pages.
5. Delete the first memory. GET /media: only last month's photo.
6. Upload a person avatar (Backend-33). GET /media: it is not listed.
7. As another user: GET /media returns items [].
8. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: D-17 (the default applies until answered). Backend-33 (media_assets.purpose) if it merges
first; otherwise filter on memory_id IS NOT NULL.
Migration: only if EXPLAIN shows an index is needed, e.g. on media_assets
(vault_id, coalesce(captured_at, created_at) desc, id). Take slot 11 in §4.
Files: backend/src/archive/, backend/src/db/schema/archive.ts (media_assets.captured_at).
[UserStory-12]
```

---

#### Backend-35 · Media Hub: Received and Sent (photos and videos that travelled in capsules)

| Summary                                                                                                  | Assign To      | Priority | Estimate | Tags                            |
| -------------------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | ------------------------------- |
| `[Backend-35] Media Hub: source=received\|sent lists photos and videos from delivered capsules, by date` | Akshara Peraka | Normal   | 08:00    | `backend,media,capsule,profile` |

**Description**

```text
Goal
Media Hub also keeps the photos and videos that went through capsules, grouped by date like the rest:
- Received: photos and videos inside capsules delivered to me.
- Sent: photos and videos I sent in capsules that have been delivered.

API (additive to Backend-34; no parameter means exactly the old behaviour plus received files under "All")
GET /api/v1/media?source=all|received|sent&type=all|photo|video&cursor=&limit=60
GET /api/v1/media/summary?source=all|received|sent   -> { total, photos, videos }
Each item gains:
  "origin":  "vault" | "received"
  "capsule": { "id": "...", "title": "For Mom" } | null
     received -> the capsule it arrived in (open it with GET /me/received-capsules/{id};
                 the memory is in the sender's vault, so "Go to memory" does not apply)
     vault    -> the latest delivered capsule I sent it in, or null

Rules
- Received: capsule_recipients.user_id = me (linked after delivery, Backend-30), capsule state
  delivered or opened, media of the capsule's memories, purpose = 'memory', not deleted.
  Never a sealed capsule before its date, never avatars or reply media.
  Read through a SECURITY DEFINER function (the files are in the sender's vault; RLS hides them).
- Sent: memories in my vaults that are in a capsule I own with state delivered or opened.
  Sealed capsules waiting for their date are not "sent" yet.
- All: my vault files plus received files, each file once (a file I see through a shared vault
  AND received is shown once, as a vault file).
- date, order and keyset cursor exactly as Backend-34; type combines with source.

Acceptance criteria
- source=received lists only files from capsules delivered to me, with the capsule.
- source=sent lists only files I sent in delivered capsules, with the capsule.
- A capsule not yet delivered adds nothing to either tab.
- source=all shows each file once; paging returns every item exactly once in every source.
- summary?source= matches the list for each source.
- Postman examples for the new parameters.
```

**Steps To Reproduce** (how to test)

```text
1. User A creates a memory with 1 photo + 1 video and sends it in a capsule to user B (verified email).
2. Deliver it (or wait for the date). As B: GET /media?source=received -> the 2 items, capsule set.
3. As A: GET /media?source=sent -> the same 2 items, capsule set.
4. A seals a second capsule for next year: it appears in neither tab.
5. As B: GET /media -> received items are included, nothing twice.
6. GET /media/summary?source=received and ?source=sent match the lists.
7. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: Backend-34 (Media Hub), Backend-30 (capsule_recipients.user_id).
Migration: 0035_media_hub_capsules, function app_received_media() only. Slot 12 in §4.
Files: backend/src/archive/media-hub.service.ts, archive.dto.ts, archive.controller.ts,
backend/test/media-hub.e2e-spec.ts.
[UserStory-12]
```

---

### UserStory-13 · Chats: message family like on WhatsApp

| Summary                                                                                         | Assign To      | Priority | Milestone       | Estimate | Tags                     |
| ----------------------------------------------------------------------------------------------- | -------------- | -------- | --------------- | -------- | ------------------------ |
| `[UserStory-13] User chats with family 1-to-1 and in groups, with photos, voice notes and ticks` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,chat,mobile` |

**Description**

```text
As a user,
I want to chat with my family inside MandM, like on WhatsApp,
so that the conversations around our memories and capsules stay in the same place as them.

Acceptance criteria
- The Chats tab in the bottom navigation (today "Coming soon", D-7) lists my chats, newest message first,
  with the other person's or group's photo, name, last message preview, time and an unread count.
- I can start a 1-to-1 chat with someone allowed by D-18, and create a group with a name and photo.
- In a chat: text messages, photos, videos and voice notes; reply to a message; delete for me /
  delete for everyone (within the D-18 window).
- Ticks like WhatsApp: one grey tick = sent to the server, two grey = delivered to the phone,
  two blue = read. In a group, blue only when everyone has read it.
- New messages appear instantly while the chat is open; "typing…" and "online" / "last seen" show at the top.
- A new message when the app is closed arrives as a push notification that opens the chat.
- Messages written offline are sent when the phone is back online, in order, never twice.
- Mute a chat; leave a group; an admin can add and remove group members.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A and B (allowed by D-18) open Chats -> New chat -> each other. A sends "Hi": one tick, then two.
2. B opens the chat: A's ticks turn blue. B types: A sees "typing…".
3. B sends a photo and a voice note: A sees and plays them.
4. A turns on airplane mode, sends 3 messages, turns it off: B gets all 3, in order, once.
5. App closed on B: A sends a message, B gets a push; tapping it opens the chat.
6. A creates a group with B and C; C leaves; A removes B; the group shows who left/was removed.
7. A deletes a message for everyone within the window: B sees "This message was deleted".
```

**Additional Information**

```text
Tasks under this story: Backend-36 (16:00), Backend-37 (14:00), Backend-38 (10:00),
Mobile-21 (20:00), Mobile-22 (14:00), Mobile-23 (12:00). Total 86:00.
Blocked by decision D-18 (who can chat, groups, end-to-end encryption, delete window).
New infrastructure: Redis on the server (real-time fan-out between API instances), see Backend-37.
Out of scope for this story: voice and video calls, Status (24-hour stories; now UserStory-19),
message search (search inside one chat is now in UserStory-16),
chat backup/export, disappearing messages.
```

The task cards for this story follow. The mobile cards are Mobile-21 to Mobile-23, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-36 · Chats: data model and REST API (1-to-1 and groups)

| Summary                                                                                      | Assign To      | Priority | Estimate | Tags           |
| -------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | -------------- |
| `[Backend-36] Chats: conversations, members, messages, receipts with RLS, and the REST API` | Akshara Peraka | Normal   | 16:00    | `backend,chat` |

**Description**

```text
Goal
Store chats and messages safely and expose everything the chat screens need over REST.
Real-time delivery is Backend-37; media and push are Backend-38.

Data (migration slot 13)
- conversations: id, kind (direct | group), title, avatar_media_id, created_by, created_at,
  last_message_at. A direct chat is unique per pair of users.
- conversation_members: conversation_id, user_id, role (admin | member), joined_at, left_at,
  muted_until, last_read_message_id, last_delivered_message_id.
- messages: id (uuid v7, so ids sort by time), conversation_id, sender_id, client_id (unique per
  sender: a retry never creates a second message), kind (text | photo | video | voice | system),
  body (max 4,000 characters), media_id, reply_to_id, created_at, edited_at, deleted_at,
  deleted_for_everyone.
- message_hidden (user_id, message_id) for "delete for me".
- RLS: a user reads a conversation and its messages only while a live member (left_at IS NULL);
  after leaving, only messages up to left_at. Never by an id from the request alone.

API (all under /api/v1, signed-in user)
GET    /chats?cursor=&limit=30              -> list: id, kind, title, avatarUrl, lastMessage
                                               {preview, kind, senderName, at}, unreadCount, muted
POST   /chats/direct        { userId }      -> 201 (or 200 with the existing chat)
POST   /chats/groups        { title, memberIds[], avatarMediaId? }
PATCH  /chats/{id}          { title?, avatarMediaId? }          (group admin)
POST   /chats/{id}/members  { userIds[] }   DELETE /chats/{id}/members/{userId}   (admin, or self = leave)
PATCH  /chats/{id}/mute     { until | null }
GET    /chats/{id}/messages?before=&limit=50 -> newest first, keyset on id
POST   /chats/{id}/messages { clientId, kind, body?, mediaId?, replyToId? } -> 201 message (idempotent on clientId)
POST   /chats/{id}/read     { upToMessageId }   POST /chats/{id}/delivered { upToMessageId }
DELETE /messages/{id}?for=me|everyone       (everyone: sender only, within the D-18 window)
GET    /chats/contacts?q=                   -> people I may start a chat with (D-18)
Each message carries status for the sender: sent | delivered | read (group: the lowest across members).
System messages for "A created the group", "B left", "A removed C".

Acceptance criteria
- A non-member gets 404 for a chat and all its messages, including through a guessed id.
- Sending the same clientId twice returns the same message, once.
- Paging returns every message exactly once; unread counts match the read pointer.
- Delete for everyone blanks the body and media for all; after the window it is 409.
- Rate limit: 30 messages per 10 s per user; body over 4,000 characters is 400.
- e2e for all of the above; Postman examples for every endpoint.
```

**Steps To Reproduce** (how to test)

```text
1. As A: POST /chats/direct {userId: B}. Again: the same chat id.
2. POST /chats/{id}/messages with clientId X twice: one message.
3. As B: GET /chats shows unreadCount 1; POST /chats/{id}/read; A's message status becomes read.
4. As C (not a member): GET /chats/{id}/messages -> 404.
5. Group: create with B and C, C leaves; C can no longer read new messages.
6. npm run test:e2e: all green.
```

**Additional Information**

```text
Depends on: D-18. Migration slot 13 (tables + policies), needs the database reviewer.
Files: new backend/src/chats/ module; backend/src/db/schema/chats.ts.
[UserStory-13]
```

#### Backend-37 · Chats: real-time delivery, ticks, typing, online / last seen

| Summary                                                                                              | Assign To      | Priority | Estimate | Tags                    |
| ---------------------------------------------------------------------------------------------------- | -------------- | -------- | -------- | ----------------------- |
| `[Backend-37] Chats: WebSocket gateway for new messages, receipts, typing and presence (with Redis)` | Akshara Peraka | Normal   | 14:00    | `backend,chat,realtime` |

**Description**

```text
Goal
Messages, ticks and "typing…" arrive instantly while the app is open, as on WhatsApp.

Design
- WebSocket endpoint wss://<api>/api/v1/ws, authenticated with the access token on connect;
  the socket is closed when the token expires (the app reconnects with a fresh one).
- Server -> client events: message.new, message.deleted, receipt (delivered/read up to id),
  typing {chatId, userId}, presence {userId, online, lastSeenAt}, chat.updated (members, title).
- Client -> server events: typing {chatId}, delivered {chatId, upToMessageId}, read {...}.
  Sending a message stays on REST (Backend-36), so it is idempotent and works without a socket.
- Fan-out across several API instances through Redis pub/sub (new: Redis in docker-compose and
  on the server). Presence kept in Redis with a short TTL; last_seen_at stored on users.
- Only members of a chat receive its events; presence only to people who share a chat with me.
- On reconnect the app calls GET /chats/{id}/messages?after= to catch up; nothing is lost if
  the socket was down.

Acceptance criteria
- Two clients on two API instances: a message sent on one appears on the other in under 1 s.
- Typing shows for 5 s after the last typing event.
- A user who shares no chat with me never receives my presence.
- Load: 1,000 open sockets on one instance without errors (k6 or artillery script committed).
- e2e with two socket clients; Postman (or a script) showing the event payloads.
```

**Steps To Reproduce** (how to test)

```text
1. Connect A and B with their tokens. A sends a message (REST): B gets message.new.
2. B sends read: A gets receipt read.
3. B sends typing: A gets typing; it stops after 5 s.
4. Disconnect B: A gets presence offline with lastSeenAt.
5. Connect C (no shared chat): C receives nothing about A or B.
```

**Additional Information**

```text
Depends on: Backend-36. New infrastructure: Redis (docker-compose for dev, managed or container on the server).
Packages: @nestjs/websockets + @nestjs/platform-ws (or socket.io), ioredis.
[UserStory-13]
```

#### Backend-38 · Chats: photos, videos, voice notes and push notifications

| Summary                                                                                   | Assign To      | Priority | Estimate | Tags                 |
| ----------------------------------------------------------------------------------------- | -------------- | -------- | -------- | -------------------- |
| `[Backend-38] Chats: media and voice messages via the upload pipeline, and push for new messages` | Akshara Peraka | Normal   | 10:00    | `backend,chat,media` |

**Description**

```text
Goal
Send photos, videos and voice notes in a chat, and notify members who are not in the app.

Media
- POST /uploads gains purpose "chat" with chatId (as Backend-33 did for avatars): photo, video
  or voice; limits photo 16 MB, video 100 MB, voice 15 minutes. Stored under chat/<chatId>/ and
  charged to the sender's storage quota.
- A chat file is readable only by members of that chat (RLS); never in Media Hub, timeline or search.
- Messages return signed url/thumbnailUrl, width, height, durationSeconds.
- Delete for everyone also deletes the file.

Push (reuses Backend-31 PushService)
- New message -> push to every member except the sender who is not connected and has not muted
  the chat: title = sender (or "Sender @ Group"), body = text preview or "📷 Photo" / "🎤 Voice message".
- Deep link mm://chats/{chatId}. Collapsed per chat (one notification updated, not one per message).
- Badge = total unread across chats.

Acceptance criteria
- A non-member cannot get a chat file's URL (404).
- Chat files never appear in GET /media, the timeline or search.
- Muted chat: no push; unmuted: push within 5 s.
- e2e for upload, access, delete and push selection (fake push provider).
```

**Steps To Reproduce** (how to test)

```text
1. A uploads a photo with purpose chat, sends it: B sees it; C (not a member) gets 404 for its URL.
2. A records a 30 s voice note: B gets durationSeconds 30 and can play it.
3. B's app closed: A sends text -> B gets a push that opens the chat. B mutes: no more pushes.
4. GET /media for A and B: the chat photo is not there.
```

**Additional Information**

```text
Depends on: Backend-36, Backend-31 (push), Backend-33 (upload purposes).
May extend migration slot 13 (media_assets.purpose 'chat' + policy) if built in the same release.
Changes under D-24 (UserStory-22): for end-to-end encrypted messages see Backend-52.
[UserStory-13]
```

---

### UserStory-14 · Find people by username and chat after they accept, like Instagram

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-14] User finds anyone by username, sends a chat request, and chats once it is accepted; family chats directly` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,mobile` |

**Description**

```text
As a user,
I want to find anyone on MandM by their username and ask to chat with them,
so that I can talk to friends and relatives outside my family vaults, while only people I accept can message me.

Rules (D-19)
- Family who share a vault with me chat directly (no request), as today (D-18).
- Anyone else: I search their username and tap "Request". They see it under Requests and can
  Accept or Delete. Until they accept, neither of us can message, and I see "Requested".
- The request has no message. After Accept, a 1-to-1 chat opens for both of us.
- One open request per pair. Not accepted = still open; the sender is never told.
- Groups work like Instagram (see Backend-39).

Acceptance criteria
- Search by username finds any user; email, phone and vault data are never shown.
- A stranger cannot message me until I accept; family can, without a request.
- After I accept, both of us can chat and add each other to groups.
```

**Additional Information**

```text
Tasks: Backend-39, Mobile-24. Decision: D-19. Builds on UserStory-13.
```

---

#### Backend-39 · Find people by username, chat requests and group invites

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-39] Chats: user search by username, chat requests (send, accept, delete, cancel) and group invites, like Instagram` | Akshara Peraka | Normal | 14:00 | `backend,chat,users` |

**Description**

```text
Goal
Let anyone find anyone by username and start a chat only after the other person accepts (D-19).
Family (shared vault) and verified email/phone contacts keep chatting directly (D-18).

Who can chat directly ("allowed")
- shares a live vault with me, or
- verified email/phone invite (existing POST chats/direct), or
- accepted chat request in either direction ("connected").
Everyone else needs a request.

Search
- GET /users/search?q=&limit=&cursor= (q at least 2 chars, case-insensitive prefix match on username;
  limit default 20, max 50; keyset cursor)
  -> { items: [{ id, username, name, avatarUrl, relation }], nextCursor }
  relation: family | connected | requested (I sent, still open) | incoming (they sent) | none
- Never returns email, phone, vaults or counts. Leaves out me.
- Rate limited per user (anti-scraping), e.g. 60 requests/min -> 429.

Chat requests (no message, D-19)
- POST /chat-requests { userId }
  - relation family/connected -> 200 { chat } (opens or reopens the direct chat; no request made)
  - they already sent me one -> accepts it -> 200 { chat }
  - I already have an open one to them -> 409 (one open request per pair)
  - otherwise -> 201 { request: { id, user{id,username,name,avatarUrl}, createdAt } }
- GET /chat-requests?box=incoming|sent&limit=&cursor= -> paged, newest first.
  incoming leaves out requests I deleted.
- GET /chat-requests/count -> { incoming } (for the badge on the Chats tab).
- POST /chat-requests/{id}/accept (recipient) -> { chat }: marks both "connected", creates/reopens
  the direct chat. The sender's chat list gets it too.
- DELETE /chat-requests/{id}
  - recipient: hides it from their Requests; the sender is NOT told and still sees "Requested"
    (stays open, D-19); the sender cannot send another one. If the recipient later requests the
    sender, that accepts the open one.
  - sender: cancels it (to confirm: may the sender send again after cancelling?).
- No expiry (D-19: stays open until accepted).

Group chats (like Instagram, to confirm)
- POST /chats/groups and POST /chats/{id}/members:
  - allowed people (family/connected) are added directly, as today;
  - anyone else gets a group invite instead: it appears in their Requests (type "group",
    with group name and who added them); they see no messages until they Accept; Delete is silent.
  - response lists who was added and who was invited.
- POST /chat-requests/{id}/accept on a group invite joins the group (join window starts now).

Changes to existing endpoints
- POST /chats/direct { userId } also allowed when connected; for anyone else -> 403
  (the app sends a request instead).
- GET /chats/contacts includes connected users.
- Sending a message in a direct chat checks "allowed" (a stranger can never write first).

Live updates and push (reuse Backend-37/31)
- WS events: chat_request.created (to recipient), chat_request.accepted (to sender, with chatId).
- Push: "{name} wants to chat" -> mm://chat-requests; "{name} accepted your request" -> mm://chats/{id}.
  Never push when the recipient deletes.

Data (migration slot 14)
- chat_requests: id, kind (direct|group), from_user, to_user, chat_id (group only), status
  (open|accepted|cancelled), hidden_by_recipient, created_at, decided_at;
  unique open request per (kind, from_user, to_user, chat_id); RLS: only the two users.
- chat_connections (user_a < user_b, created_at), or derived from accepted requests.
- Index on lower(users.username) text_pattern_ops for prefix search.

Acceptance criteria
- Search finds any user by username prefix; never leaks email, phone or vaults.
- A stranger cannot open a chat or send a message without an accepted request (403).
- Family chat directly with no request.
- Second request to the same person while open -> 409. Deleted request still shows "requested"
  for the sender and no notification is sent.
- Accept creates the chat for both and sends chat_request.accepted + push.
- Group invite: invitee sees nothing of the group until Accept.
- e2e for every rule above; search under 200 ms with 100,000 users.
```

**Steps To Reproduce** (how to test)

```text
1. A and B share no vault. A searches "b_user" -> B with relation none.
2. A POST /chat-requests {B} -> 201. A again -> 409. A POST /chats/direct {B} -> 403.
3. B GET /chat-requests?box=incoming -> A's request; B accepts -> chat for both; A gets WS + push.
4. C requests B; B deletes it -> C still sees relation "requested", gets no notification, cannot resend.
5. A and D share a vault: A POST /chat-requests {D} -> 200 { chat } with no request.
6. A creates a group with D (family) and E (stranger): D is a member; E has a group invite and
   gets 404 on the group's messages until accepting.
```

**Additional Information**

```text
Depends on: Backend-36, Backend-37 (events), Backend-31 (push). Decision: D-19.
Recommended, not decided by the lead: blocking and reporting (POST/DELETE /users/{id}/block),
because anyone can now find anyone. Ask the lead before building.
[UserStory-14]
```

---

### UserStory-15 · Edit my profile: name, photo, time zone, language

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-15] User edits their own profile: display name, profile photo, time zone and language` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,profile,users` |

**Description**

```text
As a user,
I want to change my name, my profile photo, my time zone and my language from the Me page,
so that family see the right name and photo in vaults, chats and search, and dates and
countdowns are right where I live.

Today the name comes from sign-up (or the email's first part), there is no way to set my own
photo, and the time zone stays Asia/Kolkata. Username already has its own screen (MOB-03).

Acceptance criteria
- I can change my name, set, replace or remove my photo, and pick a time zone and a language.
- Others see the new name and photo everywhere it is shown (chats, search, vault members).
- Email and phone cannot be changed here (they need verification, D-3).
```

**Additional Information**

```text
Tasks: Backend-40, Mobile-25. No decision needed.
```

---

#### Backend-40 · Update profile API

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-40] Users: PATCH /users/me to update name, profile photo, time zone and language` | Akshara Peraka | Normal | 06:00 | `backend,users,profile` |

**Description**

```text
Goal
Let a signed-in user change their own profile. Only the fields sent change.

API
- PATCH /users/me { name?, avatarMediaId?, timezone?, locale? }  (at least one field)
  -> 200 with the same body as GET /users/me:
     { id, email, username, name, plan, timezone, locale, avatarUrl, createdAt,
       usernameChangedAt, usernameChangeableAt }
- GET /users/me now also returns locale.

Fields
- name: trimmed, repeated spaces collapsed, 1..200 characters, no control characters
  (newline, tab, NUL).
- avatarMediaId: a photo the caller uploaded with POST /uploads { purpose: "avatar" }
  (Backend-33 flow): image, not deleted, owned by the caller. Memory photos and other
  people's files are refused. null removes the photo.
- timezone: an IANA zone such as Asia/Kolkata or UTC that PostgreSQL knows.
  Abbreviations (IST) and offsets (+05:30) are refused: they don't follow daylight saving.
- locale: a language tag such as en-IN or hi-IN.

Errors
- 422 { message: "Validation failed", errors: [{ field, message }] } for any bad field, an
  empty body, or a field that is not allowed here (email, phone, plan, username: username
  stays on PATCH /users/me/username).
- 401 without a session.

Rules
- Row-level security (users_update) limits the change to the caller's own row; the
  service writes only these four columns, never plan, quota, email or phone.
- Every real change is audit-logged as user.profile_updated with old and new values;
  saving the same values writes nothing.
- No migration: the users columns and the users_update policy already exist.

Acceptance criteria
- Each field can be changed alone; the others stay as they were.
- Refused values change nothing.
- Other users see the new name and photo (search, chats).
- e2e covers every rule above.
```

**Steps To Reproduce** (how to test)

```text
1. PATCH /users/me { name: "  Ria   Sharma " } -> 200, name "Ria Sharma"; GET /users/me shows it.
2. POST /uploads { purpose: "avatar", ... }, finish the upload, then PATCH { avatarMediaId } -> 200
   with avatarUrl. PATCH { avatarMediaId: null } -> avatarUrl null.
3. PATCH { avatarMediaId: <a memory photo or someone else's avatar> } -> 422.
4. PATCH { timezone: "America/New_York" } -> 200; { timezone: "IST" } -> 422.
5. PATCH { locale: "hi-IN" } -> 200; { locale: "english" } -> 422.
6. PATCH {} -> 422; PATCH { email: "x@y.com" } -> 422; no token -> 401.
7. Another user searches your username (GET /users/search) -> sees the new name.
8. audit_logs has user.profile_updated rows with old and new values.
```

**Additional Information**

```text
Built: backend/src/users (users.dto.ts updateProfileSchema, users.service.ts updateProfile,
users.controller.ts PATCH me); e2e backend/test/profile.e2e-spec.ts.
Depends on: Backend-33 (avatar uploads). No migration.
[UserStory-15]
```

---

### UserStory-16 · Contact info: tap the name at the top of a chat, like WhatsApp

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-16] User taps the name at the top of a 1-to-1 chat and sees the contact info screen: photo, about, shared media, links and docs, search, mute, block and report` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,mobile` |

**Description**

```text
As a user,
I want to tap the name and photo at the top of a chat and see that person's details and everything we shared,
so that I can find an old photo, link or document, search the chat and manage the chat (mute, block) in one place, as on WhatsApp.

Today: the header (photo, name, "last seen") opens Group info for groups only. In a 1-to-1 chat it does nothing.

Acceptance criteria
- Tapping the photo or name in a 1-to-1 chat opens Contact info:
  large photo (tap = full screen), name, @username, online / last seen, and their About line
  (a short text they set on their profile, like "Don't promise, just prove it").
- A row of buttons under the name: Search (search inside this chat) and Mute.
  Voice call, Video call and Pay from the WhatsApp screen are NOT in this story (no calls, no payments).
- "Media, links and docs" with the total count and a strip of the latest thumbnails; tapping it
  opens a screen with three tabs: Media, Links, Docs.
- Manage storage: the size of the files in this chat.
- Notifications: mute for 8 hours / 1 week / always, or unmute.
- Media visibility: save photos and videos from this chat to the phone's gallery (on / off, default off).
- Groups in common, each opening the group.
- Clear chat (UserStory-18), Block @username and Report @username at the bottom (block and report: D-22).
- No "Encryption" row: chats are encrypted in transit and at rest, not end-to-end (D-18), and the
  screen must not claim otherwise.
- Group info (already built) gains the same "Media, links and docs" row and Search.
- I can set my own About text on Me -> Edit profile.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A sets About "Don't promise, just prove it" on Edit profile.
2. B opens the chat with A and taps A's name: Contact info shows A's photo, name, @username,
   last seen and the About line.
3. Tap the photo: it opens full screen.
4. The chat has 3 photos, 1 link and 1 PDF: "Media, links and docs 5"; each tab lists the right items;
   tapping a link opens the browser; "Show in chat" jumps to the message.
5. Search "birthday": matches are highlighted in the chat, with up/down to move between them.
6. Mute for 8 hours: no push from A for 8 hours. Groups in common lists the group A and B are both in.
7. Block A (after D-22): A cannot message or request B; A no longer sees B's photo, About, last seen or Status.
```

**Additional Information**

```text
Tasks under this story: Backend-41 (12:00), Backend-42 (08:00), Mobile-26 (14:00), Mobile-27 (10:00). Total 44:00.
Block and report wait for decision D-22. Everything else can start now.
Design: the WhatsApp contact info screenshot from the lead (2026-12-16), in the MandM look.
```

The task cards for this story follow. The mobile cards are Mobile-26 and Mobile-27, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-41 · Contact info API: profile, About, shared media / links / docs, search in a chat

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-41] Chats: contact info endpoint, About on the profile, media/links/docs lists per chat, search inside a chat, jump to a message` | Akshara Peraka | Normal | 12:00 | `backend,chat,users` |

**Description**

```text
Goal
Everything the Contact info screen and the "Media, links and docs" screen need, plus search inside a chat.

About (extends Backend-40)
- users.about (text, 0..139 characters, nullable) and users.about_updated_at.
- PATCH /users/me accepts { about } (null or "" clears it); GET /users/me returns it.

Contact info
GET /chats/{id}/info   (member of the chat; direct chats only, groups keep GET /chats/{id})
-> {
     user: { id, name, username, avatarUrl, avatarFullUrl, about, aboutUpdatedAt,
             online, lastSeenAt, relation: family | connected },
     muted, mutedUntil,
     counts: { media, links, docs },
     latestMedia: [ up to 8 { messageId, kind, thumbnailUrl } ],
     storageBytes,                      // total size of non-deleted files in this chat
     commonGroups: [ { id, title, avatarUrl, memberCount } ],
     blocked: { byMe, byThem }          // filled once Backend-42 is in; false until then
   }
- Presence and About follow the same rule as presence today: only people who share a chat with me.
- A user who blocked me (Backend-42): about, avatar, online and lastSeenAt are null.

Media, links and docs (works for direct chats and groups)
GET /chats/{id}/media?type=media|links|docs&cursor=&limit=50
- media: photo and video messages, newest first, grouped by month on the app side:
  { messageId, kind, url, thumbnailUrl, width, height, durationSeconds, createdAt, senderId }
- links: text messages that contain a URL:
  { messageId, url, domain, text (the message, trimmed), createdAt, senderId }
  URLs are extracted when the message is sent and stored in messages.links (text[]); backfill
  existing messages in the migration.
- docs: document messages (Backend-43): { messageId, fileName, mimeType, sizeBytes, url, createdAt }.
- Respects "delete for me", "delete for everyone", clear chat (Backend-44) and the membership window.

Search inside a chat
GET /chats/{id}/messages/search?q=&cursor=&limit=30   (q at least 2 characters)
-> { items: [ { messageId, snippet, createdAt, senderId } ], nextCursor }, newest first.
- Case-insensitive, matches text and captions; trigram index (pg_trgm) on messages.body.
- Never returns messages hidden for me or deleted for everyone.

Jump to a message (used by search, "Show in chat" and tapping a reply quote in Backend-44)
GET /chats/{id}/messages?around={messageId}&limit=50
-> the page of messages with the target in the middle, plus hasOlder / hasNewer.
   404 if the message is not in this chat or not visible to me.

Data (migration slot 15)
- users.about, users.about_updated_at; messages.links text[] + backfill;
  GIN trigram index on messages.body (CONCURRENTLY is not possible inside the migration runner:
  check the build time on a copy of staging data).

Acceptance criteria
- A non-member gets 404 on info, media, search and around.
- Counts match the lists; a message deleted for everyone disappears from every list.
- Search in a chat with 50,000 messages answers in under 200 ms.
- About over 139 characters is 422.
- e2e for all of the above; Postman examples for every endpoint.
```

**Steps To Reproduce** (how to test)

```text
1. A: PATCH /users/me { about: "Don't promise, just prove it" }.
2. B: GET /chats/{directId}/info -> A's about, lastSeenAt, relation, commonGroups.
3. Send 2 photos, "see https://example.com/x" and a PDF (after Backend-43):
   GET /chats/{id}/media?type=media -> 2, ?type=links -> 1 with domain example.com, ?type=docs -> 1.
4. Delete one photo for everyone: media count 1.
5. GET /chats/{id}/messages/search?q=exam -> the link message; GET ?around=<its id> -> it is in the page.
6. C (not a member): 404 on all of the above.
```

**Additional Information**

```text
Depends on: Backend-36 (built), Backend-40 (PATCH /users/me). Docs tab fills in once Backend-43 is in.
Migration slot 15, needs the database reviewer (new columns, backfill, index).
Changes under D-24 (UserStory-22): for end-to-end encrypted messages see Backend-52.
[UserStory-16]
```

#### Backend-42 · Block and report a user

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-42] Users: block and unblock, list blocked people, report a user with recent messages` | Akshara Peraka | Normal | 08:00 | `backend,chat,users,safety` |

**Description**

```text
Goal
Now that anyone can find anyone by username (D-19), a user must be able to stop someone from
reaching them, and report abuse. Recommended in Backend-39; waiting for the lead (D-22).

API
POST   /users/{id}/block            -> 204 (idempotent)
DELETE /users/{id}/block            -> 204
GET    /users/me/blocked?cursor=    -> [ { id, name, username, avatarUrl, blockedAt } ]
POST   /users/{id}/report { reason: spam | harassment | inappropriate | other, note? (max 500),
                            block?: boolean } -> 201
       The last 5 messages they sent me in our direct chat are attached to the report.

What blocking does (default, to confirm in D-22)
- They cannot send me messages in our direct chat (403 chat_blocked), send me a chat request, or
  add me to a group. Groups we are both already in are unchanged.
- They no longer see my avatar, About, online / last seen (Backend-41) or my Status (Backend-45).
- I stop seeing them in user search; they still find me, but "Request" fails with 403.
- Our chat stays in both lists; I see "You blocked this contact. Tap to unblock." (relation in info).
- WebSocket: no typing or presence events either way.

Data (migration slot 15a)
- user_blocks (blocker_id, blocked_id, created_at), PK on the pair; RLS: the blocker only.
- user_reports (id, reporter_id, reported_id, reason, note, message_ids uuid[], created_at,
  status open | reviewed); no API read access for users. An admin list comes later (Admin task).
- app_chat_can_reach() and app_user_search() learn about blocks.

Acceptance criteria
- After B blocks A: A's message to B -> 403; A's chat request to B -> 403; A cannot add B to a group.
- A's GET /chats/{id}/info shows B's about, avatar and lastSeen as null.
- Unblock restores everything; old messages are not re-delivered.
- Report stores the last 5 messages; report with block: true also blocks.
- e2e for every rule; Postman examples.
```

**Steps To Reproduce** (how to test)

```text
1. B: POST /users/{A}/block. A: POST /chats/{id}/messages -> 403 chat_blocked.
2. A: POST /chat-requests { userId: B } -> 403. A creates a group with B -> B is not added.
3. A: GET /chats/{id}/info -> B's about/avatar/lastSeen null.
4. B: GET /users/me/blocked -> A. DELETE /users/{A}/block -> A can message again.
5. B: POST /users/{A}/report { reason: spam, block: true } -> 201, A is blocked.
```

**Additional Information**

```text
Blocked by decision D-22 (block and report in this release, and what the blocked person sees).
Depends on: Backend-39 (built). Migration slot 15a, needs the database reviewer.
Changes under D-24 (UserStory-22): for end-to-end encrypted messages see Backend-52.
[UserStory-16]
```

---

### UserStory-17 · Share documents, audio, contacts, location and memories in a chat

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-17] User shares a document, an audio file, a contact, a location or a memory in a chat from the paperclip sheet` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,mobile,media` |

**Description**

```text
As a user,
I want to send documents, audio files, contacts, my location and my memories in a chat, not only photos and videos,
so that I can share everything with my family in one place, as on WhatsApp.

Today: the paperclip opens a sheet with Gallery, Camera and Video only. The server accepts
text, photo, video and voice messages only.

Acceptance criteria
- The paperclip sheet shows eight tiles, as in the lead's mockup:
  Gallery, Camera, Video, Document, Audio, Contact, Location, Memory.
  The mockup's "Capsule" tile is NOT part of this story.
- Document: pick one or more files (PDF, Word, Excel, PowerPoint, text, ZIP, …) from the phone;
  the bubble shows the file type icon, name and size; tapping opens it in a viewer app.
- Audio: pick an audio file (MP3, M4A, …); the bubble shows its name and plays inline.
  Different from a voice note, which is recorded with the mic button.
- Contact: share a MandM person (card with "Message") or a contact from the phone
  (name, phone numbers, emails; "Add to contacts").
- Location: send my current location or a place I pick on a map; the bubble shows a map preview,
  tapping opens it in the maps app. Live location is not in this story.
- Memory: pick one of my memories; the chat shows a card (cover, title, date, photo count);
  members of the chat can open a read-only view of it (D-21).
- Chat list preview and push say "📄 Report.pdf", "🎵 Song.mp3", "👤 Contact", "📍 Location", "✨ Memory".
- Documents show under Docs in Contact info (UserStory-16).
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A taps the paperclip: eight tiles, no Capsule.
2. A sends a 3 MB PDF: B sees the name and size, taps it, it opens in a PDF viewer.
3. A sends an MP3: B plays it in the chat.
4. A shares B's cousin C (a MandM user) and a phone contact: B taps "Message" on C's card; "Add to contacts" on the other.
5. A sends current location: B sees the map preview and opens it in Google Maps at the same spot.
6. A shares the memory "Diwali 2025": B opens it read-only and sees its photos and text.
7. A deletes that memory: B's card says "Memory no longer available".
```

**Additional Information**

```text
Tasks under this story: Backend-43 (14:00), Mobile-28 (12:00), Mobile-29 (14:00). Total 40:00.
Decision D-21 (file types and sizes; what a shared memory lets chat members see). Built on the default until answered.
Out of scope: Capsule tile, live location, sharing a whole vault, document previews (first page thumbnail).
```

The task cards for this story follow. The mobile cards are Mobile-28 and Mobile-29.

#### Backend-43 · Chat message kinds: document, audio, contact, location, memory

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-43] Chats: new message kinds document, audio, contact, location and memory, with uploads, validation, previews and push text` | Akshara Peraka | Normal | 14:00 | `backend,chat,media` |

**Description**

```text
Goal
Let a chat message be a document, an audio file, a contact card, a location or a shared memory.
Today SEND_KINDS = text | photo | video | voice (backend/src/chats/chats.dto.ts).

New kinds on POST /chats/{id}/messages (all keep clientId idempotency, replyToId, rate limit)
- document { mediaId, body? (caption) }
  Upload: POST /uploads { purpose: "chat", chatId, kind: "document", fileName, mimeType, sizeBytes }.
  Default (D-21): up to 100 MB; allowed: pdf, doc/docx, xls/xlsx, ppt/pptx, txt, csv, rtf, odt/ods/odp,
  zip, plus images sent "as file". Refused: apk, exe, bat, sh, js and other executables (422).
  Stored file name kept for display; the download URL sets Content-Disposition with that name.
- audio { mediaId, body? }
  Audio file (mp3, m4a, aac, wav, ogg, opus, flac), up to 100 MB; durationSeconds read on upload.
- contact { contact: one of
    { userId }                                           -> server fills name, username, avatarUrl
    { name (1..100), phones: [..5] (E.164), emails: [..5] } -> stored as given }
  No upload. A MandM user card also returns relation (family | connected | requested | none), so the
  app knows whether to show "Message" or "Request".
- location { location: { lat (-90..90), lng (-180..180), name? (max 100), address? (max 200) } }
  No upload. Static map image is drawn by the app (no server map key).
- memory { memoryId, body? }
  The sender must be able to read the memory (RLS), else 404.
  Default (D-21): chat members can read that one memory through the message, read-only:
  GET /messages/{id}/memory -> { title, occurredAt, text, coverUrl, media: [ {url, thumbnailUrl, kind} ],
  vaultName } — membership of the chat is checked, not the vault. If the memory is deleted or the
  sender loses access, the card returns { unavailable: true } and the endpoint 410.
  The card itself is returned with the message: { memoryId, title, occurredAt, coverThumbnailUrl, mediaCount }.

Everywhere a message is shown
- GET messages, message.new (WS), reply quotes and the chat list preview carry the new fields:
  document/audio { url, fileName, mimeType, sizeBytes, durationSeconds }, contact { … },
  location { … }, memory { … }.
- Preview / push text: "📄 <fileName>", "🎵 <fileName>", "👤 <name>", "📍 Location", "✨ <memory title>".
- Delete for everyone removes the file (document, audio) and the memory link.
- Chat files never appear in Media Hub, the timeline or search (as Backend-38).
- Storage quota: documents and audio count against the sender's quota, as photos do.

Data (migration slot 16)
- messages.kind gains document, audio, contact, location, memory; messages.meta jsonb for
  contact / location / memory card; media_assets gains file_name and the new chat kinds.
- app_chat_shared_memory(message_id) SECURITY DEFINER: returns the memory only to chat members.

Acceptance criteria
- Each kind is accepted with valid input and refused with 422 for bad input (bad lat, exe file,
  memory I cannot read -> 404, more than 5 phones).
- A non-member gets 404 for the file URL and for GET /messages/{id}/memory.
- Deleted memory -> card unavailable, endpoint 410.
- Push and chat list previews use the texts above.
- e2e for every kind; Postman examples for every kind.
```

**Steps To Reproduce** (how to test)

```text
1. Upload a PDF with purpose chat, kind document; send it -> B gets url, fileName, sizeBytes.
2. Upload "setup.exe" -> 422.
3. Send contact { userId: C } -> card with C's name and relation; send a phone contact -> stored as given.
4. Send location { lat: 17.385, lng: 78.4867, name: "Charminar" } -> B gets it; lat 100 -> 422.
5. Send memory { memoryId } that A owns -> B: GET /messages/{id}/memory -> photos and text.
   A deletes the memory -> card unavailable, endpoint 410. D (not in the chat) -> 404.
6. GET /chats -> last message preview "📄 Report.pdf".
```

**Additional Information**

```text
Built: migration 0042_chat_kinds; backend/src/chats (chats.dto.ts send kinds, chats.service.ts
attachmentMeta / contact and memory cards / sharedMemory, chat-text.ts previews, chat-info.service.ts
Docs tab), backend/src/archive (document kind, 100 MB audio, executables 422, file_name),
storage.service.ts Content-Disposition. GET /messages/{id}/memory. e2e backend/test/chat-kinds.e2e-spec.ts;
Postman folder "1m · Mobile API — message kinds (Backend-43)".
Notes for mobile: the upload fields stay filename / contentType / bytes (as Backend-38), not
fileName / mimeType / sizeBytes. A voice note's 15 minutes / 20 MB is now checked when it is sent as
kind voice (422), since an audio upload can be longer. A contact card's relation is per reader:
null in the message.new event, filled in GET messages. Bad input on send is now 422 (was 400).
Depends on: Backend-36, Backend-38 (built). Decision D-21 (default applies).
Migration slot 16, needs the database reviewer (new kinds, meta column, function).
Changes under D-24 (UserStory-22): for end-to-end encrypted messages see Backend-52.
[UserStory-17]
```

---

### UserStory-18 · Reply and delete like WhatsApp: swipe to reply, jump to the quoted message, select many, clear and delete chats

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-18] User replies to messages and deletes messages and chats the way WhatsApp does` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,mobile` |

**Description**

```text
As a user,
I want to reply to any message quickly and tidy up my chats,
so that conversations stay easy to follow and I control what stays on my phone.

Already built (Backend-36, Mobile-21): long press a message -> Reply, Copy, Delete for me,
Delete for everyone (within 1 hour, D-18); the reply shows a quote above the new message.
This story adds what is still missing compared to WhatsApp.

Acceptance criteria — Reply
- Swipe a message to the right to reply (with a small vibration), as well as long press -> Reply.
- The quote shows the sender's name and the text, or a thumbnail and "📷 Photo", "🎤 Voice message",
  "📄 file name", "📍 Location", "✨ memory title" for other kinds.
- Tapping a quote scrolls to the original message and highlights it for a moment, loading older
  messages if needed. If the original was deleted, the quote says "This message was deleted".
- In a group: "Reply privately" opens the 1-to-1 chat with the sender, with the group message quoted
  (only if I am allowed to chat with them, D-18/D-19).

Acceptance criteria — Delete
- Long press starts selection: tap more messages to select up to 100; the top bar shows the count
  with Reply (one selected), Copy, Delete.
- Delete asks: "Delete for everyone" (only if every selected message is mine and within 1 hour),
  "Delete for me", "Cancel".
- After delete for everyone: I see "You deleted this message", others see "This message was deleted".
- Clear chat (⋮ menu and Contact info): removes all messages from this chat for me only.
- Delete chat (long press in the chat list, or Contact info): removes the chat from my list and clears
  it for me; it comes back if a new message arrives. A group must be left first ("Exit group and delete").
```

**Steps To Reproduce** (how to check the story is done)

```text
1. B swipes A's photo to the right: the reply bar shows the thumbnail and "📷 Photo"; B sends "Lovely".
2. A taps the quote on "Lovely": the chat scrolls to the photo and highlights it.
3. A taps a quote whose original is 300 messages up: older messages load and it scrolls there.
4. In a group, B long presses C's message -> Reply privately: the chat with C opens, quote attached.
5. A selects 3 of their own messages sent 5 minutes ago -> Delete for everyone: B sees
   "This message was deleted" three times; A sees "You deleted this message".
6. A selects one of B's messages -> only "Delete for me" is offered.
7. A clears the chat: empty for A, unchanged for B. A deletes the chat: it leaves A's list;
   B writes again: it is back for A with only the new message.
```

**Additional Information**

```text
Tasks under this story: Backend-44 (10:00), Backend-54 (12:00), Mobile-30 (12:00). Total 34:00.
No new decision: the delete window stays 1 hour (D-18).
Out of scope: forward, star, pin, edit a sent message, undo "delete for me".
```

The task cards for this story follow. The mobile card is Mobile-30.

#### Backend-44 · Reply privately, jump to a reply, delete many messages, clear chat, delete chat

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-44] Chats: richer reply quotes, reply privately from a group, delete up to 100 messages at once, clear chat and delete chat for me` | Akshara Peraka | Normal | 10:00 | `backend,chat` |

**Description**

```text
Goal
Fill the gaps between what Backend-36 built (replyToId, DELETE /messages/{id}?for=) and WhatsApp.

Reply
- The replyTo object on every message carries enough to draw the quote without another call:
  { id, senderId, senderName, kind, text (first 200 chars), thumbnailUrl, fileName, deleted,
    chatId (only for a private reply) }.
- Jump to the quoted message: GET /chats/{id}/messages?around={replyTo.id} (from Backend-41).
- Reply privately: POST /chats/{directId}/messages { …, replyToId, replyToChatId }
  allowed when I am a live member of replyToChatId, the quoted message is visible to me there, and
  I may chat with its sender (app_chat_can_reach). The quote is stored as a snapshot
  (messages.reply_snapshot jsonb) so the other person sees it without being in the group's history.

Delete many
POST /messages/delete { ids: [1..100], for: "me" | "everyone" }
-> 200 { deleted: [ids], failed: [ { id, reason: not_found | not_mine | window_passed } ] }
- "everyone": the whole call is refused with 409 and the failed list if any id is not mine or is past
  the window (the app only offers it when all qualify), so nothing is half-deleted.
- One message.deleted WS event per chat with all ids; files deleted as in Backend-38/43.
- Every message returns deletedByMe: true when I deleted it for everyone ("You deleted this message").

Clear chat (for me)
POST /chats/{id}/clear -> 204
- conversation_members.cleared_at = now(); messages created before it are hidden for me in messages,
  media/links/docs, search and unread counts. Other members are not affected.
- WS chat.cleared to my other sessions.

Delete chat (for me)
DELETE /chats/{id}?for=me -> 204
- Direct chat: clears it (as above) and hides it from GET /chats (hidden_at) until a newer message arrives.
- Group: only after I left (409 must_leave_first otherwise); the app does "leave + delete" in two calls.

Data (migration slot 16a)
- conversation_members.cleared_at, conversation_members.hidden_at; messages.reply_snapshot jsonb;
  app_chat_delete_for_everyone() accepts an array; message read policy honours cleared_at.

Acceptance criteria
- Quote fields are right for every kind, and "deleted" once the original is deleted for everyone.
- Reply privately is refused (403) when I may not chat with the sender, 404 when I cannot see the message.
- Delete 100 at once in one call; 101 ids -> 400; mixed ownership with "everyone" -> 409, nothing deleted.
- After clear, B's view is unchanged; my unread count is 0; old messages never come back through paging or search.
- Deleted direct chat reappears with only the messages after the delete.
- e2e for every rule; Postman examples.
```

**Steps To Reproduce** (how to test)

```text
1. A sends a photo; B replies with replyToId: GET messages -> replyTo { kind: photo, thumbnailUrl }.
2. A deletes the photo for everyone: B's reply now has replyTo.deleted true.
3. Group G (A, B, C): B replies privately to C's message in the direct chat with C -> C sees the snapshot quote.
4. A: POST /messages/delete { ids: [3 own, 1 of B's], for: everyone } -> 409, nothing deleted.
   Same with only the 3 own -> 200, B gets one message.deleted event with 3 ids.
5. A: POST /chats/{id}/clear -> A's GET messages is empty; B's is unchanged.
6. A: DELETE /chats/{id}?for=me -> gone from A's GET /chats; B sends "Hi" -> back with only "Hi".
```

**Additional Information**

```text
Built: migration 0043_chat_clear_reply; backend/src/chats (chats.service.ts replyQuotes / presentQuote /
privateQuote / deleteMany / clearChat, chats.controller.ts POST /messages/delete, POST /chats/{id}/clear,
DELETE /chats/{id}?for=me), chat-events.ts (message.deleted messageIds, chat.cleared); the push badge
honours cleared_at. e2e backend/test/chat-reply-delete.e2e-spec.ts; Postman folder
"1n · Mobile API — reply, delete many, clear chat (Backend-44)".
Notes for mobile: replyTo also keeps preview. Reply privately to a message you can see but whose
sender you may not chat with is 403 code cannot_reach. Delete for everyone of 'everyone' is all or
nothing: 409 code not_deletable_for_everyone with failed[]. After Clear chat your own old messages
can no longer be deleted for everyone (they are gone for you). message.deleted keeps messageId (the
first id) next to messageIds.
Depends on: Backend-36 (built), Backend-41 (around=). Migration slot 16a, needs the database reviewer.
Changes under D-24 (UserStory-22): for end-to-end encrypted messages see Backend-52.
[UserStory-18]
```

#### Backend-54 · Edit a message, emoji reactions, star messages (WhatsApp long-press menu)

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-54] Chats: edit my text message within 15 minutes, one emoji reaction per person per message, star messages and list them` | Akshara Peraka | Normal | 12:00 | `backend,chat` |

**Description**

```text
Goal
The app's long-press menu matches WhatsApp: Edit, a reaction bar, Star. Today the app has Reply,
Copy, Delete, Forward only; these three need endpoints. Forward already works by re-sending
(POST /chats/{id}/messages), so it is not part of this ticket.

Edit
PATCH /messages/{id} { body } -> 200 message (same shape as GET messages)
- Only my own, sent, not deleted, kind = text (a caption on photo/video too, optional).
- Within EDIT_WINDOW = 15 minutes of created_at; later -> 409 code edit_window_passed.
- body: same rules as sending (trimmed, 1..4000); unchanged body -> 200, no event.
- Sets messages.edited_at (column exists since 0036) and returns editedAt on every message.
- Reply quotes and the chat list preview show the new text; push is not sent again.
- WS: message.edited { chatId, userIds, messageId, body, editedAt } to every member.
- Not mine -> 403 not_mine; not visible -> 404; deleted -> 409 message_deleted.

Reactions
PUT /messages/{id}/reaction { emoji } -> 200 { reactions }
DELETE /messages/{id}/reaction -> 200 { reactions }
- One reaction per person per message; PUT again replaces it.
- emoji: one emoji grapheme (validate: 1..16 chars and an emoji); the app offers
  👍 ❤️ 😂 😮 😢 🙏 plus a picker.
- Every message carries reactions: [{ emoji, count, mine }] (grouped, mine = I used it),
  and GET /messages/{id}/reactions -> [{ userId, name, avatarUrl, emoji }] for the "who reacted" sheet.
- Allowed on any visible, not deleted, non-system message, while I am a live member
  (left group -> 403 read_only; blocked either way in a direct chat -> 403 chat_blocked).
- A message deleted for everyone loses its reactions.
- WS: message.reaction { chatId, userIds, messageId, reactions } (each member's own "mine").
- Push (optional, like WhatsApp): "Asha reacted ❤️ to: <first 40 chars>" to the sender only.

Star
PUT /messages/{id}/star -> 204, DELETE /messages/{id}/star -> 204 (both idempotent)
GET /messages/starred?cursor=&limit= -> { items: [message + chatId, chatTitle], nextCursor }
GET /chats/{id}/messages/starred?cursor=&limit= -> same, one chat
- Private to me: no event to anyone else. Every message carries starred: boolean (for me).
- Starring a message I can no longer see (cleared, deleted for me) -> 404; it drops out of the list.

Data (migration slot after 0047)
- message_reactions (message_id, user_id, emoji, created_at), PK (message_id, user_id), RLS by chat membership.
- message_stars (user_id, message_id, created_at), PK (user_id, message_id), RLS: own rows only.
- app_chat_edit_message(p_message, p_body, p_window) SECURITY DEFINER (mine, window, kind).
- Indexes: message_reactions (message_id), message_stars (user_id, created_at desc).

Acceptance criteria
- Edit within 15 min -> others see the new text and "Edited" via GET and message.edited; after -> 409.
- Edit someone else's -> 403; voice/contact/location -> 400.
- Two users react: reactions = [{❤️,1,mine},{👍,1}] for each correctly; changing mine replaces it; DELETE removes it.
- Reactions vanish when the message is deleted for everyone.
- Star is invisible to the other person; starred list pages with keyset cursor and skips messages I can't see.
- e2e for every rule; Postman examples.
```

**Steps To Reproduce** (how to test)

```text
1. A sends "Hi". A: PATCH /messages/{id} { body: "Hi there" } -> 200 editedAt set; B: GET messages shows it, WS message.edited.
2. 16 minutes later A edits again -> 409 edit_window_passed. B edits A's message -> 403 not_mine.
3. B: PUT /messages/{id}/reaction { emoji: "❤️" }; A: PUT { emoji: "👍" } -> both GET messages show two reactions with the right "mine".
4. B: PUT { emoji: "😂" } replaces ❤️; DELETE removes it.
5. A deletes the message for everyone -> reactions gone.
6. A: PUT /messages/{id}/star; GET /messages/starred has it; B's GET shows starred false; DELETE unstars.
```

**Additional Information**

```text
Optional in the same ticket (one-line changes, ask the lead):
- DELETE_FOR_EVERYONE_WINDOW '1 hour' -> e.g. '2 days' like WhatsApp (chats.dto.ts); the app has
  the same constant in ChatModels.kt and must change with it.
- Forwarded label: POST /chats/{id}/messages accepts forwardedFromId (a message I can see);
  the server copies its body/card, reuses its media asset (so photos/files can be forwarded),
  and returns forwarded: true -> the app shows "Forwarded".
E2EE (Backend-52): edits must be re-encrypted by the app; reactions/stars stay plaintext metadata.
Depends on: Backend-36/44 (built). Needs the database reviewer.
[UserStory-18]
```

> **Built (2026-12-24), in review.** Migration `0050_message_reactions_stars` (slot 21). Every message now carries `editedAt`, `reactions` `[{ emoji, count, mine }]` (most used first) and `starred`. `GET /messages/{id}/reactions` returns `{ items: [...] }` (me first as "You"), like the other lists, rather than a bare array. Starring a deleted message is 409 `message_deleted`, a system line 400. Not built, as the ticket leaves them to the lead: the reaction push, the longer delete-for-everyone window, and `forwardedFromId`. Postman folder 1t.

---

### UserStory-19 · Status: share photos, videos and text for 24 hours, like WhatsApp

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-19] User posts a photo, video or text Status that their contacts can see for 24 hours, sees who viewed it, and gets replies in the chat` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,status,mobile` |

**Description**

```text
As a user,
I want to post a photo, video or text as my Status for 24 hours and see my family's Status updates,
so that I can share everyday moments without sending a message to everyone, as on WhatsApp.

Acceptance criteria
- Where it lives (D-20 default): a row of round Status photos at the top of the Chats tab:
  "My status" first, then people with new updates (coloured ring), then viewed ones (grey ring).
- Post: from "My status": take a photo or video (up to 30 s), pick from the gallery, or write text on a
  coloured background; add a caption. I can post several; they play in order.
- Who sees it (D-20 default): "My contacts" = family who share a vault with me and people I am
  connected with (D-18/D-19); or "My contacts except…"; or "Only share with…". Set in Status privacy;
  applies to new updates.
- Each update disappears after 24 hours. I can delete one sooner.
- Viewer: full screen, progress bars at the top, tap right/left for next/previous, hold to pause,
  swipe down to close; moves on to the next person automatically.
- I see who viewed each of my updates and when (eye icon with the count).
- Reply: from someone's Status I type a reply; it arrives in our 1-to-1 chat with the Status quoted.
- Mute someone's Status: they move to a "Muted" section and their ring is never highlighted.
- Blocked people (D-22) never see my Status.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A posts a photo with caption "Sunday lunch" and a text status. B (family) sees A's ring at the top of Chats.
2. B opens it: photo then text, progress bars; B's ring for A turns grey.
3. A opens My status: "1 view", B with the time.
4. B replies "Looks great": the chat A–B shows the reply with a thumbnail of the photo.
5. A sets privacy "My contacts except… C" and posts again: C does not see the new update.
6. B mutes A: A moves to "Muted". 24 hours later A's updates are gone for everyone.
```

**Additional Information**

```text
Tasks under this story: Backend-45 (16:00), Backend-46 (10:00), Mobile-31 (16:00), Mobile-32 (16:00). Total 58:00.
Blocked by decision D-20 (where Status lives, who sees it, viewer list on/off, how long files are kept).
Out of scope: status reactions (emoji), link previews in text status, forwarding a status,
re-sharing someone else's status, music on status.
```

The task cards for this story follow. The mobile cards are Mobile-31 and Mobile-32.

#### Backend-45 · Status: data model, post, feed, privacy and 24-hour expiry

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-45] Status: post photo/video/text updates, feed of contacts' updates, privacy (contacts / except / only), 24-hour expiry and clean-up` | Akshara Peraka | Normal | 16:00 | `backend,status,media` |

**Description**

```text
Goal
Store Status updates, show each person only the updates meant for them, and remove them after 24 hours.

Post
- Upload: POST /uploads { purpose: "status", kind: photo | video } — photo up to 16 MB,
  video up to 30 s and 64 MB (longer -> 422; the app trims).
- POST /statuses { clientId, kind: photo | video | text, mediaId?, text? (1..700, text kind),
  background? (one of 12 colour tokens), font? (one of 5), caption? (max 700) }
  -> 201 { id, …, createdAt, expiresAt = createdAt + 24 h }. Idempotent on clientId.
- The audience is fixed when posted, from my Status privacy at that moment (as WhatsApp does).
- Rate limit: 30 updates per 24 hours.

Feed
GET /statuses/feed
-> { mine: { items: [ { id, kind, url, thumbnailUrl, text, background, font, caption,
                        createdAt, expiresAt, viewCount } ] },
     recent: [ { user: { id, name, avatarUrl }, items: [ … , viewed ] , allViewed, latestAt } ],
     muted:  [ same shape ] }
- recent = people with at least one live update for me, unviewed first, then newest first.
- Signed URLs for media; expired updates never returned.
GET /statuses/users/{userId} -> that person's live updates for me (404 if none or not allowed).
DELETE /statuses/{id} (author) -> 204, file deleted.

Privacy
GET /statuses/privacy -> { mode: contacts | except | only, userIds: [] }
PUT /statuses/privacy { mode, userIds } (userIds must be my contacts; max 500)
"Contacts" = family who share a live vault with me + connected (accepted chat request) + verified
email/phone chats (D-18). Default mode: contacts.

Mute
PUT /statuses/mutes/{userId} -> 204   DELETE /statuses/mutes/{userId} -> 204

Expiry and clean-up
- Read paths filter expires_at > now().
- Worker job status_cleanup every 15 minutes: deletes files of updates expired more than
  D-20 hours ago (default: at expiry, nothing kept) and the rows after 30 days (for view counts in logs).

Data (migration slot 17)
- statuses (id, user_id, client_id, kind, media_id, text, background, font, caption, created_at,
  expires_at, deleted_at); status_audience (status_id, user_id) snapshot at post time;
  status_privacy (user_id, mode) + status_privacy_list (user_id, member_id);
  status_mutes (user_id, muted_user_id); media_assets.purpose gains status.
- RLS: author reads own; a viewer reads a status only when listed in status_audience, not expired,
  not deleted, and not blocked (Backend-42). Status files are readable on the same rule.
- Status files never appear in Media Hub, the timeline or search; they count against storage only while live.

Acceptance criteria
- Only people in the audience at post time see an update; C excluded by "except" gets 404 on it.
- Expired -> gone from feed and 404 on the file within 15 minutes of expiry.
- Video over 30 s -> 422. Text over 700 -> 422.
- Feed with 200 contacts posting answers in under 300 ms.
- e2e for posting, privacy modes, mute, delete, expiry (clock moved forward); Postman examples.
```

**Steps To Reproduce** (how to test)

```text
1. A uploads a photo with purpose status; POST /statuses { kind: photo, mediaId, caption } -> 201 with expiresAt.
2. B (family): GET /statuses/feed -> A under recent with 1 unviewed item.
3. A: PUT /statuses/privacy { mode: except, userIds: [C] }; posts a text status.
   C: feed shows only A's first update; GET the second -> 404.
4. B: PUT /statuses/mutes/{A} -> A moves to muted.
5. Move the clock 24 h + 15 min, run status_cleanup: feed empty, file URL 404.
```

**Additional Information**

```text
Built on the D-20 defaults (contacts, except / only; files deleted at expiry, nothing kept): migration
0044_statuses; backend/src/statuses (statuses.dto.ts, statuses.service.ts, statuses.controller.ts),
POST /uploads purpose "status" (archive.dto.ts / archive.service.ts, storage key vault/{v}/status/{user}/...),
worker job backend/src/worker/status-cleanup.ts (every 15 minutes, called from WorkerService.tick).
e2e backend/test/statuses.e2e-spec.ts (incl. 200 contacts posting, feed under 300 ms); Postman folder
"1o · Mobile API — Status (Backend-45)".
Notes for mobile: upload kind is image | video (the Status kind is photo | video | text). Backgrounds:
teal green blue navy purple plum pink red orange amber brown charcoal (default teal); fonts: sans serif
mono script bold (default sans) - the app maps each token to its own colour / typeface. A video longer
than 30 s (or without durationMs) is 422 at POST /uploads/{id}/complete. More than 30 updates in 24 h
is 429 code status_limit. viewed / allViewed / viewCount read false / 0 until Backend-46.
A privacy change applies to updates posted afterwards; earlier ones keep their audience.
Depends on: Backend-36, Backend-39 (contacts), Backend-42 (blocks, built: a block hides both ways).
Migration slot 17, needs the database reviewer. D-20 still to be confirmed by the lead.
[UserStory-19]
```

#### Backend-46 · Status: views, viewers list, replies into the chat, live updates

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-46] Status: mark viewed, viewers list for the author, reply to a status as a chat message, WebSocket events` | Akshara Peraka | Normal | 10:00 | `backend,status,chat,realtime` |

**Description**

```text
Goal
Show who saw my Status, let people reply to it in our chat, and keep the Status row live.

Views
- POST /statuses/{id}/views -> 204 (idempotent; first view time kept). Only the audience.
- GET /statuses/{id}/viewers?cursor= (author only) -> [ { user: { id, name, avatarUrl }, viewedAt } ],
  newest first; viewCount on the author's items.
- D-20 default: views are always recorded (no "read receipts off" setting in this release).

Reply to a status
- POST /chats/{directId}/messages { clientId, kind: text, body, replyToStatusId }
  or POST /statuses/{id}/reply { clientId, body } which finds or creates the direct chat with the author
  (only when I may chat with them) and posts the message.
- The message stores a status snapshot (messages.status_snapshot jsonb: statusId, kind,
  thumbnailUrl or text, background) so the quote still shows after the status expires
  ("Status" label + thumbnail, like WhatsApp). The thumbnail is copied as a small chat file so it
  outlives the status file.
- Normal chat push to the author ("B replied to your status").
- Not allowed after the status expired (410) or for someone outside its audience (404).

Live updates (reuse the chat WebSocket, Backend-37)
- status.new { userId } to everyone in the audience who is connected (the row gets a coloured ring).
- status.deleted { userId, statusId } and status.expired handled the same way.
- status.viewed { statusId, viewCount } to the author.
- No push for a new Status (WhatsApp does not notify).

Data (extends migration slot 17)
- status_views (status_id, viewer_id, viewed_at), PK on the pair; RLS: author reads all, viewer reads own.
- messages.status_snapshot jsonb.

Acceptance criteria
- Viewing twice keeps one row and the first time; only the author can list viewers.
- Reply lands in the direct chat with the snapshot; still shows after the status is gone.
- A user with no chat allowed with the author cannot reply (403).
- Audience members connected to the socket get status.new within 1 s; others get nothing.
- e2e for views, viewers, reply rules and events; Postman examples.
```

**Steps To Reproduce** (how to test)

```text
1. B: POST /statuses/{id}/views twice -> A's viewCount 1; A: GET viewers -> B with one time.
2. C (in the audience, not the author): GET viewers -> 403. D (not in the audience) -> 404.
3. B: POST /statuses/{id}/reply { body: "Looks great" } -> message in chat A–B with status_snapshot.
4. 24 h later: the message still shows the snapshot thumbnail; replying again -> 410.
5. A posts while B is connected: B gets status.new; D (not in audience) gets nothing.
```

**Additional Information**

```text
Depends on: Backend-45, Backend-37 (WebSocket), Backend-31 (push). Decision D-20.
[UserStory-19]
```

---

### UserStory-20 · Group members: tap a member in Group info for Message, Info, Make admin, Remove, like WhatsApp

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-20] User taps a member in Group info and gets a sheet with Message, Info and, for admins, Make / Dismiss group admin and Remove from group` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,mobile` |

**Description**

```text
As a group member,
I want to tap someone in the group's member list and see what I can do with them,
so that I can message them privately, see their profile and, as an admin, manage the group, as on WhatsApp.

Today (Mobile-21, Group info): an admin who taps a member gets the "Remove" confirmation straight away;
anyone else who taps a member gets nothing. There is no way to make someone an admin.

Acceptance criteria
- Tapping a member (not myself) in Group info opens a sheet with their photo, name, @username
  and About line, then:
  - Message: opens our 1-to-1 chat. If I may not message them yet (D-19: not family, not connected),
    the button reads "Request" and sends a chat request; "Requested" if one is already open.
  - Info: opens their Contact info (UserStory-16), including when we have never chatted.
  - Admins only: "Make group admin" for a member, "Dismiss as admin" for an admin.
  - Admins only: "Remove from group" in red, with a confirmation.
- Tapping my own row does nothing (or shows "You").
- Promoting, dismissing and removing write a line in the chat ("Anu made Ravi an admin") and update
  Group info live on every member's phone.
- A group always keeps at least one admin.
- Voice and Video buttons come with UserStory-21 (Mobile-37); "Verify security code" with UserStory-22
  (Mobile-42). Pay is not planned. The phone number is never shown (D-19); @username is.
- Any admin may dismiss any other admin, including the group's creator, as on WhatsApp (decided 2026-12-22).
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Group "Avengers": A (admin), B, C. A opens Group info and taps B: sheet with Message, Info,
   Make group admin, Remove from group.
2. A taps "Make group admin": B shows "Admin" in the list on all three phones; the chat shows
   "A made B an admin".
3. C (not an admin) taps B: only Message and Info.
4. C taps "Message" on B (family): the 1-to-1 chat opens. C taps a stranger D in the group:
   "Request"; D sees the request under Requests.
5. A taps "Info" on D (never chatted): D's Contact info opens with photo, @username and About.
6. A dismisses B as admin, then tries to dismiss themselves while the only admin: refused with a message.
7. A removes C: C leaves the list on every phone; the chat shows "A removed C".
```

**Additional Information**

```text
Tasks under this story: Backend-47 (06:00), Mobile-34 (08:00). Total 14:00.
Builds on UserStory-13 (groups), UserStory-14 (requests) and UserStory-16 (Contact info).
Design: the WhatsApp group member screenshot from the lead (2026-12-22), in the MandM look.
Decided 2026-12-22: any admin may dismiss the group's creator, as on WhatsApp.
```

The task cards for this story follow. The mobile card is Mobile-34, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-47 · Group admins: make / dismiss admin, and a member's profile from a group

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-47] Chats: PATCH member role (make / dismiss group admin) with system message and live update; member profile for Info when there is no 1-to-1 chat` | Akshara Peraka | Normal | 06:00 | `backend,chat` |

**Description**

```text
Goal
Everything the Group info member sheet (Mobile-34) needs that the API does not have yet.
Remove from group already exists: DELETE /chats/{id}/members/{userId} (admin, Backend-36).

1. Change a member's role
- PATCH /chats/{id}/members/{userId} { role: "admin" | "member" } -> 200 { chat } (same shape as GET /chats/{id}).
- Only an admin of a group may call it; not an admin -> 403; direct chat -> 400;
  userId not a live member -> 404; role unchanged -> 200 with no system message.
- Dismissing the last admin (including yourself) -> 409 "a group needs an admin".
- The creator has no special protection: any admin may dismiss them (decided 2026-12-22).
- New SECURITY DEFINER function app_chat_set_role(p_conv, p_user, p_role), like
  app_chat_remove_member(): checks the caller's role, updates conversation_members.role,
  writes a system message with action 'made_admin' or 'dismissed_admin'.
- After the change: publish the chat update to every member (as removeMember does), so Group info
  refreshes live. No push.

2. Each member's relation, for the Message / Request button
- GET /chats/{id}: every member gains relation (family | connected | requested | incoming | none,
  from app_chat_relation(), Backend-39) and directChatId (our 1-to-1 chat, or null).
  Blocked people (Backend-42) show relation "none" and no About.

3. Info when we have never chatted
- GET /users/{userId}/profile -> { id, name, username, avatarUrl, about, relation, directChatId,
  groupsInCommon: [{ id, title, avatarUrl }] }
- Allowed when the caller shares a live group, a vault or a direct chat with the user,
  or the user is "connected"; otherwise 404. Never email or phone.
- Honour blocks (Backend-42): if either side blocked the other, no avatar, About or groups.
- If directChatId is set, the app keeps using GET /chats/{id}/info (Backend-41) for the full screen.

Data (migration slot 18)
- 0045_chat_member_role: app_chat_set_role() + grants. No table change.

Acceptance criteria
- Admin promotes and dismisses; non-admin gets 403; the last admin cannot be dismissed (409).
- System messages "made_admin" / "dismissed_admin" appear in the chat for every member.
- Every member's connected app receives the chat update.
- GET /chats/{id} members carry relation and directChatId.
- GET /users/{id}/profile works for a group co-member with no direct chat, 404 for a stranger.
- e2e for every rule above; Postman examples for the new endpoints.
```

**Steps To Reproduce** (how to test)

```text
1. A (admin), B, C in a group. A: PATCH /chats/{g}/members/{B} { role: "admin" } -> 200, B role admin,
   system message made_admin; C's WebSocket gets the chat update.
2. C: PATCH /chats/{g}/members/{A} { role: "member" } -> 403.
3. B dismisses A -> 200. B dismisses themselves (now the only admin) -> 409.
4. A: GET /chats/{g} -> each member has relation and directChatId.
5. A: GET /users/{C}/profile (no direct chat, shares the group) -> 200 with groupsInCommon [g].
   A: GET /users/{X}/profile for someone with nothing in common -> 404.
6. C blocks A: A's GET /users/{C}/profile has no avatar, About or groups.
```

**Additional Information**

```text
Depends on: Backend-36 (groups, roles), Backend-39 (app_chat_relation), Backend-41 (Contact info),
Backend-42 (blocks). Migration slot 18 (function only), needs the database reviewer.
[UserStory-20]
```

---

### UserStory-21 · Voice and video calls, like Instagram

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-21] User makes voice and video calls, 1-to-1 and in groups, from a chat, Contact info or the group member sheet` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,calls,mobile` |

**Description**

```text
As a user,
I want to call the people I chat with, by voice or video, alone or as a group,
so that I can talk to family face to face inside MandM, as on Instagram.

Rules (D-23)
- Voice and video, 1-to-1 and group. Up to 8 people on a video call.
- Only people I may message (D-19 "allowed", not blocked, D-22) can call me or be called.
- Built on LiveKit (WebRTC). Development and testing use the free LiveKit Cloud plan; before public
  launch we move to our own LiveKit server (Backend-50).
- No recording. Phone numbers are never shown on any call screen (D-19); @username and name only.

Acceptance criteria
- Voice and video buttons in the chat header, on Contact info and on the group member sheet (Mobile-34).
- The other phone rings with a full-screen incoming call, also when locked or the app is closed.
- Accept, decline, end; no answer in 45 s -> "Missed voice call" / "Missed video call" in the chat.
- In a call: mute, camera on/off, switch camera, speaker, picture-in-picture; video grid in groups.
- Someone already on a call -> the caller sees "Busy".
- A finished call leaves a line in the chat ("Video call · 12:04") and appears in call history.
- A group call in progress can be joined from the group chat.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A video-calls B (family): B's locked phone rings full screen; B accepts; both see and hear each other.
2. A switches camera, mutes, goes to picture-in-picture; B sees the mute icon.
3. A calls C, C does not answer: after 45 s both chats show "Missed video call"; C gets a push.
4. B calls A while A is on a call: "Busy".
5. A starts a group call in "Avengers" with 5 members; 2 more join later from the chat banner.
6. D blocked A: A cannot call D (no call buttons; API 403).
```

**Additional Information**

```text
Tasks under this story: Backend-48 (14:00), Backend-49 (08:00), Backend-50 (08:00, before launch),
Mobile-35 (20:00), Mobile-36 (16:00), Mobile-37 (08:00). Total 74:00.
Decision: D-23. Encrypted calls come with UserStory-22 (Mobile-43).
Free LiveKit Cloud plan: about 5,000 participant-minutes a month; calls stop when it runs out.
Move to our own server (Backend-50) before outside testers or users would use that up.
```

The task cards for this story follow. The mobile cards are Mobile-35 to Mobile-37, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-48 · Calls: API, LiveKit tokens, call lines in the chat, call history

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-48] Calls: start, accept, decline, end, ring timeout and busy; LiveKit room tokens; call system messages and call history` | Akshara Peraka | Normal | 14:00 | `backend,chat,calls` |

**Description**

```text
Goal
Our backend decides who may call whom and hands out LiveKit tokens. Audio and video never pass
through our API: they go between the phones and LiveKit.

Config
- LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET (.env). Development: LiveKit Cloud free project.
- livekit-server-sdk (Node) for tokens and room management. Tokens: 10 minutes, one room, one identity.

Endpoints
- POST /chats/{id}/calls { type: "voice" | "video" } -> 201 { call, token, url }
  - caller must be a live member; direct chat: the other person must be "allowed" (D-19) and not
    blocked (D-22) -> otherwise 403. Group: max 8 participants on video (D-23).
  - the other person already ringing or in a call -> 409 "busy" (direct chats).
  - a group call already in progress in this chat -> 200 with that call (join it instead).
- POST /calls/{id}/accept -> { call, token, url }
- POST /calls/{id}/decline -> 204 (direct: ends the call as "declined").
- POST /calls/{id}/end -> 204 (direct: ends for both; group: I leave; last one out ends it).
- POST /calls/{id}/token -> { token } (refresh, rejoin after a network drop).
- GET /calls?cursor=&limit= -> my call history: { id, chatId, type, direction, status
  (missed | declined | answered | cancelled), startedAt, durationSec, peers[] }.
- LiveKit webhook POST /webhooks/livekit (signature checked): participant_joined/left, room_finished
  -> keeps the call state right when a phone dies mid-call.

Ringing timeout
- A worker job ends a call nobody answered after 45 s with status "missed".

Chat lines
- System messages "call" with meta { callId, type, status, durationSec }: one per call, written when
  it ends ("Missed voice call", "Video call · 12:04").

Data (migration slot 19)
- calls: id, conversation_id, type, started_by, status (ringing | ongoing | ended), end_reason,
  room_name, created_at, answered_at, ended_at.
- call_participants: call_id, user_id, state (ringing | joined | left | declined | missed),
  joined_at, left_at. RLS: members of the chat only.

Acceptance criteria
- Every rule above has an e2e test (LiveKit calls mocked); tokens are never issued to non-members.
- Call history and chat lines are right for answered, declined, missed and cancelled calls.
- Postman folder with examples for every endpoint.
```

**Steps To Reproduce** (how to test)

```text
1. A: POST /chats/{AB}/calls { type: "video" } -> 201 with token; B: POST /calls/{id}/accept -> token.
2. A: POST /calls/{id}/end -> chat line "Video call" with duration; both GET /calls list it as answered.
3. A calls C, nobody answers -> 45 s later status missed, chat line "Missed video call".
4. B calls A while A is in the call with C -> 409 busy.
5. D (blocked A) -> A: POST /chats/{AD}/calls -> 403.
6. Group of 10: the 9th person joining a video call -> 409 "call is full".
```

**Additional Information**

```text
Depends on: Backend-36 (chats), Backend-39 (relation), Backend-42 (blocks). Decision: D-23.
Migration slot 19, needs the database reviewer.
[UserStory-21]
```

---

#### Backend-49 · Calls: ringing through WebSocket and high-priority push

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-49] Calls: call.* WebSocket events and high-priority FCM data push so the phone rings even when the app is closed` | Akshara Peraka | Normal | 08:00 | `backend,chat,calls,push` |

**Description**

```text
Goal
Make the other phone ring at once, whether the app is open, in the background or killed.

WebSocket events (Backend-37 gateway)
- call.ringing (to callees: call, caller, type), call.accepted, call.declined, call.ended
  (with end_reason), call.participant (group join/leave).

Push (Backend-31 devices)
- FCM data message, priority high, TTL 45 s: { kind: "call", callId, chatId, type, caller{name, avatarUrl} }.
  No notification block: the app builds the full-screen incoming call itself.
- call.ended / missed -> a normal push "Missed video call from Anu" (respects mute, Backend-36).
- Never push to a blocked person; never include a phone number.

Acceptance criteria
- With the app killed, the push arrives within 2 s on a test device.
- Cancelling before answer sends call.ended so the ringing stops on every phone.
```

**Steps To Reproduce** (how to test)

```text
1. B's app is killed; A calls B -> B's device log shows the high-priority data push.
2. A hangs up before B answers -> B gets call.ended (or the missed push) and stops ringing.
3. B muted the chat -> no missed-call push, the chat line still appears.
```

**Additional Information**

```text
Depends on: Backend-48, Backend-37 (WebSocket), Backend-31 (push). Decision: D-23.
[UserStory-21]
```

---

#### Backend-50 · Calls: our own LiveKit server and TURN, before public launch

> **Deferred (2026-12-22).** We test calls on LiveKit Cloud only, and self-host on our VPS once the user base grows. Switching later needs no app release: only `LIVEKIT_URL` / keys in `.env`. When this resumes: on the shared server nginx owns 443 and its other sites are never edited (SETUP.md §30), so TURN/TLS on 443 needs a separate VM (otherwise TURN/TLS on 5349, which strict firewalls block). Meanwhile, watch the Cloud plan's monthly minutes.

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-50] Calls: self-hosted LiveKit server with TURN, load test, and switch the app from LiveKit Cloud before launch` | Akshara Peraka | Normal | 08:00 | `backend,calls,devops` |

**Description**

```text
Goal
Stop depending on the free LiveKit Cloud plan (D-23) before public launch or before testers use up
its monthly minutes.

Work
- LiveKit server (Apache-2.0) in Docker on our server, with its built-in TURN (TLS on 443 and UDP),
  a domain and certificate, Redis (already there for chats).
- Firewall: UDP port range for media, TCP 7881, TURN/TLS 443.
- Webhook to POST /webhooks/livekit; same API key/secret pattern as Cloud.
- Switch = change LIVEKIT_URL / keys in .env. No app release needed.
- Monitoring: CPU, bandwidth, active rooms; alert on high packet loss.
- Load test: 20 parallel 1-to-1 video calls and 2 group calls of 8 (LiveKit load tester).

Acceptance criteria
- Calls work on mobile data and on Wi-Fi behind a strict firewall (TURN).
- Load test passes without dropped calls; bandwidth cost per call-hour written down.
```

**Steps To Reproduce** (how to test)

```text
1. Point staging at the new server; make a 1-to-1 video call on mobile data and on office Wi-Fi.
2. Block UDP on one phone's network: the call still connects through TURN/TLS.
3. Run the load test and record CPU, bandwidth and quality.
```

**Additional Information**

```text
Depends on: Backend-48, Backend-49. Do before public launch. Decision: D-23.
[UserStory-21]
```

---

### UserStory-22 · End-to-end encrypted chats, before public launch

| Summary | Assign To | Priority | Milestone | Estimate | Tags |
| --- | --- | --- | --- | --- | --- |
| `[UserStory-22] Chats and calls are end-to-end encrypted: only the people in the chat can read messages and see media; the server cannot` | Akshara Peraka | Normal | MandM-Release-2 | — | `user-story,chat,security,mobile` |

**Description**

```text
As a user,
I want my messages, photos, voice notes and calls to be readable only by the people in the chat,
so that not even MandM can read them.

Rules (D-24, replaces the encryption part of D-18)
- Library: vodozemac (Apache-2.0): Olm for 1-to-1 sessions, Megolm for groups (sender keys).
- One phone per account in this release. A new phone gets new keys; old messages are not moved to it.
- Messages sent before the switch stay as they are (readable, not end-to-end); a line in each chat
  says "Messages and calls are now end-to-end encrypted".
- Status (D-20) stays as it is, not end-to-end encrypted.
- From now on, no new feature may read message text on the server.

Acceptance criteria
- New messages of every kind (text, photo, video, voice, document, audio, contact, location, memory,
  reply) are stored on the server only as ciphertext; media files are encrypted before upload.
- Push notifications carry no message text; the phone decrypts and shows the preview.
- Search in a chat and the Links tab work on the phone.
- A removed group member cannot read messages sent after removal.
- "Verify security code" (QR and 60-digit number) on Contact info and the member sheet;
  "security code changed" line in the chat when someone's keys change.
- Calls are end-to-end encrypted too (Mobile-43).
```

**Steps To Reproduce** (how to check the story is done)

```text
1. A sends B "Hi" and a photo. In the database: messages row and media file are unreadable ciphertext.
2. B's phone shows "Hi" and the photo; the push preview reads "A: Hi" though the push payload has no text.
3. Group of 5: remove E; E's phone cannot decrypt the next message.
4. A and B scan each other's security code: "Verified".
5. B reinstalls the app: A sees "B's security code changed".
6. Search "Hi" in the chat on B's phone finds the message.
```

**Additional Information**

```text
Tasks under this story: Mobile-38 spike (08:00), Backend-51 (12:00), Backend-52 (16:00), Backend-53 (08:00),
Mobile-39 (24:00), Mobile-40 (24:00), Mobile-41 (16:00), Mobile-42 (08:00), Mobile-43 (08:00). Total 124:00.
Decision: D-24. Order: after UserStory-21 (calls), before public launch. The spike can run during calls.
Changes to built cards (server can no longer read new messages): Backend-38 (push without text),
Backend-41 (search and links move to the phone), Backend-42 (report attaches messages from the
reporter's phone), Backend-43 / Backend-44 (meta and reply previews inside the ciphertext).
Not in this release: encrypted chat backup, several devices per account.
```

The task cards for this story follow. The mobile cards are Mobile-38 to Mobile-43, in [Mobile tasks for MandM-Release-2](#mobile-tasks-for-mandm-release-2).

#### Backend-51 · End-to-end encryption: key directory

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-51] E2EE: devices upload identity and one-time keys; others fetch them to start an Olm session` | Akshara Peraka | Normal | 12:00 | `backend,chat,security` |

**Description**

```text
Goal
A public key directory so phones can start encrypted sessions (D-24, vodozemac Olm).

Endpoints
- PUT /e2ee/keys { deviceId, identityKey (curve25519), signingKey (ed25519), fallbackKey, signatures }
  -> replaces my device's keys (one device per account: a new device replaces the old one and
  marks my keys "changed" for my contacts).
- POST /e2ee/one-time-keys { keys: [...] } (up to 100) and GET /e2ee/one-time-keys/count.
- POST /e2ee/claim { userIds: [...] } -> per user: device, identity/signing keys, one one-time key
  (claimed once, deleted) or the fallback key. Only for users I may message (D-19) or share a chat with.
- GET /e2ee/keys/{userId} -> identity keys (for the security code), keysChangedAt.
- WS event e2ee.keys_changed { userId } to people who share a chat with them.

Data (migration slot 20, keys part)
- e2ee_devices (user_id PK, device_id, identity_key, signing_key, fallback_key, created_at).
- e2ee_one_time_keys (user_id, key_id, key) ; RLS: owner writes, reads only through claim function.

Acceptance criteria
- A one-time key is handed out at most once; fallback key used when none are left.
- Signatures checked on upload; claim refused for strangers and blocked users.
```

**Steps To Reproduce** (how to test)

```text
1. A uploads keys and 50 one-time keys; B claims A -> one key; count drops to 49.
2. Claim 50 more times -> fallback key returned.
3. A uploads keys from a new device -> B gets e2ee.keys_changed.
4. Stranger X claims A -> 403.
```

**Additional Information**

```text
Depends on: Mobile-38 spike (key formats). Decision: D-24. Migration slot 20, database reviewer.
[UserStory-22]
```

> **Built (2026-12-22), in review.** Migration `0048_e2ee_keys`. The key formats and signed strings are proposed in [E2EE_KEYS.md](E2EE_KEYS.md) (vodozemac's own encodings: unpadded standard base64, Ed25519 signatures over fixed strings that name the user and device) so the build could go ahead before the spike; **Mobile-38 confirms them or asks for changes**. Postman folder 1r; `node scripts/e2ee-sample-keys.mjs <userId>` makes signed bodies. Not built: a rate limit on claims (a contact who drains someone's one-time keys only pushes others onto the fallback key).

---

#### Backend-52 · End-to-end encryption: store and forward encrypted messages

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-52] E2EE: messages carry ciphertext only; to-device key messages; push without text; server search and links off for encrypted messages` | Akshara Peraka | Normal | 16:00 | `backend,chat,security` |

**Description**

```text
Goal
The server stores and forwards encrypted messages without being able to read them (D-24).

Changes
- conversations.e2ee_since (timestamp): set when the switch happens; messages after it must be encrypted.
- messages: ciphertext (text), algorithm ("m.olm" | "m.megolm"), sender_device, session_id.
  body, meta, links and reply_snapshot stay NULL for encrypted messages. kind stays in clear
  (needed for the list icon and counts); deleted_for_everyone, receipts and reactions unchanged.
- To-device messages (Olm-encrypted Megolm room keys): POST /e2ee/to-device { messages: [{ userId, ciphertext }] },
  delivered by WS event e2ee.to_device and fetched with GET /e2ee/to-device?since=, deleted once acknowledged.
- POST /chats/{id}/messages rejects plaintext body in an encrypted chat (400).
- Push (Backend-38): for encrypted messages send a data push { chatId, messageId } with no text; the app decrypts.
- Backend-41: GET /chats/{id}/messages/search and the links tab return only pre-switch messages;
  media counts still work (kind is clear).
- Backend-42 report: accepts { messages: [{ id, plaintext }] } supplied by the reporter.

Data (migration slot 20, messages part)

Acceptance criteria
- No new message in an encrypted chat has body/meta/links readable on the server (e2e checks columns).
- Old messages keep working; chat list, receipts, delete for everyone, clear chat unchanged.
- Push payloads for encrypted messages contain no text.
```

**Steps To Reproduce** (how to test)

```text
1. Switch a chat to E2EE; send ciphertext -> stored; GET messages returns ciphertext only.
2. POST a plaintext body to that chat -> 400.
3. Inspect the FCM payload -> chatId and messageId only.
4. Search in the chat -> only messages before e2ee_since.
```

**Additional Information**

```text
Depends on: Backend-51. Changes Backend-38, 41, 42, 43, 44 behaviour for encrypted messages. Decision: D-24.
[UserStory-22]
```

---

#### Backend-53 · End-to-end encryption: encrypted photos, videos and files

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Backend-53] E2EE: uploads of encrypted chat media (no server thumbnails or transcoding), sizes and expiry unchanged` | Akshara Peraka | Normal | 08:00 | `backend,chat,media,security` |

**Description**

```text
Goal
Chat files are encrypted on the phone (AES-256-CTR + SHA-256, key and hash inside the encrypted
message); the server stores bytes it cannot open.

Changes
- POST /uploads purpose "chat_e2ee": content type application/octet-stream, size limits as D-21,
  no thumbnail, no transcoding, no virus scan of contents (type check moves to the phone).
- The encrypted thumbnail is a second small upload referenced from the message.
- Media Hub (Backend-34/35) never lists chat_e2ee files (already chat-only; confirm with a test).
- Storage usage still counts the encrypted size.

Acceptance criteria
- A downloaded chat_e2ee file is unreadable without the key from the message.
- Thumbnails never generated server-side for chat_e2ee.
```

**Steps To Reproduce** (how to test)

```text
1. Upload an encrypted photo with purpose chat_e2ee -> stored; download returns the same ciphertext.
2. No thumbnail job is queued for it.
3. A 101 MB encrypted document -> 422 (D-21 limit).
```

**Additional Information**

```text
Depends on: Backend-52, Backend-38 (upload pipeline). Decision: D-24.
[UserStory-22]
```

> **Built (2026-12-22), in review, ahead of Backend-52.** Migration `0049_e2ee_media`. `purpose: chat_e2ee` is stored as a chat file with `encrypted = true`, so every chat rule (read, expiry, clear chat, quota, never in Media Hub) holds without new policies; the database refuses a thumbnail, poster, preview, blurhash or transcode for it. The upload part is complete; until Backend-52 such a file cannot be sent in a message in clear (422 `mediaId`). Over the D-21 size is 422 as this ticket asks (a clear chat upload over its size stays 400). The file format is in [E2EE_KEYS.md](E2EE_KEYS.md#encrypted-files-backend-53); the message fields carrying key, iv and SHA-256 are for Backend-52 / Mobile-40. Postman folder 1s.

---

### Carried-over stories (from #2611.02)

The tasks under these stories already exist in the portal with their old IDs (BE-02, BE-09, BE-14, BE-16, BE-17, MOB-02). Their cards stay in §5. Move those tickets to MandM-Release-2 in the portal; do not create them again.

### UserStory-08 · Sign in with a phone number

| Summary                                                            | Assign To      | Priority | Milestone       | Estimate | Tags                                   |
| ------------------------------------------------------------------ | -------------- | -------- | --------------- | -------- | -------------------------------------- |
| `[UserStory-08] User signs in with a phone number and an SMS code` | Akshara Peraka | Normal   | MandM-Release-2 | —        | `user-story,auth,otp,sms,carried-over` |

**Description**

```text
As a user,
I want to sign in with my phone number and an SMS code,
so that I can use the app without an email address.

Acceptance criteria
- The sign-in screen accepts a phone number; a 6-digit code arrives by SMS.
- Entering the code signs the user in; wrong or expired codes are refused as for email.
- Which channels are offered is controlled by .env on the backend.

Carried over from milestone #2611.02.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. With phone sign-in enabled, enter your mobile number: an SMS code arrives within 30 seconds.
2. Enter the code: you are signed in.
3. Enter a wrong code 5 times: further attempts are refused.
```

**Additional Information**

```text
Tasks under this story (existing tickets, cards in §5; move them to this milestone in the portal):
Backend-02 (14:00, was BE-02), Backend-09 (08:00, was BE-09), Mobile-02 (12:00, was MOB-02). Total 34:00.
Blocked by: D-3, D-4, and an SMS provider account with DLT registration.
Today sign-up already stores a mobile number, but there is no phone code and no SmsService.
```

---

### UserStory-09 · Prepare for an occasion

| Summary                                                                                      | Assign To | Priority | Milestone       | Estimate | Tags                                                             |
| -------------------------------------------------------------------------------------------- | --------- | -------- | --------------- | -------- | ---------------------------------------------------------------- |
| `[UserStory-09] Sender sees what is prepared for an occasion: voice note, card, video, gift` | Omsai     | Normal   | MandM-Release-2 | —        | `user-story,home,calendar,occasions,carried-over,needs-decision` |

**Description**

```text
As a sender,
I want to see what I have prepared for an occasion (voice note, card, video, gift),
so that nothing is forgotten.

Acceptance criteria
- Home and Calendar show the preparation chips for each upcoming occasion, with their status.
- The details are defined once decision D-10 is made.

Carried over from milestone #2611.02.
```

**Steps To Reproduce** (how to check the story is done)

```text
To be written once D-10 is decided.
```

**Additional Information**

```text
Tasks under this story: Backend-14 (16:00, was BE-14; card in §5). Mobile card to be written after D-10.
Blocked by: D-10.
```

---

### UserStory-10 · Public holidays in the calendar

| Summary                                                                        | Assign To | Priority | Milestone       | Estimate | Tags                                              |
| ------------------------------------------------------------------------------ | --------- | -------- | --------------- | -------- | ------------------------------------------------- |
| `[UserStory-10] User sees public holidays in the calendar without adding them` | Omsai     | Low      | MandM-Release-2 | —        | `user-story,calendar,carried-over,needs-decision` |

**Description**

```text
As a user,
I want public holidays in my calendar,
so that I do not have to add them myself.

Acceptance criteria
- The calendar shows the public holidays for the user's country (rules from D-11).
- Holidays the user added themselves still show.

Carried over from milestone #2611.02. Today only events of type "festival" appear as holidays.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Open the Calendar for a month with a known public holiday: it shows as a holiday.
2. A festival event added by the user still shows.
```

**Additional Information**

```text
Tasks under this story: Backend-16 (08:00, was BE-16; card in §5). Mobile: none expected.
Blocked by: D-11.
```

---

### UserStory-11 · Search stays fast with a large archive

| Summary                                                                         | Assign To | Priority | Milestone       | Estimate | Tags                                         |
| ------------------------------------------------------------------------------- | --------- | -------- | --------------- | -------- | -------------------------------------------- |
| `[UserStory-11] Search returns results in under a second with 10,000+ memories` | Akshara Peraka     | Normal   | MandM-Release-2 | —        | `user-story,search,performance,carried-over` |

**Description**

```text
As a user with a large archive,
I want search to stay fast,
so that I find a memory in under a second.

Acceptance criteria
- With 10,000+ memories, a search returns in under 1 second.
- Results are the same as today.

Carried over from milestone #2611.02. Search still uses ILIKE on search_text.
```

**Steps To Reproduce** (how to check the story is done)

```text
1. Load 10,000 memories into a test vault.
2. Search a word: results return in under 1 second (check the API timing).
```

**Additional Information**

```text
Tasks under this story: Backend-17 (12:00, was BE-17; card in §5). Mobile: none.
Needs the database reviewer.
```

---

### Mobile tasks for MandM-Release-2

> Written for the Android app (`MandM-Android`). If D-9 = separate codebases, create each card twice, `(Android)` and `(iOS)`, as §5 says. **Assign To** is empty until the mobile owners are agreed.
> Every MOB task here waits for its backend task's **Postman example** (contract first), not for the backend code. Build against the example, then switch to the real API when the BE task is done.

#### Mobile-12 · Replies on capsule detail

| Summary                                                        | Assign To | Priority | Estimate | Tags                      |
| -------------------------------------------------------------- | --------- | -------- | -------- | ------------------------- |
| `[Mobile-12] Capsule detail: list the replies recipients sent` | Akshara Peraka        | High     | 08:00    | `mobile,capsules,replies` |

**Description**

```text
Story: UserStory-02 (sender reads replies).

Goal
The sender sees every reply to a delivered capsule.

Behaviour
1. Capsule detail (feature/capsules/ui/CapsuleScreens.kt) gets a "Replies (n)" section for
   delivered or opened capsules, from GET /capsules/{id}/replies (Backend-25). replyCount comes
   with the capsule.
2. Each reply: recipient name, relative time, text. If it has media (Backend-26), show a photo
   thumbnail (tap for full screen) or an audio player.
3. Paged list (cursor), pull to refresh, empty state "No replies yet".
4. A reply notification (deepLink mm://capsules/{id}) opens capsule detail scrolled to replies.

Acceptance criteria
- Replies show newest first with the right names; a photo reply opens full screen.
- Drafts and sealed (not delivered) capsules show no replies section.
```

**Steps To Reproduce** (how to test)

```text
1. Deliver a capsule and send two replies from the web page (Backend-24), one with a photo.
2. Open the capsule in the app: both replies show, the photo opens full screen.
3. Tap the reply notification: the app opens the capsule at the replies section.
```

**Additional Information**

```text
Depends on: Backend-25 (contract), Backend-26 for media replies (text replies work without it).
```

---

#### Mobile-13 · Change the unlock date on a sealed capsule

| Summary                                                                              | Assign To | Priority | Estimate | Tags              |
| ------------------------------------------------------------------------------------ | --------- | -------- | -------- | ----------------- |
| `[Mobile-13] Allow editing the unlock date while a sealed capsule is still editable` | —         | High     | 04:00    | `mobile,capsules` |

**Description**

```text
Story: UserStory-03.

Goal
Today the app only allows date changes on drafts (CapsuleModels.isDraft). Once Backend-27 moves
the delivery with the date, allow it on sealed capsules too, inside the editable window.

Behaviour
1. Show "Change date" when state is draft, OR state is sealed and editableUntil is in the
   future. Show "Editable until <date, time>" next to it.
2. The picker only allows future dates. After saving, show "Now opens on <new date>".
3. A 400 (window closed) or 409 (already delivering) shows a clear message and refreshes the
   capsule.
4. Unit test: the rule for when the button is shown (draft / sealed in window / sealed after
   window / delivered).

Acceptance criteria
- Within the window the date can be changed and the capsule shows the new date.
- After the window, or once delivering/delivered, the option is hidden.
```

**Steps To Reproduce** (how to test)

```text
1. Seal a capsule. While "Editable until" is in the future, change the date to tomorrow: it saves.
2. Wait for the window to close (or use a capsule sealed earlier): "Change date" is hidden.
```

**Additional Information**

```text
Depends on: Backend-27. Do not release before Backend-27 is live, or the date and the delivery will disagree.
Files: feature/capsules/domain/CapsuleModels.kt, feature/capsules/ui/CapsuleViewModels.kt,
app/src/test/.../CapsuleEditTest.kt.
```

---

#### Mobile-14 · Received tab and received capsule viewer

| Summary                                                                     | Assign To | Priority | Estimate | Tags                              |
| --------------------------------------------------------------------------- | --------- | -------- | -------- | --------------------------------- |
| `[Mobile-14] Received capsules: list, open with photos/videos/audio, reply` | —         | Normal   | 16:00    | `mobile,capsules,recipient,media` |

**Description**

```text
Story: UserStory-05 (recipient who has the app).

Goal
A signed-in user sees capsules sent to them and opens them in the app.

Behaviour
1. A "Received" list (placement per design; e.g. a tab on the Capsules screen) from
   GET /me/received-capsules (Backend-30): sender name and avatar, title, cover (Backend-32),
   delivered date, an "unopened" dot.
2. The capsule viewer, built as a shared component (Mobile-15 reuses it):
   - From <sender>, title, sender's note
   - Memories in date order: title, date (respect occurredPrecision), note, media:
     images (zoomable), video player, audio player
   - Signed URLs expire: on a media load error, reload the capsule once and retry.
3. Reply box at the bottom: POST /me/received-capsules/{id}/reply. Show "Sent".
4. Opening records the open on the server (the GET does it); clear the unopened dot.
5. Accessibility: content descriptions on media; text scales with system font size.

Acceptance criteria
- Only delivered capsules appear; each opens with all its media playable.
- A reply sent from the app reaches the sender (Mobile-12 shows it).
```

**Steps To Reproduce** (how to test)

```text
1. Send a capsule to the email of a test account; wait for delivery.
2. Sign in as that account: the capsule is in Received with an unopened dot.
3. Open it: note, photos, video and audio all work. Send a reply: "Sent".
4. As the sender: the reply shows on capsule detail.
```

**Additional Information**

```text
Depends on: Backend-30 (blocked by D-16), Backend-22 (media shape), Backend-32 for covers (optional).
Needs a design for the Received list and the viewer.
```

---

#### Mobile-15 · Open the email link in the app (Android App Links)

| Summary                                                                             | Assign To | Priority | Estimate | Tags                                 |
| ----------------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------------ |
| `[Mobile-15] App Links: https://<domain>/open/{token} opens the capsule in the app` | —         | Normal   | 06:00    | `mobile,capsules,recipient,deeplink` |

**Description**

```text
Story: UserStory-05.

Goal
If the recipient has the app, tapping the email link opens the capsule in the app instead
of the browser. Without the app, the link still opens the web page (Backend-24).

Behaviour
1. AndroidManifest.xml: an intent-filter with android:autoVerify="true" for
   https://<D-15 domain>/open/* on MainActivity. Today there is only the launcher filter.
2. DeepLinks.parse (core/navigation/MainGraph.kt) accepts this form and extracts the token.
   Validate the token shape; reject anything else, as the existing tests do.
3. Open the Mobile-14 viewer in "token mode": GET /open/{token} and POST /open/{token}/reply.
   No sign-in needed. Do not store the token anywhere (no DataStore, no logs, no analytics).
4. If signed in, offer "Save to my account" (Backend-30 / D-16).
5. Invalid or early token: the same friendly "This link is not available" message as the web.
6. Tests in DeepLinksTest for valid, malformed and foreign-domain links.

Acceptance criteria
- With the app installed, the email link opens the capsule in the app without sign-in.
- Without the app, the same link opens the web page.
```

**Steps To Reproduce** (how to test)

```text
1. Install a build; deliver a capsule to your email.
2. Tap the link in the email on the phone: the app opens the capsule.
3. Uninstall the app and tap again: the web page opens.
4. adb shell am start -a android.intent.action.VIEW -d "https://<domain>/open/bad": the app shows "not available".
```

**Additional Information**

```text
Depends on: D-15 (the domain), Backend-22, Mobile-14 (viewer).
Backend/web side: the domain must serve /.well-known/assetlinks.json with the app's package
name and release signing SHA-256 (add it with Backend-24). Needs release signing to exist.
```

---

#### Mobile-16 · Push notifications (FCM)

| Summary                                                                           | Assign To | Priority | Estimate | Tags                        |
| --------------------------------------------------------------------------------- | --------- | -------- | -------- | --------------------------- |
| `[Mobile-16] Push: register the device with FCM and open the right screen on tap` | —         | Normal   | 10:00    | `mobile,push,notifications` |

**Description**

```text
Story: UserStory-05 (and every notification type from Backend-15).

Goal
The app receives push notifications. Today there is no Firebase in the project.

Behaviour
1. Add Firebase Cloud Messaging (google-services.json per build type, not committed if it
   holds secrets per team rules).
2. Android 13+: ask for POST_NOTIFICATIONS at a sensible moment (after sign-in, with an
   explanation), not on first launch.
3. Register the FCM token with the backend after sign-in and whenever it changes
   (POST /me/devices from Backend-31); unregister on sign-out.
4. On tap, follow the payload's deep link: mm://received-capsules/{id} (Mobile-14),
   mm://capsules/{id} (existing), and the other forms DeepLinks.parse already handles.
5. Notification channels: capsules, replies, reminders, so users can mute each in system settings.

Acceptance criteria
- After sign-in, the device appears in the backend's devices table.
- A capsule delivered to this user shows a push; tapping it opens the capsule.
- Sign-out removes the device; no further pushes arrive.
```

**Steps To Reproduce** (how to test)

```text
1. Sign in on a test phone and allow notifications.
2. Deliver a capsule to that user: a push arrives within a minute; tap it: the capsule opens.
3. Sign out and deliver another: no push.
```

**Additional Information**

```text
Depends on: Backend-31 (push sending and the device registration endpoint).
Needs: the Firebase project (shared with the backend's FCM key).
```

---

#### Mobile-17 · Capsule cover photo on Home, Calendar and the capsule list

| Summary                                                          | Assign To | Priority | Estimate | Tags                            |
| ---------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------- |
| `[Mobile-17] Show capsule covers; let the sender pick the cover` | —         | Normal   | 06:00    | `mobile,capsules,home,calendar` |

**Description**

```text
Story: UserStory-06.

Behaviour
1. Show coverThumbUrl on capsule items in Home upcoming moments (feature/home), the Calendar
   (feature/calendar, month and list) and the capsule list. Placeholder when null.
   Use the blurhash, if present, while loading.
2. Capsule detail: "Choose cover" opens a grid of the capsule's photos; selecting one sends
   PATCH /capsules/{id} with coverMediaId. Allowed after sealing (Backend-32 excludes it from the freeze).
3. Cache images; never log or persist signed URLs beyond the image cache.

Acceptance criteria
- A capsule with photos shows a cover on Home, Calendar and the list.
- Picking another photo updates the cover everywhere after refresh.
```

**Steps To Reproduce** (how to test)

```text
1. Create a capsule with two photo memories: Home shows the first photo as the cover.
2. Choose the second photo as cover: Home, Calendar and the list all show it.
```

**Additional Information**

```text
Depends on: Backend-32.
```

---

#### Mobile-18 · Person photo from the camera or gallery

| Summary                                                               | Assign To | Priority | Estimate | Tags                  |
| --------------------------------------------------------------------- | --------- | -------- | -------- | --------------------- |
| `[Mobile-18] Person form: pick or take a profile photo and upload it` | —         | Normal   | 06:00    | `mobile,people,media` |

**Description**

```text
Story: UserStory-07.

Behaviour
1. On the add/edit person form (feature/people/ui/PeopleScreens.kt): tap the avatar ->
   "Take photo" / "Choose from gallery" / "Remove photo". Use the system Photo Picker
   (no storage permission needed).
2. Square crop, resize to e.g. 1024 px, JPEG.
3. Upload with purpose "avatar" through the existing upload pipeline
   (feature/capsules/data/UploadPipeline.kt), then PATCH /members/{id} with avatarMediaId.
4. Show progress; on failure keep the old photo and offer retry.
5. The new photo shows in the People list, person detail, the capsule person picker and Home.

Acceptance criteria
- A photo can be set without creating a memory, and no memory appears in the timeline.
- Remove photo clears it everywhere.
```

**Steps To Reproduce** (how to test)

```text
1. Edit a person, choose a gallery photo, save: the avatar shows in the list and detail.
2. Check the timeline: no new memory.
3. Remove photo: the placeholder returns.
```

**Additional Information**

```text
Depends on: Backend-33.
```

---

#### Mobile-19 · Me → Media Hub: photos and videos by date

| Summary                                                                                              | Assign To | Priority | Estimate | Tags                   |
| ---------------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ---------------------- |
| `[Mobile-19] Me page: Media Hub row below Change username, date-grouped photo/video grid and viewer` | —         | Normal   | 12:00    | `mobile,media,profile` |

**Description**

```text
Story: UserStory-12.

Behaviour
1. Me page (feature/profile/ui/MeScreen.kt): add a "Media Hub" row directly below "Change username",
   with a photo icon and the total count from GET /media/summary (e.g. "412").
2. Media Hub screen: a 3-column grid from GET /media, grouped under sticky date headers, newest first.
   Header text: "Today", "Yesterday", then "Fri, 6 Dec 2026" (dates come from the item's "date" field;
   do not recalculate them on the phone).
3. Filter chips: All · Photos · Videos (type=all|photo|video).
4. Infinite scroll with nextCursor; thumbnails cached; a placeholder while loading.
5. Video tiles show a play badge and the duration (mm:ss).
6. Tap a tile: full-screen viewer with swipe between items (photo zoom, video playback),
   and a "Go to memory" action that opens the memory detail.
7. Empty state: "Photos and videos you add to memories will appear here" with an "Add a memory" button.
8. Pull to refresh. On a signed URL that has expired, reload that page of items once and retry.
9. Strings in strings_profile.xml (or a new strings_media.xml).

Acceptance criteria
- The row sits directly below Change username on the Me page.
- Items are grouped by date, newest first, with no item shown twice while scrolling.
- Filters, viewer, "Go to memory" and the empty state work as described.
```

**Steps To Reproduce** (how to test)

```text
1. Open Me: "Media Hub" is directly below "Change username", with a count.
2. Open it: today's photos and videos under "Today", older ones under their dates.
3. Tap Videos: only videos. Tap one: it plays full screen.
4. Swipe in the viewer to the next item; tap "Go to memory": the right memory opens.
5. A new account: the empty state shows, and "Add a memory" opens the memory composer.
6. Scroll a long list (100+ items): no duplicates, no blank tiles after loading.
```

**Additional Information**

```text
Depends on: Backend-34 contract (build against the Postman examples first).
[UserStory-12]
```

---

#### Mobile-20 · Media Hub: Received and Sent chips

| Summary                                                                                       | Assign To | Priority | Estimate | Tags                           |
| --------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------------------ |
| `[Mobile-20] Media Hub: Received / Sent chips for photos and videos that travelled in capsules` | —         | Normal   | 06:00    | `mobile,media,capsule,profile` |

**Description**

```text
Story: UserStory-12. Builds on Mobile-19.

Behaviour
1. Two rows of chips on the Media Hub screen:
   Row 1 (source): All · Received · Sent      -> source=all|received|sent
   Row 2 (type):   All · Photos · Videos      -> type=all|photo|video
   Any combination works (e.g. Sent + Videos). Changing either resets the list and its cursor.
2. Same date-grouped grid, headers and paging as Mobile-19.
3. Counts on the source chips from GET /media/summary?source=... (optional; hide on error).
4. Viewer action by origin:
   - origin "received": "Open capsule" -> received capsule viewer (GET /me/received-capsules/{capsule.id}).
   - origin "vault": "Go to memory" as before; if capsule is set, also "Open capsule" (sender's capsule detail).
5. Empty states: Received "Photos and videos from capsules sent to you will appear here";
   Sent "Photos and videos you send in capsules will appear here once they are delivered".

Acceptance criteria
- Received shows only files from capsules delivered to me; Sent only files I sent in delivered capsules.
- No item shown twice while scrolling, in any combination of chips.
- "Open capsule" opens the right capsule.
```

**Steps To Reproduce** (how to test)

```text
1. Send a capsule with a photo and a video to a second account; let it deliver.
2. Sender: Media Hub -> Sent: both items under their date. Sent + Videos: only the video.
3. Recipient: Media Hub -> Received: both items; tap one -> "Open capsule" opens it.
4. A sealed capsule for next year: nothing new under Sent or Received.
```

**Additional Information**

```text
Depends on: Backend-35 contract (Postman examples), Mobile-19.
[UserStory-12]
```

---

#### Mobile-21 · Chats tab: chat list and conversation screen

| Summary                                                                                    | Assign To | Priority | Estimate | Tags          |
| ------------------------------------------------------------------------------------------ | --------- | -------- | -------- | ------------- |
| `[Mobile-21] Chats tab: chat list, new chat / new group, conversation screen with text and ticks` | —         | Normal   | 20:00    | `mobile,chat` |

**Description**

```text
Story: UserStory-13. Replaces the "Coming soon" Chats tab (D-7).

Behaviour
1. Chat list (GET /chats): photo, name, last message preview, time ("10:42", "Yesterday",
   "06/12/26"), unread badge, muted icon; newest first; paging; pull to refresh; search by name.
2. New chat button: contacts allowed by D-18 (GET /chats/contacts), and "New group"
   (pick members, name, photo).
3. Conversation screen: message bubbles (mine right, theirs left), date separators
   ("Today", "Yesterday", "6 December 2026"), sender name in groups, reply preview, system messages.
4. Composer: text with emoji keyboard, send button; long press a message -> Reply, Copy,
   Delete for me, Delete for everyone (only within the window), Info (who read it, in groups).
5. Ticks on my messages: ✓ sent, ✓✓ grey delivered, ✓✓ blue read; clock icon while not yet sent.
6. Older messages load when scrolling up; open at the first unread with an "N unread messages" marker.
7. Group info: members, add/remove (admin), leave group, mute (8 hours / 1 week / always).
8. Empty states: no chats yet -> "Start a chat with your family" + New chat.

Acceptance criteria
- List, conversation, group creation and long-press actions work as described.
- No message shown twice; order always by server id once sent.
```

**Steps To Reproduce** (how to test)

```text
1. Open Chats: the list matches the other phone's conversations.
2. Start a chat with B, send "Hi": clock -> ✓ -> ✓✓; when B opens it -> blue ✓✓.
3. Create a group with B and C; rename it; remove C (admin).
4. Long press -> Delete for everyone: B sees "This message was deleted".
```

**Additional Information**

```text
Depends on: D-18, Backend-36 contract (Postman examples).
[UserStory-13]
```

#### Mobile-22 · Chats: live updates, typing, online, offline queue

| Summary                                                                                    | Assign To | Priority | Estimate | Tags                   |
| ------------------------------------------------------------------------------------------ | --------- | -------- | -------- | ---------------------- |
| `[Mobile-22] Chats: WebSocket client, live ticks, typing, online/last seen, offline send queue` | —         | Normal   | 14:00    | `mobile,chat,realtime` |

**Description**

```text
Story: UserStory-13. Builds on Mobile-21.

Behaviour
1. Connect to the chat WebSocket (Backend-37) while the app is in the foreground; reconnect with
   back-off and a fresh token; disconnect in the background.
2. message.new / receipt / message.deleted / chat.updated update the list and the open chat instantly.
3. Send delivered when a message arrives, read when it is on screen in an open chat.
4. Top bar: "typing…" (group: "Asha is typing…"), "online", or "last seen today at 10:42".
   Send typing at most every 3 s while the user types.
5. Offline: messages are saved locally (Room) with a clientId and the clock icon, sent in order when
   back online; a failed message shows "Tap to retry". Never sent twice (same clientId).
6. Chat list and recent messages cached locally, so Chats opens instantly without network.
7. On reconnect, fetch what was missed (GET /chats/{id}/messages?after=).

Acceptance criteria
- Two phones: a message appears on the other in about a second with the chat open.
- Airplane mode: 3 messages sent later, in order, once each.
- Killing the app with pending messages: they are sent on next launch.
```

**Steps To Reproduce** (how to test)

```text
1. Two phones in the same chat: type on one -> "typing…" on the other.
2. Close the app on one: the other shows "last seen …".
3. Airplane mode, send 3 messages, turn it off: all 3 arrive in order, once.
```

**Additional Information**

```text
Depends on: Backend-37 contract, Mobile-21.
[UserStory-13]
```

#### Mobile-23 · Chats: photos, videos, voice notes and push

| Summary                                                                                     | Assign To | Priority | Estimate | Tags                |
| ------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ------------------- |
| `[Mobile-23] Chats: send photos, videos and voice notes; push notifications open the chat` | —         | Normal   | 12:00    | `mobile,chat,media` |

**Description**

```text
Story: UserStory-13. Builds on Mobile-21 and Mobile-16 (push).

Behaviour
1. Attach button: camera, gallery (photos and videos, several at once), with a caption.
   Upload with progress on the bubble; cancel; retry on failure.
2. Hold the mic button to record a voice note; slide to cancel; release to send; shows length.
   Playback with a progress bar and speed (1x / 1.5x / 2x).
3. Photo/video bubbles open full screen (zoom, play); voice bubbles play inline.
4. Push: tapping a chat notification opens that chat (mm://chats/{id}); no notification for the
   chat that is open on screen; muted chats send none.
5. App icon badge shows total unread.

Acceptance criteria
- Photo, video and voice messages send, show and play on the other phone.
- Push opens the right chat; muted chats are silent.
```

**Steps To Reproduce** (how to test)

```text
1. Send 3 photos with a caption: B sees them as one group of bubbles.
2. Record a 20 s voice note: B plays it at 1.5x.
3. App closed on B: A sends a message, B taps the push -> the chat opens.
```

**Additional Information**

```text
Depends on: Backend-38 contract, Mobile-21, Mobile-16.
[UserStory-13]
```

---

#### Mobile-24 · Chats: find people by username and chat requests

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-24] Chats: search people by username, send and answer chat requests, group invites` | — | Normal | 16:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-14. Builds on Mobile-21..23.

Behaviour
1. Chats tab -> search icon -> "Find people": type a username (at least 2 letters, debounced),
   results with avatar, name, @username and one button by relation:
   family/connected -> "Message" (opens the chat); none -> "Request"; requested -> "Requested"
   (tap to cancel, with confirmation); incoming -> "Accept".
2. "Requests" row at the top of the Chats tab with the incoming count; opens Requests:
   Incoming (Accept / Delete; group invites show the group name and who added you) and Sent
   (Requested; Cancel).
3. Accept opens the new chat. Delete removes it silently.
4. New chat / new group pickers list family and connected people; searching a stranger in the
   group picker adds them as "invited" (shown with a label in Group info).
5. Push: "wants to chat" opens Requests; "accepted your request" opens the chat.
6. Loading, empty ("No requests"), error + retry on every list; 409/403 shown as plain messages.

Acceptance criteria
- A stranger can only be requested; family can be messaged directly.
- Requests list, count badge and buttons update live (WS) and on pull to refresh.
- After Accept both phones show the chat.
```

**Steps To Reproduce** (how to test)

```text
1. A finds B by username, taps Request -> "Requested". B sees the Requests badge, accepts -> chat opens on both.
2. B deletes C's request -> C still sees "Requested".
3. A finds D (shares a vault) -> "Message" opens the chat directly.
```

**Additional Information**

```text
Depends on: Backend-39 contract, Mobile-21, Mobile-22, Mobile-16.
[UserStory-14]
```

---

#### Mobile-25 · Me → Edit profile

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-25] Me page: Edit profile screen for name, profile photo, time zone and language` | — | Normal | 08:00 | `mobile,profile` |

**Description**

```text
Story: UserStory-15.

Behaviour
1. Me page (feature/profile/ui/MeScreen.kt): tap the photo/name header or an "Edit profile" row.
2. Edit profile screen, filled from GET /users/me:
   - Photo: tap -> Take photo / Choose from gallery / Remove photo.
     Upload with POST /uploads { purpose: "avatar" } as in Mobile-18, then PATCH /users/me
     { avatarMediaId }. Remove sends { avatarMediaId: null }.
   - Name: text field, 1..200 characters.
   - Time zone: searchable list of IANA zones (ZoneId.getAvailableZoneIds(), "Area/City" only),
     with "Use this phone's time zone" at the top.
   - Language: list of supported app languages (en-IN for now; more later).
   - @username row opens the existing Change username screen (MOB-03); email and phone are shown
     read-only.
3. Save sends only the fields that changed (PATCH /users/me) and is disabled when nothing changed.
   The response replaces the cached profile, so Home's avatar and greeting update at once.
4. 422: show the message under the field it names. Network error: keep the edits and offer Retry.
5. Leaving with unsaved changes asks "Discard changes?".

Acceptance criteria
- Changes show on Me and Home immediately and survive an app restart.
- The photo appears for family in chats and search after save.
- Nothing is sent when nothing changed.
```

**Steps To Reproduce** (how to test)

```text
1. Change the name and save -> Me and Home show the new name.
2. Take a photo, save -> the avatar appears on Me and Home; another phone sees it in chats.
3. Remove the photo -> initials are shown again.
4. Pick America/New_York -> calendar "today" and countdowns follow that zone.
5. Clear the name -> Save shows "Name is required" and sends nothing.
```

**Additional Information**

```text
Depends on: Backend-40 contract, Backend-33 / Mobile-18 (avatar upload), MOB-03.
[UserStory-15]
```

---

#### Mobile-26 · Contact info screen (tap the name at the top of a chat)

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-26] Chats: tapping the name in a 1-to-1 chat opens Contact info (photo, about, media strip, mute, media visibility, groups in common, clear, block, report)` | — | Normal | 14:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-16. Design: the lead's WhatsApp contact info screenshot (2026-12-16), in MandM colours.

Today: ChatHeader (feature/chats/ui/ConversationScreen.kt) is clickable only when chat.isGroup
and opens GroupInfoScreen. A 1-to-1 header does nothing.

Behaviour
1. Tapping the photo or name in a 1-to-1 chat opens Contact info (GET /chats/{id}/info, Backend-41);
   groups keep opening Group info.
2. Top: back arrow, ⋮ menu (Share contact -> sends a contact message, Mobile-29).
   Large round photo (tap -> full screen, pinch to zoom), name, @username,
   "online" / "last seen today at 10:42", About line (hidden when empty).
3. Button row: Search (opens the chat in search mode, Mobile-27) and Mute / Unmute.
   No Voice, Video or Pay buttons (not in this release).
4. "Media, links and docs  N >" with a horizontal strip of up to 8 thumbnails (video shows a play
   icon and length). Tap the row -> Mobile-27; tap a thumbnail -> full-screen viewer.
5. Manage storage: size of this chat's files ("213.4 MB"). Read-only in this release.
6. Notifications: Mute 8 hours / 1 week / Always, or Unmute (PATCH /chats/{id}/mute).
7. Media visibility: "Show newly downloaded media from this chat in your phone's gallery", on/off,
   stored on the phone per chat (default off). When on, photos and videos received in this chat are
   saved to Pictures/MandM via MediaStore.
8. Groups in common: list with photo, name and member count; tap opens the group chat.
9. Red rows at the bottom: Clear chat (confirm, Mobile-30), Block @username / Unblock, Report @username
   (reason list, "Also block" tick). Block and Report are hidden until Backend-42 ships (D-22).
10. If they blocked me: no photo, About or last seen (fields are null), as WhatsApp shows.
11. Me -> Edit profile (Mobile-25) gains an "About" field (0..139 characters, counter).
12. Loading skeleton, error + retry; updates live when presence changes (WebSocket presence event).

Acceptance criteria
- Header tap opens Contact info in 1-to-1 chats and Group info in groups.
- Everything shown matches the API; mute and media visibility persist after restart.
- No "Encryption" row and no call or pay buttons.
```

**Steps To Reproduce** (how to test)

```text
1. Open a chat with A and tap A's name: Contact info with A's photo, @username, last seen and About.
2. Tap the photo: full screen. Back: Contact info.
3. Mute 8 hours: the chat list shows the muted icon. Turn on Media visibility; A sends a photo: it is in the phone gallery.
4. Groups in common: tap the group -> the group chat opens.
5. Set your own About on Edit profile: another phone sees it in Contact info.
```

**Additional Information**

```text
Depends on: Backend-41 contract, Backend-42 contract (block/report rows), Mobile-21, Mobile-25.
Files: new feature/chats/ui/ContactInfoScreen.kt + ViewModel; ConversationScreen.kt (header click);
feature/profile (About field).
[UserStory-16]
```

#### Mobile-27 · Media, links and docs screen, and search inside a chat

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-27] Chats: Media / Links / Docs tabs for a chat, "Show in chat", and search inside a conversation with up/down` | — | Normal | 10:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-16. Opened from Contact info (Mobile-26) and from Group info.

Behaviour
1. Media, links and docs screen with three tabs (GET /chats/{id}/media?type=…, Backend-41):
   - Media: grid of photos and videos, grouped by month ("December 2026"); tap -> full-screen viewer
     that swipes through all media of the chat, with "Show in chat" in its menu.
   - Links: rows with domain, URL and the message text; tap opens the browser (Custom Tabs);
     long press -> Show in chat, Copy link.
   - Docs: rows with file-type icon, name, size and date; tap opens the file (as in Mobile-28).
   Paged on scroll; empty states "No media", "No links", "No documents".
2. Search inside a chat: from Contact info / Group info "Search" or the chat's ⋮ menu -> "Search".
   The top bar becomes a search field; results come from GET /chats/{id}/messages/search; the chat
   jumps to the newest match (GET …/messages?around=) and highlights the words; up/down arrows move
   between matches; "3 of 12"; "No results".
3. "Show in chat" and search both use around=: if the message is not loaded, the chat reloads around it,
   scrolls to it and flashes its background.

Acceptance criteria
- Tabs show the same counts as Contact info; deleted messages never show.
- Search finds text in old messages that are not loaded yet and moves between them with the arrows.
- Show in chat lands on the right message.
```

**Steps To Reproduce** (how to test)

```text
1. Contact info -> Media, links and docs: photos under "December 2026"; a link opens in the browser.
2. Long press a link -> Show in chat: the chat scrolls to that message and highlights it.
3. Search "lunch" in a chat with 500 messages: the newest match is shown, ↑ goes to older ones, "2 of 5".
```

**Additional Information**

```text
Depends on: Backend-41 contract, Mobile-26. Docs tab needs Backend-43 / Mobile-28 to have anything to show.
[UserStory-16]
```

#### Mobile-28 · Paperclip sheet with eight tiles; documents and audio files

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-28] Chats: attach sheet with Gallery, Camera, Video, Document, Audio, Contact, Location, Memory; send, show and open documents and audio files` | — | Normal | 12:00 | `mobile,chat,media` |

**Description**

```text
Story: UserStory-17. Design: the lead's attach-sheet mockup (2026-12-16), without the Capsule tile.

Today: AttachSheet (feature/chats/ui/ChatsAttach.kt) has Gallery, Camera, Video, and its comment
says the other tiles were left out because the server had no kinds for them. Backend-43 adds them.

Behaviour
1. Sheet layout as the mockup, 3 per row: Gallery, Camera, Video / Document, Audio, Contact /
   Location, Memory. Same tile style as today. Contact, Location and Memory open Mobile-29's flows.
2. Document: system picker (ACTION_OPEN_DOCUMENT, several files up to 10). Before sending: list with
   name and size, optional caption. Files over 100 MB or of a refused type (D-21) show a message and
   are not sent.
   Upload with POST /uploads { purpose: chat, kind: document, fileName, mimeType, sizeBytes }, progress
   on the bubble, cancel, retry (the existing ChatMediaUploader + outbox).
3. Document bubble: icon by type (PDF, Word, Excel, PowerPoint, ZIP, other), name, size, type label,
   caption. Tap: download to the app cache with progress, then open with ACTION_VIEW through the
   FileProvider; if no app can open it, "No app to open this file". Menu: Save to Downloads, Share.
4. Audio: system picker for audio/*; the bubble shows a music icon, file name, play/pause, seek bar and
   length. Only one audio or voice note plays at a time (reuse the voice note player).
5. Chat list preview and reply quotes: "📄 Report.pdf", "🎵 Song.mp3".
6. Offline: documents and audio queue in the outbox like photos.

Acceptance criteria
- The sheet shows eight tiles and no Capsule tile.
- A PDF and a DOCX send, show with the right icon and size, and open on the other phone.
- An MP3 plays inline with seeking; starting it stops a playing voice note.
- An .apk is refused before upload with a clear message.
```

**Steps To Reproduce** (how to test)

```text
1. Tap the paperclip: eight tiles as in the mockup.
2. Document -> pick a PDF and a DOCX -> send: two bubbles with progress, then sent.
3. On the other phone tap the PDF: it downloads and opens in a PDF viewer. Menu -> Save to Downloads.
4. Audio -> pick an MP3 -> it plays on the other phone; seek to the middle.
5. Airplane mode, send a document, turn it off: it uploads and sends once.
```

**Additional Information**

```text
Depends on: Backend-43 contract, Mobile-23 (uploader, player). Decision D-21 (types and sizes; default applies).
[UserStory-17]
```

#### Mobile-29 · Share a contact, a location or a memory in a chat

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-29] Chats: Contact, Location and Memory tiles: pickers, bubbles and opening them` | — | Normal | 14:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-17. Opened from the Contact, Location and Memory tiles of Mobile-28.

Contact
1. Picker with two tabs: "On MandM" (my chat contacts, GET /chats/contacts) and "Phone"
   (READ_CONTACTS asked only here; if refused, the tab explains and offers Settings).
2. Phone contact: choose which numbers and emails to include (max 5 each), then send.
3. Bubble: avatar or initials, name, "@username" for MandM people.
   Button by relation: Message (opens the chat) / Request (chat request, Mobile-24) / Requested;
   for a phone contact: "Add to contacts" (ACTION_INSERT with the name, numbers and emails).

Location
4. Map screen (Google Maps SDK for Android; needs a Maps API key in local.properties / CI secrets)
   with my position (ACCESS_FINE_LOCATION asked here) and accuracy circle.
   "Send your current location", or drag the map to place the pin and "Send this location".
   Optional name: shown as the place name from the device Geocoder if available.
5. Bubble: static map preview (Maps SDK lite mode) with the pin, name and address under it.
   Tap opens the maps app (geo:lat,lng?q=lat,lng(name)).
6. Location off or permission refused: message with a button to turn it on.

Memory
7. Picker: my memories, newest first, with search by title and vault filter (existing memories API),
   each with cover, title and date. Select one -> preview card + optional caption -> Send.
8. Bubble: cover image, title, date, "12 photos", vault name.
   Tap -> read-only memory view (GET /messages/{id}/memory): photos (swipe, full screen) and text.
   Unavailable (410 / unavailable: true) -> card shows "Memory no longer available".

Previews in the chat list and reply quotes: "👤 Name", "📍 Location", "✨ Memory title".

Acceptance criteria
- All three send, show and open correctly on the other phone.
- Permissions are asked only when the tile is used; refusing them never crashes and explains why.
- A deleted memory shows the unavailable card.
```

**Steps To Reproduce** (how to test)

```text
1. Contact -> On MandM -> C: the other phone taps "Message" -> chat with C opens (or "Request").
2. Contact -> Phone -> pick one with two numbers, keep one: "Add to contacts" fills that number.
3. Location -> Send your current location: the other phone sees the map and opens Google Maps at that spot.
4. Location -> drag the pin to another street -> Send this location.
5. Memory -> "Diwali 2025" -> Send: the other phone opens it and swipes its photos.
   Delete the memory: the card says "Memory no longer available".
```

**Additional Information**

```text
Depends on: Backend-43 contract, Mobile-28, Mobile-24 (Request button). Needs a Google Maps API key.
Decision D-21 (what a shared memory shows; default applies).
[UserStory-17]
```

#### Mobile-30 · Swipe to reply, jump to the quoted message, select many, clear and delete chats

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-30] Chats: swipe to reply, tap a quote to jump, reply privately, multi-select delete, clear chat and delete chat` | — | Normal | 12:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-18. Builds on Mobile-21, where long press -> Reply / Copy / Delete for me /
Delete for everyone and the ReplyBar already exist (ConversationScreen.kt).

Reply
1. Swipe a bubble to the right past a threshold -> reply bar opens (haptic tick); the bubble springs back.
2. Reply bar and quotes in bubbles show a thumbnail and a label for non-text kinds
   ("📷 Photo", "🎥 Video", "🎤 Voice message 0:12", "📄 name", "🎵 name", "👤 name", "📍 Location",
   "✨ title"), using the richer replyTo from Backend-44.
3. Tap a quote -> scroll to the original and flash it; if not loaded, load around it
   (GET …/messages?around=) and then scroll. Deleted original: "This message was deleted", not tappable.
4. Group message menu: "Reply privately" (only when allowed) -> opens or creates the 1-to-1 chat
   with the quote attached (replyToChatId).

Delete
5. Long press -> selection mode instead of the dropdown menu: the message is ticked, tap others to
   add/remove (max 100); top bar: ✕, count, Reply (when one is selected), Copy, Delete.
6. Delete dialog: "Delete for everyone" (only when all selected are mine, sent, and within 1 hour),
   "Delete for me", "Cancel". Calls POST /messages/delete; the bubbles change at once and roll back on error.
7. My deleted-for-everyone messages show "You deleted this message"; others' show "This message was deleted".
8. Clear chat: ⋮ menu and Contact info -> "Clear this chat?" -> POST /chats/{id}/clear; local cache
   (Room) cleared for that chat too.
9. Delete chat: long press a row in the chat list -> Delete chat (direct) or Exit group and delete
   (leave, then DELETE /chats/{id}?for=me); also in Contact info. The row disappears; it comes back
   when a new message arrives (WebSocket / next refresh).

Acceptance criteria
- Swipe and long press both start a reply; quotes jump correctly, also to unloaded messages.
- Multi-select delete works for 1..100 messages with the right options offered.
- Clear and delete chat change only my phone and account, never the other person's.
```

**Steps To Reproduce** (how to test)

```text
1. Swipe a photo to the right: reply bar with thumbnail. Send.
2. Tap the quote: it scrolls to the photo and flashes it. Tap a quote 300 messages up: it loads and scrolls.
3. Group: long press C's message -> Reply privately -> chat with C opens with the quote.
4. Select 3 of your recent messages -> Delete -> Delete for everyone: the other phone sees 3 deleted messages.
5. Select one of theirs: only "Delete for me".
6. ⋮ -> Clear chat: empty here, unchanged on the other phone. Chat list -> long press -> Delete chat: gone;
   the other phone writes: it is back with only the new message.
```

**Additional Information**

```text
Depends on: Backend-44 contract, Backend-41 (around=), Mobile-21, Mobile-22.
[UserStory-18]
```

#### Mobile-31 · Status row and full-screen Status viewer

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-31] Status: row of Status rings at the top of Chats, full-screen viewer with progress bars, mark viewed, mute, reply` | — | Normal | 16:00 | `mobile,status` |

**Description**

```text
Story: UserStory-19. Place in the app per D-20 (default: top of the Chats tab).

Behaviour
1. Status row at the top of the Chats tab (GET /statuses/feed, Backend-45): "My status" first
   (my photo with a + badge, or a ring when I have updates), then "Recent" (coloured ring, unviewed first),
   then "Viewed" (grey ring). The ring is split into segments, one per update. "Muted" people are in a
   collapsed section at the end of a "See all" Status screen.
2. Viewer (full screen, dark): segmented progress bars, name, avatar and "15 minutes ago" at the top.
   Photo: 5 s. Video: its length (max 30 s), sound on. Text: 5 s, on its background with its font.
   Caption at the bottom.
3. Gestures: tap right = next, tap left = previous, hold = pause, swipe down = close,
   at the end of a person -> next person with unviewed updates; swipe left/right = next/previous person.
4. Each update shown -> POST /statuses/{id}/views (queued offline, sent once).
5. Reply: "Reply" field at the bottom (swipe up or tap); sending posts POST /statuses/{id}/reply
   (Backend-46) and shows "Reply sent"; the viewer pauses while typing. Hidden when I cannot chat with them.
6. ⋮ in the viewer: Mute <name> / Unmute, View contact (Contact info, Mobile-26).
7. Live: status.new / status.deleted (WebSocket) refresh the row; expired updates drop out on time.
8. Images and the next update are preloaded; videos stream. Feed cached for instant start.

Acceptance criteria
- Unviewed people come first with a coloured ring; after viewing, the ring turns grey.
- Progress, gestures and auto-advance work as described.
- A reply arrives in the 1-to-1 chat with the status quoted.
- Muted people never show a coloured ring and sit in Muted.
```

**Steps To Reproduce** (how to test)

```text
1. Another phone posts a photo and a text status: the Chats tab shows its ring with 2 segments.
2. Open it: photo for 5 s, then the text; hold to pause; swipe down to close; the ring is grey.
3. Reply "Nice!": the chat with them shows the reply with the photo thumbnail.
4. ⋮ -> Mute: they move to Muted.
5. The other phone deletes an update: it disappears from the row without refreshing.
```

**Additional Information**

```text
Can start now on Backend-45 (built, Postman folder "1o · Mobile API — Status (Backend-45)"):
row, viewer, mute / unmute, "See all" with Muted. GET /statuses/feed → { mine, recent, muted };
GET /statuses/users/{id} (404 = nothing for me); PUT / DELETE /statuses/mutes/{userId}.
Item: id, kind photo|video|text, url, thumbnailUrl, width, height, durationSeconds, text, background,
font, caption, createdAt, expiresAt. Backgrounds teal green blue navy purple plum pink red orange
amber brown charcoal; fonts sans serif mono script bold (the app maps each token to a colour / face).
Drop an item locally at expiresAt. Until Backend-46: viewed / allViewed are always false, so keep
what I have seen on the device for the grey ring and switch to the server values later.
Waits for Backend-46: POST /statuses/{id}/views, reply, status.* WebSocket events (steps 4, 5, 7).
Depends on: Backend-45 (built), Backend-46, Mobile-21, Mobile-22 (WebSocket). Decision D-20 (defaults).
[UserStory-19]
```

#### Mobile-32 · Post a Status, Status privacy, viewers list

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-32] Status: post photo, video or text status with caption, Status privacy screen, My status list with viewers and delete` | — | Normal | 16:00 | `mobile,status,media` |

**Description**

```text
Story: UserStory-19.

Post
1. From "My status": camera button (photo, or hold for video) and pencil button (text status).
   Camera screen also opens the gallery (photos and videos, up to 10 at once).
2. Video over 30 s: trim screen to choose a 30 s part (Media3 Transformer), then upload.
3. Editor: caption (max 700), and for photos crop/rotate. Send -> each item uploads
   (POST /uploads { purpose: status }) then POST /statuses with a clientId; progress on "My status";
   failures show "Tap to retry". Works through the outbox when offline.
4. Text status: full-screen coloured background, large centred text (max 700), buttons to change
   background (12 colours) and font (5), Send.

Privacy
5. Status privacy screen (⋮ on the Status row -> Status privacy):
   "My contacts", "My contacts except…", "Only share with…", each "…" opening a contact picker with search
   and Select all. Shows "Changes apply to status updates you send after this." Save -> PUT /statuses/privacy.

My status
6. My status list: each update with thumbnail, time, eye icon + view count; tap -> plays it; swipe up
   (or eye icon) -> viewers list (GET /statuses/{id}/viewers): avatar, name, time; live updates via
   status.viewed. ⋮ -> Delete (confirm) -> DELETE /statuses/{id}; Share is not in this release.
7. Updates show "Expires in 3 h" on long press info.

Acceptance criteria
- Photo, video (trimmed to 30 s) and text statuses post and show on contacts' phones.
- Privacy "except" and "only" take effect for new updates, as shown on another phone.
- View counts and the viewers list are correct and update live; delete removes the update for everyone.
```

**Steps To Reproduce** (how to test)

```text
1. My status -> camera -> photo -> caption "Sunday lunch" -> Send: progress, then a ring on My status.
2. Pick a 50 s video: the trim screen appears; send 30 s.
3. Pencil -> type, change background twice -> Send: contacts see the same colour and font.
4. Status privacy -> My contacts except… -> C -> Save; post again: C sees only the older updates.
5. Another phone views: My status shows 1 view; viewers list shows the name and time.
6. Delete an update: it disappears on the other phone.
```

**Additional Information**

```text
Can start now on Backend-45 (built): post, privacy, My status list with delete.
Upload: POST /uploads { purpose: "status", kind: image | video } (photo 16 MB; video 64 MB), then
complete with durationMs for a video (over 30000 or missing → 422; trim first). POST /statuses
{ clientId, kind photo|video|text, mediaId | text, background, font, caption } → 201; same clientId
again returns the same update (safe to retry); 422 per field; 429 code status_limit (30 in 24 h:
"You've posted a lot today. Try again later."). DELETE /statuses/{id} → 204.
GET / PUT /statuses/privacy { mode contacts|except|only, userIds } — userIds must be my contacts
(pick from GET /chats/contacts; 422 otherwise), at most 500.
Waits for Backend-46: view counts and the viewers list (step 6); viewCount reads 0 until then.
Depends on: Backend-45 (built), Backend-46 (viewers), Mobile-31. Decision D-20 (defaults).
[UserStory-19]
```

---

#### Mobile-33 · Add multiple photos or videos to one capsule memory

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| [Mobile-33] Capsule memories: add up to 10 photos or videos to one memory | — | Normal | 08:00 | mobile,capsule,memory,media |

**Description**

Story: UserStory-12. In the capsule draft's Memories section, let one memory contain multiple
photos and videos under the same title and message.

1. Replace the single-file picker with the system multi-photo/video picker. Allow up to 10 files
   per memory, including a mix of photos and videos. Show removable previews and the selected count.
2. Keep one title, message and date for the memory. Validate each selected file with the existing
   supported type and size rules; report the problem against that file.
3. Queue one memory record with a stable memory clientId and one upload clientId per file. Create
   that memory once, upload every file against its memoryId, then attach the memory to the capsule
   once all selected files have completed. Persist each file's upload stage so offline work, app
   restarts, retries and partial failures resume without creating duplicate memories or assets.
4. Show aggregate and per-file progress. Let the user retry failed files or remove the pending
   memory. Keep the existing single-file flow working as a one-item selection.
5. Display every attached asset in the capsule memory row and let the existing viewer navigate
   through the photos and videos. Preserve cover selection for any eligible image/video.

Acceptance criteria
- Adding 2 photos and 1 video creates one memory with the shared title/message and three assets.
- Retrying after network loss resumes the same memory and assets without duplicates.
- A failed file can be retried independently; completed files are not uploaded again.
- The pending and attached UI shows all selected/attached media, with individual removal before Add.
- Existing one-file memories and single-file creation continue to work.

**Steps To Reproduce**

1. Create a draft capsule and choose Add memory.
2. Enter one title and message, select two photos and one video, then Add.
3. Confirm the capsule shows one memory with three media items; open it and navigate all three.
4. Repeat with network disabled during an upload, restore network, and retry; verify one memory and
   one copy of each asset are attached.
5. Add a single photo using the same flow and confirm it still works.

**Additional Information**

Backend task: none. The existing backend schema allows a memory to have multiple media_assets
(the media_assets.memory_id foreign key is not unique), upload start accepts the existing memoryId
for each individual asset, and capsule reads return the memory's media list. The current Android
UploadQueue creates a memory per selected file; Mobile-33 changes the local outbox/pipeline to
create one memory and upload several assets to it. No endpoint, schema or migration change is
needed. Depends on the existing memory upload and capsule APIs.
[UserStory-12]

---

#### Mobile-34 · Group info: member sheet with Message, Info, Make / Dismiss admin, Remove

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-34] Group info: tap a member for a sheet with Message / Request, Info, Make or Dismiss group admin, Remove from group` | — | Normal | 08:00 | `mobile,chat` |

**Description**

```text
Story: UserStory-20. Builds on Mobile-21 (GroupInfoScreen), Mobile-24 (requests), Mobile-26 (Contact info).

Today GroupInfoScreen opens the Remove dialog when an admin taps a member, and does nothing for
anyone else. Replace that with a member sheet.

Behaviour
1. Tap a member row (not "You") -> bottom sheet: large avatar (tap = full screen), name,
   @username, About line. No phone number, no email.
2. Buttons row: Message (relation family / connected -> opens directChatId, or POST /chats/direct);
   none -> "Request" (POST /chat-requests); requested -> "Requested" (disabled);
   incoming -> "Accept".
3. Rows:
   - Info -> Contact info (Mobile-26) when directChatId is set; otherwise a profile screen from
     GET /users/{id}/profile (photo, name, @username, About, Groups in common).
   - Admins only: "Make group admin" / "Dismiss as admin" (PATCH /chats/{id}/members/{userId}).
   - Admins only: "Remove from group" (red), with the existing confirmation dialog.
4. Long-press on a member row opens the same sheet.
5. After a change the list updates (admin badge, member gone) from the response and from the live
   chat update; the system line shows in the chat ("Anu made Ravi an admin").
6. Errors as plain messages: 403 "Only admins can do this", 409 "A group needs at least one admin",
   network error with retry. Buttons disabled while a change is in flight.
7. Voice and Video are added by Mobile-37 (UserStory-21), "Verify security code" by Mobile-42
   (UserStory-22). Pay is not planned.

Acceptance criteria
- An admin sees Message, Info, Make/Dismiss admin and Remove; a member sees Message and Info.
- Message opens the chat for family/connected and sends a request for anyone else.
- Admin changes show on every member's phone without a refresh.
- TalkBack reads each row; the sheet works in light and dark themes.
```

**Steps To Reproduce** (how to test)

```text
1. As an admin, open Group info, tap a member: four actions. Make group admin -> "Admin" label appears.
2. As a non-admin, tap the same member: only Message and Info.
3. Tap Message on a family member -> 1-to-1 chat opens. On a stranger -> "Request", then "Requested".
4. Tap Info on someone you never chatted with -> profile with Groups in common.
5. As the only admin, Dismiss yourself -> "A group needs at least one admin".
6. Remove a member -> confirmation -> they disappear on both phones.
```

**Additional Information**

```text
Depends on: Backend-47 contract, Mobile-21, Mobile-24, Mobile-26.
Files: feature/chats/ui/GroupInfoScreen.kt, GroupInfoViewModel.kt, domain/ChatInfo.kt.
[UserStory-20]
```

---

#### Mobile-35 · Calls: incoming and outgoing call screens, ringing when the app is closed

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-35] Calls: outgoing and full-screen incoming call with Android telecom integration, foreground service and permissions` | — | Normal | 20:00 | `mobile,calls` |

**Description**

```text
Story: UserStory-21. Decision D-23.

Behaviour
1. Outgoing: tap Voice/Video -> POST /chats/{id}/calls -> "Calling…" screen with avatar, name,
   @username (never a phone number), cancel button; 409 busy -> "Busy"; 403 -> plain message.
2. Incoming: the high-priority push (Backend-49) or WS call.ringing shows a full-screen incoming call
   (CallStyle notification + full-screen intent), also on the lock screen, with Accept / Decline.
3. Android telecom integration (androidx.core.telecom): the system knows we are in a call (Bluetooth
   headset buttons, other calls, audio focus).
4. Foreground service of type phoneCall (+ microphone, camera for video) for the whole call.
5. Permissions: microphone, camera (video), notifications, full-screen intent (Android 14+), asked
   in context with an explanation; denied -> plain message with a link to settings.
6. Ringtone and vibration respect the phone's ringer mode; stop on call.ended / cancel / timeout.
7. Connect to LiveKit (io.livekit:livekit-android) with the token and URL from the API.

Acceptance criteria
- Incoming call rings with the app killed and the phone locked, on Android 10 to 15.
- Decline, cancel and the 45 s timeout stop ringing on every device.
```

**Steps To Reproduce** (how to test)

```text
1. Kill the app on B; A calls B -> B's locked phone shows the full-screen call; Accept connects.
2. A cancels before B answers -> B stops ringing.
3. B on a normal phone call -> A's MandM call to B: B sees it as a waiting call (telecom).
4. Deny the microphone permission -> plain message, no crash.
```

**Additional Information**

```text
Depends on: Backend-48, Backend-49 contracts, Mobile-16 (FCM). [UserStory-21]
```

---

#### Mobile-36 · Calls: in-call screen, controls, group video grid

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-36] Calls: in-call screen with mute, camera, switch camera, speaker, picture-in-picture, group grid up to 8, reconnect` | — | Normal | 16:00 | `mobile,calls` |

**Description**

```text
Story: UserStory-21.

Behaviour
1. Voice: avatar, name, timer, mute, speaker, switch to video, end.
2. Video: remote video full screen, my preview in a corner (drag), mute, camera on/off, switch camera,
   speaker/earpiece/Bluetooth, end.
3. Group: grid of up to 8 tiles (active speaker highlighted), names on tiles, "joining…" states.
4. Picture-in-picture when leaving the app during a video call; ongoing-call notification to return.
5. Network change (Wi-Fi <-> mobile data): reconnect automatically; "Reconnecting…" banner;
   token refresh through POST /calls/{id}/token.
6. Proximity sensor turns the screen off on voice calls at the ear.
7. Light and dark themes; TalkBack labels on every control.

Acceptance criteria
- Turning Wi-Fi off mid-call keeps the call going on mobile data within 5 s.
- A group call with 8 video tiles stays smooth on a mid-range phone.
```

**Steps To Reproduce** (how to test)

```text
1. Video call: try every control; the other side sees the mute icon and camera off.
2. Press Home during video: picture-in-picture; tap it to return.
3. Switch Wi-Fi off mid-call: "Reconnecting…", then the call continues.
4. Group call with 8 people: grid shows all, speaker highlighted.
```

**Additional Information**

```text
Depends on: Mobile-35, Backend-48 contract. [UserStory-21]
```

---

#### Mobile-37 · Calls: call buttons, call lines in the chat, call history

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-37] Calls: Voice/Video buttons in chat header, Contact info and member sheet; call lines in chats; join a group call; call history` | — | Normal | 08:00 | `mobile,calls` |

**Description**

```text
Story: UserStory-21.

Behaviour
1. Voice and Video buttons: chat header (1-to-1 and group), Contact info (Mobile-26) and the group
   member sheet (Mobile-34). Hidden when I may not call (stranger, blocked).
2. Call lines in the chat ("Missed voice call", "Video call · 12:04"); tap = call back.
3. Group chat: "Ongoing call · Join" banner while a group call runs.
4. Call history: a "Calls" list (from the Chats tab overflow menu) from GET /calls with
   missed calls in red and a call-back button.

Acceptance criteria
- Buttons appear only where calling is allowed.
- Missed calls show in the chat and in the history.
```

**Steps To Reproduce** (how to test)

```text
1. Open Contact info and the member sheet: Voice and Video present; for a stranger: absent.
2. Miss a call: red "Missed video call" line; tap -> calls back.
3. Group call running: banner "Join" in the group chat.
```

**Additional Information**

```text
Depends on: Mobile-35, Mobile-34, Mobile-26, Backend-48 contract. [UserStory-21]
```

---

#### Mobile-38 · E2EE spike: vodozemac on Android

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-38] E2EE spike: build vodozemac for Android with UniFFI, encrypt between two emulators, measure app size, confirm licence` | — | Normal | 08:00 | `mobile,security,spike` |

**Description**

```text
Story: UserStory-22. Decision D-24. Can run while calls (UserStory-21) are being built.

Work
1. Build vodozemac (Rust) for arm64-v8a, armeabi-v7a, x86_64 with Kotlin bindings (UniFFI),
   or reuse a maintained binding if one fits.
2. Olm session between two emulators: encrypt, decrypt, one-time key exhaustion, fallback key.
3. Megolm: one outbound session, three inbound; rotate.
4. Measure APK/AAB size increase and encrypt/decrypt time for 1,000 messages.
5. Confirm the licence (Apache-2.0) of vodozemac and of every binding/dependency; add notices to
   the app's open-source licences screen.
6. Write the key formats Backend-51 needs. Backend-51 has proposed them in [E2EE_KEYS.md](E2EE_KEYS.md):
   check them against vodozemac and confirm or change them there.

Output
A short note in Docs/development (findings, size, speed, chosen binding) and a sample module.
```

**Steps To Reproduce** (how to test)

```text
1. Run the sample: two emulators exchange encrypted messages and decrypt them.
2. Check the size report and the licence list.
```

**Additional Information**

```text
Blocks: Backend-51, Mobile-39. [UserStory-22]
```

---

#### Mobile-39 · E2EE: keys on the phone and 1-to-1 encrypted sessions

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-39] E2EE: create and protect device keys (Android Keystore), upload keys, start Olm sessions, to-device messages` | — | Normal | 24:00 | `mobile,chat,security` |

**Description**

```text
Story: UserStory-22.

Behaviour
1. On first sign-in after the update: create the device's identity keys and 100 one-time keys,
   upload (Backend-51); keep the one-time key count topped up.
2. Store the vodozemac account and sessions in an encrypted local database; the database key is
   wrapped by the Android Keystore. Excluded from Android auto-backup.
3. Claim keys and create Olm sessions on demand; handle e2ee.keys_changed.
4. Send and receive to-device messages (used for Megolm room keys, Mobile-41).
5. Sign out / reinstall: keys are gone; next sign-in creates new ones (contacts see "security code changed").

Acceptance criteria
- Keys never leave the phone in plain form; the database cannot be read on a rooted copy without the Keystore.
- Sessions survive app restarts and updates.
```

**Steps To Reproduce** (how to test)

```text
1. Install, sign in -> keys uploaded; count 100.
2. Two phones exchange a to-device message.
3. Restart and update the app -> sessions still work.
```

**Additional Information**

```text
Depends on: Mobile-38, Backend-51 contract. [UserStory-22]
```

---

#### Mobile-40 · E2EE: encrypt and decrypt every message kind, search on the phone, notifications

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-40] E2EE: encrypt/decrypt all message kinds and media, decrypt in push notifications, local search and links` | — | Normal | 24:00 | `mobile,chat,security` |

**Description**

```text
Story: UserStory-22.

Behaviour
1. Every kind (text, photo, video, voice, document, audio, contact, location, memory, reply) is put
   in one JSON payload and encrypted; body/meta never sent in clear.
2. Media: encrypt the file (AES-256-CTR, random key, SHA-256) before POST /uploads purpose chat_e2ee
   (Backend-53, format in E2EE_KEYS.md); encrypted thumbnail; decrypt after download; cache decrypted files in app storage only.
3. Push: on { chatId, messageId } fetch and decrypt, then show "Anu: Hi"; if it cannot be decrypted
   in time, show "New message".
4. Local search: full-text index (Room FTS) of decrypted messages; Search in chat (Mobile-27) and the
   Links tab use it for encrypted messages, the API for older ones.
5. "Messages and calls are now end-to-end encrypted" line in every chat at the switch.
6. A message that cannot be decrypted shows "Waiting for this message…" and retries when keys arrive.

Acceptance criteria
- Every kind round-trips between two phones; the server only ever receives ciphertext.
- Search finds encrypted messages; notifications show the decrypted preview.
```

**Steps To Reproduce** (how to test)

```text
1. Send one message of every kind A -> B; all display correctly.
2. Capture the HTTP traffic: no message text or file content in clear.
3. App killed on B: push shows "A: Hi".
4. Search a word from an encrypted message: found.
```

**Additional Information**

```text
Depends on: Mobile-39, Backend-52, Backend-53 contracts. [UserStory-22]
```

---

#### Mobile-41 · E2EE: group encryption and new keys when members change

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-41] E2EE: Megolm group sessions, share room keys over Olm, rotate on member removal and every 100 messages / 7 days` | — | Normal | 16:00 | `mobile,chat,security` |

**Description**

```text
Story: UserStory-22.

Behaviour
1. Each sender keeps an outbound Megolm session per group and shares its key with every member's
   device over Olm to-device messages (Mobile-39).
2. Rotate (new session) when someone leaves or is removed, after 100 messages or 7 days.
3. A new member gets keys only for messages sent after joining (matches the join window, Backend-36).
4. Missing key -> request it from the sender's device; show "Waiting for this message…".

Acceptance criteria
- A removed member cannot decrypt messages sent after removal.
- A new member cannot decrypt messages sent before joining.
```

**Steps To Reproduce** (how to test)

```text
1. Group of 5 chats normally.
2. Remove E; send a message -> E's phone cannot decrypt it.
3. Add F; F sees only messages after joining.
```

**Additional Information**

```text
Depends on: Mobile-39, Mobile-40, Backend-47 (member changes). [UserStory-22]
```

---

#### Mobile-42 · E2EE: Verify security code and key-change notices

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-42] E2EE: Verify security code screen (QR + 60-digit number) on Contact info and member sheet; "security code changed" lines` | — | Normal | 08:00 | `mobile,chat,security` |

**Description**

```text
Story: UserStory-22.

Behaviour
1. "Encryption" row on Contact info (Mobile-26) and "Verify security code" on the member sheet
   (Mobile-34): QR code and 60-digit number from both identity keys (GET /e2ee/keys/{userId}).
2. Scan the other phone's QR -> "Verified" (stored locally); mismatch -> warning.
3. e2ee.keys_changed -> a line in our chats "Anu's security code changed. Tap to verify."
4. Contact info's "not end-to-end encrypted" note (D-18) is removed for encrypted chats.

Acceptance criteria
- Both phones show the same number; scanning confirms it.
- Reinstalling on one side shows the change line on the other.
```

**Steps To Reproduce** (how to test)

```text
1. A and B open Verify security code: same number; scan -> Verified.
2. B reinstalls: A's chat shows "B's security code changed".
```

**Additional Information**

```text
Depends on: Mobile-39, Mobile-26, Mobile-34. [UserStory-22]
```

---

#### Mobile-43 · E2EE: encrypted calls

| Summary | Assign To | Priority | Estimate | Tags |
| --- | --- | --- | --- | --- |
| `[Mobile-43] E2EE: encrypt call audio and video with LiveKit end-to-end encryption; call key sent over the encrypted chat` | — | Normal | 08:00 | `mobile,calls,security` |

**Description**

```text
Story: UserStory-22 (needs UserStory-21). Before public launch, after Backend-50.

Behaviour
1. The caller creates a random call key and sends it to the callees as an encrypted to-device message
   (Olm, Mobile-39) with the callId.
2. LiveKit end-to-end encryption (frame encryption) uses that key; LiveKit's server only forwards
   encrypted frames.
3. Group calls: new key when someone leaves the call.
4. Lock icon and "End-to-end encrypted" on the call screen.

Acceptance criteria
- A participant without the key sees and hears nothing.
- Calls still connect within 3 s on a normal network.
```

**Steps To Reproduce** (how to test)

```text
1. Video call A <-> B: works, lock icon shown.
2. Join the room with a test client that has a token but no key: no audio or video.
```

**Additional Information**

```text
Depends on: Mobile-36, Mobile-39, Backend-50. [UserStory-22]
```

---




| Story                             | Mobile task                         | Note                                                                             |
| --------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| UserStory-08 phone sign-in        | **Mobile-02** (existing card in §5) | Still blocked by D-3 and the Backend-02 contract. Move it to this milestone.     |
| UserStory-09 occasion preparation | card to be written                  | Waits for D-10; the chips and buttons cannot be designed until the model exists. |
| UserStory-10 holidays             | none                                | Calendar already shows `holiday` items; no app change expected.                  |
| UserStory-11 search speed         | none                                | Same API, faster.                                                                |

---

## 6. AI agents for the development workflow

**Goal:** each developer's Claude Code gets the same specialists, defined in files committed to the repo, so the agents follow this project's rules (row-level security, one migration at a time, never touching `mm_prod`) without being told every time.

### Proposed agents (`.claude/agents/*.md`, committed to git)

| Agent                    | Does                                                                                                                                                                                                               | Must never                                                                                                    | Mainly used by |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | -------------- |
| **backend-agent**        | NestJS + Fastify endpoints, zod DTOs, services, `SECURITY DEFINER` functions, `env.schema.ts` entries, Postman examples                                                                                            | Read `process.env` outside `env.schema.ts`, take an owner id from the request, connect as `postgres`          | Akshara, Omsai |
| **database-agent**       | Drizzle schema, generated + hand-written migrations, row-level security policies, grants for `mm_app` / `mm_admin` / `mm_worker` / support, backfills, `EXPLAIN` checks. **Reviews every migration before merge.** | Run anything against `mm_prod`, use `timestamp without time zone`, merge while another migration is in flight | Akshara, Omsai |
| **admin-frontend-agent** | Admin pages in `admin/` (the version of Next.js in use, which per `admin/AGENTS.md` means reading the docs in `node_modules/next` first), the API client, forms and validation                                     | Call the mobile API realm, put secrets in client code                                                         | Naveen         |
| **testing-agent**        | Vitest unit + e2e tests (`backend/test/*.e2e-spec.ts`) against local Docker `mm_test`, Postman collection tests, CI fixes, a test for each "How to test" step in this doc                                          | Point the suite at `mm_prod`: it truncates every table                                                        | everyone       |

**Admin backend agent:** not needed yet. The admin API is small (BE-05, BE-08) and follows the backend rules, so it is a section inside **backend-agent**. Split it out only if the admin API grows a lot.

**Mobile agents:** the iOS and Android code is not in this repo. If it lives in its own repos, the same pattern works there (`ios-agent`, `android-agent`).

### Keeping this document current

- A project skill, **`/new-requirement`** (`.claude/skills/new-requirement/SKILL.md`): give it a screenshot or a requirement. It finds the affected tickets, edits them here in the ticket-field format of §1, adds any new tickets or open decisions, and appends a line to §9. That way "update the task doc" happens the same way every time.
- A root **`CLAUDE.md`** (the repo has none today) with the shared rules: `main` auto-deploys, one migration at a time, never run e2e or the worker against `mm_prod`, and this file is where tasks live.

### How a feature flows through the agents

```text
New requirement / screenshot
   → /new-requirement            updates TEAM_TASKS.md (tickets, decisions, changelog)
   → lead copies new/changed tickets into the ticket tool
   → backend-agent               Postman contract first
   → database-agent              migration + RLS + grants  (reviewed, one at a time)
   → backend-agent               endpoint + service
   → testing-agent               e2e for every "How to test" step, CI green
   → admin-frontend-agent        admin screens (if any)
   → developer reviews and merges to main → CD deploys
```

---

## 7. Status board

Milestone #2611.02. The ticket tool is the live status; this table mirrors it.

> **Open backend work for the next release** (BE-02, BE-09, BE-14, BE-16, BE-17 carried over, plus new Backend-22 to Backend-33) is tracked in [§5b](#5b-mandm-release-2-user-stories-backend-and-mobile-tasks) with its own status board. BE-08 (`3b7cc15`) and BE-15 (`e4df80b`) were found merged on 2026-12-03.

| Ticket | Title                                      | Owner   | Priority | Estimate | Status        | Blocked by            |
| ------ | ------------------------------------------ | ------- | -------- | -------: | ------------- | --------------------- |
| BE-01  | Access + refresh tokens, 7-day idle        | Akshara | High     |    16:00 | ✅ done 11-13 | —                     |
| BE-05  | App version API                            | Akshara | High     |    08:00 | ✅ done 11-14 | —                     |
| BE-03  | Auto-generated username                    | Akshara | High     |    10:00 | ✅ done 11-15 | —                     |
| BE-06  | Upcoming moments                           | Akshara | Normal   |    10:00 | ✅ done 11-16 | —                     |
| BE-04  | People (members) API                       | Akshara | High     |    14:00 | ✅ done 11-17 | —                     |
| BE-10  | Events API                                 | Akshara | High     |    08:00 | ✅ done 11-17 | —                     |
| BE-02  | OTP email / phone via `.env`               | Akshara | Normal   |    14:00 | ⛔ blocked    | D-3                   |
| BE-09  | SMS provider integration                   | Akshara | Normal   |    08:00 | ⛔ blocked    | D-4, BE-02            |
| BE-08  | Admin users & sessions API                 | Akshara | Normal   |    08:00 | ✅ done 11-18 | —                     |
| BE-07  | Search (people, memories, dates)           | Subbu   | Normal   |    12:00 | ✅ done 11-17 | —                     |
| BE-11  | Calendar API                               | Subbu   | High     |    12:00 | ✅ done 11-17 | —                     |
| BE-12  | Notification centre API                    | Subbu   | High     |    08:00 | ✅ done 11-17 | —                     |
| BE-13  | Nickname, location, counts, avatar         | Subbu   | High     |    06:00 | ✅ done 11-17 | —                     |
| BE-15  | Notification producers (worker)            | Omsai   | High     |    16:00 | ✅ done 12-01 | —                     |
| BE-17  | Fast memory search at scale                | Omsai   | Normal   |    12:00 | todo          | DB review             |
| BE-14  | Occasion preparation                       | Omsai   | Normal   |    16:00 | ⛔ blocked    | D-10                  |
| BE-16  | Built-in holidays                          | Omsai   | Low      |    08:00 | ⛔ blocked    | D-11                  |
| BE-18  | Trusted people (Release 3)                 | —       | Low      |    16:00 | later         | Release 3 spec        |
| BE-19  | Family video clips (Release 2)             | —       | Low      |    20:00 | later         | Release 2 spec, D-10  |
| BE-20  | Wishlist and gifts (Release 3)             | —       | Low      |    16:00 | later         | D-10                  |
| BE-21  | AI Helper (Release 2)                      | —       | Low      |    20:00 | later         | Release 2 spec        |
| MOB-01 | Version check / force update               | saig    | High     |    06:00 | todo          | — (BE-05 live)        |
| MOB-02 | Sign-in and OTP screens                    | saig    | High     |    12:00 | ⛔ blocked    | D-3, BE-02 contract   |
| MOB-07 | Token storage, refresh, idle logout        | saig    | High     |    10:00 | todo          | — (BE-01 live)        |
| MOB-03 | Profile username                           | saig    | Normal   |    06:00 | todo          | — (BE-03 live)        |
| MOB-04 | People screens                             | saib    | High     |    16:00 | todo          | — (BE-04 live)        |
| MOB-08 | Capsule person picker + milestone birthday | saib    | High     |    06:00 | todo          | MOB-04                |
| MOB-05 | Home upcoming moments                      | saib    | Normal   |    12:00 | todo          | — (BE-06, BE-13 live) |
| MOB-06 | Search screen                              | saib    | Normal   |    12:00 | todo          | — (BE-07 live)        |
| MOB-11 | Calendar list view                         | saib    | Normal   |    08:00 | todo          | — (BE-11 live)        |
| MOB-09 | Calendar month, year, Jump to              | saig    | High     |    16:00 | todo          | — (BE-11 live)        |
| MOB-10 | Notifications screen and bell              | saig    | Normal   |    10:00 | todo          | — (BE-12 live)        |
| ADM-01 | App versions page                          | Naveen  | High     |    08:00 | todo          | — (BE-05 live)        |
| ADM-02 | Users & sessions pages                     | Naveen  | Normal   |    12:00 | todo          | BE-08 contract        |
| ADM-03 | Sign-in settings (read-only)               | Naveen  | Low      |    02:00 | todo          | BE-02 contract        |

**Backend progress:** 10 of 21 tickets done (104:00 estimated hours): Akshara 6, Subbu 4. **Left for Release 1:** Akshara 30:00 (BE-02, BE-09, BE-08) · Omsai 52:00 (BE-15, BE-17 ready; BE-14, BE-16 blocked). BE-18 to BE-21 belong to Releases 2 and 3 and have no owner. **Mobile and admin:** nothing started in this doc yet. saig 60:00 · saib 54:00 · Naveen 22:00. If D-9 = separate codebases, saig and saib each carry all MOB tickets (114:00 each).
**Screen coverage:** see [SCREEN_API_MAP.md](SCREEN_API_MAP.md). 34 of 49 interactions in the 2026-11-17 designs are API-backed.

---

## 8. Waiting on input

- ✅ Home, Notifications, Search and Calendar designs received 2026-11-17. Attach them to MOB-05, MOB-06, MOB-09, MOB-10 and MOB-11 in **Upload Files**. Still missing: the People screens (MOB-04), the Calendar Year tab, the + menu, the notification Settings screen and a memory detail screen.
- Answers to **D-3, D-4, D-7 (Chats tab), D-9, D-10, D-11, D-12**. D-1, D-2, D-5, D-6 and D-8 are settled. D-13 and D-14 were built with the defaults; confirm them.
- Designs for **Events** screens (mobile, and admin if needed). BE-10 is built, but no MOB or ADM ticket exists for it yet.
- The full names of Omsai, saig, saib and Naveen exactly as they appear in **Assign To**.

## 9. Changelog

| Date | Change  
| 2026-11-13 | Document created. The 7 requirements were checked against the code (§2). Tasks BE-01…08, MOB-01…06 and ADM-01…03 were written, decisions D-1…D-9 were opened, and the AI agent plan was added (§6). |
| 2026-11-13 | Every task rewritten as a ticket matching the ticket form's fields (Summary, Description, Assign To, Priority, Steps To Reproduce = how to test, Additional Information, Tags, Estimate). Milestone #2611.02 added. Estimates added (max 23:45 per ticket). To fit, BE-02 was split (SMS sending moved to new **BE-09**), MOB-02 was split (token handling moved to new **MOB-07**), and MOB-04 was split (capsule picker moved to new **MOB-08**). BE-03 unblocked for generation (D-5 only affects editing). |
| 2026-11-15 | Pricing finalized for client approval (`Docs/client/MandM-Storage-and-AI-Plans.pptx`, blueprint §17.2 items 7–10). Premium 100 GB India / 150 GB US-EU (₹399 · ₹3,999/yr), Family 5 seats 200/300 GB pooled, +100 GB add-on, lapse policy (30-day read-only grace → Free 10 GB → sealed capsules kept first → rest deleted), Magic Lite / Plus AI credits. No ticket in milestone #2611.02 changes. Older phase docs (TASK-085, TASK-087, TASK-101, MOD-08-03, MOD-11-04) were updated to match. The lapse clean-up job and AI credit billing still need tickets when billing work is scheduled. |
| 2026-11-16 | Commercial model re-run on the finalized plans with in-app billing (15% App Store / Google Play fee): break-even 483,000 users, month 32, ~$610K capital, 46% gross margin. Old-plan history removed from the blueprint, client docs, decks and the architecture artifact. Payments are in-app through the stores; the billing tickets, when written, should build on that. |
| 2026-11-17 | Status brought up to date with `main`. **Done, all by Akshara:** BE-01 (`5b465bd`), BE-05 (`b2d7051`), BE-03 (`3a94f46`), BE-06 (`cb4256f`), BE-04 (`f2b3fd8`). BE-04, BE-05 and BE-06 were reassigned from Omsai to Akshara Peraka. New ticket **BE-10 Events API** added for work done in `f2b3fd8` that had no ticket. Decisions D-1 (rolling), D-2 (opaque), D-5 (yes, 14 days) and D-8 (default) are now marked as decided by what was built. Migrations 0018–0022 are recorded in §4. Mobile and admin tickets that waited on those APIs are now `todo`. The Postman location now points at the YAML collection in `Docs/development/Moments & Memories/`. |
| 2026-11-17 | **Mobile designs received:** Home, Notifications, Search, Calendar (Month, Jump to, List). Audited screen by screen in the new [SCREEN_API_MAP.md](SCREEN_API_MAP.md). **Built:** BE-07 Search (people, memories, dates; no chats), **BE-11** Calendar, **BE-12** Notification centre, **BE-13** nickname / location / memoryCount / avatar / week count, with migration `0023`. 40 new e2e cases; 414 of 414 pass. Found and fixed PostgreSQL JIT adding ~3 s to the calendar and upcoming queries. **New open tickets:** BE-14 occasion preparation, BE-15 notification producers, BE-16 holidays, BE-17 search speed, BE-18 to BE-21 (later releases), MOB-09 to MOB-11. MOB-04, MOB-05 and MOB-06 updated for the designs. Decisions: D-6 settled, D-7 settled for search (Chats tab still open), D-10 to D-14 opened. Omsai now owns BE-14 to BE-17. |
| 2026-12-03 | **Capsule delivery to the recipient.** Code review found that a sealed capsule reaches nobody: the delivery gateway only logs the link in development and refuses in production, `OPEN_LINK_BASE_URL` is unset with no page behind it, and `app_open_capsule` returns no media. New tickets for Akshara Peraka: **Backend-22** open link returns media with signed URLs (migration slot 6), **Backend-23** delivery email through MailService (Resend) + `OPEN_LINK_BASE_URL`, **Backend-24** public "open capsule" page with a reply box. New decision **D-15** (where the page is hosted). Not ticketed yet: SMS/WhatsApp delivery, Android app links for `/open/{token}`, a sender-side replies list, media in replies. |
| 2026-12-03 | **Next milestone planned as user stories.** New [§5b](#5b-mandm-release-2-user-stories-backend-and-mobile-tasks): stories UserStory-01 to UserStory-11 with every open backend task under them. Backend-22 to Backend-24 moved there from §5. **New backend tasks:** Backend-25 sender's replies list, Backend-26 media in replies, Backend-27 reschedule delivery when the date changes after sealing (a bug: `capsule_freeze()` allows the edit but `scheduled_jobs.run_at` is not moved), Backend-28 SMS/WhatsApp delivery, Backend-29 SES fallback, Backend-30 received capsules for signed-in recipients, Backend-31 push to recipients, Backend-32 capsule cover photo, Backend-33 direct avatar upload. Carried over: BE-02, BE-09, BE-14, BE-16, BE-17. New decision **D-16**. Migration slots 7 to 10 reserved. Status corrected: BE-08 done (`3b7cc15`, 2026-11-18) and BE-15 done (`e4df80b`, 2026-12-01). Mobile task cards were added in the next entry. |
| 2026-12-03 | Milestone named **MandM-Release-2** (number not assigned yet); §5b renamed to match. **Backend-25 to Backend-33 assigned to Akshara Peraka** (with Backend-22 to Backend-24, all new backend work is hers), along with migration slots 7 to 10. **Backend-31** now also covers device registration (`POST /me/devices`): the `devices` table exists but no endpoint does, so no app could register for push. Estimate 08:00 → 10:00. **New mobile tasks Mobile-12 to Mobile-18** for the stories: replies on capsule detail, editing the date on a sealed capsule, Received tab and viewer, App Links for `/open/{token}`, FCM push, capsule covers, person photo upload. MOB-02 is carried into the milestone for UserStory-08. Mobile owners not yet assigned. |
| 2026-12-03 | MandM-Release-2 has milestone number **#2612.01**. **User stories rewritten as full ticket cards** matching the portal's story form (Summary, Description, Assign To, Priority, Milestone, Steps To Reproduce, Additional Information, Tags, Estimate left empty, Task Type User Story). Story owners: Akshara Peraka for UserStory-01 to UserStory-08, Omsai for UserStory-09 to UserStory-11. **Renamed in this milestone:** US- → UserStory-, BE- → Backend-, MOB- → Mobile-. The new IDs are renamed everywhere in this file. Tickets from #2611.02 keep their old IDs, and carried-over ones are shown as e.g. Backend-02 (was BE-02). |
| 2026-12-03 | **Naming rule for task IDs.** New tasks use full names: `Backend-`, `Mobile-`, `Admin-`, `UserStory-`. Existing IDs are not renamed in code, commits, migrations or portal tickets; a mapping line at the top of this file (BE-xx = Backend-xx, MOB-xx = Mobile-xx, ADM-xx = Admin-xx) covers them. §1 "Other rules" updated to match. |
| 2026-12-03 | **Backend-23 updated for ZeptoMail.** Email is already sent through ZeptoMail over SMTP (`smtp.zeptomail.in`), so the task no longer sets up Resend: it wires capsule delivery into the existing MailService, records the provider as `zeptomail`, and sets `OPEN_LINK_BASE_URL`. Estimate 10:00 → 08:00; blocker "Resend domain" removed. UserStory-01 total 34:00 → 32:00, backend total 172:00 → 170:00. UserStory-04 and Backend-29 now describe SES as the fallback when ZeptoMail fails. |
| 2026-12-11 | **Media Hub.** New story **UserStory-12**: every photo and video shared through memories is kept in one place, grouped by date, reached from a new **Media Hub** row on the Me page directly below "Change username". New tasks **Backend-34** Media Hub API (`GET /media`, `GET /media/summary`; 10:00, Akshara Peraka) and **Mobile-19** Me → Media Hub screen and viewer (12:00, owner not yet assigned). New decision **D-17** (only my uploads, or everything I can see; view-only or delete too). Migration slot 11 reserved for an index, only if needed. Backend total 170:00 → 180:00, mobile total 68:00 → 80:00. |
| 2026-12-11 | **Media Hub: Received and Sent.** New tasks **Backend-35** (`source=received\|sent` on `GET /media` and `/media/summary`, items gain `origin` and `capsule`; 08:00, Akshara Peraka) and **Mobile-20** (two rows of chips: All · Received · Sent and All · Photos · Videos; 06:00, owner not yet assigned), both under UserStory-12. Received = photos and videos in capsules delivered to me; Sent = what I sent in capsules that have been delivered; "All" now also includes received files, each file once. Migration slot 12: `0035_media_hub_capsules` (function `app_received_media()` only). Backend total 180:00 → 188:00, mobile total 80:00 → 86:00. |
| 2026-12-11 | **Chats (WhatsApp-like).** New story **UserStory-13** with **Backend-36** data model + REST (16:00), **Backend-37** real-time WebSocket, ticks, typing, presence (14:00, needs Redis), **Backend-38** media, voice notes and push (10:00), all Akshara Peraka; **Mobile-21** chat list + conversation (20:00), **Mobile-22** live updates + offline queue (14:00), **Mobile-23** media, voice and push (12:00), owners not yet assigned. All blocked by new decision **D-18** (who can chat, groups, end-to-end encryption, delete window), which closes the open half of D-7. Migration slot 13 reserved. Status (24-hour stories), calls and chat backup are out of scope. Backend total 188:00 → 228:00, mobile total 86:00 → 132:00. |
| 2026-12-11 | **Chats built (Backend-36, 37, 38), on the D-18 defaults** (family plus verified email/phone contacts, groups up to 50, not end-to-end encrypted, delete for everyone within 1 hour). REST under `/chats` and `/messages`; WebSocket `wss://<api>/api/v1/ws` (events, typing, receipts, presence; Redis pub/sub with `REDIS_URL`, in-process without it); chat photos, videos and voice notes through `POST /uploads` with `purpose: chat`; push through the worker (`chat_push` jobs). Migrations 0036 and 0037 (slot 13). New env `REDIS_URL`; `docker compose up -d redis` for local. k6 script `backend/scripts/load/chat-ws.k6.js`. Not yet run: e2e and migrations (no local database at the time). |
| 2026-12-15 | **Find people and chat requests, like Instagram.** New story **UserStory-14** with **Backend-39** user search by username, chat requests (send, accept, delete, cancel), group invites (14:00, Akshara Peraka) and **Mobile-24** Find people, Requests and group invites (16:00, owner not yet assigned). New decision **D-19**, decided by the lead: anyone can find anyone by username; outside shared vaults only a request, with no message, and chatting starts after Accept; family chats directly as before; a request not accepted stays open and the sender is never told; one open request per pair. Migration slot 14 reserved. To confirm: groups "like Instagram" (strangers get an invite), re-sending after cancelling, blocking/reporting. Backend total 228:00 → 242:00, mobile total 132:00 → 148:00. |
| 2026-12-16 | **Update profile.** New story **UserStory-15** (edit my name, profile photo, time zone and language) with **Backend-40** `PATCH /users/me` (06:00, Akshara Peraka; built, in review: no migration, 422 per field, audit-logged as `user.profile_updated`, `GET /users/me` gains `locale`) and **Mobile-25** Me → Edit profile (08:00, owner not yet assigned). Email and phone stay read-only (D-3); username keeps its own route. Backend total 242:00 → 248:00, mobile total 148:00 → 156:00. |
| 2026-12-16 | **Chats like WhatsApp: contact info, attachments, reply/delete, Status.** Four new stories, all tasks on Akshara Peraka (backend) with mobile owners not yet assigned. **UserStory-16** Contact info (tap the name at the top of a 1-to-1 chat; today only groups open an info screen): **Backend-41** contact info, About on the profile, media/links/docs per chat, search inside a chat, `around=` jump (12:00), **Backend-42** block and report (08:00, waits for new decision **D-22**), **Mobile-26** Contact info screen (14:00), **Mobile-27** media/links/docs tabs and in-chat search (10:00). No call, pay or encryption rows (no calls; not end-to-end, D-18). **UserStory-17** attachments from the lead's paperclip mockup without the Capsule tile: **Backend-43** message kinds document, audio, contact, location, memory (14:00), **Mobile-28** eight-tile sheet + documents and audio (12:00), **Mobile-29** contact, location, memory (14:00); new decision **D-21**. **UserStory-18** reply and delete: long-press Reply / Delete for me / everyone are already built (Backend-36, Mobile-21); **Backend-44** (10:00) and **Mobile-30** (12:00) add swipe to reply, jump to the quoted message, reply privately, delete up to 100 at once, clear chat and delete chat. **UserStory-19** Status (24 hours): **Backend-45** post, feed, privacy, expiry (16:00), **Backend-46** views, viewers, replies into the chat, live events (10:00), **Mobile-31** Status row + viewer (16:00), **Mobile-32** post, privacy, viewers (16:00); new decision **D-20**. Migration slots 15, 15a, 16, 16a, 17 reserved. Backend total 248:00 → 318:00, mobile total 156:00 → 250:00. |
| 2026-12-16 | **Backend-43 built: document, audio, contact, location and memory messages** (D-21 defaults), migration `0042_chat_kinds` (slot 16). Documents and audio up to 100 MB (office, PDF, text, CSV, ZIP, photos as file; programs and scripts 422); file name kept and used for the download. Contact cards (a MandM user filled in live with the reader's relation, or a phone-book card as given), locations, and shared memories readable read-only through the message (`GET /messages/{id}/memory`, 404 outside the chat, 410 once gone). Previews and push: 📄 / 🎵 / 👤 / 📍 Location / ✨. The Docs tab and `counts.docs` (Backend-41) now fill in. Send validation is 422. e2e 669/669, unit 134/134. Status rows for Backend-41 and Backend-42 set back to in review (built in 0040 / 0041). |
| 2026-12-16 | **Backend-44 built: richer reply quotes, reply privately, delete up to 100, clear chat, delete chat**, migration `0043_chat_clear_reply` (slot 16a). Every replyTo now has senderId, text (200), thumbnailUrl, fileName, deleted and, for a private reply, the group's chatId (kept as a copy in `messages.reply_snapshot`). `POST /messages/delete` (for everyone is all or nothing, one `message.deleted` per chat with `messageIds`); `deletedByMe` on every message. `POST /chats/{id}/clear` and `DELETE /chats/{id}?for=me` (groups: leave first, 409 `must_leave_first`) for me only: the reading window starts at the clear, so messages, search, media, unread and push badge all agree. e2e 688/688, unit 137/137. |
| 2026-12-16 | **Backend-45 built: Status — post photo, video and text updates, feed, privacy, mute, 24-hour expiry**, migration `0044_statuses` (slot 17, Backend-45 part), on the D-20 defaults. `POST /uploads` purpose `status` (photo 16 MB, video 64 MB and 30 s); `POST /statuses` (idempotent on clientId, 30 per 24 h, audience fixed at post time), `GET /statuses/feed` (mine, recent, muted), `GET /statuses/users/{id}`, `DELETE /statuses/{id}`, `GET`/`PUT /statuses/privacy` (contacts / except / only, up to 500 of my contacts), `PUT`/`DELETE /statuses/mutes/{userId}`. RLS shows an update only to its author or its audience while live and unblocked; files follow it. Worker `status_cleanup` every 15 minutes removes files at expiry (and never-posted uploads after 24 h) and rows 30 days later. Status files stay out of the Media Hub, timeline and search. e2e 706/706, unit 145/145. |
| 2026-12-17 | **Mobile-31 and Mobile-32 unblocked for their Backend-45 parts.** Status row, viewer, mute, posting photo / video / text, Status privacy and My status with delete can be built now against Backend-45 (Postman folder 1o); views, viewers list, replies and live `status.*` events wait for Backend-46. Cards list the background and font tokens and the error codes. |
| 2026-12-22 | **Group members like WhatsApp.** New story **UserStory-20**: tapping a member in Group info opens a sheet with Message (or Request, D-19), Info, and for admins Make / Dismiss group admin and Remove from group. Today an admin's tap goes straight to Remove and a member's tap does nothing. New tasks **Backend-47** `PATCH /chats/{id}/members/{userId} { role }` with `made_admin` / `dismissed_admin` system messages and at least one admin per group, `relation` and `directChatId` on group members, `GET /users/{id}/profile` for Info without a 1-to-1 chat (06:00, Akshara Peraka) and **Mobile-34** the member sheet (08:00, owner not yet assigned). Voice, Video, Pay and Verify security code are out of scope (D-18). Migration slot 18 reserved (`0045_chat_member_role`, function only). To confirm: may any admin dismiss the group's creator. Backend total 318:00 → 324:00, mobile total 258:00 → 266:00. |
| 2026-12-22 | **Calls and end-to-end encryption planned; group creator and phone-number rules decided.** New decisions **D-23** (voice and video calls like Instagram: 1-to-1 and groups up to 8 on video, LiveKit, free LiveKit Cloud plan for development and testing, own LiveKit server before public launch, no recording) and **D-24** (chats and calls end-to-end encrypted before public launch, right after calls, with vodozemac; replaces the encryption answer of D-18). D-19 now states that a phone number or email is never shown, only name and @username. UserStory-20: any admin may dismiss the group creator; Voice/Video and Verify security code are no longer out of scope but come with the new stories. New story **UserStory-21** calls: **Backend-48** calls API (14:00), **Backend-49** ringing (08:00), **Backend-50** own LiveKit server before launch (08:00), **Mobile-35** incoming/outgoing (20:00), **Mobile-36** in-call screen (16:00), **Mobile-37** buttons, call lines, history (08:00). New story **UserStory-22** end-to-end encryption: **Mobile-38** vodozemac spike (08:00), **Backend-51** key directory (12:00), **Backend-52** encrypted messages (16:00), **Backend-53** encrypted media (08:00), **Mobile-39** keys and sessions (24:00), **Mobile-40** all message kinds, notifications, local search (24:00), **Mobile-41** group keys (16:00), **Mobile-42** Verify security code (08:00), **Mobile-43** encrypted calls (08:00). Backend-38, 41, 42, 43 and 44 note their D-24 changes. Migration slots 19 and 20 reserved. Backend total 324:00 → 390:00, mobile total 266:00 → 398:00. |
| 2026-12-22 | **Backend-47 built: make / dismiss group admin, member relations, member profile** (UserStory-20, for Mobile-34), migration `0045_chat_member_role` (slot 18, functions only). `PATCH /chats/{id}/members/{userId} { role }` → 200 `{ chat }`: admins only (403), direct chat 400, not a member 404, last admin 409 "a group needs an admin", same role 200 with no system message; system messages "Asha made Bina an admin" / "dismissed … as admin" / "stepped down as admin"; `chat.updated` to every member, no push. `GET /chats/{id}` members gain `relation` (self / family / connected / requested / incoming / none), `directChatId` and `about`. New `GET /users/{id}/profile` (shared live group, vault, direct chat or connected; else 404; never email or phone). A block either way: relation none, no photo, About or groups. e2e chat-member-role 12/12 on local Docker, every chat suite green; unit chats 32/32. Postman folder 1p. |
| 2026-12-22 | **Backend-48 built: voice and video calls on LiveKit** (UserStory-21, D-23), migration `0046_calls` (slot 19). `POST /chats/{id}/calls { type }` → 201 `{ call, token, url }` (a group call in progress: 200, join it); `POST /calls/{id}/accept`, `/decline` (204), `/end` (204; direct ends for both, group: last one out), `/token` (refresh or rejoin); `GET /calls` history (direction, status answered / declined / missed / cancelled, durationSec, peers). Direct: only someone I may message (D-19), no block either way (403 chat_blocked), 409 busy when they ring or are in a call; group video capped at 8 (409 call_full). Worker `call_timeout` job ends an unanswered call after 45 s as missed. `POST /webhooks/livekit` (signature checked) keeps the state right when a phone dies. One system line per call (`meta.action = call`): "Missed video call", "Video call · 12:04", the caller sees "No answer" / "Declined" / "Cancelled". Tokens: 10 minutes, one room, identity = user id; never issued before a function lets the caller in. New env `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (SETUP.md); absent → 503. e2e calls 22/22 on local Docker (LiveKit mocked), unit 5 new (real token and webhook signatures). Ringing events and push stay Backend-49. Postman folder 1q. |
| 2026-12-22 | **Backend-49 built: calls ring at once** (UserStory-21, D-23), migration `0047_call_push` (slot 19a). WebSocket (Backend-37 gateway, every device): `call.ringing { callId, chatId, callType, call, caller { id, name, avatarUrl } }` to the people it rings; `call.accepted`, `call.declined` (`userId`), `call.ended` (`endReason`), `call.participant` (`joined` / `left` / `missed`, groups) to everyone in the call, from the API, the LiveKit webhook and the worker's ring timeout. Push: `call_ring_push` is queued with the call and NOTIFYed on `mm_jobs`, which the worker LISTENs on, so it goes at once instead of after the idle sleep: FCM data message, priority high, TTL 45 s, no notification block, `{ kind: call, callId, chatId, chatKind, type, caller (JSON) }`; APNs-only iPhones get an alert. Missed (cancelled, rang out, or a group call that went on without them): a silent `call.ended` data push so the ringing stops, and "Missed video call from Anu" unless the chat is muted (the chat line is written either way). Never to anyone with a block either way with the caller (group calls no longer ring them at all), never a phone number. e2e call-events 14/14 and calls 22/22 on local Docker (LiveKit and Firebase stood in for); full e2e: no new failures; unit 159/159. Postman folder 1q descriptions list the events and payloads. |
| 2026-12-22 | **Backend-50 deferred.** Calls are tested on LiveKit Cloud only; self-hosting LiveKit with TURN moves to when the user base grows. Switching needs only `.env` changes. On the shared server TURN/TLS cannot have 443 (nginx owns it for other sites), so self-hosting will need a separate VM or TURN/TLS on 5349. |
| 2026-12-22 | **Backend-51 built: E2EE key directory** (UserStory-22, D-24), migration `0048_e2ee_keys` (slot 20, keys part). `PUT /e2ee/keys` (device identity and signing keys, fallback key; signatures checked; one device per account, a new device deletes the old one-time keys), `POST /e2ee/one-time-keys` (up to 100, signed, at most 500 stored), `GET /e2ee/one-time-keys/count`, `POST /e2ee/claim { userIds }` (each one-time key handed out once, then the fallback key; only people I may message (D-19) or share a chat with, never with a block either way: 403 / 403 chat_blocked, all or nothing), `GET /e2ee/keys/{userId}` (404 for anyone else). WebSocket `e2ee.keys_changed { userId, firstKeys, keysChangedAt }` to everyone who shares a chat. Key formats proposed in E2EE_KEYS.md, to be confirmed by Mobile-38. e2e e2ee-keys 14/14 on local Docker; full e2e: no new failures; unit 166/166. Postman folder 1r and `scripts/e2ee-sample-keys.mjs`. |
| 2026-12-22 | **Backend-53 built: encrypted chat media** (UserStory-22, D-24), migration `0049_e2ee_media` (slot 20a), ahead of Backend-52. `POST /uploads { purpose: chat_e2ee, chatId, kind, contentType: application/octet-stream }`: the D-21 sizes (422 over), no type check, no name kept, no thumbnail or transcode (`transcode_status` skipped; `ck_media_encrypted` refuses any derivative); stored as a chat file with `encrypted = true`, so who may read it, expiry, clear chat and storage usage (the encrypted size) are unchanged and Media Hub never lists it. `GET /media/{id}/url` adds `encrypted`. A plaintext message refuses an encrypted file (422 `mediaId`) until Backend-52. Format in E2EE_KEYS.md. e2e e2ee-media 9/9 on local Docker; full e2e: no new failures; unit 169/169. Postman folder 1s. |
| 2026-12-24 | **New task Backend-54** under **UserStory-18**: edit my text message within 15 minutes (`PATCH /messages/{id}`, `message.edited`), one emoji reaction per person per message (`PUT`/`DELETE /messages/{id}/reaction`, who-reacted list, `message.reaction`), star messages (`PUT`/`DELETE /messages/{id}/star`, starred lists per user and per chat). Optional: a longer delete-for-everyone window and a Forwarded label. 12:00, Akshara Peraka. Migration slot 21 reserved. Backend total 390:00 → 402:00. |
| 2026-12-24 | **Backend-54 built: edit, reactions, star** (UserStory-18), migration `0050_message_reactions_stars` (slot 21). `PATCH /messages/{id} { body }`: my text or photo/video caption within 15 minutes (409 edit_window_passed), 403 not_mine, 409 message_deleted, 400 for other kinds; same text: no event; `message.edited` to every member, no second push; quotes, the chat list and search read the new text. `PUT`/`DELETE /messages/{id}/reaction`: one emoji grapheme per person, replaces mine, 403 read_only / chat_blocked, `message.reaction` per member with their own `mine`; `GET /messages/{id}/reactions`. `PUT`/`DELETE /messages/{id}/star` (private, idempotent), `GET /messages/starred` and `GET /chats/{id}/messages/starred` (keyset, with chatTitle; what I can no longer see drops out). Every message carries `editedAt`, `reactions`, `starred`. Deleted for everyone: reactions and stars go. e2e chat-reactions 10/10 on local Docker; full e2e: no new failures; unit 172/172. Postman folder 1t. |
