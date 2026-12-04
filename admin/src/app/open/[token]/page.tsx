import { Suspense } from 'react';

import { OpenCapsule, Opening } from './open-capsule';

/**
 * `<OPEN_LINK_BASE_URL>/{token}` (BE-24).
 *
 * The HTML is the same for every token and holds nothing of the capsule. The
 * capsule is fetched by the page's script after it loads, so a link scanner or
 * a chat preview that only fetches the HTML opens nothing and records nothing.
 *
 * Suspense because the token (a URL param) only exists at request time; the
 * prerendered shell is the "Opening your message" state.
 */
export default function OpenCapsulePage() {
  return (
    <Suspense fallback={<Opening />}>
      <OpenCapsule />
    </Suspense>
  );
}
