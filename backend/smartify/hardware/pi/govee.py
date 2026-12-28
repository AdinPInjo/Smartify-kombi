"""Listen for Govee thermometer advertisements with BlueZ (via bleak).

Starts on demand: when a Govee sensor is added, or while the Sensors tab
searches for one. A van without these sensors never scans. Once running it
keeps listening in its own thread and retries every 30 seconds if Bluetooth
is unavailable, like the Victron listener (hardware/pi/victron.py).
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from smartify.hardware.base import ClimateReading, HardwareError
from smartify.hardware.govee import GoveeReading, model_of, reading_from

log = logging.getLogger(__name__)

_RETRY_SECONDS = 30
SILENT_AFTER_SECONDS = 180
"""No advertisement for this long: the sensor counts as not heard (it sends every few seconds)."""


@dataclass(frozen=True)
class HeardSensor:
    mac: str
    name: str | None
    model: str
    reading: GoveeReading
    rssi: int | None
    seen_at: float


def _explain(exc: Exception) -> str:
    text = str(exc)
    if "POWERED_OFF" in text or "No powered Bluetooth" in text:
        return (
            "Bluetooth is switched off on the Pi. Turn it on once with: "
            "sudo rfkill unblock bluetooth && bluetoothctl power on"
        )
    if "NO_BLUETOOTH" in text or "No Bluetooth adapters" in text:
        return "This Pi has no Bluetooth adapter (or it is disabled in /boot/firmware/config.txt)."
    if "org.bluez" in text or "ServiceUnknown" in text:
        return (
            "The Bluetooth service is not running. "
            "Start it with: sudo systemctl enable --now bluetooth"
        )
    return f"Bluetooth not available: {text}"


class BleGoveeListener:
    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        try:
            import bleak  # noqa: F401
        except ImportError as exc:  # pragma: no cover - depends on the Pi
            raise HardwareError(
                "Bluetooth sensors need the 'pi' extras: pip install 'smartify-kombi[pi]'"
            ) from exc
        self._clock = clock
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop: asyncio.Event | None = None
        self._heard: dict[str, HeardSensor] = {}
        self._models: dict[str, tuple[str, str | None]] = {}
        """MAC -> (model, Bluetooth name). The name is not in every advertisement."""
        self._scan_error: str | None = None

    # --- what was heard -----------------------------------------------------------------

    @property
    def error(self) -> str | None:
        return self._scan_error

    def remember(self, mac: str, model: str) -> None:
        """A saved sensor: decode it from the first advertisement, before its name arrives."""
        self._models.setdefault(mac.upper(), (model, None))

    def latest(self, mac: str) -> HeardSensor | None:
        return self._heard.get(mac.upper())

    def nearby(self) -> list[HeardSensor]:
        now = self._clock()
        fresh = [s for s in list(self._heard.values()) if now - s.seen_at < 120]
        return sorted(fresh, key=lambda s: -(s.rssi or -999))

    def heard(
        self, mac: str, name: str | None, manufacturer_data: dict[int, bytes], rssi: int | None
    ) -> None:
        """One advertisement (called by the scanner; also how the tests feed it)."""
        mac = mac.upper()
        model = model_of(name)
        if model is not None:
            self._models[mac] = (model, name)
        known = self._models.get(mac)
        if known is None:
            return
        reading = reading_from(manufacturer_data)
        if reading is None:
            return
        self._heard[mac] = HeardSensor(mac, known[1], known[0], reading, rssi, self._clock())

    # --- the scanner --------------------------------------------------------------------

    def ensure_running(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._thread = threading.Thread(target=self._run, name="govee-ble", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        if self._loop is not None and self._stop is not None:
            try:
                self._loop.call_soon_threadsafe(self._stop.set)
            except RuntimeError:  # loop already closed
                pass
        if self._thread is not None:
            self._thread.join(timeout=5)

    def _run(self) -> None:
        self._loop = asyncio.new_event_loop()
        try:
            self._loop.run_until_complete(self._scan_forever())
        finally:
            self._loop.close()

    async def _scan_forever(self) -> None:
        from bleak import BleakScanner

        self._stop = asyncio.Event()

        def detected(device: Any, advertisement: Any) -> None:
            self.heard(
                device.address,
                advertisement.local_name or device.name,
                advertisement.manufacturer_data,
                advertisement.rssi,
            )

        while not self._stop.is_set():
            try:
                async with BleakScanner(detection_callback=detected):
                    self._scan_error = None
                    log.info("Listening for Bluetooth temperature sensors")
                    await self._stop.wait()
            except Exception as exc:  # noqa: BLE001 - adapter off, BlueZ restarting, ...
                self._scan_error = _explain(exc)
                log.error("Bluetooth scan failed (%s), retrying in %d s", exc, _RETRY_SECONDS)
                try:
                    await asyncio.wait_for(self._stop.wait(), _RETRY_SECONDS)
                except TimeoutError:
                    pass


class GoveeSensor:
    """A climate sensor whose readings arrive by themselves: ``read`` returns the latest."""

    def __init__(
        self,
        name: str,
        mac: str,
        listener: BleGoveeListener,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.name = name
        self.mac = mac.upper()
        self._listener = listener
        self._clock = clock

    def read(self) -> ClimateReading:
        if self._listener.error:
            return ClimateReading(self.name, None, None, error=self._listener.error)
        heard = self._listener.latest(self.mac)
        if heard is None:
            return ClimateReading(
                self.name, None, None, error="not heard over Bluetooth yet (battery? too far?)"
            )
        age = self._clock() - heard.seen_at
        if age > SILENT_AFTER_SECONDS:
            return ClimateReading(
                self.name,
                None,
                None,
                error=f"no Bluetooth signal for {int(age // 60)} min (battery? too far?)",
            )
        if heard.reading.fault:
            return ClimateReading(self.name, None, None, error="the sensor reports a fault")
        return ClimateReading(self.name, heard.reading.temperature_c, heard.reading.humidity)
