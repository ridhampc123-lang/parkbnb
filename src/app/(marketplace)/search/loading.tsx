export default function SearchLoading() {
  return (
    <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6 animate-pulse">
      <div className="h-16 rounded-card bg-surface border border-border" />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-40 rounded-card bg-surface border border-border" />
          ))}
        </div>
        <div className="h-96 rounded-card bg-surface border border-border hidden lg:block" />
      </div>
    </div>
  );
}
