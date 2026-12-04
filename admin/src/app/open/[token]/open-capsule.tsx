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

/**
 * What a reply may carry (BE-26). Mirrors REPLY_MEDIA in the API, which
 * refuses anything else anyway; checking here first means a 40 MB video is
 * turned away in a sentence rather than after a minute of uploading.
 */
const ATTACH = {
  image: {
    mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
    maxBytes: 15 * 1024 * 1024,
    tooBig: 'That photo is too large. Please choose one under 15 MB.',
  },
  audio: {
    mimes: [
      'audio/mpeg',
      'audio/mp4',
      'audio/x-m4a',
      'audio/aac',
      'audio/webm',
      'audio/ogg',
      'audio/wav',
      'audio/x-wav',
    ],
    maxBytes: 10 * 1024 * 1024,
    tooBig: 'That recording is too large. Please choose one under 10 MB.',
  },
} as const;

const MAX_AUDIO_SECONDS = 5 * 60;

type Attachment = {
  file: File;
  kind: 'image' | 'audio';
  contentType: string;
  /** Stable per file, so a retried upload resumes the same session. */
  clientId: string;
  /** Set once uploaded, so a failed reply does not upload it twice. */
  mediaId: string | null;
};

/** The file's type, guessing from the name when the browser gives none (HEIC on Windows). */
function contentTypeOf(file: File): string {
  if (file.type) return file.type.split(';')[0].toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase();
  return ext === 'heic' ? 'image/heic' : ext === 'heif' ? 'image/heif' : '';
}

function audioSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });
}

/** Checks a chosen file; returns the attachment, or what to tell the reader. */
async function checkFile(file: File): Promise<Attachment | string> {
  const contentType = contentTypeOf(file);
  const kind = (ATTACH.image.mimes as readonly string[]).includes(contentType)
    ? 'image'
    : (ATTACH.audio.mimes as readonly string[]).includes(contentType)
      ? 'audio'
      : null;

  if (!kind) return 'You can attach one photo or one voice recording.';
  if (file.size > ATTACH[kind].maxBytes) return ATTACH[kind].tooBig;
  if (kind === 'audio') {
    const seconds = await audioSeconds(file);
    if (seconds !== null && seconds > MAX_AUDIO_SECONDS) {
      return 'That recording is longer than five minutes. Please choose a shorter one.';
    }
  }
  return { file, kind, contentType, clientId: crypto.randomUUID(), mediaId: null };
}

class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Start → PUT straight to storage → confirm. Returns the mediaId. */
async function uploadAttachment(token: string, a: Attachment): Promise<string> {
  const base = `/open/${encodeURIComponent(token)}/uploads`;

  const start = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename: a.file.name.slice(0, 255) || 'attachment',
      contentType: a.contentType,
      bytes: a.file.size,
      kind: a.kind,
      clientId: a.clientId,
    }),
  });
  const started = (await start.json().catch(() => null)) as {
    uploadId?: string;
    url?: string;
    message?: string;
  } | null;
  if (!start.ok || !started?.uploadId || !started.url) {
    throw new UploadError(start.status, started?.message ?? 'upload refused');
  }

  // The bytes go to storage directly, never through this server.
  const put = await fetch(started.url, {
    method: 'PUT',
    headers: { 'content-type': a.contentType },
    body: a.file,
  });
  if (!put.ok) throw new UploadError(put.status, 'storage refused the upload');

  const complete = await fetch(`${base}/${started.uploadId}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: a.kind, contentType: a.contentType }),
  });
  const completed = (await complete.json().catch(() => null)) as { mediaId?: string } | null;
  if (!complete.ok || !completed?.mediaId) {
    throw new UploadError(complete.status, 'upload not confirmed');
  }
  return completed.mediaId;
}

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
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const ready = text.trim().length > 0 || attachment !== null;

  const choose = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return;
    const checked = await checkFile(file);
    if (typeof checked === 'string') {
      setProblem(checked);
      setAttachment(null);
    } else {
      setAttachment(checked);
      if (state === 'sent' || state === 'error') setState('idle');
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  const send = async () => {
    const body = text.trim();
    if (!ready || state === 'sending') return;
    setState('sending');
    setProblem(null);

    try {
      let mediaId = attachment?.mediaId ?? null;
      if (attachment && !mediaId) {
        mediaId = await uploadAttachment(token, attachment);
        setAttachment({ ...attachment, mediaId });
      }

      const response = await fetch(`/open/${encodeURIComponent(token)}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(body ? { body } : {}),
          ...(mediaId ? { mediaId } : {}),
        }),
      });
      if (response.status === 404) {
        onUnavailable();
        return;
      }
      if (response.status === 400 && mediaId) {
        // The attachment was refused (already sent, most likely). Drop it so
        // the words can still go.
        setAttachment(null);
        setProblem('That attachment could not be sent. Please choose it again.');
        setState('idle');
        return;
      }
      if (!response.ok) {
        setState('error');
        return;
      }
      setText('');
      setAttachment(null);
      setState('sent');
    } catch (error) {
      if (error instanceof UploadError) {
        if (error.status === 404) {
          onUnavailable();
          return;
        }
        setProblem(
          error.status === 429
            ? 'Too many attachments from this link today. You can still send words.'
            : error.status === 413
              ? 'There is no room for an attachment right now. You can still send words.'
              : 'The attachment didn’t upload. Please try again.',
        );
        setState('idle');
        return;
      }
      setState('error');
    }
  };

  return (
    <section className="bg-mm-card rounded-2xl p-5 sm:p-6">
      <h2 className="mb-1 text-[18px] font-semibold">Write back</h2>
      <p className="text-mm-text-soft mb-4 text-[14px] leading-relaxed">
        {from} will see what you write here. You can add one photo or a voice recording.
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

      <input
        ref={fileInput}
        type="file"
        accept={[...ATTACH.image.mimes, ...ATTACH.audio.mimes, '.heic', '.heif'].join(',')}
        className="sr-only"
        id="reply-attachment"
        onChange={(e) => void choose(e.target.files?.[0])}
        disabled={state === 'sending'}
      />

      {attachment ? (
        <div className="bg-mm-field mb-3 flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-[14px]">
          <span className="min-w-0 truncate">
            {attachment.kind === 'image' ? 'Photo' : 'Recording'}: {attachment.file.name}
          </span>
          <button
            type="button"
            onClick={() => setAttachment(null)}
            disabled={state === 'sending'}
            className="text-mm-text-soft shrink-0 font-medium underline disabled:opacity-40"
          >
            Remove
          </button>
        </div>
      ) : (
        <label
          htmlFor="reply-attachment"
          className="text-mm-text mb-3 inline-block cursor-pointer text-[14px] font-medium underline"
        >
          Add a photo or recording
        </label>
      )}

      {problem && <p className="text-mm-coral mb-3 text-[14px]">{problem}</p>}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void send()}
          disabled={state === 'sending' || !ready}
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
