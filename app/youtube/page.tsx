import Link from 'next/link';
import { AppFrame } from '@/components/app-frame';
import { PlatformMark } from '@/components/platform-mark';
import { youtubePublishingEnabled } from '@/lib/feature-flags';

// Read the rollout flag per request instead of baking it into a static page.
export const dynamic = 'force-dynamic';

/**
 * Phase-0 surface: the sidebar and notification deep links already point at
 * /youtube, so keep the route out of 404 territory while the composer is built.
 * The real composer replaces the notice in a later phase.
 */
export default function YouTubePage() {
  const enabled = youtubePublishingEnabled();

  return (
    <AppFrame>
      <div className="mx-auto w-full max-w-[720px] px-4 py-8 sm:px-6 lg:py-10">
        <p className="text-[9.5px] font-bold uppercase tracking-[0.15em] text-brand">
          Publishing
        </p>
        <div className="mt-1.5 flex items-center gap-2.5">
          <PlatformMark platform="youtube" />
          <h1 className="page-title">YouTube</h1>
        </div>

        <section className="panel mt-5 overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-heading text-[19px] leading-tight">
              {enabled
                ? 'The composer is still being finished'
                : 'YouTube publishing is not enabled yet'}
            </h2>
          </div>
          <div className="px-5 py-4">
            <p className="text-[12.5px] leading-relaxed text-muted-foreground">
              {enabled
                ? 'The connection and analytics surfaces are live. Uploading from this page ships in the next release.'
                : 'Connecting a channel and reading its stats are live, but uploading from this page is still gated. A workspace owner can turn it on with the YouTube publishing flag.'}
            </p>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
              Manage the Google grant from Accounts, or see how YouTube fits
              with the other channels on Platforms.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Link
                href="/accounts"
                className="inline-flex h-8 items-center rounded-[7px] bg-brand px-3 text-[11.5px] font-medium text-brand-foreground transition-colors hover:bg-brand/90"
              >
                Open Accounts
              </Link>
              <Link
                href="/platforms"
                className="inline-flex h-8 items-center rounded-[7px] border border-border bg-card px-3 text-[11.5px] font-medium transition-colors hover:bg-muted"
              >
                View Platforms
              </Link>
            </div>
          </div>
        </section>
      </div>
    </AppFrame>
  );
}
