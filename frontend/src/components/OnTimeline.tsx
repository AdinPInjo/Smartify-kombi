// When a switch was on: one lane over the time range, a block per on period.
// Hover (or touch) a block for when, how long and why.

import { useEffect, useRef, useState } from "react";
import { duration, humanize } from "@/lib/format";

export interface OnPeriod {
  on: number;
  off: number;
  source: string | null;
  reason: string | null;
  open: boolean;
}

const LEFT = 8;
const RIGHT = 8;
const LANE = 30;

function tick(t: number, span: number): string {
  const d = new Date(t * 1000);
  return span <= 86400 * 1.5
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

function stamp(t: number): string {
  return new Date(t * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function OnTimeline({ start, end, periods, color = "var(--series-2)" }: { start: number; end: number; periods: OnPeriod[]; color?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const plotW = width - LEFT - RIGHT;
  const span = Math.max(end - start, 1);
  const x = (t: number) => LEFT + ((t - start) / span) * plotW;
  const ticks = Array.from({ length: 5 }, (_, i) => start + (span * i) / 4);
  const p = active === null ? null : periods[active];
  const tipX = p ? x((p.on + p.off) / 2) : 0;
  const flip = tipX > width * 0.6;

  return (
    <div
      ref={box}
      className="time-chart"
      style={{ height: LANE + 34 }}
      tabIndex={periods.length ? 0 : -1}
      role="group"
      aria-label={`On periods: ${periods.length}. Arrow keys move between them.`}
      onKeyDown={(e) => {
        if (!periods.length) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const next = (active ?? (e.key === "ArrowLeft" ? periods.length : -1)) + (e.key === "ArrowLeft" ? -1 : 1);
          setActive(Math.min(Math.max(next, 0), periods.length - 1));
        } else if (e.key === "Escape") setActive(null);
      }}
      onBlur={() => setActive(null)}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setActive(null);
      }}
    >
      <svg width={width} height={LANE + 34} aria-hidden="true" style={{ display: "block" }}>
        <rect x={LEFT} y={4} width={plotW} height={LANE} rx={6} fill="var(--surface-2)" />
        {periods.map((period, i) => {
          const x0 = x(period.on);
          const w = Math.max(2, x(period.off) - x0);
          return (
            <rect
              key={period.on}
              x={x0}
              y={4}
              width={w}
              height={LANE}
              rx={Math.min(4, w / 2)}
              fill={color}
              opacity={active === null || active === i ? 1 : 0.45}
              onPointerEnter={() => setActive(i)}
              onPointerDown={() => setActive(i)}
              style={{ cursor: "default" }}
            />
          );
        })}
        {ticks.map((t, i) => (
          <text
            key={t}
            x={x(t)}
            y={LANE + 24}
            textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
            className="tc-tick"
          >
            {tick(t, span)}
          </text>
        ))}
      </svg>
      {p && (
        <div
          className="tc-tooltip"
          role="status"
          style={{ left: flip ? undefined : tipX + 8, right: flip ? width - tipX + 8 : undefined, top: LANE + 8 }}
        >
          <div className="tc-tooltip-time">
            {stamp(p.on)} → {p.open ? "now" : stamp(p.off)}
          </div>
          <div className="tc-tooltip-row">
            <i style={{ background: color }} aria-hidden="true" />
            <strong className="mono">{duration(p.off - p.on)}</strong>
            <span className="tc-tooltip-name">{p.source ? humanize(p.source) : "on before this range"}</span>
          </div>
          {p.reason && <div className="tiny muted" style={{ maxWidth: 260 }}>{p.reason}</div>}
        </div>
      )}
    </div>
  );
}

/** Seconds on per local day, for day bars. */
export function onPerDay(periods: OnPeriod[], start: number, end: number): { days: string[]; seconds: number[] } {
  const days: string[] = [];
  const seconds: number[] = [];
  const day = new Date(start * 1000);
  day.setHours(0, 0, 0, 0);
  while (day.getTime() / 1000 < end) {
    const from = day.getTime() / 1000;
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    const to = next.getTime() / 1000;
    days.push(`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`);
    seconds.push(periods.reduce((sum, p) => sum + Math.max(0, Math.min(p.off, to) - Math.max(p.on, from)), 0));
    day.setTime(next.getTime());
  }
  return { days, seconds };
}
