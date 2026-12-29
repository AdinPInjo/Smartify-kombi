"""Drives found in the stored GPS track."""

from __future__ import annotations

import time

from smartify.db import transaction
from smartify.services.gps import split_drives


def _drive(
    t0: int, minutes: int, lat0: float, kmh: float = 60.0, alt0: float = 500.0, climb: float = 0.0
):
    """A straight drive north, one fix every 10 s."""
    rows = []
    step_deg = kmh / 3.6 * 10 / 111_320
    for i in range(minutes * 6):
        rows.append((t0 + i * 10, lat0 + i * step_deg, 17.0, kmh, alt0 + climb * i / (minutes * 6)))
    return rows


def test_two_drives_split_by_a_stop():
    t0 = 1_800_000_000
    rows = [(t0 - 600, 44.0, 17.0, 0.0, 500.0), (t0 - 5, 44.0, 17.0, 0.0, 500.0)]
    rows += _drive(t0, 10, 44.0, climb=120)
    end1 = rows[-1]
    # stands 20 minutes (heartbeats), then drives again
    rows += [(end1[0] + 60 * m, end1[1], 17.0, 0.0, end1[4]) for m in range(1, 21, 5)]
    rows += _drive(end1[0] + 1300, 5, end1[1], kmh=90)
    drives = split_drives(rows)
    assert len(drives) == 2
    first, second = drives
    assert first["start"] == t0 - 5  # starts at the last standing fix, not the old heartbeat
    assert 9.5 < first["km"] < 10.5 and first["max_kmh"] == 60.0
    assert 110 <= first["climb_m"] <= 125 and first["descent_m"] == 0
    assert 7 < second["km"] < 8 and second["max_kmh"] == 90.0


def test_short_shuffle_is_not_a_drive():
    t0 = 1_800_000_000
    rows = [(t0 + i * 10, 44.0 + i * 0.00001, 17.0, 4.0, 500.0) for i in range(5)]
    assert split_drives(rows) == []


def test_drives_endpoint(client, ctx):
    now = int(time.time())
    rows = _drive(now - 3600, 15, 44.0, kmh=80, climb=-200)
    with transaction(ctx.gps._db_path) as conn:
        conn.execute("DELETE FROM gps_fixes")
        conn.executemany(
            "INSERT INTO gps_fixes (created_at, lat, lon, speed_kmh, altitude_m) "
            "VALUES (?, ?, ?, ?, ?)",
            rows,
        )
    data = client.get(f"/api/gps/drives?start={now - 7200}&end={now}").json()
    assert data["totals"]["drives"] == 1 and 19 < data["totals"]["km"] < 21
    assert data["totals"]["descent_m"] >= 190 and data["totals"]["max_kmh"] == 80.0
    assert data["points"] and data["points"][0][2] == 80.0
