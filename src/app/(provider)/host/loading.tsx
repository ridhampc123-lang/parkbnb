export default function HostPortalLoading() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-card bg-surface border border-border" />
        ))}
      </div>
      <div className="h-16 rounded-card bg-surface border border-border" />
      <div className="h-80 rounded-card bg-surface border border-border" />
    </div>
  );
}
