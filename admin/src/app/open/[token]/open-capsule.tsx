'use client';

/* eslint-disable @next/next/no-img-element --
 * Media URLs are short-lived signed R2 URLs. next/image would fetch them
 * through this server's optimizer, which is a second copy of somebody's
 * photograph passing through a machine that has no reason to see it. */

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

// ─── The API's shape (BE-22) ─────────────────────────────────────────────────

type Media = {
  id: string;
  kind: 'image' | 'video' | 'audio';
  mime: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  blurhash: string | null;
  url: string;
  thumbUrl: string | null;
  previewUrl: string | null;
  posterUrl: string | null;
};

type Memory = {
  id: string;
  title: string | null;
  note: string | null;
  occurredAt: string;
  occurredPrecision: 'exact' | 'day' | 'month' | 'year';
  coverMediaId: string | null;
  media: Media[];
};

type Capsule = {
  id: string;
  title: string | null;
  note: string | null;
  from: string | null;
  fromAvatarUrl: string | null;
  deliveredAt: string | null;
  urlExpiresInSeconds: number;
  memories: Memory[];
};

type Load =
  | { state: 'loading' }
  | { state: 'unavailable' }
  | { state: 'error' }
  | { state: 'ready'; capsule: Capsule };

// ─── Dates ───────────────────────────────────────────────────────────────────

/**
 * A date only as precise as it is known: "1974", not "1 January 1974".
 * Read in UTC, because an approximate date is stored as midnight UTC and the
 * reader's time zone must not move it to the day before.
 */
function occurredLabel(iso: string, precision: Memory['occurredPrecision']): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (precision === 'year') return String(date.getUTCFullYear());
  const options: Intl.DateTimeFormatOptions =
    precision === 'month'
      ? { month: 'long', year: 'numeric', timeZone: 'UTC' }
      : { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function deliveredLabel(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

// ─── The page ────────────────────────────────────────────────────────────────

/** A failure this soon after a refresh is not an expired URL. Give up. */
const RETRY_WINDOW_MS = 60_000;

export function OpenCapsule() {
  const { token } = useParams<{ token: string }>();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());

  const inFlight = useRef<Promise<Capsule | null> | null>(null);
  const refreshedAt = useRef(new Map<string, number>());

  const fetchCapsule = useCallback(async (): Promise<Capsule | null> => {
    if (inFlight.current) return inFlight.current;

    inFlight.current = (async () => {
      try {
        const response = await fetch(`/open/${encodeURIComponent(token)}/data`, {
          cache: 'no-store',
        });
        if (response.status === 404) {
          setLoad({ state: 'unavailable' });
          return null;
        }
        if (!response.ok) {
          setLoad((current) => (current.state === 'ready' ? current : { state: 'error' }));
          return null;
        }
        const capsule = (await response.json()) as Capsule;
        setLoad({ state: 'ready', capsule });
        return capsule;
      } catch {
        setLoad((current) => (current.state === 'ready' ? current : { state: 'error' }));
        return null;
      } finally {
        inFlight.current = null;
      }
    })();

    return inFlight.current;
  }, [token]);

  useEffect(() => {
    void fetchCapsule();
  }, [fetchCapsule]);

  /**
   * A media request failed. Most likely its signed URL expired while the page
   * sat open: fetch fresh URLs once and let the element retry. A second
   * failure straight after a refresh is a real failure, shown as such.
   */
  const onMediaError = useCallback(
    async (mediaId: string) => {
      const last = refreshedAt.current.get(mediaId);
      if (last !== undefined && Date.now() - last < RETRY_WINDOW_MS) {
        setFailed((current) => new Set(current).add(mediaId));
        return;
      }
      refreshedAt.current.set(mediaId, Date.now());
      await fetchCapsule();
    },
    [fetchCapsule],
  );

  if (load.state === 'loading') return <Opening />;
  if (load.state === 'unavailable') return <NotAvailable />;
  if (load.state === 'error') return <TryAgain onRetry={() => void fetchCapsule()} />;

  const { capsule } = load;
  const from = capsule.from?.trim() || 'Someone who loves you';
  const delivered = deliveredLabel(capsule.deliveredAt);
  const memories = [...capsule.memories].sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  );

  return (
    <main className="mx-auto w-full max-w-xl px-4 pt-10 pb-16 sm:pt-16">
      <header className="mb-8">
        <p className="text-mm-text-soft mb-6 text-[12px] font-medium tracking-[0.14em] uppercase">
          Moments &amp; Memories
        </p>

        <div className="mb-5 flex items-center gap-3">
          {capsule.fromAvatarUrl ? (
            <img
              src={capsule.fromAvatarUrl}
              alt=""
              className="h-12 w-12 shrink-0 rounded-full object-cover"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          ) : (
            <div
              aria-hidden
              className="bg-mm-lime text-mm-on-lime flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-semibold"
            >
              {from.charAt(0).toUpperCase()}
            </div>
          )}
          <div>
            <p className="text-[15px] leading-tight font-semibold">From {from}</p>
            {delivered && (
              <p className="text-mm-text-soft text-[13px] leading-tight">Arrived {delivered}</p>
            )}
          </div>
        </div>

        {capsule.title && (
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight sm:text-[32px]">
            {capsule.title}
          </h1>
        )}
      </header>

      {capsule.note && (
        <section className="bg-mm-card mb-10 rounded-2xl p-5 sm:p-6">
          <p className="text-[17px] leading-relaxed whitespace-pre-line">{capsule.note}</p>
        </section>
      )}

      {memories.length > 0 && (
        <section aria-label="Memories" className="mb-12 space-y-10">
          {memories.map((memory) => (
            <MemoryBlock
              key={memory.id}
              memory={memory}
              failed={failed}
              onMediaError={onMediaError}
            />
          ))}
        </section>
      )}

      <ReplyBox token={token} from={from} onUnavailable={() => setLoad({ state: 'unavailable' })} />
    </main>
  );
}

// ─── A memory and its media ──────────────────────────────────────────────────

function MemoryBlock({
  memory,
  failed,
  onMediaError,
}: {
  memory: Memory;
  failed: ReadonlySet<string>;
  onMediaError: (mediaId: string) => void;
}) {
  const when = occurredLabel(memory.occurredAt, memory.occurredPrecision);

  return (
    <article>
      {when && <p className="text-mm-text-soft mb-1 text-[13px] font-medium">{when}</p>}
      {memory.title && (
        <h2 className="mb-2 text-[20px] leading-snug font-semibold">{memory.title}</h2>
      )}
      {memory.note && (
        <p className="text-mm-text mb-4 text-[16px] leading-relaxed whitespace-pre-line">
          {memory.note}
        </p>
      )}
      {memory.media.length > 0 && (
        <div className="space-y-3">
          {memory.media.map((media) =>
            failed.has(media.id) ? (
              <div
                key={media.id}
                className="bg-mm-field text-mm-text-soft rounded-2xl p-5 text-center text-[14px]"
              >
                This couldn&rsquo;t be loaded just now. Please try again a little later.
              </div>
            ) : (
              <MediaItem key={media.id} media={media} onError={() => onMediaError(media.id)} />
            ),
          )}
        </div>
      )}
    </article>
  );
}

function MediaItem({ media, onError }: { media: Media; onError: () => void }) {
  // Where a video was when its URL expired, so the fresh one resumes there.
  const resumeAt = useRef(0);

  if (media.kind === 'image') {
    return (
      <img
        src={media.previewUrl ?? media.url}
        alt=""
        width={media.width ?? undefined}
        height={media.height ?? undefined}
        loading="lazy"
        className="bg-mm-field h-auto w-full rounded-2xl"
        onError={onError}
      />
    );
  }

  if (media.kind === 'video') {
    return (
      <video
        src={media.previewUrl ?? media.url}
        poster={media.posterUrl ?? media.thumbUrl ?? undefined}
        controls
        playsInline
        preload="metadata"
        className="w-full rounded-2xl bg-black"
        onError={(e) => {
          resumeAt.current = e.currentTarget.currentTime || resumeAt.current;
          onError();
        }}
        onLoadedMetadata={(e) => {
          if (resumeAt.current > 0) {
            e.currentTarget.currentTime = resumeAt.current;
            resumeAt.current = 0;
          }
        }}
      >
        Your browser cannot play this video.
      </video>
    );
  }

  return (
    <audio
      src={media.url}
      controls
      preload="metadata"
      className="w-full"
      onError={(e) => {
        resumeAt.current = e.currentTarget.currentTime || resumeAt.current;
        onError();
      }}
      onLoadedMetadata={(e) => {
        if (resumeAt.current > 0) {
          e.currentTarget.currentTime = resumeAt.current;
          resumeAt.current = 0;
        }
      }}
    >
      Your browser cannot play this recording.
    </audio>
  );
}

// ─── Replying ────────────────────────────────────────────────────────────────

type ReplyState = 'idle' | 'sending' | 'sent' | 'error';

function ReplyBox({
  token,
  from,
  onUnavailable,
}: {
  token: string;
  from: string;
  onUnavailable: () => void;
}) {
  const [text, setText] = useState('');
  const [state, setState] = useState<ReplyState>('idle');

  const send = async () => {
    const body = text.trim();
    if (!body || state === 'sending') return;
    setState('sending');
    try {
      const response = await fetch(`/open/${encodeURIComponent(token)}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (response.status === 404) {
        onUnavailable();
        return;
      }
      if (!response.ok) {
        setState('error');
        return;
      }
      setText('');
      setState('sent');
    } catch {
      setState('error');
    }
  };

  return (
    <section className="bg-mm-card rounded-2xl p-5 sm:p-6">
      <h2 className="mb-1 text-[18px] font-semibold">Write back</h2>
      <p className="text-mm-text-soft mb-4 text-[14px] leading-relaxed">
        {from} will see what you write here.
      </p>

      <label htmlFor="reply" className="sr-only">
        Your reply
      </label>
      <textarea
        id="reply"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (state === 'sent' || state === 'error') setState('idle');
        }}
        maxLength={20_000}
        rows={5}
        placeholder="Write anything you like."
        className="bg-mm-field placeholder:text-mm-text-soft focus:ring-mm-text mb-3 w-full resize-y rounded-xl p-4 text-[16px] leading-relaxed outline-none focus:ring-2"
      />

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void send()}
          disabled={state === 'sending' || text.trim().length === 0}
          className="bg-mm-text rounded-xl px-6 py-3 text-[15px] font-semibold text-white transition-opacity disabled:opacity-40"
        >
          {state === 'sending' ? 'Sending…' : 'Send'}
        </button>
        <p role="status" aria-live="polite" className="text-[14px]">
          {state === 'sent' && <span className="text-mm-mint-ink font-medium">Sent. Thank you.</span>}
          {state === 'error' && (
            <span className="text-mm-coral">That didn&rsquo;t send. Please try again.</span>
          )}
        </p>
      </div>
    </section>
  );
}

// ─── The other states ────────────────────────────────────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-16 text-center">
      <p className="text-mm-text-soft mb-6 text-[12px] font-medium tracking-[0.14em] uppercase">
        Moments &amp; Memories
      </p>
      {children}
    </main>
  );
}

export function Opening() {
  return (
    <Shell>
      <p className="text-mm-text-soft text-[16px]" role="status" aria-live="polite">
        Opening your message&hellip;
      </p>
    </Shell>
  );
}

/**
 * One page for every refusal: unknown, replaced by a newer link, or not yet
 * arrived. It must not say which.
 */
function NotAvailable() {
  return (
    <Shell>
      <h1 className="mb-3 text-[24px] font-semibold">This link is not available</h1>
      <p className="text-mm-text-soft text-[16px] leading-relaxed">
        It may have been copied incompletely, or a newer link may have been sent. If you
        received a message from Moments &amp; Memories, the most recent email has the link
        that works.
      </p>
    </Shell>
  );
}

function TryAgain({ onRetry }: { onRetry: () => void }) {
  return (
    <Shell>
      <h1 className="mb-3 text-[24px] font-semibold">We couldn&rsquo;t open this just now</h1>
      <p className="text-mm-text-soft mb-6 text-[16px] leading-relaxed">
        Your message is safe. Please try again in a moment.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="bg-mm-text mx-auto rounded-xl px-6 py-3 text-[15px] font-semibold text-white"
      >
        Try again
      </button>
    </Shell>
  );
}
