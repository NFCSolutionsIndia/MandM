/**
 * What the notification centre says (BE-15).
 *
 * Pure functions, no database: the wording is the part of a notification a
 * person actually reads, so it is kept where a unit test can pin it down.
 *
 * No pronouns anywhere. A member's record says nothing about how they would
 * like to be referred to, so the copy uses their name ("Dad", "Linda") or none.
 */

/** "today", "tomorrow", "in 6 days". */
export function whenPhrase(daysLeft: number): string {
  if (daysLeft <= 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  return `in ${daysLeft} days`;
}

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st, 112th. */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** `2026-11-24` → "Tuesday, November 24". The date is a calendar date, not an instant. */
export function longDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export interface OccasionFacts {
  /** `birthday` and `anniversary` count years; anything else is an event. */
  kind: 'birthday' | 'anniversary' | 'event';
  /** The person it is about, as the user calls them: "Dad". */
  personName: string | null;
  /** The event's own title, for an event that is not about a person. */
  eventTitle: string | null;
  /** Years being marked on the day: 60 for "turns 60". Null when unknown. */
  years: number | null;
  /** The person has died. Never "turns 80" for somebody who will not. */
  deceased: boolean;
  daysLeft: number;
  /** `YYYY-MM-DD`, the day itself. */
  occursOn: string;
}

/**
 * "Dad turns 60 in 6 days", "Mom's 35th anniversary is tomorrow",
 * "Diwali is today".
 */
export function occasionCopy(f: OccasionFacts): { title: string; body: string } {
  const when = whenPhrase(f.daysLeft);
  const date = longDate(f.occursOn);
  const name = f.personName?.trim() || null;
  const years = f.years !== null && f.years > 0 ? f.years : null;

  if (f.kind === 'birthday' && name) {
    if (f.deceased) {
      return {
        title: `${name}'s birthday is ${when}`,
        body: `${date}. A day to remember ${name}.`,
      };
    }
    return {
      title: years ? `${name} turns ${years} ${when}` : `${name}'s birthday is ${when}`,
      body: date,
    };
  }

  if (f.kind === 'anniversary' && name) {
    return {
      title: years
        ? `${name}'s ${ordinal(years)} anniversary is ${when}`
        : `${name}'s anniversary is ${when}`,
      body: date,
    };
  }

  const title = f.eventTitle?.trim() || name || 'An occasion';
  return { title: `${title} is ${when}`, body: date };
}

/** What a delivery channel is called in a sentence. */
const CHANNEL_NOUN: Record<string, string> = {
  email: 'email',
  push: 'app notification',
  sms: 'text',
  whatsapp: 'WhatsApp',
};

/** How a failed channel starts a sentence: "Text didn't go through". */
const CHANNEL_SUBJECT: Record<string, string> = {
  email: 'Email',
  push: 'The app notification',
  sms: 'Text',
  whatsapp: 'WhatsApp',
};

export function channelNoun(channel: string): string {
  return CHANNEL_NOUN[channel] ?? channel;
}

/**
 * "Delivered to Grandma by email", with the fallback note when an earlier
 * attempt on another channel failed: "Text didn't go through, we switched
 * automatically".
 */
export function deliveredCopy(input: {
  recipientName: string;
  channel: string;
  capsuleTitle: string | null;
  /** Channels that failed for this recipient before this one worked. */
  failedChannels: string[];
}): { title: string; body: string } {
  const title = `Delivered to ${input.recipientName} by ${channelNoun(input.channel)}`;

  const failed = input.failedChannels.filter((c) => c !== input.channel);
  if (failed.length > 0) {
    const subject = CHANNEL_SUBJECT[failed[0]] ?? failed[0];
    return { title, body: `${subject} didn't go through, we switched automatically.` };
  }

  const capsule = input.capsuleTitle?.trim();
  return { title, body: capsule ? `"${capsule}" has arrived.` : 'Your capsule has arrived.' };
}

/**
 * The one notification a user may not switch off about a capsule: it did not
 * arrive, and there is still time to do something about it.
 */
export function failedCopy(input: {
  recipientName: string;
  channel: string;
  capsuleTitle: string | null;
  /** The job has used every retry and stopped. */
  final: boolean;
}): { title: string; body: string } {
  const capsule = input.capsuleTitle?.trim();
  const what = capsule ? `"${capsule}"` : 'Your capsule';

  if (input.final) {
    return {
      title: `${what} could not be delivered to ${input.recipientName}`,
      body: 'We have stopped retrying. Check the contact details and send it again.',
    };
  }

  return {
    title: `Couldn't deliver to ${input.recipientName} by ${channelNoun(input.channel)}`,
    body: `${what} did not go through. We'll try again tomorrow. Check the contact details in the meantime.`,
  };
}

/** The longest reply text quoted in a notification body. */
const REPLY_PREVIEW = 140;

/** "Mom replied to your capsule", with the reply itself as the second line. */
export function replyCopy(input: {
  recipientName: string;
  capsuleTitle: string | null;
  replyBody: string | null;
  hasMedia: boolean;
}): { title: string; body: string } {
  const capsule = input.capsuleTitle?.trim();
  const title = capsule
    ? `${input.recipientName} replied to "${capsule}"`
    : `${input.recipientName} replied to your capsule`;

  const text = input.replyBody?.replace(/\s+/g, ' ').trim();
  if (text) {
    return {
      title,
      body: text.length > REPLY_PREVIEW ? `${text.slice(0, REPLY_PREVIEW - 1).trimEnd()}…` : text,
    };
  }
  return { title, body: input.hasMedia ? 'Sent you a recording.' : 'Sent you a reply.' };
}
