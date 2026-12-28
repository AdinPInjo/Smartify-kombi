"""Climate chart history: downsampling, exact stats, ranges."""

from __future__ import annotations

import time

from smartify.db import transaction
from smartify.services.climate import _slope_per_hour, history_step


def test_history_step_keeps_the_point_count():
    assert history_step(6 * 3600, 600) == 60
    assert history_step(24 * 3600, 600) == 300
    assert history_step(7 * 86400, 600) == 1800
    assert history_step(90 * 86400, 600) == 21600
    assert history_step(400 * 86400, 50) == 86400


def test_slope_needs_enough_data():
    rising = [(t * 60, 20 + t * 0.05) for t in range(60)]  # +3 °C per hour
    assert _slope_per_hour(rising) == 3.0
    assert _slope_per_hour(rising[:5]) is None


def test_series_and_stats(client, ctx):
    end = (int(time.time()) // 3600) * 3600
    start = end - 6 * 3600
    rows = []
    for minute in range(6 * 60):
        t = start + minute * 60
        temperature = 10 + minute / 60  # 10 °C rising to almost 16 °C
        rows.append(("inside", temperature, 50.0, 1, None, t))
    rows[100] = ("inside", None, None, 0, "simulated checksum error", start + 100 * 60)
    rows[200] = ("inside", -3.0, 80.0, 1, None, start + 200 * 60)  # a cold spike
    with transaction(ctx.climate._db_path) as conn:
        conn.execute("DELETE FROM sensor_samples")
        conn.executemany(
            "INSERT INTO sensor_samples (sensor, temperature_c, humidity, ok, error, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )

    data = client.get(f"/api/climate/series?start={start}&end={end}&points=72").json()
    assert data["step"] == 300 and data["start"] == start
    inside = next(s for s in data["sensors"] if s["sensor"] == "inside")
    assert len(inside["points"]) == 72
    bucket = next(p for p in inside["points"] if p[0] == start + 200 * 60 - (200 * 60) % 300)
    assert bucket[2] == -3.0 and bucket[3] > 13  # the spike shows as the bucket's minimum

    stats = inside["stats"]
    assert stats["temperature"]["min"] == {"value": -3.0, "at": start + 200 * 60}
    assert stats["temperature"]["max"]["at"] == start + 359 * 60
    assert stats["humidity"]["max"]["value"] == 80.0
    assert stats["temperature"]["trend_per_hour"] == 1.0
    assert stats["samples"] == 359 and stats["failed"] == 1
    assert stats["first"]["at"] == start and stats["last"]["temperature_c"] > 15.9
    assert 0.99 <= stats["coverage"] <= 1.0

    outside = next(s for s in data["sensors"] if s["sensor"] == "outside")
    assert outside["points"] == [] and outside["stats"]["temperature"]["min"] is None


def test_series_ranges_are_checked(client):
    now = int(time.time())
    default = client.get("/api/climate/series").json()
    assert default["end"] - default["start"] == 24 * 3600
    assert client.get(f"/api/climate/series?start={now - 60}&end={now}").status_code == 422
    too_long = f"/api/climate/series?start={now - 500 * 86400}&end={now}"
    assert client.get(too_long).status_code == 422
