// Which climate sensor is the cabin and which is outside, by name, so a van with
// one sensor (or only an outside one) is shown correctly everywhere.
import type { ClimateSnapshot } from "@/api/types";

export const isOutside = (name: string) => /out|ext|aussen|vani/i.test(name);

/** A sensor that has never delivered a reading (wrong wiring, unplugged). */
export const neverRead = (s: ClimateSnapshot) => s.status === "stale" && s.last_good_at == null;

/** Working sensors first, then starting ones, then broken ones; otherwise in the Sensors tab's order. */
function best(list: ClimateSnapshot[]): ClimateSnapshot | undefined {
  const rank = (s: ClimateSnapshot) => (s.status === "ready" ? 0 : s.status === "warming_up" ? 1 : neverRead(s) ? 3 : 2);
  return [...list].sort((a, b) => rank(a) - rank(b))[0];
}

export function cabinAndOutside(sensors: ClimateSnapshot[] | undefined): {
  inside: ClimateSnapshot | undefined;
  outside: ClimateSnapshot | undefined;
} {
  const list = sensors ?? [];
  return {
    inside: best(list.filter((s) => !isOutside(s.sensor))),
    outside: best(list.filter((s) => isOutside(s.sensor))),
  };
}
