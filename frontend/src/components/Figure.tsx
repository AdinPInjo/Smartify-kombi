/** One exact figure in a grid of them: label, value, optional detail line. */
export function Figure({ label, value, sub, className = "" }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div className={`figure ${className}`}>
      <span className="tiny muted">{label}</span>
      <strong className="mono">{value}</strong>
      {sub && <span className="tiny faint">{sub}</span>}
    </div>
  );
}
