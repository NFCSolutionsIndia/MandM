// Renames the requests in "3b · Mobile API — capsules" in the Postman app's
// "Moments & Memories" collection via the Postman API.
// Usage (PowerShell):  $env:POSTMAN_API_KEY="PMAK-..."; node scripts/postman-rename-capsules.mjs
// Add --dry-run to only print what would change.

const COLLECTION_ID = '43082147-d0968023-2254-4d35-bf0b-c638a29bb8e0';
const FOLDER_PREFIX = '3b';
const DRY_RUN = process.argv.includes('--dry-run');

const RENAMES = {
  'POST /vaults/:vaultId/capsules': '1 · Create capsule (draft)',
  'POST /capsules/:id/recipients': '2 · Add recipient (by email)',
  'POST /capsules/:id/memories': '3 · Attach memories to capsule',
  'PATCH /capsules/:id — while a draft': '4 · Update capsule (while draft)',
  'POST /capsules/:id/recipients — by phone (to remove)': '5 · Add recipient (by phone, removed in step 6)',
  'DELETE /capsules/:id/recipients/:recipientId': '6 · Remove recipient',
  'POST /capsules/:id/seal  ← the moment': '7 · Seal capsule (schedules delivery)',
  'PATCH /capsules/:id — after the grace window (expect 400)': '8 · Update capsule after grace window (expect 400)',
  'GET /capsules/:id': '9 · Get capsule details',
  'GET /vaults/:vaultId/capsules': '10 · List capsules in vault',
  'GET /vaults/:vaultId/capsules — sealed only': '11 · List sealed capsules in vault',
  'GET /open/:token — before delivery (expect 404)': '12 · Recipient opens capsule before delivery (expect 404)',
  'GET /open/:token — after delivery': '13 · Recipient opens delivered capsule',
  'POST /open/:token/reply': '14 · Recipient replies to capsule',
  'POST /capsules/:id/cancel': '15 · Cancel capsule',
};

const key = process.env.POSTMAN_API_KEY;
if (!key) {
  console.error('Set POSTMAN_API_KEY first (Postman → avatar → Settings → API keys).');
  process.exit(1);
}

const api = async (method, path, body) => {
  const res = await fetch(`https://api.getpostman.com${path}`, {
    method,
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
};

// Normalise whitespace so "seal  ← the moment" matches even if spacing differs.
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const renames = new Map(Object.entries(RENAMES).map(([k, v]) => [norm(k), v]));
const done = new Set(Object.values(RENAMES));

const { collection } = await api('GET', `/collections/${COLLECTION_ID}`);
const folder = collection.item.find((i) => i.item && i.name.startsWith(FOLDER_PREFIX));
if (!folder) throw new Error(`No folder starting with "${FOLDER_PREFIX}" in ${collection.info.name}`);
console.log(`Folder: ${folder.name}`);

let changed = 0;
for (const item of folder.item) {
  const target = renames.get(norm(item.name));
  if (!target) {
    console.log(`${done.has(item.name) ? 'already renamed' : 'no mapping, skipped'}: ${item.name}`);
    continue;
  }
  console.log(`${item.name}  →  ${target}`);
  if (!DRY_RUN) await api('PUT', `/collections/${COLLECTION_ID}/requests/${item.id}`, { name: target });
  changed++;
}
console.log(`${DRY_RUN ? 'Would rename' : 'Renamed'} ${changed} request(s).`);
