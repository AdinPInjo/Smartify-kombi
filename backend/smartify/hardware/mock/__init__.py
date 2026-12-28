"""Simulated hardware for development and tests (``SMARTIFY_HARDWARE=mock``).

Values change slowly over time so the dashboard looks alive, and relays affect
the simulated cabin: a running heater warms it, a running fan cools it.
"""

from __future__ import annotations

import math
import random
import threading
import time
from collections.abc import Callable
from typing import Any

from smartify.hardware.base import (
    ClimateReading,
    DiscoveredHeater,
    GpsFix,
    HardwareError,
    HeaterLink,
    HeaterStatus,
    InputState,
)
from smartify.hardware.govee import GoveeSensor, GoveeStore, nearby_view


class MockRelayDriver:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.pin_levels: dict[int, bool] = {}
        self.fail_pins: set[int] = set()

    def set_state(self, gpio_pin: int, on: bool, active_low: bool) -> None:
        if gpio_pin in self.fail_pins:
            raise HardwareError(f"simulated failure on GPIO {gpio_pin}")
        with self._lock:
            self.pin_levels[gpio_pin] = on != active_low

    def is_on(self, gpio_pin: int, active_low: bool = False) -> bool:
        with self._lock:
            return self.pin_levels.get(gpio_pin, active_low) != active_low


class MockCabin:
    """Shared simulated environment: cabin temperature reacts to relays."""

    def __init__(self, relays: MockRelayDriver, heater_pin: int | None, fan_pin: int | None):
        self._relays = relays
        self._heater_pin = heater_pin
        self._fan_pin = fan_pin
        self._lock = threading.Lock()
        self._temperature = 12.0
        self._last_update = time.monotonic()

    def temperature(self) -> float:
        with self._lock:
            now = time.monotonic()
            elapsed_min = min((now - self._last_update) / 60.0, 30.0)
            self._last_update = now
            outside = 8.0 + 4.0 * math.sin(time.time() / 3600.0)
            drift = (outside - self._temperature) * 0.05
            if self._heater_pin is not None and self._relays.is_on(self._heater_pin):
                drift += 0.8
            if self._fan_pin is not None and self._relays.is_on(self._fan_pin):
                drift -= 0.3
            self._temperature += drift * elapsed_min
            return self._temperature


class MockClimateSensor:
    def __init__(self, name: str, cabin: MockCabin, offset: float = 0.0, fail_rate: float = 0.05):
        self.name = name
        self._cabin = cabin
        self._offset = offset
        self._fail_rate = fail_rate

    def read(self) -> ClimateReading:
        # DHT22 reads fail now and then on real hardware too.
        if random.random() < self._fail_rate:
            return ClimateReading(self.name, None, None, error="simulated checksum error")
        temperature = self._cabin.temperature() + self._offset + random.uniform(-0.1, 0.1)
        humidity = 55.0 + 10.0 * math.sin(time.time() / 1800.0) + random.uniform(-1, 1)
        return ClimateReading(self.name, round(temperature, 1), round(humidity, 1))


def pack_govee(temperature: float, humidity: float) -> bytes:
    """The three bytes a Govee sensor sends for this reading."""
    value = round(abs(temperature) * 10) * 1000 + round(humidity * 10)
    if temperature < 0:
        value |= 0x800000
    return value.to_bytes(3, "big")


class MockGovee(GoveeStore):
    """Two Govee H5110s next to the simulated van: one in the cabin, one in the fridge."""

    DEVICES = {
        "A4:C1:38:00:31:5E": ("GVH5110_315E", 0.4, 0.0, 88),
        "A4:C1:38:00:7B:21": ("GVH5110_7B21", -10.0, -8.0, 61),
    }

    def __init__(self, cabin: MockCabin | None = None) -> None:
        super().__init__()
        self._cabin = cabin

    def _broadcast(self) -> None:
        base = self._cabin.temperature() if self._cabin is not None else 18.0
        for mac, (name, offset, humid, battery) in self.DEVICES.items():
            temperature = base + offset + random.uniform(-0.1, 0.1)
            humidity = max(0.0, min(99.0, 52.0 + humid + random.uniform(-0.5, 0.5)))
            data = b"\x01\x01" + pack_govee(temperature, humidity) + bytes([battery])
            self.heard(mac, name, {0x0001: data}, -48 - int(abs(offset)))

    def latest(self, mac: str):
        self._broadcast()
        return super().latest(mac)

    def nearby(self):
        self._broadcast()
        return super().nearby()


class MockAnalogReader:
    """Water tank that slowly empties and refills, on a battery that charges and drains.

    Channel 0 = sender signal, channel 1 = battery through a 47k/10k divider.
    The sender output follows the battery voltage, like a real resistive sender:
    signal = battery * ratio, with ratio 0.037 (full) to 0.163 (empty).
    """

    full_ratio = 0.037
    empty_ratio = 0.163
    divider = 10_000 / 57_000

    def battery_voltage(self) -> float:
        return 12.9 + 0.6 * math.sin(time.time() / 5400.0)

    def read_voltages(self, channels: tuple[int, ...]) -> tuple[float, ...]:
        level = 0.5 + 0.5 * math.cos(time.time() / 7200.0)  # 1.0 = full
        battery = self.battery_voltage()
        ratio = self.empty_ratio - level * (self.empty_ratio - self.full_ratio)
        values = {0: battery * ratio, 1: battery * self.divider, 2: 0.0, 3: 0.0}
        return tuple(round(values[ch] + random.uniform(-0.002, 0.002), 4) for ch in channels)


class MockGpsReceiver:
    """Parked van with small position jitter, occasionally driving a loop."""

    def __init__(self, lat: float = 44.2269, lon: float = 17.6658) -> None:
        self._lat = lat
        self._lon = lon

    def read_fix(self, timeout_seconds: float) -> GpsFix | None:
        t = time.time()
        driving = int(t // 600) % 3 == 0  # drive 10 min out of every 30
        if driving:
            angle = t / 300.0
            lat = self._lat + 0.01 * math.sin(angle)
            lon = self._lon + 0.01 * math.cos(angle)
            speed = 45.0 + random.uniform(-5, 5)
            course = (math.degrees(angle) + 90) % 360
        else:
            lat = self._lat + random.uniform(-0.00002, 0.00002)
            lon = self._lon + random.uniform(-0.00002, 0.00002)
            speed, course = 0.0, None
        return GpsFix(lat, lon, speed, course, altitude_m=512.0, satellites=8)

    def close(self) -> None:
        pass


class MockVictronListener:
    """Simulated SmartShunt, SmartSolar MPPT, Orion DC-DC and MultiPlus (VE.Bus).

    Solar follows the time of day; the battery charges in daylight and drains
    at night. Field names match what ``victron-ble`` produces on real devices.
    """

    def __init__(self, interval: float = 3.0) -> None:
        self._interval = interval
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self, on_reading) -> None:
        def loop() -> None:
            while not self._stop.is_set():
                for reading in self.readings():
                    on_reading(reading)
                self._stop.wait(self._interval)

        self._thread = threading.Thread(target=loop, name="mock-victron", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    # Discovery for the setup screen: two simulated devices "nearby".
    _NEARBY = (
        ("C4:3A:BE:00:00:01", "SmartShunt HQ2143SIMUL", "battery_monitor", -61),
        ("C4:3A:BE:00:00:02", "SmartSolar HQ2207SIMUL", "solar_charger", -74),
    )
    error: str | None = None

    def set_devices(self, devices) -> None:
        self.configured = list(devices)

    def discovered(self) -> list:
        from smartify.hardware.base import DiscoveredVictron

        now = int(time.time())
        return [
            DiscoveredVictron(mac, name, kind, rssi, now) for mac, name, kind, rssi in self._NEARBY
        ]

    def check_key(self, mac: str, key: str) -> bool | None:
        """Simulation: any key works except all zeros; unknown MACs were never heard."""
        if mac.upper() not in {m for m, *_ in self._NEARBY}:
            return None
        return key.strip("0") != ""

    @staticmethod
    def readings(now: float | None = None) -> list:
        from smartify.hardware.base import VictronReading

        now = time.time() if now is None else now
        hour = time.localtime(now).tm_hour + time.localtime(now).tm_min / 60
        sun = max(0.0, math.sin((hour - 6) / 14 * math.pi)) if 6 <= hour <= 20 else 0.0
        solar_power = round(380 * sun * (0.8 + 0.2 * random.random()))
        load_amps = 3.5 + 1.5 * random.random()
        battery_current = round(solar_power / 13.4 - load_amps, 2)
        soc = round(55 + 30 * math.sin(now / 21600), 1)
        voltage = round(12.8 + 0.6 * sun + (soc - 50) / 200, 2)
        charge_state = "off" if solar_power < 5 else ("bulk" if soc < 80 else "float")
        driving = int(now // 600) % 3 == 0
        ac_out = round(60 + 40 * random.random())
        return [
            VictronReading(
                "shunt",
                "battery_monitor",
                "SmartShunt 500A/50mV",
                {
                    "voltage": voltage,
                    "current": battery_current,
                    "soc": soc,
                    "consumed_ah": round(-(100 - soc) * 6, 1),
                    "remaining_mins": None
                    if battery_current >= 0
                    else int(soc * 6 / -battery_current * 60),
                    "alarm": "no_alarm",
                    "aux_mode": "starter_voltage",
                    "starter_voltage": 12.6 if not driving else 14.1,
                },
                rssi=-62,
            ),
            VictronReading(
                "solar",
                "solar_charger",
                "SmartSolar MPPT 100|30",
                {
                    "charge_state": charge_state,
                    "charger_error": "no_error",
                    "battery_voltage": voltage,
                    "battery_charging_current": round(solar_power / max(voltage, 1), 1),
                    "solar_power": solar_power,
                    "yield_today": round(380 * min(max(0.0, hour - 6), 14) / 14 * 6 * 0.6),  # Wh
                    "external_device_load": 0.0,
                },
                rssi=-70,
            ),
            VictronReading(
                "orion",
                "dcdc_converter",
                "Orion XS 12|12-50A",
                {
                    "charge_state": "bulk" if driving else "off",
                    "charger_error": "no_error",
                    "input_voltage": 14.1 if driving else 12.6,
                    "output_voltage": 14.2 if driving else voltage,
                    "input_current": 32.0 if driving else 0.0,
                    "output_current": 30.5 if driving else 0.0,
                    "off_reason": "no_reason" if driving else "engine_shutdown",
                },
                rssi=-75,
            ),
            VictronReading(
                "multiplus",
                "inverter_charger",
                "MultiPlus 12|800|35",
                {
                    "device_state": "inverting",
                    "error": 0,
                    "alarm": None,
                    "ac_in_state": "not_connected",
                    "ac_in_power": 0,
                    "ac_out_power": ac_out,
                    "battery_voltage": voltage,
                    "battery_current": round(-ac_out / 12, 1),
                    "battery_temperature": 18,
                    "soc": soc,
                },
                rssi=-68,
            ),
        ]


class MockHeaters:
    """Two simulated diesel heaters nearby. Added ones behave like the real
    thing: self-test, ignition, running; switching off means cooling down first."""

    NEARBY = (
        ("D4:8A:FC:10:20:30", "Air Heater", -61),
        ("C8:47:8C:40:50:60", "Hcalory-HBU1S", -78),
    )
    SELF_TEST, IGNITION, COOLDOWN = 3, 25, 40  # seconds

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._clock = clock
        self._heaters: dict[str, Any] = {}
        self._state: dict[str, dict[str, Any]] = {}

    def start(self) -> None:
        pass

    def stop(self) -> None:
        pass

    def set_heaters(self, heaters: list[Any]) -> None:
        self._heaters = {h.id: h for h in heaters}
        for heater_id in self._heaters:
            self._state.setdefault(
                heater_id,
                {
                    "on": False,
                    "since": 0.0,
                    "mode": "temperature",
                    "target": 20,
                    "level": 5,
                    "cabin": 9.0,
                    "at": self._clock(),
                },
            )

    def discovered(self) -> list[DiscoveredHeater]:
        now = int(self._clock())
        return [DiscoveredHeater(mac, name, rssi, now) for mac, name, rssi in self.NEARBY]

    def _phase(self, s: dict[str, Any]) -> str:
        age = self._clock() - s["since"]
        if s["on"]:
            return (
                "self_test"
                if age < self.SELF_TEST
                else "ignition"
                if age < self.IGNITION
                else "running"
            )
        return "cooldown" if s["since"] and age < self.COOLDOWN else "standby"

    def link(self, heater_id: str) -> HeaterLink:
        s = self._state.get(heater_id)
        if s is None:
            return HeaterLink(False, None, "not set up", None)
        now = self._clock()
        phase = self._phase(s)
        # The cabin warms towards the target while running, cools towards 6 °C otherwise.
        goal = (
            (s["target"] if s["mode"] == "temperature" else 14 + s["level"])
            if phase == "running"
            else 6.0
        )
        s["cabin"] += (goal - s["cabin"]) * min(1.0, (now - s["at"]) / 900)
        s["at"] = now
        status = HeaterStatus(
            running=s["on"],
            phase=phase,
            mode=s["mode"],
            target_temperature=float(s["target"]) if s["mode"] == "temperature" else None,
            level=s["level"],
            cabin_temperature=round(s["cabin"], 1),
            heater_temperature={"running": 120.0, "ignition": 60.0, "cooldown": 70.0}.get(
                phase, round(s["cabin"])
            ),
            voltage=12.8 if phase != "ignition" else 12.1,
            error_code=None,
            error=None,
            co_ppm=None,
            protocol="AA55 (simulated)",
            updated_at=int(now),
        )
        return HeaterLink(True, status, None, int(now))

    def command(self, heater_id: str, command: int, argument: int = 0) -> None:
        from smartify.hardware import heater_protocol as hp

        s = self._state.get(heater_id)
        if s is None:
            raise HardwareError("heater not connected")
        if command == hp.CMD_POWER:
            if bool(argument) != s["on"]:
                s["on"], s["since"] = bool(argument), self._clock()
        elif command == hp.CMD_MODE:
            s["mode"] = "level" if argument == hp.MODE_LEVEL else "temperature"
        elif command == hp.CMD_TEMPERATURE:
            s["target"] = argument
        elif command == hp.CMD_LEVEL:
            s["level"] = argument


class _NoHumidity:
    """A temperature-only probe (DS18B20) built on a simulated sensor."""

    def __init__(self, sensor: MockClimateSensor) -> None:
        self.name = sensor.name
        self._sensor = sensor

    def read(self) -> ClimateReading:
        reading = self._sensor.read()
        return ClimateReading(reading.sensor, reading.temperature_c, None, reading.error)


class MockInput:
    """A door that is opened now and then, or a motion sensor that sees someone."""

    def __init__(self, name: str, kind: str, clock: Callable[[], float] = time.time) -> None:
        self.name = name
        self._kind = kind
        self._clock = clock

    def read(self) -> InputState:
        # Active for 20 s every 5 minutes, so the dashboard shows both states.
        return InputState(active=self._clock() % 300 < 20)


class MockSensorFactory:
    """Sensor drivers for the simulated van."""

    PROBES = ("28-0316a2797a1f", "28-04179cd3e2ff")

    def __init__(self, cabin: MockCabin, govee: GoveeStore | None = None) -> None:
        self._cabin = cabin
        self._govee = govee if govee is not None else MockGovee(cabin)

    def climate(self, config: Any) -> Any:
        if config.kind == "govee":
            return GoveeSensor(config.name, config.config["mac"], self._govee)
        offsets = {"dht22": 0.0, "dht11": 0.3, "bme280": -0.2, "sht31": 0.1, "aht20": 0.2}
        if config.kind == "ds18b20":
            # Probes sit in colder places: the fridge, the water tank, outside.
            offset = -14.0 if config.config.get("rom") == self.PROBES[0] else -6.0
            return _NoHumidity(MockClimateSensor(config.name, self._cabin, offset, fail_rate=0.0))
        offset = offsets.get(config.kind, 0.0) - (6.0 if config.config.get("pin") == 17 else 0.0)
        return MockClimateSensor(config.name, self._cabin, offset)

    def input(self, config: Any) -> MockInput:
        return MockInput(config.name, config.kind)

    def discover(self) -> dict[str, Any]:
        return {
            "onewire": {"enabled": True, "probes": list(self.PROBES)},
            "i2c": {"enabled": True, "addresses": [0x48, 0x76]},
            "govee": nearby_view(self._govee),
        }

    def test(self, kind: str, config: dict[str, Any]) -> dict[str, Any]:
        from smartify.hardware.base import SensorConfig

        probe = SensorConfig("test", "test", kind, config)
        if kind in ("door", "motion"):
            state = self.input(probe).read()
            return {
                "ok": True,
                "text": ("open" if kind == "door" else "motion")
                if state.active
                else ("closed" if kind == "door" else "quiet"),
            }
        if kind in ("gps", "water_tank"):
            return {"ok": True, "text": "simulated: saved, it works after the restart"}
        reading = self.climate(probe).read()
        if not reading.ok:
            reading = self.climate(probe).read()
        humidity = f", {reading.humidity:.0f} %" if reading.humidity is not None else ""
        return {
            "ok": reading.ok,
            "text": f"{reading.temperature_c:.1f} °C{humidity}" if reading.ok else reading.error,
        }
