// Small 24-hour trends for the Overview and the tablet Panel: the real chart
// (hover/touch for values) plus the figures people look for at a glance.

import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { ClimateSeries, ClimateSnapshot } from "@/api/types";
import { seriesColor, TimeChart } from "@/components/TimeChart";
import { DAY } from "@/components/TimeRange";
import { fmt, signed } from "@/lib/format";

const window24 = () => {
  const end = Math.floor(Date.now() / 1000);
  return `start=${end - DAY}&end=${end}`;
};

function hhmm(at: number): string {
  return new Date(at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Inside (and outside) temperature over the last 24 h with min/max and the trend. */
export function CabinTrend({
  sensors,
  inside,
  outside,
  height = 110,
}: {
  sensors: ClimateSnapshot[];
  inside: ClimateSnapshot;
  outside?: ClimateSnapshot | null;
  height?: number;
}) {
  const query = useQuery({
    queryKey: ["climate", "series", "trend24"],
    queryFn: () => api.get<ClimateSeries>(`/climate/series?${window24()}&points=150`),
    refetchInterval: 60_000,
  });
  const data = query.data;
  const order = new Map(sensors.map((s, i) => [s.sensor, i]));
  const wanted = [inside.sensor, outside?.sensor].filter(Boolean) as string[];
  const shown = (data?.sensors ?? []).filter((h) => wanted.includes(h.sensor) && h.points.length > 0);
  const own = shown.find((h) => h.sensor === inside.sensor)?.stats.temperature;
  const trend = own?.trend_per_hour;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {data && shown.length > 0 ? (
        <TimeChart
          label="Temperatures over the last 24 hours"
          series={shown.map((h) => ({
            id: h.sensor,
            label: h.sensor,
            color: seriesColor(order.get(h.sensor) ?? 0),
            points: h.points.map((p) => ({ t: p[0], v: p[1], lo: p[2], hi: p[3] })),
          }))}
          start={data.start}
          end={data.end}
          step={data.step}
          unit="°C"
          digits={1}
          height={height}
        />
      ) : (
        <div className="tiny faint" style={{ height }}>
          {data ? "No temperature history in the last 24 hours yet." : ""}
        </div>
      )}
      {own && (
        <div className="trend-line tiny">
          <span>
            <span className="muted">24 h low</span> <strong className="mono">{fmt(own.min?.value ?? null)}°</strong>
            {own.min && <span className="faint"> {hhmm(own.min.at)}</span>}
          </span>
          <span>
            <span className="muted">high</span> <strong className="mono">{fmt(own.max?.value ?? null)}°</strong>
            {own.max && <span className="faint"> {hhmm(own.max.at)}</span>}
          </span>
          {trend != null && (
            <span>
              <span className="muted">trend</span>{" "}
              <strong className={`mono ${Math.abs(trend) >= 0.5 ? "c-accent" : ""}`}>
                {Math.abs(trend) < 0.05 ? "steady" : `${signed(trend, 1)}°/h`}
              </strong>
            </span>
          )}
          {shown.length > 1 && (
            <span className="legend-inline">
              {shown.map((h) => (
                <span key={h.sensor}>
                  <i style={{ background: seriesColor(order.get(h.sensor) ?? 0) }} aria-hidden="true" /> {h.sensor}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

interface EnergySeriesLite {
  start: number;
  end: number;
  step: number;
  points: (number | null)[][];
  stats: { ah_in: number | null; ah_out: number | null; metrics: Record<string, { min: { value: number; at: number } | null }> };
}

/** Battery charge over the last 24 h, with Ah in/out and the lowest point. */
export function BatteryTrend({ height = 80 }: { height?: number }) {
  const query = useQuery({
    queryKey: ["energy", "series", "trend24"],
    queryFn: () => api.get<EnergySeriesLite>(`/energy/series?${window24()}&points=150`),
    refetchInterval: 60_000,
  });
  const data = query.data;
  if (!data || data.points.length === 0) return null;
  const low = data.stats.metrics.battery_soc?.min;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <TimeChart
        label="Battery charge over the last 24 hours"
        series={[{ id: "soc", label: "battery", color: "var(--series-6)", points: data.points.map((p) => ({ t: p[0] as number, v: p[1] })) }]}
        start={data.start}
        end={data.end}
        step={data.step}
        unit="%"
        digits={0}
        height={height}
        domain={[0, 100]}
        fixed
      />
      <div className="trend-line tiny">
        <span>
          <span className="muted">24 h</span> <strong className="mono">+{fmt(data.stats.ah_in ?? 0, 1)}</strong>
          <span className="muted"> / </span>
          <strong className="mono">−{fmt(data.stats.ah_out ?? 0, 1)} Ah</strong>
        </span>
        {low && (
          <span>
            <span className="muted">lowest</span> <strong className="mono">{fmt(low.value, 0)} %</strong>
            <span className="faint"> {hhmm(low.at)}</span>
          </span>
        )}
      </div>
    </div>
  );
}
