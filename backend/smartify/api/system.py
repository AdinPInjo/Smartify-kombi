from __future__ import annotations

import time
from dataclasses import asdict

from fastapi import APIRouter, Query, Request

from smartify import __version__
from smartify.api.deps import Ctx, User, time_range
from smartify.db import connect, current_version
from smartify.services.climate import history_step

router = APIRouter(tags=["system"])


@router.get("/health")
def health(ctx: Ctx, request: Request) -> dict:
    """Public liveness check (no login), for monitoring and the install script."""
    conn = connect(ctx.settings.db_path)
    try:
        schema_version = current_version(conn)
    finally:
        conn.close()
    return {
        "ok": True,
        "version": __version__,
        "hardware": ctx.settings.hardware,
        "schema_version": schema_version,
        "server_time": int(time.time()),
        "setup_required": request.app.state.accounts.setup_required,
    }


@router.get("/system")
def system_status(ctx: Ctx, _: User) -> dict:
    now = ctx.system.now()
    return {
        "version": __version__,
        "hardware": ctx.settings.hardware,
        "uptime_seconds": int(time.time() - ctx.started_at),
        "server_time": int(time.time()),
        "cpu_temperature_c": now["cpu_temp_c"],
        "load_average": now["load_1m"],
        "memory_used_pct": now["memory_used_pct"],
        "disk_free_bytes": now["disk_free_bytes"],
        "disk_total_bytes": now["disk_total_bytes"],
        "database_bytes": now["database_bytes"],
        "throttled": now["throttled"],
        "default_credentials": ctx.accounts.uses_default_password if ctx.accounts else False,
        "workers": [asdict(w.status()) for w in ctx.workers],
        "cloud": asdict(ctx.cloud.status) if ctx.cloud else None,
    }


@router.get("/system/series")
def system_series(
    ctx: Ctx,
    _: User,
    start: int | None = Query(None, ge=0),
    end: int | None = Query(None, ge=0),
    points: int = Query(600, ge=50, le=2000),
) -> dict:
    """Pi health history (recorded every 5 minutes), downsampled, with throttle events."""
    start, end = time_range(start, end)
    step = max(300, history_step(end - start, points))
    return {
        "start": start,
        "end": end,
        "step": step,
        "points": ctx.system.series(start, end, step),
        "events": ctx.system.events(start, end),
    }


@router.get("/logs")
def logs(
    ctx: Ctx,
    _: User,
    limit: int = Query(200, ge=1, le=500),
    level: str = Query("INFO", pattern="^(DEBUG|INFO|WARNING|ERROR)$"),
    after_id: int = 0,
) -> dict:
    return {"logs": ctx.logs.recent(limit, level, after_id)}
