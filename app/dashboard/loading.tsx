// Route-segment skeleton shown while the dashboard's client bundle loads,
// so navigation never lands on a blank frame. Mirrors the page's
// composition: header, platform pills, stat band, activity log + rail.
export default function DashboardLoading() {
  return (
    <div
      className="mx-auto w-full max-w-[1240px] px-4 py-8 sm:px-6 lg:py-10"
      aria-busy="true"
      aria-label="Loading dashboard"
    >
      <div className="h-3.5 w-28 animate-pulse rounded bg-surface-3" />
      <div className="mt-3 h-8 w-64 animate-pulse rounded bg-surface-3" />

      <div className="mt-7 flex gap-2">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="h-8 w-28 animate-pulse rounded-full border border-border bg-card"
          />
        ))}
      </div>

      <div className="mt-3.5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="h-[104px] animate-pulse rounded-[10px] border border-border bg-surface-2"
          />
        ))}
      </div>

      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="h-80 animate-pulse rounded-[10px] border border-border bg-card" />
        <div className="flex flex-col gap-5">
          <div className="h-56 animate-pulse rounded-[10px] border border-border bg-card" />
          <div className="h-40 animate-pulse rounded-[10px] border border-border bg-card" />
        </div>
      </div>
    </div>
  );
}
