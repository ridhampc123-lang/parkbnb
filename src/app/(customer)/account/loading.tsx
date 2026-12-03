export default function CustomerPortalLoading() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="h-24 rounded-card bg-surface border border-border p-5 flex items-center justify-between">
        <div className="space-y-2.5 w-1/2">
          <div className="h-3 w-28 rounded bg-surface-muted" />
          <div className="h-5 w-48 rounded bg-surface-muted" />
        </div>
        <div className="h-12 w-36 rounded-control bg-surface-muted" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="h-44 rounded-card bg-surface border border-border" />
        <div className="h-44 rounded-card bg-surface border border-border" />
      </div>
      <div className="h-52 rounded-card bg-surface border border-border" />
    </div>
  );
}
