// Interactive time-series chart: real axes, a crosshair tooltip listing every series,
// drag to zoom (mouse), arrow keys to step through time, min/max bands for averaged
// data, and gaps where there was no data. Plain SVG, sized to its container.

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface TimePoint {
  /** Start of the bucket (unix seconds). */
  t: number;
  v: number | null;
  lo?: number | null;
  hi?: number | null;
}

export interface TimeSeries {
  id: string;
  label: string;
  color: string;
  points: TimePoint[];
}

const MARGIN = { top: 20, right: 14, bottom: 26, left: 46 };
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const TICK_STEPS = [5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];

/** Nice round y-axis ticks (1, 2, 2.5, 5 × 10^n) covering lo..hi. */
function niceTicks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo || 1;
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

/** Local-time offset in seconds for aligning ticks to midnight and whole hours. */
const tzOffset = (t: number) => -new Date(t * 1000).getTimezoneOffset() * 60;

function timeTicks(t0: number, t1: number, width: number): { ticks: number[]; step: number } {
  const wanted = Math.max(1, Math.floor(width / 90));
  const step = TICK_STEPS.find((s) => (t1 - t0) / s <= wanted) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const ticks: number[] = [];
  const offset = tzOffset(t0);
  for (let t = Math.ceil((t0 + offset) / step) * step - offset; t <= t1; t += step) ticks.push(t);
  return { ticks, step };
}

function tickLabel(t: number, step: number): string {
  const d = new Date(t * 1000);
  const midnight = d.getHours() === 0 && d.getMinutes() === 0;
  if (step >= DAY) return d.toLocaleDateString([], { day: "numeric", month: "short" });
  if (midnight) return d.toLocaleDateString([], { weekday: "short", day: "numeric" });
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function bucketLabel(t: number, step: number): string {
  const d = new Date(t * 1000);
  const day = d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const time = (x: Date) => x.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (step <= MINUTE) return `${day} · ${time(d)}`;
  if (step >= DAY) return day;
  return `${day} · ${time(d)}–${time(new Date((t + step) * 1000))}`;
}

/** The point whose bucket contains t (or the nearest within one bucket). */
function pointAt(points: TimePoint[], t: number, step: number): TimePoint | null {
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid + 1;
    else hi = mid - 1;
  }
  const candidate = points[hi];
  if (candidate && t - candidate.t < step) return candidate;
  return null;
}

/** One fixed color per entity (sensor order), never by rank. */
export const seriesColor = (index: number) => `var(--series-${(index % 8) + 1})`;

export function TimeChart({
  series,
  start,
  end,
  step,
  unit,
  digits = 1,
  height = 260,
  label,
  showBand = true,
  dim = false,
  zero = false,
  domain,
  fixed = false,
  onZoom,
}: {
  series: TimeSeries[];
  start: number;
  end: number;
  /** Bucket size of the points in seconds (60 = one point per minute). */
  step: number;
  unit: string;
  digits?: number;
  height?: number;
  label: string;
  showBand?: boolean;
  /** Data is reloading: keep the frame, fade it. */
  dim?: boolean;
  /** Always show 0 on the y axis, with a stronger baseline (charge vs discharge). */
  zero?: boolean;
  /** Fixed y range limits; null keeps that side automatic. */
  domain?: [number | null, number | null];
  /** Always show the whole ``domain`` (e.g. 0–100 % on small trend charts). */
  fixed?: boolean;
  onZoom?: (start: number, end: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const clipId = `tc-clip-${useId().replace(/:/g, "")}`;
  const [width, setWidth] = useState(600);
  const [cursor, setCursor] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(140, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const half = step / 2;

  const { lo, hi, yTicks } = useMemo(() => {
    const values: number[] = [];
    for (const s of series)
      for (const p of s.points) {
        if (p.v != null) values.push(p.v);
        if (showBand && p.lo != null) values.push(p.lo);
        if (showBand && p.hi != null) values.push(p.hi);
      }
    if (zero) values.push(0);
    if (values.length === 0) return { lo: 0, hi: 1, yTicks: [] as number[] };
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (domain?.[0] != null) min = fixed ? domain[0] : Math.max(min, domain[0]);
    if (domain?.[1] != null) max = fixed ? domain[1] : Math.min(max, domain[1]);
    if (max - min < 1) {
      min -= 0.5;
      max += 0.5;
    }
    const ticks = niceTicks(min, max, height - MARGIN.top - MARGIN.bottom < 50 ? 2 : Math.max(3, Math.floor((height - MARGIN.top - MARGIN.bottom) / 42)));
    let low = Math.min(min, ticks[0]);
    let high = Math.max(max, ticks[ticks.length - 1]);
    if (domain?.[0] != null) low = Math.max(low, domain[0]);
    if (domain?.[1] != null) high = Math.min(high, domain[1]);
    return { lo: low, hi: high, yTicks: ticks.filter((t) => t >= low - 1e-9 && t <= high + 1e-9) };
  }, [series, showBand, height, zero, domain, fixed]);

  const x = (t: number) => MARGIN.left + ((t - start) / (end - start || 1)) * plotW;
  const y = (v: number) => MARGIN.top + (1 - (v - lo) / (hi - lo || 1)) * plotH;
  const tAt = (px: number) => start + ((px - MARGIN.left) / plotW) * (end - start);

  // Lines break where there's no data for more than two buckets.
  const gap = Math.max(step * 2.5, 3 * MINUTE);
  const paths = useMemo(
    () =>
      series.map((s) => {
        let line = "";
        let band = "";
        let run: TimePoint[] = [];
        const flush = () => {
          if (showBand && run.length > 1 && run.some((p) => (p.hi ?? p.v!) - (p.lo ?? p.v!) > 0.05)) {
            const top = run.map((p, i) => `${i ? "L" : "M"}${x(p.t + half).toFixed(1)} ${y(p.hi ?? p.v!).toFixed(1)}`).join(" ");
            const bottom = [...run].reverse().map((p) => `L${x(p.t + half).toFixed(1)} ${y(p.lo ?? p.v!).toFixed(1)}`).join(" ");
            band += `${top} ${bottom} Z `;
          }
          run = [];
        };
        let previous: TimePoint | null = null;
        for (const p of s.points) {
          if (p.v == null) continue;
          const pen = previous !== null && p.t - previous.t <= gap;
          if (!pen) flush();
          line += `${pen ? "L" : "M"}${x(p.t + half).toFixed(1)} ${y(p.v).toFixed(1)} `;
          run.push(p);
          previous = p;
        }
        flush();
        return { line, band };
      }),
    [series, start, end, width, height, lo, hi, showBand, step],
  );

  const { ticks: xTicks, step: xStep } = timeTicks(start, end, plotW);
  const empty = series.every((s) => s.points.every((p) => p.v == null));

  // --- pointer and keyboard -------------------------------------------------------------
  const snap = (t: number) => Math.floor(t / step) * step;
  const local = (event: PointerEvent) => event.clientX - (box.current?.getBoundingClientRect().left ?? 0);

  const onPointerDown = (event: PointerEvent) => {
    const px = local(event);
    setCursor(snap(tAt(px)));
    if (event.pointerType === "mouse" && onZoom && event.button === 0) {
      setDrag({ from: px, to: px });
      try {
        (event.target as Element).setPointerCapture(event.pointerId);
      } catch {
        /* keep dragging without capture */
      }
    }
  };
  const onPointerMove = (event: PointerEvent) => {
    const px = Math.min(Math.max(local(event), MARGIN.left), MARGIN.left + plotW);
    setCursor(snap(tAt(px)));
    if (drag) setDrag({ ...drag, to: px });
  };
  const onPointerUp = () => {
    if (drag && onZoom && Math.abs(drag.to - drag.from) > 8) {
      const a = tAt(Math.min(drag.from, drag.to));
      const b = tAt(Math.max(drag.from, drag.to));
      if (b - a >= 10 * MINUTE) onZoom(Math.round(a), Math.round(b));
    }
    setDrag(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const base = cursor ?? snap(end - step);
      const next = base + (event.key === "ArrowLeft" ? -step : step) * (event.shiftKey ? 10 : 1);
      setCursor(Math.min(Math.max(next, snap(start)), snap(end - 1)));
    } else if (event.key === "Escape") {
      setCursor(null);
    }
  };

  const rows =
    cursor === null
      ? []
      : series
          .map((s) => ({ s, p: pointAt(s.points, cursor, step) }))
          .filter((r): r is { s: TimeSeries; p: TimePoint } => r.p !== null && r.p.v != null)
          .sort((a, b) => (b.p.v ?? 0) - (a.p.v ?? 0));
  const cursorX = cursor === null ? null : x(cursor + half);
  const flip = cursorX !== null && cursorX > width * 0.6;
  const fmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

  return (
    <div
      ref={box}
      className="time-chart"
      style={{ height, opacity: dim ? 0.55 : 1 }}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Arrow keys move through time${onZoom ? ", drag with the mouse to zoom" : ""}.`}
      onKeyDown={onKeyDown}
      onBlur={() => setCursor(null)}
    >
      <svg width={width} height={height} aria-hidden="true" style={{ display: "block" }}>
        {/* grid and y axis */}
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={y(v)} y2={y(v)} className="tc-grid" />
            <text x={MARGIN.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="tc-tick">
              {v.toLocaleString("en-US", { maximumFractionDigits: 1 })}
            </text>
          </g>
        ))}
        <text x={MARGIN.left - 8} y={9} textAnchor="end" className="tc-tick tc-unit">
          {unit}
        </text>
        {zero && lo < 0 && hi > 0 && (
          <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={y(0)} y2={y(0)} className="tc-axis" />
        )}
        {/* x axis */}
        <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={MARGIN.top + plotH} y2={MARGIN.top + plotH} className="tc-axis" />
        {xTicks.map((t) => {
          // Labels near the edges are anchored inwards so they are never cut off.
          const px = x(t);
          const anchor = px > width - 34 ? "end" : px < MARGIN.left + 20 ? "start" : "middle";
          return (
            <g key={t}>
              <line x1={px} x2={px} y1={MARGIN.top + plotH} y2={MARGIN.top + plotH + 4} className="tc-axis" />
              <text x={px} y={MARGIN.top + plotH + 17} textAnchor={anchor} className="tc-tick">
                {tickLabel(t, xStep)}
              </text>
            </g>
          );
        })}
        <clipPath id={clipId}>
          <rect x={MARGIN.left} y={MARGIN.top - 2} width={plotW} height={plotH + 4} />
        </clipPath>
        <g clipPath={`url(#${clipId})`}>
          {series.map((s, i) => paths[i].band && <path key={`b${s.id}`} d={paths[i].band} fill={s.color} opacity={0.14} />)}
          {series.map((s, i) => (
            <path key={s.id} d={paths[i].line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
        </g>
        {drag && (
          <rect
            x={Math.min(drag.from, drag.to)}
            width={Math.abs(drag.to - drag.from)}
            y={MARGIN.top}
            height={plotH}
            className="tc-brush"
          />
        )}
        {cursorX !== null && (
          <g>
            <line x1={cursorX} x2={cursorX} y1={MARGIN.top} y2={MARGIN.top + plotH} className="tc-cross" />
            {rows.map(({ s, p }) => (
              <circle key={s.id} cx={cursorX} cy={y(p.v!)} r={4.5} fill={s.color} className="tc-dot" />
            ))}
          </g>
        )}
        {empty && (
          <text x={MARGIN.left + plotW / 2} y={MARGIN.top + plotH / 2} textAnchor="middle" className="tc-empty">
            No data in this time range
          </text>
        )}
        {/* the hit area: the whole plot, so the pointer never has to land on a line */}
        <rect
          x={MARGIN.left}
          y={0}
          width={plotW}
          height={MARGIN.top + plotH}
          fill="transparent"
          style={{ cursor: onZoom ? "crosshair" : "default", touchAction: "pan-y" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={(event) => {
            // On touch the tooltip stays after lifting the finger; tap elsewhere to close it.
            if (!drag && event.pointerType === "mouse") setCursor(null);
          }}
        />
      </svg>
      {cursor !== null && cursorX !== null && rows.length > 0 && (
        <div
          className="tc-tooltip"
          role="status"
          style={{
            left: flip ? undefined : cursorX + 12,
            right: flip ? width - cursorX + 12 : undefined,
            top: MARGIN.top,
          }}
        >
          <div className="tc-tooltip-time">{bucketLabel(cursor, step)}</div>
          {rows.map(({ s, p }) => (
            <div key={s.id} className="tc-tooltip-row">
              <i style={{ background: s.color }} aria-hidden="true" />
              <strong className="mono">
                {fmt(p.v!)}
                <span className="tc-tooltip-unit">{unit}</span>
              </strong>
              <span className="tc-tooltip-name">{s.label}</span>
              {p.lo != null && p.hi != null && p.hi - p.lo >= 0.1 && (
                <span className="tc-tooltip-range mono">
                  {fmt(p.lo)}…{fmt(p.hi)}
                </span>
              )}
              {p.lo == null && p.hi != null && p.hi - p.v! >= 0.1 && <span className="tc-tooltip-range mono">max {fmt(p.hi)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
