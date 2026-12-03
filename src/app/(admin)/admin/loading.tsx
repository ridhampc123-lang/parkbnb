export default function AdminPortalLoading() {
  return (
    <div className="p-6 md:p-8 space-y-6 animate-pulse max-w-7xl">
      <div className="h-10 w-64 rounded bg-slate-800/70" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-28 rounded-2xl bg-slate-900 border border-slate-800" />
        ))}
      </div>
      <div className="h-96 rounded-2xl bg-slate-900 border border-slate-800" />
    </div>
  );
}
