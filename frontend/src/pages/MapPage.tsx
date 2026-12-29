import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import { useDistance, useGps, useGpsArchives, useMode, useStops, useTrack } from "@/api/hooks";
import type { Stop } from "@/api/types";
import { OnlyOnVan } from "@/components/RemoteBanner";
import { PageHeader } from "@/components/PageHeader";
import { TrackMap } from "@/components/TrackMap";
import { TrackScrubber, pointAt } from "@/components/TrackScrubber";
import { DayBars } from "@/components/DayBars";
import { TimeChart } from "@/components/TimeChart";
import { CHART_HINT, DAY, RangeCaption, RangeToolbar, useTimeRange, when as atTime } from "@/components/TimeRange";
import { Card, Num, Segmented, Skeleton } from "@/components/ui";
import { ago, bytes, coords, duration, fmt } from "@/lib/format";

const RANGES = [
  { value: "24", label: "24 h" },
  { value: "168", label: "7 days" },
  { value: "720", label: "30 days" },
  { value: "2160", label: "90 days" },
];

export function MapPage() {
  const [hours, setHours] = useState("24");
  // Time picked with the slider under the map; null = now (whole route, live position).
  const [time, setTime] = useState<number | null>(null);
  const gps = useGps();
  const track = useTrack(Number(hours));
  const distance = useDistance();
  const archives = useGpsArchives();
  const { cloud } = useMode();
  const fix = gps.data?.fix ?? null;

  return (
    <main className="page">
      <PageHeader
        kicker="Map"
        title="Where we've been"
        sub={
          gps.data?.status === "ok" && fix
            ? `${coords(fix.lat, fix.lon)} · ${fix.satellites ?? "–"} satellites${gps.data.parked ? " · parked" : ""}`
            : gps.data?.status === "no_fix"
              ? "Searching for satellites…"
              : gps.data?.status === "no_device"
                ? `GPS not connected${gps.data.error ? `: ${gps.data.error}` : ""}`
                : "GPS disabled"
        }
      />
      <div style={{ maxWidth: 420 }}>
        <Segmented label="Time range" options={RANGES} value={hours} onChange={(value) => {
            setHours(value);
            setTime(null);
          }}
        />
      </div>
      <section className="card flush" style={{ height: "min(62vh, 560px)" }}>
        <TrackMap
          key={hours}
          points={track.data ?? []}
          position={fix}
          cursor={time === null ? null : pointAt(track.data ?? [], time)}
          height="100%"
          label={`Map with the route of the selected period, ${track.data?.length ?? 0} points`}
        />
      </section>
      <section className="card flush">
        <TrackScrubber points={track.data ?? []} time={time} onChange={setTime} />
      </section>
      <p className="tiny faint" style={{ margin: "-6px 4px 0" }}>
        Map tiles need internet. The route itself is recorded on the Pi either way.
      </p>

      <TravelLog />

      <Drives />

      <div className="grid">
        <DistanceCard total={distance.data?.total_km ?? null} speed={fix?.speed_kmh ?? null} days={distance.data?.days ?? []} />

        <Card label="Archive (GPX)">
          <p className="small muted" style={{ margin: 0 }}>
            Routes older than 90 days move from the database into monthly GPX files. They open in Komoot, Strava, Google Earth
            and video tools.
          </p>
          <div className="list">
            {archives.data?.map((file) => (
              <div key={file.name} className="row-between">
                <span>
                  <strong>{file.name.replace(".gpx", "")}</strong>{" "}
                  <span className="small muted">
                    {bytes(file.bytes)} · updated {ago(file.updated_at)}
                  </span>
                </span>
                <a className="btn small" href={api.url(`/gps/archive/${file.name}`)} download>
                  Download
                </a>
              </div>
            ))}
          </div>
          {cloud && <OnlyOnVan what="Downloading the GPX archive" />}
          {!cloud && archives.data?.length === 0 && <span className="small faint">Nothing archived yet.</span>}
        </Card>
      </div>
    </main>
  );
}

function stayText(stop: Stop): string {
  if (stop.nights > 0) return `${stop.nights} ${stop.nights === 1 ? "night" : "nights"}`;
  return duration(stop.duration_seconds);
}

function dates(stop: Stop): string {
  const day = (ts: number) => new Date(ts * 1000).toLocaleDateString([], { day: "numeric", month: "short" });
  const start = day(stop.arrived_at);
  if (stop.here_now) return `since ${start}`;
  const end = day(stop.left_at!);
  return start === end ? start : `${start} – ${end}`;
}

/** Automatic travel log: every place the van stood for an hour or more. */
function TravelLog() {
  const stops = useStops();
  const [all, setAll] = useState(false);
  const list = stops.data ?? [];
  const shown = all ? list : list.slice(0, 8);
  const nights = list.reduce((sum, stop) => sum + stop.nights, 0);
  const countries = new Set(list.map((s) => s.country).filter(Boolean));

  return (
    <Card
      label="Travel log"
      action={
        list.length > 0 && (
          <span className="small muted">
            {list.length} stops · {nights} nights{countries.size > 1 ? ` · ${countries.size} countries` : ""}
          </span>
        )
      }
    >
      {list.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Every place the van stands for an hour or more is added here automatically, with the place name, how long you
          stayed and the km driven to get there.
        </p>
      ) : (
        <div className="list">
          {shown.map((stop) => (
            <div key={stop.id} className="row-between" style={{ gap: 12, alignItems: "flex-start" }}>
              <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                <a
                  href={`https://www.openstreetmap.org/?mlat=${stop.lat}&mlon=${stop.lon}#map=14/${stop.lat}/${stop.lon}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: "inherit" }}
                >
                  <strong>{stop.place ?? coords(stop.lat, stop.lon)}</strong>
                  {stop.country && <span className="small muted"> · {stop.country}</span>}
                </a>
                <span className="small muted">
                  {dates(stop)} · {stayText(stop)}
                  {stop.here_now && <span className="c-accent"> · here now</span>}
                </span>
              </span>
              <span className="small muted" style={{ whiteSpace: "nowrap" }}>
                {stop.km_from_previous !== null ? `+${fmt(stop.km_from_previous, 0)} km` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      {list.length > 8 && (
        <button type="button" className="btn ghost small" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
    </Card>
  );
}

// --- drives ----------------------------------------------------------------------------------

interface Drive {
  start: number;
  end: number;
  seconds: number;
  km: number;
  avg_kmh: number;
  max_kmh: number;
  from: [number, number];
  to: [number, number];
  alt_min: number | null;
  alt_max: number | null;
  climb_m: number;
  descent_m: number;
}

interface DrivesResponse {
  start: number;
  end: number;
  step: number;
  /** [t, speed avg, speed max, altitude avg, min, max] */
  points: (number | null)[][];
  drives: Drive[];
  totals: {
    drives: number;
    km: number;
    seconds: number;
    avg_kmh: number | null;
    max_kmh: number | null;
    climb_m: number;
    descent_m: number;
  };
}

/** Every drive in a time range with a speed and altitude profile; pick a drive to zoom in on it. */
function Drives() {
  const tr = useTimeRange(7 * DAY);
  const [metric, setMetric] = useState<"speed" | "altitude">("speed");
  const [all, setAll] = useState(false);
  const query = useQuery({
    queryKey: ["gps", "drives", ...tr.key],
    queryFn: () => api.get<DrivesResponse>(`/gps/drives?${tr.query()}&points=600`),
    refetchInterval: tr.live ? 60_000 : false,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const t = data?.totals;
  const drives = data?.drives ?? [];
  const shown = all ? drives : drives.slice(0, 6);
  const span = data ? data.end - data.start : DAY;
  const points = (data?.points ?? []).map((p) =>
    metric === "speed" ? { t: p[0] as number, v: p[1], hi: p[2], lo: null } : { t: p[0] as number, v: p[3], lo: p[4], hi: p[5] },
  );

  return (
    <Card label="Drives">
      <RangeToolbar tr={tr} current={data} defaultSpan={7 * DAY} />
      {data && (
        <div className="figure-grid">
          <Figure label="Drives" value={String(t?.drives ?? 0)} />
          <Figure label="Distance" value={`${fmt(t?.km ?? 0, 1)} km`} />
          <Figure label="Driving time" value={t?.seconds ? duration(t.seconds) : "–"} />
          <Figure label="Average" value={t?.avg_kmh != null ? `${fmt(t.avg_kmh, 0)} km/h` : "–"} sub="while driving" />
          <Figure label="Top speed" value={t?.max_kmh != null ? `${fmt(t.max_kmh, 0)} km/h` : "–"} />
          <Figure label="Climbed" value={`${fmt(t?.climb_m ?? 0, 0)} m`} sub={`down ${fmt(t?.descent_m ?? 0, 0)} m`} />
        </div>
      )}
      <div className="history-toolbar">
        <Segmented
          label="Profile"
          options={[
            { value: "speed", label: "Speed" },
            { value: "altitude", label: "Altitude" },
          ]}
          value={metric}
          onChange={setMetric}
        />
      </div>
      <RangeCaption current={data} live={tr.live} />
      {data ? (
        <TimeChart
          label={`${metric === "speed" ? "Speed" : "Altitude"} profile`}
          series={[
            {
              id: metric,
              label: metric === "speed" ? "speed" : "altitude",
              color: metric === "speed" ? "var(--series-1)" : "var(--series-6)",
              points,
            },
          ]}
          start={data.start}
          end={data.end}
          step={data.step}
          unit={metric === "speed" ? "km/h" : "m"}
          digits={0}
          height={220}
          zero={metric === "speed"}
          showBand
          dim={query.isPlaceholderData}
          onZoom={tr.zoom}
        />
      ) : (
        <Skeleton height={220} />
      )}
      <span className="tiny faint">
        {metric === "speed" ? "Line: average speed · band: top speed in each slot. " : "GPS altitude, ±10 m or so. "}
        {CHART_HINT}
      </span>
      {data && drives.length === 0 && <span className="small muted">No drives in this range.</span>}
      {drives.length > 0 && (
        <div className="stats-wrap">
          <table className="stats-table">
            <thead>
              <tr>
                <th scope="col">Drive</th>
                <th scope="col">Distance</th>
                <th scope="col">Time</th>
                <th scope="col">Average</th>
                <th scope="col">Top</th>
                <th scope="col">Altitude</th>
                <th scope="col">Up / down</th>
                <th scope="col">
                  <span className="sr-only">Zoom</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.start}>
                  <td>
                    {atTime(d.start, Math.max(span, DAY + 1))}
                    <span className="when">until {atTime(d.end, 0)}</span>
                  </td>
                  <td>{fmt(d.km, 1)} km</td>
                  <td>{duration(d.seconds)}</td>
                  <td>{fmt(d.avg_kmh, 0)} km/h</td>
                  <td>{fmt(d.max_kmh, 0)} km/h</td>
                  <td>{d.alt_min != null ? `${fmt(d.alt_min, 0)}–${fmt(d.alt_max, 0)} m` : "–"}</td>
                  <td>
                    +{d.climb_m} / −{d.descent_m} m
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => {
                        const pad = Math.max(300, Math.round(d.seconds * 0.1));
                        tr.zoom(d.start - pad, d.end + pad);
                      }}
                    >
                      Show
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {drives.length > 6 && (
        <button type="button" className="btn ghost small" style={{ alignSelf: "flex-start" }} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${drives.length} drives`}
        </button>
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

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Driven km per day for the last 30 days, days without driving included as zero. */
function DistanceCard({ total, speed, days }: { total: number | null; speed: number | null; days: { day: string; distance_km: number }[] }) {
  const byDay = new Map(days.map((d) => [d.day, d.distance_km]));
  const list: string[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    list.push(localDay(d));
  }
  const values = list.map((d) => byDay.get(d) ?? 0);
  const month = values.reduce((a, b) => a + b, 0);
  const week = values.slice(-7).reduce((a, b) => a + b, 0);
  const drivingDays = values.filter((v) => v >= 1).length;
  return (
    <Card label="Distance">
      <div className="row" style={{ gap: 24, flexWrap: "wrap" }}>
        <Stat label="Total" value={fmt(total, 0)} unit="km" />
        <Stat label="Last 7 days" value={fmt(week, 0)} unit="km" />
        <Stat label="Last 30 days" value={fmt(month, 0)} unit="km" />
        <Stat label="Speed now" value={fmt(speed, 0)} unit="km/h" />
      </div>
      {month > 0 ? (
        <DayBars
          label="Distance per day, last 30 days"
          days={list}
          stacks={[{ id: "km", label: "driven", color: "var(--series-1)", direction: 1, values }]}
          unit="km"
          digits={1}
          height={180}
        />
      ) : (
        <span className="muted small">No driving in the last 30 days.</span>
      )}
      <span className="tiny faint">{drivingDays} driving days in the last 30.</span>
    </Card>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="stack" style={{ gap: 2 }}>
      <span className="tiny muted">{label}</span>
      <Num value={value} unit={unit} size="l" />
    </div>
  );
}
