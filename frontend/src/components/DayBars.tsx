// One column per day: what came in stacks up from zero, what went out hangs below.
// The whole day's column is the hover target; the tooltip lists every part and the net.

import { useEffect, useRef, useState } from "react";

export interface DayStack {
  id: string;
  label: string;
  color: string;
  /** One value per day, never negative; ``direction`` decides above or below zero. */
  values: (number | null)[];
  direction: 1 | -1;
}

const MARGIN = { top: 20, right: 12, bottom: 26, left: 52 };

function niceStep(span: number, count: number): number {
  const raw = span / count || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
}

function dayLabel(day: string, long = false): string {
  const d = new Date(`${day}T12:00:00`);
  return long
    ? d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function DayBars({
  days,
  stacks,
  unit,
  digits = 0,
  height = 240,
  label,
}: {
  days: string[];
  stacks: DayStack[];
  unit: string;
  digits?: number;
  height?: number;
  label: string;
}) {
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

  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - MARGIN.top - MARGIN.bottom;
  const up = days.map((_, i) => stacks.filter((s) => s.direction === 1).reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const down = days.map((_, i) => stacks.filter((s) => s.direction === -1).reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const top = Math.max(1, ...up);
  const bottom = Math.max(0, ...down);
  const step = niceStep(top + bottom, Math.max(3, Math.floor(plotH / 44)));
  const hi = Math.ceil(top / step) * step;
  const lo = -Math.ceil(bottom / step) * step;
  const y = (v: number) => MARGIN.top + ((hi - v) / (hi - lo || 1)) * plotH;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(6)));

  const slot = plotW / Math.max(days.length, 1);
  const barW = Math.max(3, Math.min(28, slot - 4));
  const labelEvery = Math.max(1, Math.ceil(60 / slot));
  const fmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const pick = (clientX: number) => {
    const left = box.current?.getBoundingClientRect().left ?? 0;
    const i = Math.floor((clientX - left - MARGIN.left) / slot);
    setActive(i >= 0 && i < days.length ? i : null);
  };

  const tipX = active === null ? 0 : MARGIN.left + slot * (active + 0.5);
  const flip = tipX > width * 0.6;

  return (
    <div
      ref={box}
      className="time-chart"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Arrow keys move from day to day.`}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const next = (active ?? days.length) + (e.key === "ArrowLeft" ? -1 : 1);
          setActive(Math.min(Math.max(next, 0), days.length - 1));
        } else if (e.key === "Escape") setActive(null);
      }}
      onBlur={() => setActive(null)}
    >
      <svg width={width} height={height} aria-hidden="true" style={{ display: "block" }}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={MARGIN.left} x2={MARGIN.left + plotW} y1={y(v)} y2={y(v)} className={v === 0 ? "tc-axis" : "tc-grid"} />
            <text x={MARGIN.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="tc-tick">
              {v.toLocaleString("en-US", { maximumFractionDigits: 1 })}
            </text>
          </g>
        ))}
        <text x={MARGIN.left - 8} y={9} textAnchor="end" className="tc-tick tc-unit">
          {unit}
        </text>
        {days.map((day, i) => {
          const cx = MARGIN.left + slot * (i + 0.5);
          let above = 0;
          let below = 0;
          return (
            <g key={day} opacity={active === null || active === i ? 1 : 0.45}>
              {stacks.map((s) => {
                const v = s.values[i] ?? 0;
                if (v <= 0) return null;
                const from = s.direction === 1 ? above : -below;
                const to = s.direction === 1 ? above + v : -(below + v);
                if (s.direction === 1) above += v;
                else below += v;
                // 2px surface gap between stacked parts; rounded ends away from zero.
                const y0 = y(Math.max(from, to));
                const h = Math.max(1, Math.abs(y(from) - y(to)) - 2);
                return (
                  <rect
                    key={s.id}
                    x={cx - barW / 2}
                    y={s.direction === 1 ? y0 : y0 + 2}
                    width={barW}
                    height={h}
                    rx={Math.min(4, barW / 4)}
                    fill={s.color}
                  />
                );
              })}
              {i % labelEvery === 0 && (
                <text x={cx} y={MARGIN.top + plotH + 17} textAnchor="middle" className="tc-tick">
                  {dayLabel(day)}
                </text>
              )}
            </g>
          );
        })}
        <rect
          x={MARGIN.left}
          y={0}
          width={plotW}
          height={MARGIN.top + plotH}
          fill="transparent"
          style={{ touchAction: "pan-y" }}
          onPointerDown={(e) => pick(e.clientX)}
          onPointerMove={(e) => pick(e.clientX)}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setActive(null);
          }}
        />
      </svg>
      {active !== null && (
        <div
          className="tc-tooltip"
          role="status"
          style={{ left: flip ? undefined : tipX + barW / 2 + 8, right: flip ? width - tipX + barW / 2 + 8 : undefined, top: MARGIN.top }}
        >
          <div className="tc-tooltip-time">{dayLabel(days[active], true)}</div>
          {stacks.map((s) => (
            <div key={s.id} className="tc-tooltip-row">
              <i style={{ background: s.color }} aria-hidden="true" />
              <strong className="mono">
                {s.values[active] != null ? `${s.direction === -1 ? "−" : ""}${fmt(s.values[active]!)}` : "–"}
                <span className="tc-tooltip-unit">{unit}</span>
              </strong>
              <span className="tc-tooltip-name">{s.label}</span>
            </div>
          ))}
          <div className="tc-tooltip-row" style={{ borderTop: "1px solid var(--line)", paddingTop: 4 }}>
            <span />
            <strong className="mono">
              {up[active] - down[active] >= 0 ? "+" : "−"}
              {fmt(Math.abs(up[active] - down[active]))}
              <span className="tc-tooltip-unit">{unit}</span>
            </strong>
            <span className="tc-tooltip-name">net</span>
          </div>
        </div>
      )}
    </div>
  );
}
