// The time window of a history view: presets (1 h … 90 d), stepping back and
// forth, zoom from the chart, and "Now". Shared by Climate, Energy, Map and System.

import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Segmented } from "@/components/ui";
import { duration } from "@/lib/format";

export const HOUR = 3600;
export const DAY = 86400;

export const RANGES = [
  { value: String(HOUR), label: "1 h" },
  { value: String(6 * HOUR), label: "6 h" },
  { value: String(DAY), label: "24 h" },
  { value: String(3 * DAY), label: "3 d" },
  { value: String(7 * DAY), label: "7 d" },
  { value: String(30 * DAY), label: "30 d" },
  { value: String(90 * DAY), label: "90 d" },
];

export interface Range {
  span: number;
  /** null: the window ends now and follows the clock. */
  end: number | null;
}

export interface Window {
  start: number;
  end: number;
  step: number;
}

export interface TimeRange {
  range: Range;
  set: (range: Range) => void;
  /** The query URL part: start and end of the window. */
  query: () => string;
  /** React Query key part. */
  key: (string | number)[];
  live: boolean;
  zoom: (start: number, end: number) => void;
  pan: (direction: -1 | 1, current: Window | undefined) => void;
}

export function useTimeRange(defaultSpan = DAY): TimeRange {
  const [range, set] = useState<Range>({ span: defaultSpan, end: null });
  const now = () => Math.floor(Date.now() / 1000);
  return {
    range,
    set,
    live: range.end === null,
    key: [range.span, range.end ?? "live"],
    query: () => {
      const end = range.end ?? now();
      return `start=${end - range.span}&end=${end}`;
    },
    zoom: (start, end) => set({ span: end - start, end: end >= now() - 120 ? null : end }),
    pan: (direction, current) => {
      const base = range.end ?? current?.end ?? now();
      const end = base + direction * range.span;
      set({ span: range.span, end: end >= now() - 60 ? null : end });
    },
  };
}

export function RangeToolbar({ tr, current, defaultSpan = DAY }: { tr: TimeRange; current: Window | undefined; defaultSpan?: number }) {
  const preset = tr.live && RANGES.some((r) => Number(r.value) === tr.range.span) ? String(tr.range.span) : null;
  return (
    <div className="history-toolbar">
      <Segmented label="Time range" options={RANGES} value={preset} onChange={(v) => tr.set({ span: Number(v), end: null })} />
      <span className="row" style={{ gap: 4 }}>
        <button type="button" className="btn small ghost icon-btn" aria-label="Earlier" title="Earlier" onClick={() => tr.pan(-1, current)}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <button type="button" className="btn small ghost icon-btn" aria-label="Later" title="Later" disabled={tr.live} onClick={() => tr.pan(1, current)}>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
        {(!tr.live || !preset) && (
          <button type="button" className="btn small ghost" onClick={() => tr.set({ span: defaultSpan, end: null })}>
            <RotateCcw size={14} aria-hidden="true" /> Now
          </button>
        )}
      </span>
    </div>
  );
}

export function rangeText(start: number, end: number): string {
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
  return `${new Date(start * 1000).toLocaleString([], opts)} → ${new Date(end * 1000).toLocaleString([], opts)}`;
}

export function RangeCaption({ current, live }: { current: Window | undefined; live: boolean }) {
  if (!current) return null;
  return (
    <span className="history-range">
      {rangeText(current.start, current.end)} · {current.step === 60 ? "every minute" : `${duration(current.step)} averages`}
      {live ? " · live" : ""}
    </span>
  );
}

/** When an extreme happened: the time, plus the day for ranges over a day. */
export function when(at: number, span: number): string {
  const d = new Date(at * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return span <= DAY ? time : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

export const CHART_HINT =
  "Hover or touch for the values at that moment · drag across the chart to zoom in · ‹ › step back and forth · arrow keys move through time (Shift: 10 steps).";
