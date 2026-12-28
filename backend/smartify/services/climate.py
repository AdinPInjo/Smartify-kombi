"""Temperature and humidity from the DHT22 sensors.

Raw DHT22 readings are noisy and fail now and then. Rules therefore never see a
single reading: each sensor keeps a rolling window of good readings and exposes
the average. A sensor is

* ``warming_up`` until it has ``sensor_min_samples`` good readings,
* ``ready`` while its last good reading is younger than ``sensor_stale_seconds``
  (short dropouts keep the last average),
* ``stale`` after that.

Once a minute the readings of that minute are averaged and stored, which keeps
SD card writes low (one row per sensor per minute).
"""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from statistics import fmean
from typing import Literal

from smartify.config import Settings
from smartify.db import transaction
from smartify.hardware import ClimateSensor
from smartify.services.conditions import MetricValue, SensorIssue

Status = Literal["ready", "warming_up", "stale"]

# DHT22 specification limits. Anything outside is a corrupted read.
_TEMPERATURE_RANGE = (-40.0, 80.0)
_HUMIDITY_RANGE = (0.0, 100.0)


log = logging.getLogger(__name__)


def _plausible(temperature: float | None, humidity: float | None) -> bool:
    """Humidity may be None: temperature-only probes (DS18B20) have none."""
    if temperature is None:
        return False
    if not _TEMPERATURE_RANGE[0] <= temperature <= _TEMPERATURE_RANGE[1]:
        return False
    return humidity is None or _HUMIDITY_RANGE[0] <= humidity <= _HUMIDITY_RANGE[1]


def _mean(values: list[float | None]) -> float | None:
    present = [v for v in values if v is not None]
    return round(fmean(present), 2) if present else None


@dataclass(frozen=True)
class ClimateSnapshot:
    sensor: str
    status: Status
    temperature_c: float | None
    humidity: float | None
    sample_count: int
    last_good_at: int | None
    last_error: str | None


class _SensorState:
    def __init__(self) -> None:
        self.window: deque[tuple[float, float, float]] = deque()
        self.minute: list[tuple[float, float]] = []
        self.minute_failures = 0
        self.last_error: str | None = None
        self.last_good_at: float | None = None
        self.good_total = 0
        self.temperature: float | None = None
        self.humidity: float | None = None
        # For "Diagnose" in the Sensors tab: the latest raw reads, and an hour of ok/failed.
        self.recent: deque[tuple[int, float | None, float | None, str | None]] = deque(maxlen=30)
        self.reads: deque[tuple[float, bool]] = deque()


class ClimateService:
    def __init__(
        self,
        settings: Settings,
        sensors: list[ClimateSensor],
        db_path: Path,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._settings = settings
        self._sensors = sensors
        self._db_path = db_path
        self._clock = clock
        self._lock = threading.Lock()
        self._state = {sensor.name: _SensorState() for sensor in sensors}
        self._started_at = clock()

    @property
    def sensor_names(self) -> list[str]:
        return [sensor.name for sensor in self._sensors]

    def set_sensors(self, sensors: list[ClimateSensor]) -> None:
        """Sensors added, changed or removed in the dashboard: keep the others' readings."""
        with self._lock:
            self._sensors = list(sensors)
            self._state = {s.name: self._state.get(s.name) or _SensorState() for s in sensors}

    # --- sampling --------------------------------------------------------

    def sample(self) -> None:
        """Read every sensor once. Called by the climate worker."""
        for sensor in list(self._sensors):
            reading = sensor.read()
            now = self._clock()
            with self._lock:
                state = self._state.get(sensor.name)
                if state is None:  # removed while reading
                    continue
                good = reading.ok and _plausible(reading.temperature_c, reading.humidity)
                error = (
                    None
                    if good
                    else (
                        reading.error
                        or f"implausible reading {reading.temperature_c} °C / {reading.humidity} %"
                    )
                )
                state.recent.append((int(now), reading.temperature_c, reading.humidity, error))
                state.reads.append((now, good))
                while state.reads and state.reads[0][0] < now - 3600:
                    state.reads.popleft()
                if good:
                    log.debug(
                        "%s: %.1f °C%s",
                        sensor.name,
                        reading.temperature_c,
                        f" {reading.humidity:.0f} %" if reading.humidity is not None else "",
                    )
                else:
                    log.debug("%s: read failed: %s", sensor.name, error)
                if good:
                    state.window.append((now, reading.temperature_c, reading.humidity))
                    state.minute.append((reading.temperature_c, reading.humidity))
                    state.last_good_at = now
                    state.good_total += 1
                    state.last_error = None
                else:
                    state.minute_failures += 1
                    state.last_error = reading.error or (
                        f"implausible reading {reading.temperature_c} °C / {reading.humidity} %"
                    )
                self._prune(state, now)
                # Only replace the average once the window holds enough readings;
                # after a dropout one fresh reading must not decide on its own.
                if len(state.window) >= self._settings.sensor_min_samples:
                    state.temperature = _mean([r[1] for r in state.window])
                    state.humidity = _mean([r[2] for r in state.window])

    def _prune(self, state: _SensorState, now: float) -> None:
        cutoff = now - self._settings.sensor_window_seconds
        while state.window and state.window[0][0] < cutoff:
            state.window.popleft()

    def flush_minute(self) -> None:
        """Store the average of the readings since the last flush."""
        now = int(self._clock())
        rows = []
        with self._lock:
            for name, state in self._state.items():
                if state.minute:
                    temperature = _mean([r[0] for r in state.minute])
                    humidity = _mean([r[1] for r in state.minute])
                    rows.append((name, temperature, humidity, 1, None, now))
                elif state.minute_failures:
                    rows.append((name, None, None, 0, state.last_error, now))
                state.minute.clear()
                state.minute_failures = 0
        if rows:
            with transaction(self._db_path) as conn:
                conn.executemany(
                    "INSERT INTO sensor_samples "
                    "(sensor, temperature_c, humidity, ok, error, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    rows,
                )

    # --- reading ---------------------------------------------------------

    def snapshot(self, sensor: str) -> ClimateSnapshot | None:
        with self._lock:
            state = self._state.get(sensor)
            if state is None:
                return None
            now = self._clock()
            self._prune(state, now)
            return ClimateSnapshot(
                sensor=sensor,
                status=self._status(state, now),
                temperature_c=state.temperature,
                humidity=state.humidity,
                sample_count=len(state.window),
                last_good_at=int(state.last_good_at) if state.last_good_at else None,
                last_error=state.last_error,
            )

    def diagnostics(self, name: str) -> dict | None:
        """Success rate over the last hour and the latest raw reads."""
        with self._lock:
            state = self._state.get(name)
            if state is None:
                return None
            total = len(state.reads)
            good = sum(1 for _, ok in state.reads if ok)
            recent = [
                {"time": t, "temperature_c": temp, "humidity": hum, "error": err}
                for t, temp, hum, err in reversed(state.recent)
            ]
        return {"reads": total, "good": good, "recent": recent}

    def snapshots(self) -> list[ClimateSnapshot]:
        return [snap for name in self.sensor_names if (snap := self.snapshot(name))]

    def _status(self, state: _SensorState, now: float) -> Status:
        stale_after = self._settings.sensor_stale_seconds
        if state.last_good_at is not None:
            if now - state.last_good_at > stale_after:
                return "stale"
            if state.temperature is None:  # never had a full window yet
                return "warming_up"
            return "ready"
        # Never had a good reading: give the sensor time before calling it stale.
        return "stale" if now - self._started_at > stale_after else "warming_up"

    def metric(self, sensor: str, metric: str) -> MetricValue:
        """Value source for rule conditions."""
        snap = self.snapshot(sensor)
        if snap is None:
            return MetricValue(None, SensorIssue.MISSING)
        if snap.status == "warming_up":
            return MetricValue(None, SensorIssue.WARMING_UP)
        if snap.status == "stale":
            return MetricValue(None, SensorIssue.STALE)
        value = snap.temperature_c if metric == "temperature" else snap.humidity
        return MetricValue(value, None if value is not None else SensorIssue.STALE)

    def history(self, sensor: str, since: int) -> list[dict]:
        with transaction(self._db_path) as conn:
            rows = conn.execute(
                "SELECT created_at, temperature_c, humidity FROM sensor_samples "
                "WHERE sensor = ? AND created_at >= ? AND ok = 1 ORDER BY created_at",
                (sensor, since),
            ).fetchall()
        return [dict(row) for row in rows]

    # --- history for the Climate chart -----------------------------------------------

    def series(self, sensor: str, start: int, end: int, step: int) -> list[list[float | None]]:
        """Averages per ``step`` seconds: [t, temp avg, min, max, humidity avg, min, max]."""
        with transaction(self._db_path) as conn:
            rows = conn.execute(
                "SELECT (created_at / ?) * ? AS t, AVG(temperature_c), MIN(temperature_c), "
                "MAX(temperature_c), AVG(humidity), MIN(humidity), MAX(humidity) "
                "FROM sensor_samples WHERE sensor = ? AND ok = 1 "
                "AND created_at >= ? AND created_at < ? GROUP BY t ORDER BY t",
                (step, step, sensor, start, end),
            ).fetchall()
        return [
            [row[0], *(None if v is None else round(v, 2) for v in tuple(row)[1:])] for row in rows
        ]

    def stats(self, sensor: str, start: int, end: int) -> dict:
        """Exact figures for a time range: extremes with their time, average, trend, coverage."""
        where = "sensor = ? AND ok = 1 AND created_at >= ? AND created_at < ?"
        args = (sensor, start, end)
        with transaction(self._db_path) as conn:
            good, failed = conn.execute(
                "SELECT SUM(ok = 1), SUM(ok = 0) FROM sensor_samples "
                "WHERE sensor = ? AND created_at >= ? AND created_at < ?",
                args,
            ).fetchone()
            averages = conn.execute(
                f"SELECT AVG(temperature_c), AVG(humidity) FROM sensor_samples WHERE {where}", args
            ).fetchone()

            def extreme(column: str, order: str) -> dict | None:
                row = conn.execute(
                    f"SELECT {column}, created_at FROM sensor_samples WHERE {where} "
                    f"AND {column} IS NOT NULL ORDER BY {column} {order}, created_at DESC LIMIT 1",
                    args,
                ).fetchone()
                return {"value": round(row[0], 2), "at": row[1]} if row else None

            def edge(order: str) -> dict | None:
                row = conn.execute(
                    f"SELECT temperature_c, humidity, created_at FROM sensor_samples WHERE {where} "
                    f"ORDER BY created_at {order} LIMIT 1",
                    args,
                ).fetchone()
                return {"temperature_c": row[0], "humidity": row[1], "at": row[2]} if row else None

            first, last = edge("ASC"), edge("DESC")
            recent = []
            if last is not None:
                recent = conn.execute(
                    f"SELECT created_at, temperature_c, humidity FROM sensor_samples WHERE {where} "
                    "AND created_at >= ? ORDER BY created_at",
                    (*args, last["at"] - 3600),
                ).fetchall()
            temperature = {
                "min": extreme("temperature_c", "ASC"),
                "max": extreme("temperature_c", "DESC"),
                "avg": _round(averages[0]),
                "trend_per_hour": _slope_per_hour([(r[0], r[1]) for r in recent]),
            }
            humidity = {
                "min": extreme("humidity", "ASC"),
                "max": extreme("humidity", "DESC"),
                "avg": _round(averages[1]),
                "trend_per_hour": _slope_per_hour([(r[0], r[2]) for r in recent]),
            }
        # Minutes since the sensor's first reading in the range (a sensor added an hour ago
        # isn't missing the 23 hours before it).
        since = max(start, first["at"]) if first else start
        expected = max(1, (min(end, int(self._clock())) - since) // 60 + 1)
        return {
            "samples": good or 0,
            "failed": failed or 0,
            "coverage": round(min(1.0, (good or 0) / expected), 3),
            "first": first,
            "last": last,
            "temperature": temperature,
            "humidity": humidity if averages[1] is not None else None,
        }


HISTORY_STEPS = (60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400)
"""Bucket sizes for the chart, in seconds: the history is stored once a minute."""


def history_step(span_seconds: int, points: int) -> int:
    """The smallest bucket that keeps the chart at about ``points`` points."""
    wanted = span_seconds / max(points, 1)
    return next((step for step in HISTORY_STEPS if step >= wanted), HISTORY_STEPS[-1])


def _round(value: float | None, digits: int = 2) -> float | None:
    return None if value is None else round(value, digits)


def _slope_per_hour(points: list[tuple[int, float | None]]) -> float | None:
    """Least-squares change per hour over the given (time, value) points."""
    pairs = [(t, v) for t, v in points if v is not None]
    if len(pairs) < 10 or pairs[-1][0] - pairs[0][0] < 1200:
        return None  # under 20 minutes of data says little about a trend
    n = len(pairs)
    mean_t = sum(t for t, _ in pairs) / n
    mean_v = sum(v for _, v in pairs) / n
    spread = sum((t - mean_t) ** 2 for t, _ in pairs)
    if spread == 0:
        return None
    slope = sum((t - mean_t) * (v - mean_v) for t, v in pairs) / spread
    return round(slope * 3600, 2)
