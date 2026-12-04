import type { Metadata, Viewport } from 'next';

/**
 * The recipient's page (BE-24): public, no sign-in, never indexed.
 *
 * Lives in the admin app (decision D-15 default) but shares nothing with the
 * console except fonts and colour tokens. `proxy.ts` lets `/open/` through
 * without a session; next.config.ts adds the same privacy headers as below.
 */
export const metadata: Metadata = {
  title: 'A message for you · Moments & Memories',
  description: 'Someone left you a message.',
  robots: { index: false, follow: false, nocache: true },
  // The token is in this page's URL. No-referrer keeps it out of the Referer
  // header on every image, video and link the page loads.
  referrer: 'no-referrer',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#ecebe6',
};

export default function OpenLayout({ children }: LayoutProps<'/open'>) {
  return (
    <div className="bg-mm-paper text-mm-text min-h-dvh">
      {/* Covers the console's dark body on overscroll. */}
      <div aria-hidden className="bg-mm-paper fixed inset-0 -z-10" />
      {children}
    </div>
  );
}
