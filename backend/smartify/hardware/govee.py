"""Govee Bluetooth thermometer/hygrometers (H5100 and its relatives).

These sensors broadcast their reading every few seconds in a plain,
unencrypted advertisement: no pairing, no app, no gateway. The Pi only listens.

The manufacturer data is 6 bytes (8 on the H5108)::

    00 01 | TT TT TT | BB
            ^^^^^^^^   ^^ battery in percent (bit 7: sensor error)
            temperature and humidity packed into one 24-bit number:
            bit 23 = below zero, the rest = temperature * 10000 + humidity * 10

e.g. 0x03 0x5E 0x4E = 220750 -> 22.0 °C, 75.0 %.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MODELS = (
    "H5100",
    "H5101",
    "H5102",
    "H5103",
    "H5104",
    "H5105",
    "H5108",
    "H5110",
    "H5174",
    "H5177",
)
"""Models that share this format (the Bluetooth name contains the model, e.g. GVH5100_1A2B)."""

APPLE_COMPANY_ID = 0x004C
"""The sensors also send an iBeacon frame under Apple's id: not a reading."""

MAC = re.compile(r"^([0-9A-F]{2}:){5}[0-9A-F]{2}$")


@dataclass(frozen=True)
class GoveeReading:
    temperature_c: float
    humidity: float
    battery: int
    fault: bool
    """The sensor itself reports a broken measuring element."""


def model_of(name: str | None) -> str | None:
    """The model in a Bluetooth name, or None if it is not one of these sensors."""
    if not name:
        return None
    upper = name.upper()
    return next((model for model in MODELS if model in upper), None)


def decode(data: bytes) -> GoveeReading | None:
    """Decode one manufacturer-data payload (without the company id). None: not a reading."""
    if len(data) not in (6, 8):
        return None
    packed = int.from_bytes(data[2:5], "big")
    value = packed & 0x7FFFFF
    temperature = (value // 1000) / 10
    if packed & 0x800000:
        temperature = -temperature
    humidity = (value % 1000) / 10
    return GoveeReading(temperature, humidity, data[5] & 0x7F, bool(data[5] & 0x80))


def reading_from(manufacturer_data: dict[int, bytes]) -> GoveeReading | None:
    """The reading in an advertisement's manufacturer data, if there is one."""
    for company, data in manufacturer_data.items():
        if company == APPLE_COMPANY_ID:
            continue
        reading = decode(bytes(data))
        if reading is not None:
            return reading
    return None
