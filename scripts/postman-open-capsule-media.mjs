// BE-22 contract: updates the saved example of "13 · Recipient opens delivered
// capsule" in "3b · Mobile API — capsules" so GET /open/{token} shows media,
// signed URLs, the sender's avatar and urlExpiresInSeconds.
// Usage (PowerShell):  $env:POSTMAN_API_KEY="PMAK-..."; node scripts/postman-open-capsule-media.mjs
// Add --dry-run to print the example without changing anything.

const COLLECTION_ID = '43082147-d0968023-2254-4d35-bf0b-c638a29bb8e0';
const FOLDER_PREFIX = '3b';
const REQUEST_NAMES = [
  '13 · Recipient opens delivered capsule',
  'GET /open/:token — after delivery',
];
const EXAMPLE_NAME = '200 · Delivered capsule with media';
const DRY_RUN = process.argv.includes('--dry-run');

const signed = (n) =>
  `https://<signed-url>/${n}?X-Amz-Expires=3600&X-Amz-Signature=…`;

// The contract. Storage keys never appear: every key is a signed URL, null
// when that rendition does not exist. URLs last urlExpiresInSeconds; the page
// calls GET /open/{token} again for fresh ones.
const EXAMPLE = {
  id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8a01',
  title: 'For your eighteenth',
  note: 'You were asleep on my shoulder when I wrote this.',
  from: 'Meera Sharma',
  fromAvatarUrl: signed('avatar'),
  unlockAt: '2044-03-01T04:30:00.000Z',
  deliveredAt: '2044-03-01T04:30:12.000Z',
  firstOpenedAt: '2044-03-01T07:02:45.000Z',
  urlExpiresInSeconds: 3600,
  memories: [
    {
      id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8b01',
      title: 'Her first photograph',
      note: 'Two days old.',
      occurredAt: '2026-03-03T00:00:00.000Z',
      occurredPrecision: 'day',
      coverMediaId: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8c01',
      media: [
        {
          id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8c01',
          kind: 'image',
          mime: 'image/jpeg',
          width: 4032,
          height: 3024,
          durationMs: null,
          blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
          url: signed('photo'),
          thumbUrl: signed('photo-thumb'),
          previewUrl: signed('photo-preview'),
          posterUrl: null,
        },
      ],
    },
    {
      id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8b02',
      title: 'First steps',
      note: null,
      occurredAt: '2027-01-14T00:00:00.000Z',
      occurredPrecision: 'day',
      coverMediaId: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8c02',
      media: [
        {
          id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8c02',
          kind: 'video',
          mime: 'video/mp4',
          width: 1920,
          height: 1080,
          durationMs: 14250,
          blurhash: 'L6PZfSi_.AyE_3t7t7R**0o#DgR4',
          url: signed('video'),
          thumbUrl: signed('video-thumb'),
          previewUrl: signed('video-preview'),
          posterUrl: signed('video-poster'),
        },
      ],
    },
    {
      id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8b03',
      title: 'Her grandfather singing',
      note: 'The lullaby he sang to me too.',
      occurredAt: '2027-06-01T00:00:00.000Z',
      occurredPrecision: 'month',
      coverMediaId: null,
      media: [
        {
          id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e8c03',
          kind: 'audio',
          mime: 'audio/mp4',
          width: null,
          height: null,
          durationMs: 92000,
          blurhash: null,
          url: signed('audio'),
          thumbUrl: null,
          previewUrl: null,
          posterUrl: null,
        },
      ],
    },
  ],
};

const body = JSON.stringify(EXAMPLE, null, 2);

if (DRY_RUN) {
  console.log(body);
}

const key = process.env.POSTMAN_API_KEY;
if (!key) {
  if (DRY_RUN) process.exit(0);
  console.error('Set POSTMAN_API_KEY first (Postman → avatar → Settings → API keys).');
  process.exit(1);
}

const api = async (method, path, payload) => {
  const res = await fetch(`https://api.getpostman.com${path}`, {
    method,
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
    body: payload && JSON.stringify(payload),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
};

const { collection } = await api('GET', `/collections/${COLLECTION_ID}`);
const folder = collection.item.find((i) => i.item && i.name.startsWith(FOLDER_PREFIX));
if (!folder) throw new Error(`No folder starting with "${FOLDER_PREFIX}" in ${collection.info.name}`);

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const request = folder.item.find((i) => REQUEST_NAMES.map(norm).includes(norm(i.name)));
if (!request) throw new Error(`No "${REQUEST_NAMES[0]}" in ${folder.name}`);
console.log(`Request: ${folder.name} / ${request.name}`);

const fields = {
  name: EXAMPLE_NAME,
  code: 200,
  status: 'OK',
  header: [{ key: 'Content-Type', value: 'application/json; charset=utf-8' }],
  body,
};

// Replace the existing 200 example if there is one; otherwise add one.
const existing = (request.response ?? []).find((r) => r.code === 200) ?? null;
if (existing) {
  console.log(`${DRY_RUN ? 'Would update' : 'Updating'} example "${existing.name}"`);
  if (!DRY_RUN) {
    await api('PUT', `/collections/${COLLECTION_ID}/responses/${existing.id}`, fields);
  }
} else {
  console.log(`${DRY_RUN ? 'Would add' : 'Adding'} example "${EXAMPLE_NAME}"`);
  if (!DRY_RUN) {
    await api('POST', `/collections/${COLLECTION_ID}/responses?request=${request.id}`, fields);
  }
}
console.log('Done.');
