export default function SearchLoading() {
  return (
    <div className="flex-1 flex flex-col min-h-screen bg-background">
      {/* Top Search Bar Skeleton */}
      <div className="bg-surface border-b border-border px-3 sm:px-6 lg:px-8 py-3">
        <div className="max-w-7xl mx-auto space-y-2.5 animate-pulse">
          <div className="flex items-center gap-2">
            <div className="h-11 flex-1 rounded-xl bg-surface-muted border border-border" />
            <div className="h-11 w-11 md:w-24 rounded-xl bg-surface-muted border border-border shrink-0" />
            <div className="h-11 w-11 sm:w-24 rounded-xl bg-surface-muted border border-border shrink-0" />
          </div>
          <div className="flex items-center gap-2 overflow-hidden">
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="h-7 w-24 rounded-full bg-surface-muted border border-border shrink-0"
              />
            ))}
          </div>
        </div>
      </div>

      {/* Split Content Skeleton */}
      <div className="max-w-7xl mx-auto w-full grid grid-cols-1 lg:grid-cols-12 gap-0 flex-1 animate-pulse">
        <div className="lg:col-span-7 px-3 sm:px-6 py-4 space-y-3">
          <div className="h-4 w-48 rounded bg-surface-muted" />
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-40 rounded-card bg-surface border border-border"
            />
          ))}
        </div>
        <div className="lg:col-span-5 p-3 hidden lg:block">
          <div className="h-[calc(100vh-180px)] rounded-card bg-surface border border-border" />
        </div>
      </div>
    </div>
  );
}
