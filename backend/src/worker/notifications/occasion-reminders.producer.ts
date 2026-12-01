import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DbService } from '../../db/db.service.js';
import type { NotificationChannel } from '../../shared/enums.js';
import { occasionCopy } from './notification-copy.js';
import { NotificationWriter } from './notification-writer.js';

/** How far ahead a person's birthday or anniversary is announced, with no reminder set. */
export const PERSON_LEAD_DAYS = 7;

type ReminderRow = {
  user_id: string;
  reminder_id: string;
  event_id: string;
  event_title: string;
  event_type: string;
  recurrence: string;
  channels: string[] | null;
  occurs_on: string;
  occurs_year: number;
  days_left: number;
  member_id: string | null;
  person_name: string | null;
  deceased: boolean;
  years: number | null;
  dedupe_key: string;
}

type PersonRow = {
  user_id: string;
  member_id: string;
  kind: 'birthday' | 'anniversary';
  person_name: string;
  deceased: boolean;
  occurs_on: string;
  days_left: number;
  years: number | null;
  dedupe_key: string;
}

/**
 * `occasion_reminder`: "Dad turns 60 in 6 days".
 *
 * Two sources, swept every few minutes, each saying a thing exactly once:
 *
 *   event_reminders   what the user asked for on an event: N days before, on
 *                     the channels they chose. Fires on its day, or late if
 *                     the worker was down, but never after the occasion has
 *                     passed. `last_fired_for_year` is written in the same
 *                     transaction, as the schema intends.
 *
 *   members           every person's birthday and anniversary, with no setup:
 *                     a week ahead ("in 6 days") and on the day. Skipped when
 *                     the user has set reminders on an event for the same
 *                     person and kind, so nobody hears about one birthday from
 *                     two directions.
 *
 * "Today" is the USER'S today, in `users.timezone`, and the day counting reuses
 * `app_next_occurrence` (0022) so the bell and Home's "Coming up" agree.
 *
 * Once, by `notifications.dedupe_key`: the candidate queries skip keys already
 * written, and the insert is ON CONFLICT DO NOTHING besides, so two workers
 * racing the same sweep still produce one row.
 */
@Injectable()
export class OccasionRemindersProducer {
  private readonly logger = new Logger(OccasionRemindersProducer.name);

  constructor(
    private readonly db: DbService,
    private readonly writer: NotificationWriter,
  ) {}

  /** Returns how many notifications were written. */
  async sweep(batch = 200, maxRounds = 20): Promise<number> {
    let written = 0;

    for (let round = 0; round < maxRounds; round++) {
      const n = (await this.sweepReminders(batch)) + (await this.sweepPeople(batch));
      written += n;
      if (n === 0) break;
    }

    if (written > 0) this.logger.log(`Wrote ${written} occasion reminder(s).`);
    return written;
  }

  private async sweepReminders(batch: number): Promise<number> {
    return this.db.workerTx(async (tx) => {
      const due = await tx.execute<ReminderRow>(sql`
        WITH owners AS (
          SELECT u.id AS user_id, (now() AT TIME ZONE u.timezone)::date AS today
            FROM users u
           WHERE u.deleted_at IS NULL
        ),
        reminders AS (
          SELECT o.user_id, o.today, r.id AS reminder_id, r.offset_days, r.channels,
                 r.last_fired_for_year, e.id AS event_id, e.title AS event_title,
                 e.type AS event_type, e.recurrence, e.event_date,
                 app_next_occurrence(e.event_date, e.recurrence, o.today) AS occurs_on
            FROM event_reminders r
            JOIN events e ON e.id = r.event_id AND e.archived_at IS NULL
            JOIN owners o ON o.user_id = e.owner_id
        ),
        due AS (
          SELECT s.*,
                 (s.occurs_on - s.today) AS days_left,
                 'occasion:reminder:' || s.reminder_id || ':' || to_char(s.occurs_on, 'YYYY-MM-DD') AS dedupe_key
            FROM reminders s
           WHERE s.occurs_on IS NOT NULL
             AND s.occurs_on - s.today BETWEEN 0 AND s.offset_days
             AND (s.recurrence = 'monthly'
                  OR s.last_fired_for_year IS DISTINCT FROM extract(year FROM s.occurs_on)::int)
             -- A closer reminder on the same event already covers today: a
             -- week-ahead nudge created on the morning itself stays quiet and
             -- the on-the-day one speaks.
             AND NOT EXISTS (
               SELECT 1 FROM event_reminders r2
                WHERE r2.event_id = s.event_id
                  AND r2.offset_days < s.offset_days
                  AND r2.offset_days >= s.occurs_on - s.today)
        )
        SELECT d.user_id, d.reminder_id, d.event_id, d.event_title, d.event_type, d.recurrence,
               d.channels, to_char(d.occurs_on, 'YYYY-MM-DD') AS occurs_on,
               extract(year FROM d.occurs_on)::int AS occurs_year, d.days_left,
               p.id AS member_id,
               COALESCE(NULLIF(btrim(p.nickname), ''), p.name) AS person_name,
               COALESCE(p.deceased_at IS NOT NULL, false) AS deceased,
               CASE WHEN d.recurrence = 'yearly' AND d.event_type IN ('birthday', 'anniversary')
                    THEN (extract(year FROM d.occurs_on) - extract(year FROM d.event_date))::int
               END AS years,
               d.dedupe_key
          FROM due d
          LEFT JOIN LATERAL (
            SELECT m.id, m.name, m.nickname, m.deceased_at
              FROM event_members em
              JOIN members m ON m.id = em.member_id
             WHERE em.event_id = d.event_id
             ORDER BY m.name, m.id
             LIMIT 1
          ) p ON true
         WHERE NOT EXISTS (
           SELECT 1 FROM notifications n
            WHERE n.user_id = d.user_id AND n.dedupe_key = d.dedupe_key)
         ORDER BY d.occurs_on, d.reminder_id
         LIMIT ${batch}
      `);

      for (const r of due.rows) {
        const kind =
          r.member_id && (r.event_type === 'birthday' || r.event_type === 'anniversary')
            ? r.event_type
            : 'event';

        const copy = occasionCopy({
          kind,
          personName: r.person_name,
          eventTitle: r.event_title,
          years: r.years === null ? null : Number(r.years),
          deceased: r.deceased,
          daysLeft: Number(r.days_left),
          occursOn: r.occurs_on,
        });

        await this.writer.write(tx, {
          userId: r.user_id,
          type: 'occasion_reminder',
          payload: {
            ...copy,
            memberId: r.member_id,
            occasion: kind,
            occursOn: r.occurs_on,
            daysLeft: Number(r.days_left),
            eventId: r.event_id,
            reminderId: r.reminder_id,
            ...(r.years !== null && Number(r.years) > 0 ? { turns: Number(r.years) } : {}),
          },
          deepLink: `mm://events/${r.event_id}`,
          dedupeKey: r.dedupe_key,
          channels: (r.channels ?? []) as NotificationChannel[],
        });

        await tx.execute(sql`
          UPDATE event_reminders SET last_fired_for_year = ${Number(r.occurs_year)}
           WHERE id = ${r.reminder_id}
        `);
      }

      return due.rows.length;
    });
  }

  private async sweepPeople(batch: number): Promise<number> {
    return this.db.workerTx(async (tx) => {
      const due = await tx.execute<PersonRow>(sql`
        WITH owners AS (
          SELECT u.id AS user_id, (now() AT TIME ZONE u.timezone)::date AS today
            FROM users u
           WHERE u.deleted_at IS NULL
        ),
        dates AS (
          -- A birthday known only to the month or year has no day to count to.
          SELECT o.user_id, o.today, m.id AS member_id, 'birthday'::text AS kind,
                 COALESCE(NULLIF(btrim(m.nickname), ''), m.name) AS person_name,
                 (m.deceased_at IS NOT NULL) AS deceased, m.birthday AS since,
                 app_next_occurrence(m.birthday, 'yearly', o.today) AS occurs_on
            FROM owners o
            JOIN members m ON m.owner_id = o.user_id
           WHERE m.birthday IS NOT NULL
             AND m.merged_into_id IS NULL
             AND COALESCE(m.birthday_precision, 'day') IN ('exact', 'day')
          UNION ALL
          SELECT o.user_id, o.today, m.id, 'anniversary',
                 COALESCE(NULLIF(btrim(m.nickname), ''), m.name),
                 (m.deceased_at IS NOT NULL), m.anniversary,
                 app_next_occurrence(m.anniversary, 'yearly', o.today)
            FROM owners o
            JOIN members m ON m.owner_id = o.user_id
           WHERE m.anniversary IS NOT NULL
             AND m.merged_into_id IS NULL
        ),
        due AS (
          SELECT d.*,
                 (d.occurs_on - d.today) AS days_left,
                 'occasion:' || d.kind || ':' || d.member_id || ':' || to_char(d.occurs_on, 'YYYY-MM-DD')
                   || CASE WHEN d.occurs_on = d.today THEN ':day' ELSE ':week' END AS dedupe_key
            FROM dates d
           WHERE d.occurs_on - d.today BETWEEN 0 AND ${PERSON_LEAD_DAYS}
             -- The user chose reminders for this person's day on an event:
             -- those speak, and this default stays quiet.
             AND NOT EXISTS (
               SELECT 1 FROM event_members em
                 JOIN events e ON e.id = em.event_id
                WHERE em.member_id = d.member_id
                  AND e.archived_at IS NULL
                  AND e.type = d.kind
                  AND EXISTS (SELECT 1 FROM event_reminders r WHERE r.event_id = e.id))
        )
        SELECT d.user_id, d.member_id, d.kind, d.person_name, d.deceased,
               to_char(d.occurs_on, 'YYYY-MM-DD') AS occurs_on, d.days_left,
               (extract(year FROM d.occurs_on) - extract(year FROM d.since))::int AS years,
               d.dedupe_key
          FROM due d
         WHERE NOT EXISTS (
           SELECT 1 FROM notifications n
            WHERE n.user_id = d.user_id AND n.dedupe_key = d.dedupe_key)
         ORDER BY d.occurs_on, d.member_id, d.kind
         LIMIT ${batch}
      `);

      for (const p of due.rows) {
        const years = p.years === null ? null : Number(p.years);
        const copy = occasionCopy({
          kind: p.kind,
          personName: p.person_name,
          eventTitle: null,
          years,
          deceased: p.deceased,
          daysLeft: Number(p.days_left),
          occursOn: p.occurs_on,
        });

        await this.writer.write(tx, {
          userId: p.user_id,
          type: 'occasion_reminder',
          payload: {
            ...copy,
            memberId: p.member_id,
            occasion: p.kind,
            occursOn: p.occurs_on,
            daysLeft: Number(p.days_left),
            ...(years !== null && years > 0 ? { turns: years } : {}),
          },
          deepLink: `mm://people/${p.member_id}`,
          dedupeKey: p.dedupe_key,
          channels: ['push'],
        });
      }

      return due.rows.length;
    });
  }
}
