/**
 * The words the app shows for system messages and in the chat list preview
 * (Backend-36). Built on the server so every phone says the same thing, and
 * so a push notification (Backend-38) can use it too.
 */

export type SystemMeta = {
  action?: string;
  actorId?: string;
  userIds?: string[];
};

/** "You" / "you" for the reader, else the person's name, else "Someone". */
export type NameOf = (userId: string | undefined, asSubject: boolean) => string;

const list = (names: string[]): string => {
  if (names.length <= 1) return names[0] ?? 'someone';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

export function systemText(meta: SystemMeta | null | undefined, nameOf: NameOf): string {
  const actor = nameOf(meta?.actorId, true);
  const others = list((meta?.userIds ?? []).map((id) => nameOf(id, false)));
  switch (meta?.action) {
    case 'created':
      return `${actor} created the group`;
    case 'added':
      return `${actor} added ${others}`;
    case 'removed':
      return `${actor} removed ${others}`;
    case 'left':
      return `${actor} left`;
    case 'renamed':
      return `${actor} changed the group name`;
    case 'photo':
      return `${actor} changed the group photo`;
    case 'joined':
      return `${actor} joined`;
    case 'accepted':
      return `${actor} accepted the chat request`;
    default:
      return 'Group updated';
  }
}

export const DELETED_TEXT = 'This message was deleted';

const MEDIA_LABEL: Record<string, string> = {
  photo: '📷 Photo',
  video: '🎥 Video',
  voice: '🎤 Voice message',
};

/** One line for the chat list or a notification. Captions win over the label. */
export function previewText(
  m: { kind: string; body: string | null; deleted: boolean; meta?: SystemMeta | null },
  nameOf: NameOf,
): string {
  if (m.deleted) return DELETED_TEXT;
  if (m.kind === 'system') return systemText(m.meta, nameOf);
  if (m.kind === 'text') return clip(m.body ?? '');
  const label = MEDIA_LABEL[m.kind] ?? 'Attachment';
  return m.body ? `${label.split(' ')[0]} ${clip(m.body)}` : label;
}

function clip(s: string, max = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
