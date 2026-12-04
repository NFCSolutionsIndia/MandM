// BE-25 contract, in "3b · Mobile API — capsules":
//   1. adds "16 · List replies to capsule (sender)" — GET /capsules/{{capsuleId}}/replies —
//      with a 200 example, or updates its example if the request already exists;
//   2. adds `replyCount` to the 200 examples of "9 · Get capsule details" and the
//      capsule lists (10, 11) where it is missing.
// Usage (PowerShell):  $env:POSTMAN_API_KEY="PMAK-..."; node scripts/postman-capsule-replies.mjs
// Add --dry-run to print what would change without changing anything.

const COLLECTION_ID = '43082147-d0968023-2254-4d35-bf0b-c638a29bb8e0';
const FOLDER_PREFIX = '3b';
const REQUEST_NAME = '16 · List replies to capsule (sender)';
const DRY_RUN = process.argv.includes('--dry-run');

const REPLIES_EXAMPLE = {
  items: [
    {
      id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9d02',
      recipient: {
        id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9a01',
        name: 'Aarti',
        memberId: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9b01',
      },
      body: 'I read it again tonight.',
      media: null,
      createdAt: '2044-03-02T19:40:11.000Z',
    },
    {
      id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9d01',
      recipient: {
        id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9a01',
        name: 'Aarti',
        memberId: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9b01',
      },
      body: 'I read it on the morning of my birthday. Thank you.',
      media: {
        id: '0193b3c2-7a10-7c4e-9a51-2f6d1c0e9c01',
        kind: 'image',
        mime: 'image/jpeg',
        url: 'https://<signed-url>/reply-photo?X-Amz-Expires=300&X-Amz-Signature=…',
        thumbUrl: 'https://<signed-url>/reply-photo-thumb?X-Amz-Expires=300&X-Amz-Signature=…',
      },
      createdAt: '2044-03-01T07:15:42.000Z',
    },
  ],
  // Pass back as ?cursor= for the next (older) page. null on the last page.
  nextCursor: null,
};

const key = process.env.POSTMAN_API_KEY;
if (!key) {
  if (DRY_RUN) {
    console.log(JSON.stringify(REPLIES_EXAMPLE, null, 2));
    process.exit(0);
  }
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
console.log(`Folder: ${folder.name}`);

const example = (body) => ({
  name: '200 · OK',
  code: 200,
  status: 'OK',
  header: [{ key: 'Content-Type', value: 'application/json; charset=utf-8' }],
  body: JSON.stringify(body, null, 2),
});

// ── 1 · the new request ────────────────────────────────────────────────────

const existing = folder.item.find((i) => i.name === REQUEST_NAME);
if (existing) {
  const ok = (existing.response ?? []).find((r) => r.code === 200);
  console.log(`${DRY_RUN ? 'Would update' : 'Updating'} example on "${REQUEST_NAME}"`);
  if (!DRY_RUN) {
    if (ok) await api('PUT', `/collections/${COLLECTION_ID}/responses/${ok.id}`, example(REPLIES_EXAMPLE));
    else await api('POST', `/collections/${COLLECTION_ID}/responses?request=${existing.id}`, example(REPLIES_EXAMPLE));
  }
} else {
  console.log(`${DRY_RUN ? 'Would add' : 'Adding'} "${REQUEST_NAME}"`);
  if (!DRY_RUN) {
    const created = await api('POST', `/collections/${COLLECTION_ID}/requests?folder=${folder.id}`, {
      name: REQUEST_NAME,
      method: 'GET',
      url: '{{baseUrl}}/api/v1/capsules/{{capsuleId}}/replies?limit=25',
      description:
        'What recipients wrote back, newest first. The capsule\'s owner only: any other user, ' +
        'including another member of the same vault, gets 404. `nextCursor` → `?cursor=` for the ' +
        'next page. Media URLs are signed for 5 minutes; no storage key is returned.',
    });
    const requestId = created.data?.id ?? created.id;
    await api('POST', `/collections/${COLLECTION_ID}/responses?request=${requestId}`, example(REPLIES_EXAMPLE));
  }
}

// ── 2 · replyCount on the capsule and the lists ────────────────────────────

const withCount = (capsule) =>
  'replyCount' in capsule ? capsule : { ...capsule, replyCount: 2 };

for (const item of folder.item) {
  for (const response of item.response ?? []) {
    if (response.code !== 200 || !response.body) continue;
    let body;
    try {
      body = JSON.parse(response.body);
    } catch {
      continue;
    }

    let next = null;
    if (Array.isArray(body.capsules)) {
      if (body.capsules.some((c) => !('replyCount' in c))) {
        next = { ...body, capsules: body.capsules.map(withCount) };
      }
    } else if (body.id && Array.isArray(body.recipients) && !('replyCount' in body)) {
      next = withCount(body);
    }
    if (!next) continue;

    console.log(`${DRY_RUN ? 'Would add' : 'Adding'} replyCount to "${item.name}" / "${response.name}"`);
    if (!DRY_RUN) {
      await api('PUT', `/collections/${COLLECTION_ID}/responses/${response.id}`, {
        body: JSON.stringify(next, null, 2),
      });
    }
  }
}

console.log('Done.');
