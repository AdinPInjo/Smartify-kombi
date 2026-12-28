// Climate: is the van comfortable, and what happened while you weren't looking?
// Every sensor now, the heater, an interactive history (zoom, step back in time,
// temperature / humidity / dew point / absolute humidity) with exact figures for
// the visible range, and the weather where the van is.

import { ChevronLeft, ChevronRight, Droplets, RotateCcw, Wind } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useClimate, useWeather } from "@/api/hooks";
import type { ClimateSnapshot } from "@/api/types";
import { HeaterCards, useHeaters } from "@/components/Heater";
import { PageHeader } from "@/components/PageHeader";
import { TimeChart, type TimeSeries } from "@/components/TimeChart";
import { Card, Num, Segmented, Skeleton } from "@/components/ui";
import { WeatherCard } from "@/components/WeatherCard";
import { cabinAndOutside, isOutside, neverRead } from "@/lib/cabin";
import { ago, duration, fmt, signed } from "@/lib/format";

// --- physics -------------------------------------------------------------------------------

/** Dew point (°C), Magnus formula: below it, moisture condenses on surfaces. */
function dewPoint(temperature: number, humidity: number): number {
  const a = 17.62;
  const b = 243.12;
  const gamma = Math.log(Math.max(humidity, 0.1) / 100) + (a * temperature) / (b + temperature);
  return (b * gamma) / (a - gamma);
}

/** Absolute humidity (g of water per m³ of air): compares rooms at different temperatures. */
function absoluteHumidity(temperature: number, humidity: number): number {
  const saturation = 6.112 * Math.exp((17.67 * temperature) / (temperature + 243.5));
  return (saturation * humidity * 2.1674) / (273.15 + temperature);
}

function condensationHint(inside: ClimateSnapshot | undefined, outsideC: number | null): string | null {
  if (!inside || inside.temperature_c == null || inside.humidity == null) return null;
  const dew = dewPoint(inside.temperature_c, inside.humidity);
  if (outsideC != null && outsideC <= dew + 2) {
    return `Condensation likely: the air inside turns to water on surfaces below ${fmt(dew, 1)} °C (its dew point), and it's ${fmt(outsideC, 1)} °C outside. Open a roof vent a little.`;
  }
  if (inside.humidity >= 70) return "Humid inside: airing out for a few minutes helps against damp and mould.";
  return null;
}

// --- history data --------------------------------------------------------------------------

type Point = [number, number | null, number | null, number | null, number | null, number | null, number | null];

interface Extreme {
  value: number;
  at: number;
}

interface MetricStats {
  min: Extreme | null;
  max: Extreme | null;
  avg: number | null;
  trend_per_hour: number | null;
}

interface SensorHistory {
  sensor: string;
  points: Point[];
  stats: {
    samples: number;
    failed: number;
    coverage: number;
    first: { temperature_c: number | null; humidity: number | null; at: number } | null;
    last: { temperature_c: number | null; humidity: number | null; at: number } | null;
    temperature: MetricStats;
    humidity: MetricStats | null;
  };
}

interface SeriesResponse {
  start: number;
  end: number;
  step: number;
  sensors: SensorHistory[];
}

type Metric = "temperature" | "humidity" | "dew" | "absolute";

const METRICS: { value: Metric; label: string; unit: string; digits: number; needsHumidity: boolean; band: boolean }[] = [
  { value: "temperature", label: "Temperature", unit: "°C", digits: 1, needsHumidity: false, band: true },
  { value: "humidity", label: "Humidity", unit: "%", digits: 0, needsHumidity: true, band: true },
  { value: "dew", label: "Dew point", unit: "°C", digits: 1, needsHumidity: true, band: false },
  { value: "absolute", label: "Abs. humidity", unit: "g/m³", digits: 1, needsHumidity: true, band: false },
];

const HOUR = 3600;
const DAY = 86400;
const RANGES = [
  { value: String(HOUR), label: "1 h" },
  { value: String(6 * HOUR), label: "6 h" },
  { value: String(DAY), label: "24 h" },
  { value: String(3 * DAY), label: "3 d" },
  { value: String(7 * DAY), label: "7 d" },
  { value: String(30 * DAY), label: "30 d" },
  { value: String(90 * DAY), label: "90 d" },
];

/** One fixed color per sensor, by its place in the Sensors tab (never by rank). */
const seriesColor = (index: number) => `var(--series-${(index % 8) + 1})`;

function value(point: Point, metric: Metric): { v: number | null; lo: number | null; hi: number | null } {
  const [, t, tLo, tHi, h, hLo, hHi] = point;
  if (metric === "temperature") return { v: t, lo: tLo, hi: tHi };
  if (metric === "humidity") return { v: h, lo: hLo, hi: hHi };
  if (t == null || h == null) return { v: null, lo: null, hi: null };
  return { v: metric === "dew" ? dewPoint(t, h) : absoluteHumidity(t, h), lo: null, hi: null };
}

// --- the page ------------------------------------------------------------------------------

export function Climate() {
  const climate = useClimate();
  const weather = useWeather();
  const sensors = climate.data ?? [];
  const { inside, outside: outsideSensor } = cabinAndOutside(sensors);
  const outsideReady = outsideSensor?.status === "ready" ? outsideSensor : undefined;
  const outsideC = outsideReady?.temperature_c ?? (weather.data?.available ? (weather.data.temperature_c ?? null) : null);
  const hint = condensationHint(inside?.status === "ready" ? inside : undefined, outsideC);

  return (
    <main className="page">
      <PageHeader kicker="Climate" title="Climate" sub="How comfortable the van is, what it was like, and the heater that keeps it so." />
      {climate.isPending && <Skeleton height={180} />}
      {climate.data && (
        <InsideNow
          inside={inside}
          outsideC={outsideC}
          outsideFrom={outsideReady ? outsideReady.sensor : "forecast"}
          hint={hint}
          onlyOutside={sensors.length > 0 && !inside}
        />
      )}
      {sensors.length > 0 && <NowTiles sensors={sensors} />}
      {sensors.length > 0 && <History sensors={sensors} />}
      <Card label="Diesel heater" action={<Link to="/climate/heaters" className="small">Setup ›</Link>}>
        <HeaterCards />
      </Card>
      <WeatherCard tall />
    </main>
  );
}

function InsideNow({
  inside,
  outsideC,
  outsideFrom,
  hint,
  onlyOutside = false,
}: {
  inside: ClimateSnapshot | undefined;
  outsideC: number | null;
  outsideFrom: string;
  hint: string | null;
  onlyOutside?: boolean;
}) {
  const heaters = useHeaters();
  const heater = heaters.data?.heaters[0];
  const s = heater?.status;
  const heaterLine = !heater
    ? null
    : !heater.connected
      ? `${heater.name}: not connected`
      : s?.running
        ? `${heater.name}: ${s.phase_name.toLowerCase()}${s.mode === "temperature" && s.target_temperature != null ? ` to ${fmt(s.target_temperature, 0)} °C` : s?.level ? ` at level ${s.level}` : ""}`
        : `${heater.name}: off`;

  if (!inside) {
    return (
      <Card label="Inside now">
        <p className="small muted" style={{ margin: 0 }}>
          {onlyOutside ? "No sensor inside the van yet (only outside). " : "No temperature sensor yet. "}
          <Link to="/sensors">Add one in the Sensors tab ›</Link>
          {outsideC != null && ` Outside it's ${fmt(outsideC, 1)} °C.`}
        </p>
      </Card>
    );
  }
  const t = inside.temperature_c;
  const h = inside.humidity;
  const dew = t != null && h != null ? dewPoint(t, h) : null;
  const difference = t != null && outsideC != null ? t - outsideC : null;
  return (
    <section className="card climate-hero">
      <div className="row-between" style={{ alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
        <div className="stack" style={{ gap: 4 }}>
          <span className="label">Inside now{/^(inside|cabin|innen|unutra)$/i.test(inside.sensor) ? "" : ` · ${inside.sensor}`}</span>
          <div className="row" style={{ alignItems: "flex-start", gap: 2 }}>
            <span className="num num-xxl">{fmt(t)}</span>
            <span className="num c-accent" style={{ fontSize: 34, fontWeight: 500 }}>°C</span>
          </div>
          {heaterLine && <span className="small">{heaterLine}</span>}
        </div>
        <div className="climate-facts">
          {h != null && (
            <div className="stack" style={{ gap: 0 }}>
              <span className="tiny muted row" style={{ gap: 4 }}><Droplets size={12} aria-hidden="true" /> humidity</span>
              <Num value={fmt(h, 0)} unit="%" size="l" />
            </div>
          )}
          {dew != null && (
            <div className="stack" style={{ gap: 0 }}>
              <span className="tiny muted">dew point</span>
              <Num value={fmt(dew, 1)} unit="°C" size="l" />
            </div>
          )}
          {outsideC != null && (
            <div className="stack" style={{ gap: 0 }}>
              <span className="tiny muted row" style={{ gap: 4 }}>
                <Wind size={12} aria-hidden="true" /> {isOutside(outsideFrom) ? outsideFrom : `outside (${outsideFrom})`}
              </span>
              <Num value={fmt(outsideC, 1)} unit="°C" size="l" />
              {difference != null && <span className="tiny muted">{signed(difference)} °C inside</span>}
            </div>
          )}
        </div>
      </div>
      {inside.status !== "ready" && (
        <span className="small c-accent">
          {inside.status === "warming_up" ? "The sensor is starting, first readings come in…" : `No reading since ${ago(inside.last_good_at)}.`}{" "}
          <Link to="/sensors">Diagnose ›</Link>
        </span>
      )}
      {hint && <div className="notice small">{hint}</div>}
    </section>
  );
}

/** Every sensor right now, in its chart color. */
function NowTiles({ sensors }: { sensors: ClimateSnapshot[] }) {
  return (
    <Card label="All sensors now" action={<Link to="/sensors" className="small">Manage ›</Link>}>
      <div className="sensor-tiles">
        {sensors.map((s, i) => {
          const dead = neverRead(s);
          const dew = s.temperature_c != null && s.humidity != null ? dewPoint(s.temperature_c, s.humidity) : null;
          const dot = s.status === "ready" ? "ok" : s.status === "warming_up" ? "warn" : "bad";
          return (
            <div key={s.sensor} className={`sensor-tile ${dead ? "dead" : ""}`}>
              <span className="sensor-tile-head">
                <i style={{ background: seriesColor(i) }} aria-hidden="true" />
                <strong className="small">{s.sensor}</strong>
                <span className={`dot ${dot}`} style={{ marginLeft: "auto" }} aria-label={s.status} />
              </span>
              {dead ? (
                <span className="tiny muted">
                  Never delivered a reading. <Link to="/sensors">Check the wiring or remove it ›</Link>
                </span>
              ) : (
                <>
                  <span className="row" style={{ gap: 10, alignItems: "baseline" }}>
                    <Num value={fmt(s.temperature_c)} unit="°C" size="m" />
                    {s.humidity != null && <Num value={fmt(s.humidity, 0)} unit="%" size="s" />}
                  </span>
                  <span className="tiny muted">
                    {dew != null ? `dew point ${fmt(dew, 1)} °C · ` : ""}
                    {s.status === "ready" ? `updated ${ago(s.last_good_at)}` : s.status === "warming_up" ? "starting…" : `silent since ${ago(s.last_good_at)}`}
                  </span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// --- history -------------------------------------------------------------------------------

interface Range {
  span: number;
  /** null: the window ends now and follows the clock. */
  end: number | null;
}

function rangeText(start: number, end: number): string {
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
  return `${new Date(start * 1000).toLocaleString([], opts)} → ${new Date(end * 1000).toLocaleString([], opts)}`;
}

function when(at: number, span: number): string {
  const d = new Date(at * 1000);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return span <= DAY ? time : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

function History({ sensors }: { sensors: ClimateSnapshot[] }) {
  const [range, setRange] = useState<Range>({ span: DAY, end: null });
  const [metric, setMetric] = useState<Metric>("temperature");
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(sensors.filter(neverRead).map((s) => s.sensor)));
  const [band, setBand] = useState(true);

  const history = useQuery({
    queryKey: ["climate", "series", range.span, range.end ?? "live"],
    queryFn: () => {
      const end = range.end ?? Math.floor(Date.now() / 1000);
      return api.get<SeriesResponse>(`/climate/series?start=${end - range.span}&end=${end}&points=600`);
    },
    refetchInterval: range.end === null ? 60_000 : false,
    placeholderData: keepPreviousData,
  });
  const data = history.data;
  const info = METRICS.find((m) => m.value === metric)!;
  const order = useMemo(() => new Map(sensors.map((s, i) => [s.sensor, i])), [sensors]);

  const available = (data?.sensors ?? []).filter((h) => h.points.length > 0 && (!info.needsHumidity || h.stats.humidity !== null));
  const series: TimeSeries[] = available
    .filter((h) => !hidden.has(h.sensor))
    .map((h) => ({
      id: h.sensor,
      label: h.sensor,
      color: seriesColor(order.get(h.sensor) ?? 0),
      points: h.points.map((p) => ({ t: p[0], ...value(p, metric) })),
    }));

  const now = Math.floor(Date.now() / 1000);
  const base = range.end ?? data?.end ?? now;
  const pan = (direction: -1 | 1) => {
    const end = base + direction * range.span;
    setRange({ span: range.span, end: end >= now - 60 ? null : end });
  };
  const zoom = (start: number, end: number) => setRange({ span: end - start, end: end >= now - 120 ? null : end });
  const preset = range.end === null && RANGES.some((r) => Number(r.value) === range.span) ? String(range.span) : null;
  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setHidden(next);
  };

  return (
    <Card label="History">
      <div className="history-toolbar">
        <Segmented label="Time range" options={RANGES} value={preset} onChange={(v) => setRange({ span: Number(v), end: null })} />
        <span className="row" style={{ gap: 4 }}>
          <button type="button" className="btn small ghost icon-btn" aria-label="Earlier" title="Earlier" onClick={() => pan(-1)}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <button type="button" className="btn small ghost icon-btn" aria-label="Later" title="Later" disabled={range.end === null} onClick={() => pan(1)}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          {(range.end !== null || !preset) && (
            <button type="button" className="btn small ghost" onClick={() => setRange({ span: DAY, end: null })}>
              <RotateCcw size={14} aria-hidden="true" /> Now
            </button>
          )}
        </span>
      </div>
      <div className="history-toolbar">
        <Segmented label="What to show" options={METRICS.map((m) => ({ value: m.value, label: m.label }))} value={metric} onChange={setMetric} />
        {info.band && (data?.step ?? 60) > 60 && (
          <label className="row small muted" style={{ gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={band} onChange={(e) => setBand(e.target.checked)} /> min/max band
          </label>
        )}
      </div>
      {data && (
        <span className="history-range">
          {rangeText(data.start, data.end)} · {data.step === 60 ? "every minute" : `${duration(data.step)} averages`}
          {range.end === null ? " · live" : ""}
        </span>
      )}

      <div className="legend-toggles" role="group" aria-label="Sensors in the chart">
        {(data?.sensors ?? []).map((h) => {
          const usable = h.points.length > 0 && (!info.needsHumidity || h.stats.humidity !== null);
          const last = h.points.length ? value(h.points[h.points.length - 1], metric).v : null;
          return (
            <button
              key={h.sensor}
              type="button"
              className="legend-toggle"
              aria-pressed={usable && !hidden.has(h.sensor)}
              disabled={!usable}
              title={usable ? "Show or hide in the chart" : info.needsHumidity && h.stats.humidity === null ? "This sensor has no humidity" : "No data in this range"}
              onClick={() => toggle(h.sensor)}
            >
              <i style={{ background: seriesColor(order.get(h.sensor) ?? 0) }} aria-hidden="true" />
              {h.sensor}
              <span className="tiny mono">{usable && last != null ? `${fmt(last, info.digits)} ${info.unit}` : "no data"}</span>
            </button>
          );
        })}
      </div>

      {data ? (
        <TimeChart
          label={`${info.label} history`}
          series={series}
          start={data.start}
          end={data.end}
          step={data.step}
          unit={info.unit}
          digits={info.digits}
          height={300}
          showBand={info.band && band}
          dim={history.isPlaceholderData}
          onZoom={zoom}
        />
      ) : (
        <Skeleton height={300} />
      )}
      <span className="tiny faint">
        Hover or touch for the values at that moment · drag across the chart to zoom in · ‹ › step back and forth · arrow keys
        move through time (Shift: 10 steps).
      </span>

      {data && <StatsTable data={data} metric={metric} order={order} available={available} />}
    </Card>
  );
}

/** Exact figures for the visible range: so every number in the chart is also readable without hovering. */
function StatsTable({
  data,
  metric,
  order,
  available,
}: {
  data: SeriesResponse;
  metric: Metric;
  order: Map<string, number>;
  available: SensorHistory[];
}) {
  const info = METRICS.find((m) => m.value === metric)!;
  const span = data.end - data.start;
  const f = (v: number | null | undefined) => fmt(v ?? null, info.digits);
  if (available.length === 0) return null;

  const rows = available.map((h) => {
    if (metric === "temperature" || metric === "humidity") {
      const stats = metric === "temperature" ? h.stats.temperature : h.stats.humidity!;
      const key = metric === "temperature" ? "temperature_c" : "humidity";
      const first = h.stats.first?.[key] ?? null;
      const last = h.stats.last?.[key] ?? null;
      return {
        h,
        last,
        min: stats.min,
        max: stats.max,
        avg: stats.avg,
        change: first != null && last != null ? last - first : null,
        trend: stats.trend_per_hour,
      };
    }
    // Dew point and absolute humidity: computed from the chart's averages.
    const values = h.points
      .map((p) => ({ at: p[0], v: value(p, metric).v }))
      .filter((p): p is { at: number; v: number } => p.v != null);
    const min = values.reduce<{ at: number; v: number } | null>((a, b) => (a === null || b.v < a.v ? b : a), null);
    const max = values.reduce<{ at: number; v: number } | null>((a, b) => (a === null || b.v > a.v ? b : a), null);
    const avg = values.length ? values.reduce((sum, p) => sum + p.v, 0) / values.length : null;
    const first = values[0]?.v ?? null;
    const last = values[values.length - 1]?.v ?? null;
    return {
      h,
      last,
      min: min && { value: min.v, at: min.at },
      max: max && { value: max.v, at: max.at },
      avg,
      change: first != null && last != null ? last - first : null,
      trend: null,
    };
  });

  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="label">
        {info.label} in this range{metric === "dew" || metric === "absolute" ? ` (from the ${duration(data.step)} averages)` : ""}
      </span>
      <div className="stats-wrap">
        <table className="stats-table">
          <thead>
            <tr>
              <th scope="col">Sensor</th>
              <th scope="col">Latest</th>
              <th scope="col">Min</th>
              <th scope="col">Max</th>
              <th scope="col">Average</th>
              <th scope="col">Change</th>
              <th scope="col" title="Over the last hour of the range">Trend / h</th>
              <th scope="col" title="Minutes with a good reading">Data</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.h.sensor}>
                <td>
                  <span className="row" style={{ gap: 8 }}>
                    <span className="legend-item"><i style={{ background: seriesColor(order.get(r.h.sensor) ?? 0) }} /></span>
                    {r.h.sensor}
                  </span>
                </td>
                <td>{f(r.last)} {info.unit}</td>
                <td>
                  {f(r.min?.value)}
                  {r.min && <span className="when">{when(r.min.at, span)}</span>}
                </td>
                <td>
                  {f(r.max?.value)}
                  {r.max && <span className="when">{when(r.max.at, span)}</span>}
                </td>
                <td>{f(r.avg)}</td>
                <td>{r.change != null ? signed(r.change, info.digits) : "–"}</td>
                <td>{r.trend != null ? signed(r.trend, metric === "humidity" ? 1 : 2) : "–"}</td>
                <td title={`${r.h.stats.samples} good minutes, ${r.h.stats.failed} failed`}>
                  {Math.round(r.h.stats.coverage * 100)} %
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
