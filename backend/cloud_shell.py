"""Managed-shell-only cloud preparation boundary. No network or browser access."""
from __future__ import annotations
import hmac
from ipaddress import ip_address
from pathlib import Path
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from .cloud_snapshot import PreparationError, prepare_snapshot

PATH = "/api/_shell/cloud/prepare"

def install_cloud_snapshot_route(app, token: str, database_path: Path | None):
    if not token:
        return
    async def authorize(request: Request):
        try:
            peer = ip_address(request.client.host) if request.client else None
        except ValueError:
            peer = None
        if (peer is None or not peer.is_loopback or request.headers.get("origin") is not None
            or any(h in request.headers for h in ("forwarded", "x-forwarded-for", "x-real-ip"))
            or not hmac.compare_digest(request.headers.get("x-manadj-shell-token", ""), token)):
            raise HTTPException(403, "Managed shell authorization required")
        # No renderer-provided paths, tables, settings, payload or arbitrary options.
        if request.headers.get("content-length") not in (None, "0") or request.headers.get("transfer-encoding"):
            raise HTTPException(400, "Preparation takes no body")
        async for chunk in request.stream():
            if chunk:
                raise HTTPException(400, "Preparation takes no body")
        if database_path is None:
            raise HTTPException(409, "Personal SQLite source required")
    async def prepare(request: Request):
        await authorize(request)
        try:
            value = await run_in_threadpool(prepare_snapshot, database_path)
        except PreparationError as error:
            # Codes only, no raw labels, paths, SQLite errors or data values.
            return JSONResponse({"error": str(error)}, status_code=409,
                headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
        return JSONResponse(value, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
    app.add_api_route(PATH, prepare, methods=["POST"], include_in_schema=False)

    # Only the managed main process can request active audio by content hash.
    active = {}

    async def catalog(request: Request):
        from .portable_library import portable_library
        nonlocal active
        await authorize(request)
        snapshot, paths, _ = await run_in_threadpool(portable_library, database_path)
        active = paths
        return JSONResponse(snapshot, headers={"Cache-Control": "no-store"})

    async def audio(request: Request, digest: str):
        from fastapi.responses import FileResponse
        await authorize(request)
        if digest not in active:
            raise HTTPException(404)
        return FileResponse(active[digest], media_type="application/octet-stream",
                            headers={"Cache-Control": "no-store"})

    app.add_api_route("/api/_shell/cloud/catalog", catalog, methods=["POST"], include_in_schema=False)
    app.add_api_route("/api/_shell/cloud/audio/{digest}", audio, methods=["POST"], include_in_schema=False)

    async def guest(request: Request):
        from .guest_library import install_managed
        await authorize(request)
        try:
            return await run_in_threadpool(install_managed, database_path)
        except (OSError, ValueError) as exc:
            raise HTTPException(409, "Check the download and use an empty library") from exc

    app.add_api_route("/api/_shell/cloud/guest", guest, methods=["POST"], include_in_schema=False)
