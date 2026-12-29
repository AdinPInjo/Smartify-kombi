// System: the Raspberry Pi now and over time (temperature, load, memory, disk,
// power supply flags), background tasks and the live log.

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import { useLogs, useMode, useSystem } from "@/api/hooks";
import { Figure } from "@/components/Figure";
import { TimeChart } from "@/components/TimeChart";
import { CHART_HINT, DAY, RangeCaption, RangeToolbar, useTimeRange } from "@/components/TimeRange";
import { OnlyOnVan } from "@/components/RemoteBanner";
import { PageHeader } from "@/components/PageHeader";
import { Card, Num, Segmented, Skeleton } from "@/components/ui";
import { ago, bytes, clock, duration, fmt } from "@/lib/format";

const LEVELS = [
  { value: "INFO", label: "Info" },
  { value: "WARNING", label: "Warnings" },
  { value: "ERROR", label: "Errors" },
];

export function System() {
  const system = useSystem();
  const [level, setLevel] = useState("INFO");
  const { cloud } = useMode();
  const logs = useLogs(cloud ? "" : level);
  const s = system.data;

  return (
    <main className="page">
      <PageHeader kicker="System" title="Raspberry Pi" sub={s ? `Smartify ${s.version} · ${s.hardware === "mock" ? "simulated hardware" : "real hardware"}` : undefined} />
      {system.isPending && <Skeleton height={140} />}
      {s && (
        <>
          <div className="grid-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
            <div className="tile">
              <span className="tiny muted">CPU temperature</span>
              <Num value={fmt(s.cpu_temperature_c, 0)} unit="°C" size="m" className={(s.cpu_temperature_c ?? 0) > 75 ? "c-danger" : ""} />
            </div>
            <div className="tile">
              <span className="tiny muted">Uptime</span>
              <Num value={duration(s.uptime_seconds)} size="m" />
            </div>
            <div className="tile">
              <span className="tiny muted">Free disk</span>
              <Num value={bytes(s.disk_free_bytes)} size="m" />
              <span className="tiny muted">of {bytes(s.disk_total_bytes)}</span>
            </div>
            <div className="tile">
              <span className="tiny muted">Database</span>
              <Num value={bytes(s.database_bytes)} size="m" />
            </div>
            {s.memory_used_pct != null && (
              <div className="tile">
                <span className="tiny muted">Memory used</span>
                <Num value={fmt(s.memory_used_pct, 0)} unit="%" size="m" />
              </div>
            )}
            {s.load_average != null && (
              <div className="tile">
                <span className="tiny muted">Load (1 min)</span>
                <Num value={fmt(s.load_average, 2)} size="m" className={s.load_average > 4 ? "c-danger" : ""} />
                <span className="tiny muted">4 cores</span>
              </div>
            )}
          </div>
          {s.throttled && <PowerCard t={s.throttled} />}
          <HealthHistory />
          {s.cloud && (
            <Card label="Remote dashboard">
              <div className="row">
                <span className={`dot ${s.cloud.last_error ? "bad" : s.cloud.last_ok_at ? "ok" : "warn"}`} />
                <span>
                  {s.cloud.last_error
                    ? `Sync failing: ${s.cloud.last_error}`
                    : s.cloud.last_ok_at
                      ? `Synced ${ago(s.cloud.last_ok_at)}`
                      : "Not synced yet"}
                </span>
              </div>
              <span className="small muted">{s.cloud.url} · {s.cloud.commands_applied} remote changes applied since start</span>
            </Card>
          )}
          <Card label="Background tasks">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Last run</th>
                    <th>Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {s.workers.map((w) => (
                    <tr key={w.name}>
                      <td>
                        <span className="row">
                          <span className={`dot ${!w.running ? "bad" : w.last_error && (w.last_error_at ?? 0) > (w.last_run_at ?? 0) - w.interval_seconds * 2 ? "warn" : "ok"}`} />
                          {w.name}
                        </span>
                      </td>
                      <td className="small muted">{ago(w.last_run_at)}</td>
                      <td className="small">{w.last_error ? `${w.last_error} (${ago(w.last_error_at)})` : <span className="faint">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
      {cloud ? (
        <Card label="Log"><OnlyOnVan what="The live log" /></Card>
      ) : (
      <Card label="Log" action={<div style={{ width: 260 }}><Segmented label="Log level" options={LEVELS} value={level} onChange={setLevel} /></div>}>
        <div className="mono tiny" style={{ maxHeight: 420, overflowY: "auto", display: "flex", flexDirection: "column-reverse", gap: 4 }}>
          {[...(logs.data ?? [])].reverse().map((entry) => (
            <div key={entry.id} className={entry.level === "ERROR" ? "c-danger" : entry.level === "WARNING" ? "c-accent" : ""}>
              <span className="faint">{clock(entry.time)}</span> {entry.message}
            </div>
          ))}
          {logs.data?.length === 0 && <span className="muted">Nothing logged at this level.</span>}
        </div>
      </Card>
      )}
    </main>
  );
}

const FLAG_TEXT: Record<string, string> = {
  under_voltage: "Under-voltage",
  frequency_capped: "CPU speed capped",
  throttled: "Throttled",
  temperature_limit: "Temperature limit",
};

/** The firmware's own power and heat flags: the best early warning for a weak 5 V supply. */
function PowerCard({ t }: { t: { raw: string; now: string[]; since_boot: string[] } }) {
  const bad = t.now.length > 0;
  const past = t.since_boot.length > 0;
  return (
    <Card label="Power supply & heat" highlight={bad} action={<span className="tiny faint mono">{t.raw}</span>}>
      <div className="row">
        <span className={`dot ${bad ? "bad" : past ? "warn" : "ok"}`} />
        <strong>
          {bad ? `Now: ${t.now.map((f) => FLAG_TEXT[f] ?? f).join(", ")}` : past ? "OK now, but not since boot" : "No problems since boot"}
        </strong>
      </div>
      {past && (
        <span className="small muted">
          Since boot: {t.since_boot.map((f) => FLAG_TEXT[f] ?? f).join(", ")}.{" "}
          {t.since_boot.includes("under_voltage")
            ? "The 5 V supply dipped below 4.63 V: use a stronger converter or a shorter, thicker cable. Under-voltage can corrupt the SD card."
            : "The Pi got hot and slowed down: give it air or a heatsink."}
        </span>
      )}
    </Card>
  );
}

type HealthMetric = "temp" | "load" | "memory" | "disk" | "database";

const HEALTH: { value: HealthMetric; label: string; unit: string; digits: number; idx: [number, number | null, number | null]; scale?: number; color: string }[] = [
  { value: "temp", label: "CPU °C", unit: "°C", digits: 1, idx: [1, 2, 3], color: "var(--series-2)" },
  { value: "load", label: "Load", unit: "", digits: 2, idx: [4, null, 5], color: "var(--series-1)" },
  { value: "memory", label: "Memory", unit: "%", digits: 0, idx: [6, null, 7], color: "var(--series-7)" },
  { value: "disk", label: "Free disk", unit: "GB", digits: 2, idx: [8, null, null], scale: 1e9, color: "var(--series-3)" },
  { value: "database", label: "Database", unit: "MB", digits: 1, idx: [9, null, null], scale: 1e6, color: "var(--series-4)" },
];

interface HealthSeries {
  start: number;
  end: number;
  step: number;
  points: (number | null)[][];
  events: { at: number; flags: string[] }[];
}

function HealthHistory() {
  const tr = useTimeRange(DAY);
  const [metric, setMetric] = useState<HealthMetric>("temp");
  const query = useQuery({
    queryKey: ["system", "series", ...tr.key],
    queryFn: () => api.get<HealthSeries>(`/system/series?${tr.query()}&points=600`),
    refetchInterval: tr.live ? 5 * 60_000 : false,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const m = HEALTH.find((h) => h.value === metric)!;
  const scale = m.scale ?? 1;
  const at = (p: (number | null)[], i: number | null) => (i === null || p[i] == null ? null : (p[i] as number) / scale);
  const points = (data?.points ?? []).map((p) => ({ t: p[0] as number, v: at(p, m.idx[0]), lo: at(p, m.idx[1]), hi: at(p, m.idx[2]) }));
  const values = points.map((p) => p.v).filter((v): v is number => v != null);
  const highs = points.map((p) => p.hi ?? p.v).filter((v): v is number => v != null);
  const events = data?.events ?? [];
  const f = (v: number | null) => (v == null ? "–" : `${fmt(v, m.digits)}${m.unit ? ` ${m.unit}` : ""}`);

  return (
    <Card label="Pi history">
      <RangeToolbar tr={tr} current={data} />
      <div className="history-toolbar">
        <Segmented label="What to show" options={HEALTH.map((h) => ({ value: h.value, label: h.label }))} value={metric} onChange={setMetric} />
      </div>
      <RangeCaption current={data} live={tr.live} />
      {data && points.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Nothing recorded in this range yet. The Pi writes its health down every 5 minutes.
        </p>
      ) : data ? (
        <TimeChart
          label={`${m.label} history`}
          series={[{ id: m.value, label: m.label, color: m.color, points }]}
          start={data.start}
          end={data.end}
          step={data.step}
          unit={m.unit}
          digits={m.digits}
          height={220}
          showBand
          dim={query.isPlaceholderData}
          onZoom={tr.zoom}
        />
      ) : (
        <Skeleton height={220} />
      )}
      {values.length > 0 && (
        <div className="figure-grid">
          <Figure label="Latest" value={f(values[values.length - 1])} />
          <Figure label="Lowest" value={f(Math.min(...values))} />
          <Figure label="Highest" value={f(Math.max(...highs))} />
          <Figure label="Average" value={f(values.reduce((a, b) => a + b, 0) / values.length)} />
          <Figure
            label="Power / heat events"
            value={String(events.length)}
            sub={events.length ? `last ${ago(events[events.length - 1].at)}` : "none in this range"}
            className={events.length ? "c-danger" : ""}
          />
        </div>
      )}
      {events.length > 0 && (
        <span className="small c-danger">
          {[...new Set(events.flatMap((e) => e.flags))].map((x) => FLAG_TEXT[x] ?? x).join(", ")} seen in {events.length} of the
          5-minute checks.
        </span>
      )}
      <span className="tiny faint">{CHART_HINT}</span>
    </Card>
  );
}
