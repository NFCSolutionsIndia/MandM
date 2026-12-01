import {
  deliveredCopy,
  failedCopy,
  longDate,
  occasionCopy,
  ordinal,
  replyCopy,
  whenPhrase,
} from './notification-copy.js';

describe('whenPhrase', () => {
  it.each([
    [0, 'today'],
    [1, 'tomorrow'],
    [6, 'in 6 days'],
  ])('%i days → %s', (days, phrase) => expect(whenPhrase(days)).toBe(phrase));
});

describe('ordinal', () => {
  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [35, '35th'],
    [112, '112th'],
  ])('%i → %s', (n, s) => expect(ordinal(n)).toBe(s));
});

describe('longDate', () => {
  it('reads a calendar date without shifting it by a time zone', () => {
    expect(longDate('2026-11-24')).toBe('Tuesday, November 24');
    expect(longDate('2027-03-01')).toBe('Monday, March 1');
  });
});

describe('occasionCopy', () => {
  const base = { eventTitle: null, deceased: false, occursOn: '2026-11-24' };

  it('says "Dad turns 60 in 6 days"', () => {
    const copy = occasionCopy({ ...base, kind: 'birthday', personName: 'Dad', years: 60, daysLeft: 6 });
    expect(copy.title).toBe('Dad turns 60 in 6 days');
    expect(copy.body).toBe('Tuesday, November 24');
  });

  it('says today and tomorrow in words', () => {
    expect(occasionCopy({ ...base, kind: 'birthday', personName: 'Mom', years: 58, daysLeft: 0 }).title).toBe(
      'Mom turns 58 today',
    );
    expect(occasionCopy({ ...base, kind: 'birthday', personName: 'Mom', years: 58, daysLeft: 1 }).title).toBe(
      'Mom turns 58 tomorrow',
    );
  });

  it('never says "turns" for somebody who has died', () => {
    const copy = occasionCopy({ ...base, kind: 'birthday', personName: 'Grandpa', years: 90, deceased: true, daysLeft: 3 });
    expect(copy.title).toBe("Grandpa's birthday is in 3 days");
    expect(copy.title).not.toMatch(/turns/);
    expect(copy.body).toContain('remember Grandpa');
  });

  it('falls back to "birthday" when the age is unknown', () => {
    expect(occasionCopy({ ...base, kind: 'birthday', personName: 'Ava', years: null, daysLeft: 2 }).title).toBe(
      "Ava's birthday is in 2 days",
    );
  });

  it('counts anniversaries with an ordinal', () => {
    expect(occasionCopy({ ...base, kind: 'anniversary', personName: 'Mom', years: 35, daysLeft: 1 }).title).toBe(
      "Mom's 35th anniversary is tomorrow",
    );
  });

  it('uses the event title for an occasion about nobody', () => {
    expect(
      occasionCopy({ ...base, kind: 'event', personName: null, eventTitle: 'Diwali', years: null, daysLeft: 0 }).title,
    ).toBe('Diwali is today');
  });
});

describe('deliveredCopy', () => {
  it('says "Delivered to Grandma by email"', () => {
    const copy = deliveredCopy({ recipientName: 'Grandma', channel: 'email', capsuleTitle: 'For you', failedChannels: [] });
    expect(copy.title).toBe('Delivered to Grandma by email');
    expect(copy.body).toBe('"For you" has arrived.');
  });

  it('adds the fallback note when another channel failed first', () => {
    const copy = deliveredCopy({
      recipientName: 'Grandma',
      channel: 'email',
      capsuleTitle: null,
      failedChannels: ['sms'],
    });
    expect(copy.body).toBe("Text didn't go through, we switched automatically.");
  });

  it('ignores an earlier failure on the same channel', () => {
    const copy = deliveredCopy({ recipientName: 'Grandma', channel: 'email', capsuleTitle: null, failedChannels: ['email'] });
    expect(copy.body).toBe('Your capsule has arrived.');
  });
});

describe('failedCopy', () => {
  it('says it will try again, the first time', () => {
    const copy = failedCopy({ recipientName: 'Aaji', channel: 'sms', capsuleTitle: null, final: false });
    expect(copy.title).toBe("Couldn't deliver to Aaji by text");
    expect(copy.body).toMatch(/try again tomorrow/);
  });

  it('says it stopped, the last time', () => {
    const copy = failedCopy({ recipientName: 'Aaji', channel: 'sms', capsuleTitle: 'Eighteen', final: true });
    expect(copy.title).toBe('"Eighteen" could not be delivered to Aaji');
    expect(copy.body).toMatch(/stopped retrying/);
  });
});

describe('replyCopy', () => {
  it('quotes the reply as the second line', () => {
    const copy = replyCopy({ recipientName: 'Mom', capsuleTitle: null, replyBody: 'Loved  it!\n', hasMedia: false });
    expect(copy.title).toBe('Mom replied to your capsule');
    expect(copy.body).toBe('Loved it!');
  });

  it('shortens a long reply', () => {
    const copy = replyCopy({ recipientName: 'Mom', capsuleTitle: 'Video', replyBody: 'x'.repeat(500), hasMedia: false });
    expect(copy.title).toBe('Mom replied to "Video"');
    expect(copy.body.length).toBeLessThanOrEqual(140);
    expect(copy.body.endsWith('…')).toBe(true);
  });

  it('describes a recording with no text', () => {
    expect(replyCopy({ recipientName: 'Mom', capsuleTitle: null, replyBody: null, hasMedia: true }).body).toBe(
      'Sent you a recording.',
    );
  });
});
