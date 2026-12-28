"""Decode the readings Govee thermo-hygrometers broadcast over Bluetooth.

Govee sensors send temperature, humidity and battery in every advertisement:
no pairing, no connection, no Govee account. Smartify only listens.

Supported (one data format, "packed"):

- H5100, H5101, H5102, H5104, H5105, H5108, H5110, H5174, H5177:
  manufacturer id 0x0001, bytes ``?? ?? T T T B``
- H5072, H5075: manufacturer id 0xEC88, bytes ``?? T T T B ??``

``T T T`` is one 24-bit number: temperature × 10000 + humidity × 10, with the
top bit set below 0 °C. ``B`` is the battery in percent.

Tested with an H5110. The others use the same format (as decoded by the
open-source govee-ble project), but haven't been tried in a van yet.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass

from smartify.hardware.base import ClimateReading

GOVEE_SERVICE_UUID = "0000ec88-0000-1000-8000-00805f9b34fb"

_NAME = re.compile(r"^(?:GVH|GV|Govee_H|Govee_|ihoment_H|Ihoment_H)(5\d{3})", re.IGNORECASE)

_PACKED_0001 = {
    "H5100", "H5101", "H5102", "H5104", "H5105", "H5108", "H5110", "H5174", "H5177"
}  # fmt: skip
_PACKED_EC88 = {"H5072", "H5075"}

SUPPORTED_MODELS = sorted(_PACKED_0001 | _PACKED_EC88)


@dataclass(frozen=True)
class GoveeData:
    model: str
    temperature_c: float
    humidity: float
    battery: int | None


def model_of(name: str | None) -> str | None:
    """'GVH5110_315E' -> 'H5110'; None for names that aren't a Govee sensor."""
    if not name:
        return None
    match = _NAME.match(name.strip())
    return f"H{match.group(1)}" if match else None


def decode_packed(three: bytes) -> tuple[float, float]:
    """Temperature (°C) and humidity (%) from the 24-bit packed value."""
    value = int.from_bytes(three[:3], "big")
    negative = bool(value & 0x800000)
    value &= 0x7FFFFF
    temperature = (value // 1000) / 10
    humidity = (value % 1000) / 10
    return (-temperature if negative else temperature), humidity


def decode(name: str | None, manufacturer_data: dict[int, bytes]) -> GoveeData | None:
    """The reading in one advertisement, or None if it isn't one we understand."""
    model = model_of(name)
    if model is None:
        return None
    if model in _PACKED_0001:
        data = manufacturer_data.get(0x0001)
        offset = 2
    elif model in _PACKED_EC88:
        data = manufacturer_data.get(0xEC88)
        offset = 1
    else:
        return None
    if data is None or len(data) < offset + 4:
        return None
    temperature, humidity = decode_packed(bytes(data[offset : offset + 3]))
    battery = data[offset + 3] & 0x7F
    if not (-40 <= temperature <= 85) or not (0 <= humidity <= 100):
        return None  # a corrupted or different packet: skip it
    return GoveeData(
        model, round(temperature, 1), round(humidity, 1), battery if battery <= 100 else None
    )


def is_govee(name: str | None) -> bool:
    return model_of(name) is not None


STALE_SECONDS = 180
"""Govee sensors broadcast every few seconds; this long without one means trouble."""
NEARBY_SECONDS = 120


@dataclass(frozen=True)
class GoveeSample:
    mac: str
    name: str | None
    model: str | None
    data: GoveeData | None
    rssi: int | None
    seen_at: float


class GoveeStore:
    """The latest broadcast of every Govee sensor nearby (shared by the listener and mocks)."""

    def __init__(self, clock=time.time) -> None:
        self._clock = clock
        self._seen: dict[str, GoveeSample] = {}
        self._names: dict[str, str] = {}
        self.error: str | None = None

    def start(self) -> None:
        """Nothing to start here; the Bluetooth listener overrides this."""

    def stop(self) -> None: ...

    def heard(
        self, mac: str, name: str | None, manufacturer_data: dict[int, bytes], rssi: int | None
    ) -> None:
        mac = mac.upper()
        if name:
            self._names[mac] = name
        name = name or self._names.get(mac)
        if model_of(name) is None:
            return
        data = decode(name, manufacturer_data)
        previous = self._seen.get(mac)
        if data is None and previous is not None and previous.data is not None:
            # An advertisement without readings (e.g. only the name): keep the last reading.
            self._seen[mac] = GoveeSample(
                mac, name, previous.model, previous.data, rssi, previous.seen_at
            )
            return
        self._seen[mac] = GoveeSample(mac, name, model_of(name), data, rssi, self._clock())

    def latest(self, mac: str) -> GoveeSample | None:
        return self._seen.get(mac.upper())

    def nearby(self) -> list[GoveeSample]:
        now = self._clock()
        found = [s for s in list(self._seen.values()) if now - s.seen_at <= NEARBY_SECONDS]
        return sorted(found, key=lambda s: -(s.rssi or -999))

    def reading(self, sensor: str, mac: str) -> ClimateReading:
        sample = self.latest(mac)
        if sample is None or sample.data is None:
            if self.error:
                return ClimateReading(sensor, None, None, error=self.error)
            return ClimateReading(
                sensor, None, None, error="not heard yet: battery in, within about 10 m of the Pi?"
            )
        age = self._clock() - sample.seen_at
        if age > STALE_SECONDS:
            minutes = round(age / 60)
            return ClimateReading(
                sensor,
                None,
                None,
                error=f"no signal for {minutes} min: battery empty, or too far from the Pi?",
            )
        return ClimateReading(sensor, sample.data.temperature_c, sample.data.humidity)


class GoveeSensor:
    """One Govee sensor, read like a wired one."""

    def __init__(self, name: str, mac: str, store: GoveeStore) -> None:
        self.name = name
        self.mac = mac.upper()
        self._store = store

    def read(self) -> ClimateReading:
        return self._store.reading(self.name, self.mac)


def nearby_view(store: GoveeStore) -> list[dict]:
    """Govee sensors heard lately, for the Add sensor wizard."""
    return [
        {
            "mac": s.mac,
            "name": s.name,
            "model": s.model,
            "rssi": s.rssi,
            "temperature_c": s.data.temperature_c if s.data else None,
            "humidity": s.data.humidity if s.data else None,
            "battery": s.data.battery if s.data else None,
            "supported": s.data is not None,
        }
        for s in store.nearby()
    ]
