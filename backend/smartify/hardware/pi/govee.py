"""Listen for Govee thermo-hygrometers with BlueZ (via bleak).

Like the Victron listener: its own asyncio loop in a background thread,
passive listening only, retries every 30 seconds if Bluetooth is unavailable.
The climate service reads the latest broadcast through :class:`GoveeSensor`.
"""

from __future__ import annotations

import asyncio
import logging
import threading

from smartify.hardware.base import HardwareError
from smartify.hardware.govee import GoveeStore
from smartify.hardware.pi.victron import _explain

log = logging.getLogger(__name__)

_RETRY_SECONDS = 30


class BleGoveeListener(GoveeStore):
    """Listens all the time, so new sensors show up while you add them."""

    def __init__(self) -> None:
        try:
            import bleak  # noqa: F401
        except ImportError as exc:  # pragma: no cover - depends on the Pi
            raise HardwareError(
                "Govee sensors need the 'pi' extras: pip install 'smartify-kombi[pi]'"
            ) from exc
        super().__init__()
        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop: asyncio.Event | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="govee-ble", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._loop is not None and self._stop is not None:
            self._loop.call_soon_threadsafe(self._stop.set)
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

        def detected(device, advertisement) -> None:
            try:
                self.heard(
                    device.address,
                    advertisement.local_name or device.name,
                    {k: bytes(v) for k, v in advertisement.manufacturer_data.items()},
                    advertisement.rssi,
                )
            except Exception:  # noqa: BLE001 - one odd packet must not stop listening
                log.debug("Could not read a Govee advertisement", exc_info=True)

        while not self._stop.is_set():
            try:
                async with BleakScanner(detection_callback=detected):
                    self.error = None
                    log.info("Listening for Govee sensors")
                    await self._stop.wait()
            except Exception as exc:
                self.error = _explain(exc)
                log.error("Bluetooth scan failed (%s), retrying in %d s", exc, _RETRY_SECONDS)
                try:
                    await asyncio.wait_for(self._stop.wait(), _RETRY_SECONDS)
                except TimeoutError:
                    pass
