import type { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Tx } from '../db/db.service.js';
import type { StorageService } from '../storage/storage.service.js';

/**
 * A capsule's cover photo (BE-32), as Home, Calendar and the capsule screens
 * show it.
 *
 * Which picture is the cover is decided once, in `app_capsule_cover()`
 * (migration 0033): the chosen cover if it is still in the capsule, else the
 * earliest memory's cover or first picture. This file only loads and signs.
 */

/** Storage keys for one cover, as `app_capsule_cover()` returns them. */
export type CoverKeys = {
  kind: string | null;
  storage_key: string | null;
  thumb_key: string | null;
  poster_key: string | null;
};

export interface CoverUrls {
  coverUrl: string | null;
  coverThumbUrl: string | null;
}

export const NO_COVER: CoverUrls = { coverUrl: null, coverThumbUrl: null };

/**
 * The covers for several capsules in one query, keyed by capsule id. Runs in
 * the caller's transaction, so it sees exactly what the caller may see.
 * Capsules with no picture are simply absent from the map.
 */
export async function loadCovers(tx: Tx, capsuleIds: readonly string[]) {
  const covers = new Map<string, CoverKeys>();
  const ids = [...new Set(capsuleIds)];
  if (ids.length === 0) return covers;

  // One array literal, not `${ids}`: drizzle expands a JS array into
  // `($1, $2, …)`, which is a row, not an array. Ids are uuids from our own
  // rows, so the literal needs no quoting.
  const literal = `{${ids.join(',')}}`;

  const result = await tx.execute<CoverKeys & { capsule_id: string }>(sql`
    SELECT x.id AS capsule_id, cv.kind, cv.storage_key, cv.thumb_key, cv.poster_key
      FROM unnest(${literal}::uuid[]) AS x(id)
      CROSS JOIN LATERAL app_capsule_cover(x.id) cv
  `);
  for (const row of result.rows) covers.set(row.capsule_id, row);
  return covers;
}

/**
 * Signed URLs for one cover.
 *
 * `coverUrl` is always a picture: a video's poster frame, never the video
 * file. `coverThumbUrl` is the thumbnail when one has been made, else the
 * same picture, so the field always works when there is a cover at all.
 *
 * A signing failure gives no cover rather than no screen.
 */
export async function signCover(
  storage: StorageService,
  keys: CoverKeys | null | undefined,
  log?: Logger,
): Promise<CoverUrls> {
  if (!keys?.storage_key) return NO_COVER;

  const picture = keys.kind === 'video' ? keys.poster_key : keys.storage_key;
  const thumb = keys.thumb_key ?? picture;

  try {
    const [coverUrl, coverThumbUrl] = await Promise.all([
      picture ? storage.presignDownload(picture).then((s) => s.url) : null,
      thumb ? storage.presignDownload(thumb).then((s) => s.url) : null,
    ]);
    return { coverUrl, coverThumbUrl };
  } catch (error) {
    log?.warn(`cover URL not signed: ${(error as Error).message}`);
    return NO_COVER;
  }
}
