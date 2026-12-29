"""Energy page history: downsampled series, exact stats, energy per day."""

from __future__ import annotations

import time
from datetime import datetime

from smartify.db import transaction

COLUMNS = (
    "battery_voltage, battery_current, battery_soc, solar_power, solar_yield_today, "
    "dcdc_output_current, ac_out_power, created_at"
)


def _fill(ctx, rows):
    with transaction(ctx.energy._db_path) as conn:
        conn.execute("DELETE FROM energy_samples")
        conn.executemany(
            f"INSERT INTO energy_samples ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", rows
        )


def test_series_stats_and_energy(client, ctx):
    # Two hours: the first hour charging at +10 A / 12.5 V with 150 W of solar,
    # the second hour using -5 A / 12.0 V with the inverter at 40 W.
    end = (int(time.time()) // 3600) * 3600
    start = end - 2 * 3600
    rows = []
    for minute in range(120):
        t = start + minute * 60
        if minute < 60:
            rows.append((12.5, 10.0, 50 + minute / 6, 150.0, minute * 2.5, 0.0, 0.0, t))
        else:
            rows.append((12.0, -5.0, 60 - (minute - 60) / 12, 0.0, 150.0, 0.0, 40.0, t))
    _fill(ctx, rows)

    data = client.get(f"/api/energy/series?start={start}&end={end}&points=50").json()
    assert data["step"] == 300 and len(data["points"]) == 24
    first = data["points"][0]
    assert first[0] == start and first[7] == 10.0 and first[10] == 150.0

    stats = data["stats"]
    assert stats["minutes"] == 120
    assert stats["ah_in"] == 10.0 and stats["ah_out"] == 5.0
    assert stats["wh_in"] == 125.0 and stats["wh_out"] == 60.0
    assert stats["solar_wh"] == 150.0 and stats["inverter_wh"] == 40.0
    soc = stats["metrics"]["battery_soc"]
    assert soc["max"]["at"] == start + 59 * 60 or soc["max"]["value"] >= 59.8
    assert stats["metrics"]["battery_current"]["min"]["value"] == -5.0
    assert stats["metrics"]["battery_voltage"]["avg"] == 12.25


def test_daily_totals_by_local_day(client, ctx):
    now = int(time.time())
    midnight = int(datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0).timestamp())
    rows = [(12.6, 6.0, 80.0, 90.0, 90.0, 2.0, 0.0, midnight - 3600 + m * 60) for m in range(30)]
    rows += [(12.2, -3.0, 70.0, 0.0, 0.0, 0.0, 25.0, midnight + m * 60) for m in range(20)]
    _fill(ctx, rows)

    days = client.get("/api/energy/daily?days=3").json()["days"]
    assert len(days) == 2
    yesterday, today = days
    assert yesterday["minutes"] == 30 and yesterday["ah_in"] == 3.0 and yesterday["ah_out"] is None
    assert yesterday["solar_wh"] == 45.0 and yesterday["solar_yield_wh"] == 90.0
    assert yesterday["alternator_wh"] == 12.6
    assert today["ah_out"] == 1.0 and today["soc_min"] == 70.0 and today["voltage_min"] == 12.2
    assert today["day"] == datetime.fromtimestamp(midnight).strftime("%Y-%m-%d")


def test_energy_series_range_is_checked(client):
    now = int(time.time())
    assert client.get(f"/api/energy/series?start={now - 60}&end={now}").status_code == 422
