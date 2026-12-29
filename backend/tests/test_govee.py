"""Govee Bluetooth thermo-hygrometers: decoding, staleness, adding them in the dashboard."""

from __future__ import annotations

import pytest

from smartify.hardware.govee import GoveeSensor, GoveeStore, decode, decode_packed, model_of
from smartify.hardware.mock import pack_govee

# Recorded from a real H5110 next to the Pi (manufacturer id 0x0001).
H5110_PACKETS = [
    ("0101039f9764", 23.7, 46.3, 100),
    ("0101039baf64", 23.6, 46.3, 100),
    ("01010397d964", 23.5, 48.1, 100),
]


@pytest.mark.parametrize(("raw", "temperature", "humidity", "battery"), H5110_PACKETS)
def test_real_h5110_packets(raw, temperature, humidity, battery):
    data = decode("GVH5110_315E", {0x0001: bytes.fromhex(raw)})
    assert data is not None and data.model == "H5110"
    assert (data.temperature_c, data.humidity, data.battery) == (temperature, humidity, battery)


def test_below_zero_and_h5075():
    assert decode_packed(pack_govee(-7.3, 81.2)) == (-7.3, 81.2)
    raw = b"\x00" + pack_govee(4.5, 66.0) + bytes([57, 0])
    data = decode("GVH5075_1A2B", {0xEC88: raw})
    assert data is not None and (data.temperature_c, data.humidity, data.battery) == (4.5, 66.0, 57)


def test_other_devices_are_ignored():
    assert model_of("GVH5110_315E") == "H5110"
    assert model_of("Govee_H5074_1234") == "H5074"
    assert model_of("SmartShunt HQ2142") is None and model_of(None) is None
    # The Nokia manufacturer id without a Govee name: not ours.
    assert decode("Phone", {0x0001: bytes.fromhex("0101039f9764")}) is None
    # A Govee model with another data format: heard, but not decoded.
    assert decode("Govee_H5074_1234", {0xEC88: b"\x00" * 7}) is None


def test_reading_goes_stale_and_keeps_the_name():
    now = [1000.0]
    store = GoveeStore(clock=lambda: now[0])
    sensor = GoveeSensor("cabin", "cd:1c:46:06:31:5e", store)
    assert "not heard yet" in sensor.read().error

    store.heard("CD:1C:46:06:31:5E", "GVH5110_315E", {0x0001: bytes.fromhex("0101039f9764")}, -40)
    assert (sensor.read().temperature_c, sensor.read().humidity) == (23.7, 46.3)
    # Later advertisements may come without the name: still recognised.
    now[0] += 10
    store.heard("CD:1C:46:06:31:5E", None, {0x0001: bytes.fromhex("0101039baf64")}, -45)
    assert sensor.read().temperature_c == 23.6

    now[0] += 600
    reading = sensor.read()
    assert not reading.ok and "no signal for 10 min" in reading.error
    assert store.nearby() == []


def test_add_govee_sensors_in_the_dashboard(client, ctx):
    nearby = client.get("/api/sensors/discover").json()["govee"]
    assert len(nearby) == 2 and all(g["supported"] and g["model"] == "H5110" for g in nearby)
    mac = nearby[0]["mac"]

    tried = client.post("/api/sensors/test", json={"kind": "govee", "config": {"mac": mac}}).json()
    assert tried["ok"] and "°C" in tried["text"] and "%" in tried["text"]

    added = client.post(
        "/api/sensors",
        json={"name": "cabin", "kind": "govee", "config": {"mac": mac.lower(), "model": "H5110"}},
    )
    assert added.status_code == 201, added.text
    assert added.json()["config"] == {"mac": mac, "model": "H5110"}
    assert "cabin" in ctx.climate.sensor_names  # live, no restart
    for _ in range(4):
        ctx.climate.sample()
    status = next(s for s in client.get("/api/sensors").json()["sensors"] if s["name"] == "cabin")
    assert status["status"]["ok"] and "battery 88 %" in status["status"]["text"]
    assert client.get("/api/sensors").json()["restart_required"] is False

    sensor_id = added.json()["id"]
    diag = client.get(f"/api/sensors/{sensor_id}/diagnostics").json()
    assert diag["bluetooth"]["battery"] == 88 and any("dBm" in h for h in diag["hints"])

    again = {"name": "cabin_2", "kind": "govee", "config": {"mac": mac}}
    assert client.post("/api/sensors", json=again).status_code == 409
    bad = {"name": "fridge", "kind": "govee", "config": {"mac": "nope"}}
    assert client.post("/api/sensors", json=bad).status_code == 422
    second = {"name": "fridge", "kind": "govee", "config": {"mac": nearby[1]["mac"]}}
    assert client.post("/api/sensors", json=second).status_code == 201

    renamed = client.patch(f"/api/sensors/{sensor_id}", json={"name": "porch"})
    assert renamed.status_code == 200, renamed.text
    # The demo van already has an "outside": names stay unique.
    taken = client.patch(f"/api/sensors/{sensor_id}", json={"name": "outside"})
    assert taken.status_code == 409
    assert renamed.json()["config"]["mac"] == mac  # still the same sensor
    assert "porch" in ctx.climate.sensor_names and "cabin" not in ctx.climate.sensor_names


def test_battery_on_climate_and_low_battery_alert(client, ctx, monkeypatch):
    from smartify.hardware.mock import MockGovee

    client.post(
        "/api/sensors",
        json={"name": "cabin", "kind": "govee", "config": {"mac": "A4:C1:38:00:31:5E"}},
    )
    wireless = ctx.wireless()["cabin"]
    assert wireless["battery"] == 88 and wireless["model"] == "H5110" and wireless["rssi"] < 0

    # Battery runs down: the alert fires after the confirm time, and clears from 25 %.
    sent = []
    monkeypatch.setattr(ctx.notifications, "notify", lambda key, title, *a, **k: sent.append(title))
    alerts = ctx.alerts
    clock = [1_000_000.0]
    monkeypatch.setattr(alerts, "_clock", lambda: clock[0])
    settings = ctx.notifications.settings()

    def battery(percent):
        name, offset, humid, _ = MockGovee.DEVICES["A4:C1:38:00:31:5E"]
        monkeypatch.setitem(MockGovee.DEVICES, "A4:C1:38:00:31:5E", (name, offset, humid, percent))

    battery(18)
    alerts._faults(settings)
    clock[0] += 400
    alerts._faults(settings)
    assert "Sensor 'cabin' battery low" in sent
    assert alerts.is_active("sensor_battery:cabin")
    battery(22)  # between the thresholds: stays active
    alerts._faults(settings)
    assert alerts.is_active("sensor_battery:cabin")
    battery(30)
    alerts._faults(settings)
    assert not alerts.is_active("sensor_battery:cabin")
