// Energy & water: the battery now, where the energy comes from, an interactive
// history (charge, voltage, current, power, solar, alternator, inverter) with
// exact figures and Ah/Wh in and out for any range, and energy per day.

import { Car, SunMedium, Zap } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useEnergy, useEnergyForecast, useWater } from "@/api/hooks";
import type { EnergyDevice, EnergyForecast } from "@/api/types";
import { DayBars, type DayStack } from "@/components/DayBars";
import { batteryColor, RingGauge } from "@/components/instruments";
import { PageHeader } from "@/components/PageHeader";
import { TimeChart } from "@/components/TimeChart";
import { CHART_HINT, RangeCaption, RangeToolbar, useTimeRange, when as atTime } from "@/components/TimeRange";
import { WaterTankCard } from "@/components/WaterTankCard";
import { Card, Num, Segmented, Skeleton } from "@/components/ui";
import { ago, clock, duration, fmt, humanize, signed } from "@/lib/format";

// --- history data ----------------------------------------------------------------------------

/** [t, soc avg, min, max, V avg, min, max, A avg, min, max, solar W avg, max, alternator A avg, inverter W avg, max] */
type EnergyPoint = (number | null)[];

interface Extreme {
  value: number;
  at: number;
}

interface EnergyStats {
  minutes: number;
  ah_in: number | null;
  ah_out: number | null;
  wh_in: number | null;
  wh_out: number | null;
  solar_wh: number | null;
  alternator_wh: number | null;
  inverter_wh: number | null;
  metrics: Record<string, { min: Extreme | null; max: Extreme | null; avg?: number | null }>;
}

interface EnergySeries {
  start: number;
  end: number;
  step: number;
  points: EnergyPoint[];
  stats: EnergyStats;
}

interface EnergyDay {
  day: string;
  minutes: number;
  ah_in: number | null;
  ah_out: number | null;
  wh_in: number | null;
  wh_out: number | null;
  solar_wh: number | null;
  solar_yield_wh: number | null;
  alternator_wh: number | null;
  inverter_wh: number | null;
  soc_min: number | null;
  soc_max: number | null;
  voltage_min: number | null;
}

type Metric = "soc" | "voltage" | "current" | "power" | "solar" | "alternator" | "inverter";

const METRICS: {
  value: Metric;
  label: string;
  unit: string;
  digits: number;
  idx: [number, number | null, number | null];
  stat?: string;
  zero?: boolean;
  domain?: [number | null, number | null];
  color: string;
}[] = [
  { value: "soc", label: "Battery %", unit: "%", digits: 0, idx: [1, 2, 3], stat: "battery_soc", domain: [0, 100], color: "var(--series-6)" },
  { value: "voltage", label: "Voltage", unit: "V", digits: 2, idx: [4, 5, 6], stat: "battery_voltage", color: "var(--series-1)" },
  { value: "current", label: "Current", unit: "A", digits: 1, idx: [7, 8, 9], stat: "battery_current", zero: true, color: "var(--series-3)" },
  { value: "power", label: "Power", unit: "W", digits: 0, idx: [-1, null, null], zero: true, color: "var(--series-7)" },
  { value: "solar", label: "Solar", unit: "W", digits: 0, idx: [10, null, 11], stat: "solar_power", domain: [0, null], color: "var(--series-4)" },
  { value: "alternator", label: "Alternator", unit: "A", digits: 1, idx: [12, null, null], domain: [0, null], color: "var(--series-2)" },
  { value: "inverter", label: "Inverter", unit: "W", digits: 0, idx: [13, null, 14], stat: "ac_out_power", domain: [0, null], color: "var(--series-5)" },
];

function pointValue(p: EnergyPoint, metric: (typeof METRICS)[number]) {
  if (metric.value === "power") {
    const v = p[4] != null && p[7] != null ? p[4] * p[7] : null;
    return { v, lo: null, hi: null };
  }
  const [a, b, c] = metric.idx;
  return { v: p[a], lo: b === null ? null : p[b], hi: c === null ? null : p[c] };
}

const kwh = (wh: number | null | undefined, digits = 2) => (wh == null ? "–" : wh >= 1000 ? `${fmt(wh / 1000, digits)} kWh` : `${fmt(wh, 0)} Wh`);

export function Energy() {
  const energy = useEnergy();
  const water = useWater();
  const today = useQuery({
    queryKey: ["energy", "daily", 1],
    queryFn: () => api.get<{ days: EnergyDay[] }>("/energy/daily?days=1").then((r) => r.days[r.days.length - 1] ?? null),
    refetchInterval: 60_000,
  });
  const e = energy.data;
  const battery = e?.battery;
  const soc = battery?.soc ?? null;
  const t = today.data;

  return (
    <main className="page">
      <PageHeader
        kicker="Energy & water"
        title="Energy & water"
        sub={e?.available ? `${e.devices.length} Victron devices` : undefined}
        right={
          e?.available && (
            <Link to="/energy/devices" className="btn small">
              Devices
            </Link>
          )
        }
      />

      {energy.isPending && <Skeleton height={240} />}

      {e && !e.available && (
        <Card label="Victron" highlight>
          <strong style={{ fontSize: 20 }}>Connect your Victron devices</strong>
          <p className="muted" style={{ margin: 0 }}>
            See battery charge, solar, the DC-DC charger and the inverter here, get a battery forecast and use them in rules.
            Works with SmartShunt, BMV, SmartSolar MPPT, Orion and MultiPlus (VE.Bus Smart dongle), over Bluetooth.
          </p>
          <Link to="/energy/devices" className="btn primary" style={{ alignSelf: "flex-start" }}>
            Add Victron devices
          </Link>
          {water.data?.battery_voltage != null && (
            <div className="row">
              <span className="muted small">Battery voltage from the water sensor supply:</span>
              <Num value={fmt(water.data.battery_voltage, 2)} unit="V" size="s" />
            </div>
          )}
        </Card>
      )}

      {e && !e.available && <WaterTankCard />}

      {e?.available && battery && (
        <>
          <ForecastCard />
          <div className="grid">
            <Card label="House battery">
              <div className="row" style={{ gap: 20, flexWrap: "wrap", justifyContent: "center" }}>
                <RingGauge value={soc} size={190} stroke={14} color={batteryColor(soc)} label={`Battery ${soc ?? "unknown"} percent`}>
                  <Num value={soc !== null ? Math.round(soc) : "–"} unit="%" size="xl" />
                  <span className="small muted">
                    {battery.remaining_mins ? `~${duration(battery.remaining_mins * 60)} left` : (battery.current ?? 0) > 0 ? "charging" : ""}
                  </span>
                </RingGauge>
                <div className="stack" style={{ gap: 12, minWidth: 140 }}>
                  <Stat label="Voltage" value={fmt(battery.voltage, 2)} unit="V" />
                  <Stat
                    label="Current"
                    value={signed(battery.current)}
                    unit="A"
                    className={(battery.current ?? 0) < 0 ? "c-alert" : "c-ok"}
                  />
                  <Stat label="Power" value={signed(battery.power, 0)} unit="W" />
                  {battery.consumed_ah !== null && <Stat label="Consumed" value={fmt(battery.consumed_ah, 1)} unit="Ah" />}
                </div>
              </div>
              {t && (
                <div className="energy-today">
                  <span className="label">Today</span>
                  <span>
                    <strong className="mono">+{fmt(t.ah_in ?? 0, 1)}</strong> <span className="muted">Ah in</span>
                  </span>
                  <span>
                    <strong className="mono">−{fmt(t.ah_out ?? 0, 1)}</strong> <span className="muted">Ah out</span>
                  </span>
                  <span>
                    <strong className="mono">{signed((t.wh_in ?? 0) - (t.wh_out ?? 0), 0)}</strong> <span className="muted">Wh net</span>
                  </span>
                  {t.soc_min != null && (
                    <span>
                      <strong className="mono">{fmt(t.soc_min, 0)}–{fmt(t.soc_max, 0)}</strong> <span className="muted">% range</span>
                    </span>
                  )}
                  {t.voltage_min != null && (
                    <span>
                      <strong className="mono">{fmt(t.voltage_min, 2)}</strong> <span className="muted">V lowest</span>
                    </span>
                  )}
                </div>
              )}
              {(battery.starter_voltage !== null || (battery.alarm && battery.alarm !== "no_alarm")) && (
                <div className="row-between divider small">
                  {battery.starter_voltage !== null && (
                    <span className="muted">
                      Starter battery <strong style={{ color: "var(--text)" }}>{fmt(battery.starter_voltage, 2)} V</strong>
                    </span>
                  )}
                  {battery.alarm && battery.alarm !== "no_alarm" && <span className="c-danger">Alarm: {humanize(battery.alarm)}</span>}
                </div>
              )}
            </Card>

            <div className="stack" style={{ gap: "var(--gap)" }}>
              {e.solar && (
                <Source
                  icon={<SunMedium size={22} color="var(--solar)" aria-hidden="true" />}
                  title="Solar"
                  value={fmt(e.solar.power, 0)}
                  unit="W"
                  active={(e.solar.power ?? 0) > 0}
                  detail={`${humanize(e.solar.charge_state)} · today ${fmt((e.solar.yield_today_wh ?? 0) / 1000, 2)} kWh`}
                  error={e.solar.error && e.solar.error !== "no_error" ? humanize(e.solar.error) : null}
                />
              )}
              {e.dcdc && (
                <Source
                  icon={<Car size={22} color="var(--accent)" aria-hidden="true" />}
                  title="Alternator (Orion)"
                  value={fmt(e.dcdc.output_current, 1)}
                  unit="A"
                  active={Boolean(e.dcdc.charge_state && e.dcdc.charge_state !== "off")}
                  detail={`${humanize(e.dcdc.charge_state)} · in ${fmt(e.dcdc.input_voltage, 2)} V → out ${fmt(e.dcdc.output_voltage, 2)} V${
                    e.dcdc.charge_state === "off" && e.dcdc.off_reason ? ` · ${humanize(e.dcdc.off_reason)}` : ""
                  }`}
                />
              )}
              {e.inverter && (
                <Source
                  icon={<Zap size={22} aria-hidden="true" />}
                  title="MultiPlus"
                  value={fmt(e.inverter.ac_out_power, 0)}
                  unit="W"
                  active={(e.inverter.ac_out_power ?? 0) > 0}
                  detail={`${humanize(e.inverter.state)} · shore ${humanize(e.inverter.ac_in_state)}${
                    (e.inverter.ac_in_power ?? 0) > 0 ? ` (${e.inverter.ac_in_power} W in)` : ""
                  }`}
                  error={e.inverter.alarm && e.inverter.alarm !== "no_alarm" ? humanize(e.inverter.alarm) : null}
                />
              )}
            </div>
          </div>

          <WaterTankCard />

          <EnergyHistory />

          <DailyEnergy />

          <Card label="Devices">
            <div className="list">
              {e.devices.map((device) => (
                <DeviceRow key={device.device} device={device} />
              ))}
            </div>
          </Card>
        </>
      )}
    </main>
  );
}

function EnergyHistory() {
  const tr = useTimeRange();
  const [metricKey, setMetric] = useState<Metric>("soc");
  const [band, setBand] = useState(true);
  const history = useQuery({
    queryKey: ["energy", "series", ...tr.key],
    queryFn: () => api.get<EnergySeries>(`/energy/series?${tr.query()}&points=600`),
    refetchInterval: tr.live ? 60_000 : false,
    placeholderData: keepPreviousData,
  });
  const data = history.data;
  const metric = METRICS.find((m) => m.value === metricKey)!;
  const points = (data?.points ?? []).map((p) => ({ t: p[0] as number, ...pointValue(p, metric) }));
  const hasBand = metric.idx[1] !== null || metric.idx[2] !== null;

  // Figures for the selected metric: exact from the server where it keeps them, else from the averages.
  const values = points.filter((p): p is typeof p & { v: number } => p.v != null);
  const exact = metric.stat ? data?.stats.metrics[metric.stat] : undefined;
  const lowest = exact?.min ?? values.reduce<Extreme | null>((a, p) => (a === null || p.v < a.value ? { value: p.v, at: p.t } : a), null);
  const highest = exact?.max ?? values.reduce<Extreme | null>((a, p) => (a === null || p.v > a.value ? { value: p.v, at: p.t } : a), null);
  const average = exact?.avg ?? (values.length ? values.reduce((sum, p) => sum + p.v, 0) / values.length : null);
  const latest = values[values.length - 1]?.v ?? null;
  const span = data ? data.end - data.start : 0;
  const f = (v: number | null | undefined) => (v == null ? "–" : `${fmt(v, metric.digits)} ${metric.unit}`);
  const st = data?.stats;

  return (
    <Card label="History">
      <RangeToolbar tr={tr} current={data} />
      <div className="history-toolbar">
        <Segmented label="What to show" options={METRICS.map((m) => ({ value: m.value, label: m.label }))} value={metricKey} onChange={setMetric} />
        {hasBand && (data?.step ?? 60) > 60 && (
          <label className="row small muted" style={{ gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={band} onChange={(e) => setBand(e.target.checked)} /> min/max band
          </label>
        )}
      </div>
      <RangeCaption current={data} live={tr.live} />
      {data ? (
        <TimeChart
          label={`${metric.label} history`}
          series={[{ id: metric.value, label: metric.label, color: metric.color, points }]}
          start={data.start}
          end={data.end}
          step={data.step}
          unit={metric.unit}
          digits={metric.digits}
          height={280}
          zero={metric.zero}
          domain={metric.domain}
          showBand={band}
          dim={history.isPlaceholderData}
          onZoom={tr.zoom}
        />
      ) : (
        <Skeleton height={280} />
      )}
      <span className="tiny faint">{CHART_HINT}</span>
      {data && (
        <div className="figure-grid">
          <Figure label="Latest" value={f(latest)} />
          <Figure label="Lowest" value={f(lowest?.value)} sub={lowest ? atTime(lowest.at, span) : undefined} />
          <Figure label="Highest" value={f(highest?.value)} sub={highest ? atTime(highest.at, span) : undefined} />
          <Figure label="Average" value={f(average)} />
          <Figure label="Charged" value={st?.ah_in != null ? `${fmt(st.ah_in, 1)} Ah` : "–"} sub={kwh(st?.wh_in)} />
          <Figure label="Used" value={st?.ah_out != null ? `${fmt(st.ah_out, 1)} Ah` : "–"} sub={kwh(st?.wh_out)} />
          <Figure label="Net" value={st && (st.wh_in != null || st.wh_out != null) ? `${signed((st.wh_in ?? 0) - (st.wh_out ?? 0), 0)} Wh` : "–"} />
          <Figure label="Solar" value={kwh(st?.solar_wh)} />
          <Figure label="Alternator" value={kwh(st?.alternator_wh)} />
          <Figure label="Inverter" value={kwh(st?.inverter_wh)} />
          <Figure label="Data" value={st ? duration(st.minutes * 60) : "–"} sub="with readings" />
        </div>
      )}
    </Card>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="figure">
      <span className="tiny muted">{label}</span>
      <strong className="mono">{value}</strong>
      {sub && <span className="tiny faint">{sub}</span>}
    </div>
  );
}

const DAY_RANGES = [
  { value: "14", label: "14 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];

function DailyEnergy() {
  const [days, setDays] = useState("14");
  const [view, setView] = useState<"battery" | "sources">("battery");
  const [unit, setUnit] = useState<"Wh" | "Ah">("Wh");
  const daily = useQuery({
    queryKey: ["energy", "daily", Number(days)],
    queryFn: () => api.get<{ days: EnergyDay[] }>(`/energy/daily?days=${days}`).then((r) => r.days),
    refetchInterval: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
  const list = daily.data ?? [];
  if (daily.isSuccess && list.length === 0) return null;
  const ah = unit === "Ah" && view === "battery";
  const stacks: DayStack[] =
    view === "battery"
      ? [
          { id: "in", label: "charged", color: "var(--series-3)", direction: 1, values: list.map((d) => (ah ? d.ah_in : d.wh_in)) },
          { id: "out", label: "used", color: "var(--series-1)", direction: -1, values: list.map((d) => (ah ? d.ah_out : d.wh_out)) },
        ]
      : [
          { id: "solar", label: "solar", color: "var(--series-4)", direction: 1, values: list.map((d) => d.solar_wh) },
          { id: "alternator", label: "alternator", color: "var(--series-2)", direction: 1, values: list.map((d) => d.alternator_wh) },
          { id: "inverter", label: "inverter (AC out)", color: "var(--series-1)", direction: -1, values: list.map((d) => d.inverter_wh) },
        ];
  return (
    <Card label="Energy per day">
      <div className="history-toolbar">
        <Segmented label="Days" options={DAY_RANGES} value={days} onChange={setDays} />
        <Segmented
          label="What to show"
          options={[
            { value: "battery", label: "Battery in/out" },
            { value: "sources", label: "Solar, alternator, inverter" },
          ]}
          value={view}
          onChange={setView}
        />
        {view === "battery" && (
          <Segmented
            label="Unit"
            options={[
              { value: "Wh", label: "Wh" },
              { value: "Ah", label: "Ah" },
            ]}
            value={unit}
            onChange={setUnit}
          />
        )}
      </div>
      <div className="legend-toggles" aria-hidden="true">
        {stacks.map((s) => (
          <span key={s.id} className="legend-item small">
            <i style={{ background: s.color, height: 8, width: 12 }} /> {s.label}
          </span>
        ))}
      </div>
      {list.length > 0 ? (
        <DayBars label="Energy per day" days={list.map((d) => d.day)} stacks={stacks} unit={ah ? "Ah" : "Wh"} digits={ah ? 1 : 0} />
      ) : (
        <Skeleton height={240} />
      )}
      <div className="stats-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
        <table className="stats-table sticky-head">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Charged</th>
              <th scope="col">Used</th>
              <th scope="col">Net</th>
              <th scope="col">Solar</th>
              <th scope="col">Alternator</th>
              <th scope="col">Inverter</th>
              <th scope="col">Battery %</th>
              <th scope="col">Lowest V</th>
            </tr>
          </thead>
          <tbody>
            {[...list].reverse().map((d) => (
              <tr key={d.day}>
                <td>{new Date(`${d.day}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</td>
                <td>
                  {fmt(d.ah_in ?? 0, 1)} Ah<span className="when">{kwh(d.wh_in ?? 0)}</span>
                </td>
                <td>
                  {fmt(d.ah_out ?? 0, 1)} Ah<span className="when">{kwh(d.wh_out ?? 0)}</span>
                </td>
                <td>{signed((d.wh_in ?? 0) - (d.wh_out ?? 0), 0)} Wh</td>
                <td>{kwh(d.solar_yield_wh ?? d.solar_wh)}</td>
                <td>{kwh(d.alternator_wh)}</td>
                <td>{kwh(d.inverter_wh)}</td>
                <td>{d.soc_min != null ? `${fmt(d.soc_min, 0)}–${fmt(d.soc_max, 0)} %` : "–"}</td>
                <td>{fmt(d.voltage_min, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="tiny faint">Charged and used are what went into and out of the battery (from the shunt), per day in the Pi's local time.</span>
    </Card>
  );
}

function Stat({ label, value, unit, className = "" }: { label: string; value: string; unit: string; className?: string }) {
  return (
    <div className="stack" style={{ gap: 2 }}>
      <span className="tiny muted">{label}</span>
      <Num value={value} unit={unit} size="m" className={className} />
    </div>
  );
}

function Source({
  icon,
  title,
  value,
  unit,
  detail,
  active,
  error,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  unit: string;
  detail: string;
  active: boolean;
  error?: string | null;
}) {
  return (
    <section className={`card ${active ? "highlight" : ""}`} style={{ gap: 6 }}>
      <div className="row-between">
        <span className="row">
          {icon}
          <span>{title}</span>
        </span>
        <Num value={value} unit={unit} size="l" />
      </div>
      <span className="small muted">{detail}</span>
      {error && <span className="small c-danger">Error: {error}</span>}
    </section>
  );
}

function DeviceRow({ device }: { device: EnergyDevice }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <button
        type="button"
        className="row-between"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        style={{ background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left", minHeight: 44 }}
      >
        <span className="row">
          <span className={`dot ${device.stale ? "bad" : "ok"}`} />
          <span>
            <strong>{device.device}</strong> <span className="muted small">{device.model ?? humanize(device.kind)}</span>
          </span>
        </span>
        <span className="small muted">
          {device.stale ? `silent ${ago(device.updated_at)}` : `${device.rssi ?? "–"} dBm`} {open ? "▴" : "▾"}
        </span>
      </button>
      {open && (
        <div className="table-wrap">
          <table>
            <tbody>
              {Object.entries(device.values).map(([key, value]) => (
                <tr key={key}>
                  <td className="muted">{humanize(key)}</td>
                  <td className="mono">{typeof value === "string" ? humanize(value) : (value ?? "–")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function when(ts: number): string {
  const date = new Date(ts * 1000);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  const day =
    date.toDateString() === today.toDateString()
      ? "today"
      : date.toDateString() === tomorrow.toDateString()
        ? "tomorrow"
        : date.toLocaleDateString([], { weekday: "long" });
  return `${clock(ts)} ${day}`;
}

function forecastHeadline(f: EnergyForecast): string {
  if (f.low_at) return `Battery below 10 % around ${when(f.low_at)}`;
  if (f.min_soc !== null && f.min_soc !== undefined && f.min_at && f.min_soc < (f.soc_now ?? 0) - 1) {
    return `Lowest about ${Math.round(f.min_soc)} % at ${when(f.min_at)}`;
  }
  return "Enough for the next 36 hours";
}

/** Where the battery is heading: usage of the last day against the sun forecast. */
function ForecastCard() {
  const forecast = useEnergyForecast();
  const f = forecast.data;
  if (!f) return null;
  if (!f.available) {
    return (
      <Card label="Forecast">
        <span className="small muted">{f.reason}</span>
      </Card>
    );
  }
  const points = f.points ?? [];
  return (
    <Card label="Forecast" action={<span className="small muted">next 36 h</span>}>
      <strong style={{ fontSize: 20 }}>{forecastHeadline(f)}</strong>
      <span className="small muted">
        Using ~{fmt(f.load_w ?? null, 0)} W on average · {fmt((f.solar_wh_24h ?? 0) / 1000, 1)} kWh of sun expected in 24 h ·{" "}
        {f.capacity_ah} Ah battery{f.capacity_estimated ? " (estimated)" : ""}
      </span>
      {points.length > 1 && (
        <TimeChart
          label="Battery forecast"
          series={[{ id: "forecast", label: "forecast", color: "var(--series-6)", points: points.map((p) => ({ t: p.ts, v: p.soc })) }]}
          start={points[0].ts}
          end={points[points.length - 1].ts + (points[1].ts - points[0].ts)}
          step={points[1].ts - points[0].ts}
          unit="%"
          digits={0}
          height={180}
          domain={[0, 100]}
        />
      )}
      <span className="tiny faint">Shore power and driving are not counted, so it is on the safe side.</span>
    </Card>
  );
}
