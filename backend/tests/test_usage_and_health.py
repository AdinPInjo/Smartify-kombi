"""Switch usage from relay events, and the Pi health history."""

from __future__ import annotations

import time

from smartify.db import transaction
from smartify.services.relays import on_intervals
from smartify.services.system_health import throttle_view


def test_on_intervals():
    events = [(110, "off", "rule", None), (200, "on", "manual", "x"), (260, "off", "manual", None),
              (300, "on", "schedule", None)]  # fmt: skip
    periods = on_intervals("on", events, 100, 400)
    assert [(p["on"], p["off"], p["open"]) for p in periods] == [
        (100, 110, False),
        (200, 260, False),
        (300, 400, True),
    ]
    assert periods[1]["source"] == "manual"
    assert on_intervals(None, [], 0, 100) == []


def test_relay_usage_endpoint(client, ctx):
    relay = ctx.relays.list()[0]
    now = int(time.time())
    start = now - 3600
    with transaction(ctx.relays._db_path) as conn:
        conn.execute("DELETE FROM relay_events WHERE relay_id = ?", (relay.id,))
        rows = [
            (start - 100, "on", "rule"),  # already on when the range starts
            (start + 600, "off", "rule"),
            (start + 1200, "on", "manual"),
            (start + 2100, "off", "manual"),
        ]
        conn.executemany(
            "INSERT INTO relay_events (relay_id, source, new_state, created_at) "
            "VALUES (?, ?, ?, ?)",
            [(relay.id, source, state, at) for at, state, source in rows],
        )
    data = client.get(f"/api/relays/{relay.id}/usage?start={start}&end={now}").json()
    assert data["on_seconds"] == 1500 and data["switched_on"] == 1
    assert data["longest_on_seconds"] == 900 and data["duty_pct"] == round(1500 / 3600 * 100, 1)
    assert data["by_source"] == {"before": 600, "manual": 900}
    assert client.get(f"/api/relays/nope/usage?start={start}&end={now}").status_code == 404


def test_throttle_view():
    view = throttle_view(0xD0000)
    assert view["now"] == [] and view["since_boot"] == [
        "under_voltage",
        "throttled",
        "temperature_limit",
    ]
    assert throttle_view(0x5)["now"] == ["under_voltage", "throttled"]
    assert throttle_view(None) is None


def test_system_history(client, ctx):
    ctx.system._read_throttled = lambda: 0x50005
    ctx.system.sample()
    now = int(time.time())
    data = client.get(f"/api/system/series?start={now - 3600}&end={now + 60}").json()
    assert data["step"] >= 300 and len(data["points"]) == 1
    assert data["points"][0][10] == 5
    assert data["events"][0]["flags"] == ["under_voltage", "throttled"]
    status = client.get("/api/system").json()
    assert status["throttled"]["since_boot"] == ["under_voltage", "throttled"]
    assert "memory_used_pct" in status
