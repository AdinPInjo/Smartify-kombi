"""Raspberry Pi health: what it is now, and a history every 5 minutes.

CPU temperature, load, memory, free disk, database size and the firmware's
throttle flags (under-voltage, frequency capping, throttling, temperature limit).
A weak supply or a hot cabin shows up here long before it crashes the Pi.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import time
from collections.abc import Callable
from pathlib import Path

from smartify.db import transaction

log = logging.getLogger(__name__)

THROTTLE_FLAGS = {
    0: "under_voltage",
    1: "frequency_capped",
    2: "throttled",
    3: "temperature_limit",
}


def cpu_temperature() -> float | None:
    try:
        with open("/sys/class/thermal/thermal_zone0/temp") as f:
            return round(int(f.read().strip()) / 1000, 1)
    except (OSError, ValueError):
        return None


def memory_used_pct() -> float | None:
    try:
        info: dict[str, int] = {}
        with open("/proc/meminfo") as f:
            for line in f:
                key, value = line.split(":", 1)
                info[key] = int(value.split()[0])
        return round((1 - info["MemAvailable"] / info["MemTotal"]) * 100, 1)
    except (OSError, ValueError, KeyError, ZeroDivisionError):
        return None


def throttled() -> int | None:
    """The firmware throttle bits, or None where there is no Raspberry Pi firmware."""
    try:
        out = subprocess.run(
            ["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=3, check=True
        ).stdout
        return int(out.strip().split("=")[1], 16)
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def throttle_view(bits: int | None) -> dict | None:
    if bits is None:
        return None
    return {
        "raw": f"0x{bits:x}",
        "now": [name for bit, name in THROTTLE_FLAGS.items() if bits & (1 << bit)],
        "since_boot": [name for bit, name in THROTTLE_FLAGS.items() if bits & (1 << (bit + 16))],
    }


class SystemHealth:
    def __init__(
        self,
        db_path: Path,
        data_dir: Path,
        db_filename: str,
        clock: Callable[[], float] = time.time,
        read_throttled: Callable[[], int | None] = throttled,
    ) -> None:
        self._db_path = db_path
        self._data_dir = data_dir
        self._db_filename = db_filename
        self._clock = clock
        self._read_throttled = read_throttled
        self._throttled: int | None = None

    def database_bytes(self) -> int:
        return sum(p.stat().st_size for p in self._data_dir.glob(f"{self._db_filename}*"))

    def now(self) -> dict:
        disk = shutil.disk_usage(self._data_dir)
        return {
            "cpu_temp_c": cpu_temperature(),
            "load_1m": round(os.getloadavg()[0], 2) if hasattr(os, "getloadavg") else None,
            "memory_used_pct": memory_used_pct(),
            "disk_free_bytes": disk.free,
            "disk_total_bytes": disk.total,
            "database_bytes": self.database_bytes(),
            "throttled": throttle_view(self._throttled),
        }

    def sample(self) -> None:
        self._throttled = self._read_throttled()
        now = self.now()
        with transaction(self._db_path) as conn:
            conn.execute(
                "INSERT INTO system_samples (cpu_temp_c, load_1m, memory_used_pct, "
                "disk_free_bytes, database_bytes, throttled, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    now["cpu_temp_c"],
                    now["load_1m"],
                    now["memory_used_pct"],
                    now["disk_free_bytes"],
                    now["database_bytes"],
                    self._throttled,
                    int(self._clock()),
                ),
            )

    def series(self, start: int, end: int, step: int) -> list[list]:
        """Per ``step``: [t, temp avg, min, max, load avg, max, memory avg, max,
        disk free min, database max, throttle bits OR-ed (current flags only)]."""
        with transaction(self._db_path) as conn:
            rows = conn.execute(
                "SELECT (created_at / ?) * ? AS t, AVG(cpu_temp_c), MIN(cpu_temp_c), "
                "MAX(cpu_temp_c), AVG(load_1m), MAX(load_1m), AVG(memory_used_pct), "
                "MAX(memory_used_pct), MIN(disk_free_bytes), MAX(database_bytes), "
                "MAX(throttled & 15) FROM system_samples "
                "WHERE created_at >= ? AND created_at < ? GROUP BY t ORDER BY t",
                (step, step, start, end),
            ).fetchall()
        out = []
        for r in rows:
            values = list(r)
            out.append(
                [values[0], *(round(v, 2) if isinstance(v, float) else v for v in values[1:])]
            )
        return out

    def events(self, start: int, end: int) -> list[dict]:
        """Samples where the Pi was under-voltage, capped, throttled or at its temperature limit."""
        with transaction(self._db_path) as conn:
            rows = conn.execute(
                "SELECT created_at, throttled FROM system_samples WHERE created_at >= ? "
                "AND created_at < ? AND throttled & 15 != 0 ORDER BY created_at",
                (start, end),
            ).fetchall()
        return [{"at": r[0], "flags": throttle_view(r[1])["now"]} for r in rows]
