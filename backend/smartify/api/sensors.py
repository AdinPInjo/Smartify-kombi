"""Climate (DHT22), water level + battery, GPS and weather."""

from __future__ import annotations

import time
from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from smartify.api.deps import Ctx, User
from smartify.services.climate import history_step
from smartify.services.gps_archive import archive_dir, is_archive_name, list_archives

router = APIRouter(tags=["sensors"])

Hours = Query(24, ge=1, le=24 * 90)


def _since(hours: int) -> int:
    return int(time.time()) - hours * 3600


def _range(start: int | None, end: int | None) -> tuple[int, int]:
    now = int(time.time())
    end = min(end or now, now + 60)
    start = start if start is not None else end - 24 * 3600
    if end - start < 600:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "the range is under 10 minutes")
    if end - start > 400 * 86400:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "the range is over 400 days")
    return start, end


# --- climate -----------------------------------------------------------------


@router.get("/climate")
def climate(ctx: Ctx, _: User) -> dict:
    return {"sensors": [asdict(s) for s in ctx.climate.snapshots()]}


@router.get("/climate/series")
def climate_series(
    ctx: Ctx,
    _: User,
    start: int | None = Query(None, ge=0),
    end: int | None = Query(None, ge=0),
    points: int = Query(600, ge=50, le=2000),
) -> dict:
    """Every climate sensor between ``start`` and ``end`` (unix seconds), downsampled.

    Default: the last 24 hours. Each point is [t, temp avg, min, max, humidity avg, min, max]
    over ``step`` seconds, plus exact stats for the whole range per sensor.
    """
    start, end = _range(start, end)
    step = history_step(end - start, points)
    return {
        "start": start,
        "end": end,
        "step": step,
        "sensors": [
            {
                "sensor": name,
                "points": ctx.climate.series(name, start, end, step),
                "stats": ctx.climate.stats(name, start, end),
            }
            for name in ctx.climate.sensor_names
        ],
    }


@router.get("/climate/{sensor}/history")
def climate_history(sensor: str, ctx: Ctx, _: User, hours: int = Hours) -> dict:
    if sensor not in ctx.climate.sensor_names:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"sensor {sensor} not found")
    return {"sensor": sensor, "points": ctx.climate.history(sensor, _since(hours))}


# --- water + battery ------------------------------------------------------------


class WaterSettingsUpdate(BaseModel):
    method: Literal["voltage", "ratio"] | None = None
    signal_channel: int | None = Field(None, ge=0, le=3)
    supply_channel: int | None = Field(None, ge=0, le=3)
    divider_r_top: float | None = Field(None, gt=0)
    divider_r_bottom: float | None = Field(None, gt=0)
    empty_voltage: float | None = Field(None, ge=0, le=6.144)
    full_voltage: float | None = Field(None, ge=0, le=6.144)
    empty_ratio: float | None = Field(None, gt=0, lt=1)
    full_ratio: float | None = Field(None, gt=0, lt=1)


class CalibrateRequest(BaseModel):
    point: Literal["empty", "full"]


@router.get("/water")
def water(ctx: Ctx, _: User) -> dict:
    return asdict(ctx.water.current())


@router.get("/water/history")
def water_history(ctx: Ctx, _: User, hours: int = Hours) -> dict:
    return {"points": ctx.water.history(_since(hours))}


@router.get("/water/settings")
def water_settings(ctx: Ctx, _: User) -> dict:
    return asdict(ctx.water.settings())


@router.patch("/water/settings")
def update_water_settings(body: WaterSettingsUpdate, ctx: Ctx, _: User) -> dict:
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    return asdict(ctx.water.update_settings(changes))


@router.post("/water/calibrate")
def calibrate_water(body: CalibrateRequest, ctx: Ctx, _: User) -> dict:
    """Use the current reading as the empty or full point (fill/empty the tank first)."""
    return asdict(ctx.water.calibrate(body.point))


# --- GPS -----------------------------------------------------------------------


@router.get("/gps")
def gps(ctx: Ctx, _: User) -> dict:
    state = ctx.gps.state()
    return {
        "status": state.status,
        "fix": asdict(state.fix) if state.fix else None,
        "fix_at": state.fix_at,
        "error": state.error,
        "parked": state.parked,
        "parked_since": state.parked_since,
    }


@router.get("/gps/track")
def gps_track(ctx: Ctx, _: User, hours: int = Hours) -> dict:
    return {"points": ctx.gps.track(_since(hours))}


@router.get("/gps/drives")
def gps_drives(
    ctx: Ctx,
    _: User,
    start: int | None = Query(None, ge=0),
    end: int | None = Query(None, ge=0),
    points: int = Query(600, ge=50, le=2000),
) -> dict:
    """Drives found in the track, plus a speed and altitude profile, for a time range."""
    start, end = _range(start, end)
    step = history_step(end - start, points)
    drives = ctx.gps.drives(start, end)
    moving = sum(d["seconds"] for d in drives)
    km = sum(d["km"] for d in drives)
    return {
        "start": start,
        "end": end,
        "step": step,
        "points": ctx.gps.series(start, end, step),
        "drives": drives,
        "totals": {
            "drives": len(drives),
            "km": round(km, 1),
            "seconds": moving,
            "avg_kmh": round(km / moving * 3600, 1) if moving else None,
            "max_kmh": max((d["max_kmh"] for d in drives), default=None),
            "climb_m": sum(d["climb_m"] for d in drives),
            "descent_m": sum(d["descent_m"] for d in drives),
        },
    }


@router.get("/gps/archive")
def gps_archive_list(ctx: Ctx, _: User) -> dict:
    return {"files": list_archives(ctx.settings.data_dir)}


@router.get("/gps/archive/{name}")
def gps_archive_download(name: str, ctx: Ctx, _: User) -> FileResponse:
    path = archive_dir(ctx.settings.data_dir) / name
    if not is_archive_name(name) or not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "archive not found")
    return FileResponse(path, media_type="application/gpx+xml", filename=f"kombi-{name}")


@router.get("/stops")
def stops(ctx: Ctx, _: User, days: int = Query(365, ge=1, le=3650)) -> dict:
    """Travel log: places the van stood still for an hour or more, newest first."""
    return {"stops": ctx.trips.stops(int(time.time()) - days * 86400)}


@router.get("/gps/distance")
def gps_distance(ctx: Ctx, _: User, days: int = Query(30, ge=1, le=365)) -> dict:
    return {"total_km": ctx.gps.total_distance_km(), "days": ctx.gps.distance_by_day(days)}


# --- energy (Victron) ------------------------------------------------------------


@router.get("/energy")
def energy(ctx: Ctx, _: User) -> dict:
    return {
        **ctx.energy.summary(),
        "devices": [asdict(d) for d in ctx.energy.devices()],
    }


@router.get("/energy/forecast")
def energy_forecast(ctx: Ctx, _: User) -> dict:
    return ctx.alerts.forecast().as_dict()


@router.get("/energy/series")
def energy_series(
    ctx: Ctx,
    _: User,
    start: int | None = Query(None, ge=0),
    end: int | None = Query(None, ge=0),
    points: int = Query(600, ge=50, le=2000),
) -> dict:
    """Battery, solar, alternator and inverter between ``start`` and ``end``, downsampled."""
    start, end = _range(start, end)
    step = history_step(end - start, points)
    return {
        "start": start,
        "end": end,
        "step": step,
        "points": ctx.energy.series(start, end, step),
        "stats": ctx.energy.stats(start, end),
    }


@router.get("/energy/daily")
def energy_daily(ctx: Ctx, _: User, days: int = Query(30, ge=1, le=400)) -> dict:
    """Energy in and out per day (local time of the Pi)."""
    return {"days": ctx.energy.daily(days)}


@router.get("/energy/history")
def energy_history(ctx: Ctx, _: User, hours: int = Hours) -> dict:
    return {"points": ctx.energy.history(_since(hours))}


# --- weather -------------------------------------------------------------------


@router.get("/weather")
def weather(ctx: Ctx, _: User) -> dict:
    return ctx.weather.current()


@router.get("/weather/history")
def weather_history(ctx: Ctx, _: User, hours: int = Hours) -> dict:
    return {"points": ctx.weather.history(_since(hours))}
