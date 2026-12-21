from __future__ import annotations

import asyncio
import os
import threading
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .browser_manager import BrowserManager
from .security import SecurityError, verify_assertion

manager = BrowserManager()
_seen_assertions: dict[str, int] = {}
_request_times: dict[str, list[float]] = {}
_auth_lock = threading.Lock()


class CreateSession(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    allowed_hosts: list[str] = Field(alias="allowedHosts", max_length=10)


class NavigateRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)


class ActionRequest(BaseModel):
    action: str = Field(min_length=1, max_length=20)
    selector: str = Field(default="", max_length=300)
    value: str = Field(default="", max_length=1000)


async def authenticate(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    try:
        claims = verify_assertion(authorization[7:])
    except SecurityError as error:
        raise HTTPException(status_code=401, detail=str(error)) from error
    now = int(time.time())
    with _auth_lock:
        for jti, expires_at in list(_seen_assertions.items()):
            if expires_at <= now:
                _seen_assertions.pop(jti, None)
        if claims["jti"] in _seen_assertions:
            raise HTTPException(status_code=401, detail="Service assertion was already used.")
        _seen_assertions[claims["jti"]] = claims["exp"]
        times = [stamp for stamp in _request_times.get(claims["sub"], []) if now - stamp < 60]
        if len(times) >= 60:
            raise HTTPException(status_code=429, detail="Automation request limit reached.")
        times.append(now)
        _request_times[claims["sub"]] = times
        if len(_request_times) > 2000:
            _request_times.pop(next(iter(_request_times)))
    return claims


@asynccontextmanager
async def lifespan(_app: FastAPI):
    async def cleanup_loop():
        while True:
            await asyncio.sleep(30)
            manager.cleanup_expired()

    task = asyncio.create_task(cleanup_loop())
    try:
        yield
    finally:
        task.cancel()
        for session in list(manager._sessions.values()):
            try:
                manager.close(session.owner_id, session.session_id)
            except Exception:
                pass


app = FastAPI(title="TaskFlow TESS Browser Automation", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def protect_responses(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store, max-age=0"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    return response


@app.get("/health")
def health():
    return {"ok": True, "configured": len(os.getenv("TESS_BROWSER_AUTOMATION_SECRET", "")) >= 32}


@app.post("/sessions")
def create_session(body: CreateSession, claims: dict = Depends(authenticate)):
    try:
        return manager.create(claims["sub"], body.url, body.allowed_hosts)
    except SecurityError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail="A browser session could not be started.") from error


@app.get("/sessions")
def list_sessions(claims: dict = Depends(authenticate)):
    return {"sessions": manager.list_for_user(claims["sub"])}


@app.get("/sessions/{session_id}/status")
def session_status(session_id: str, claims: dict = Depends(authenticate)):
    try:
        return manager.status(claims["sub"], session_id)
    except SecurityError as error:
        raise HTTPException(status_code=404, detail="Browser session was not found.") from error


@app.post("/sessions/{session_id}/navigate")
def navigate(session_id: str, body: NavigateRequest, claims: dict = Depends(authenticate)):
    try:
        return manager.navigate(claims["sub"], session_id, body.url)
    except SecurityError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail="Navigation failed.") from error


@app.post("/sessions/{session_id}/actions")
def action(session_id: str, body: ActionRequest, claims: dict = Depends(authenticate)):
    try:
        return manager.perform(claims["sub"], session_id, body.action, body.selector, body.value, claims.get("approved") is True)
    except SecurityError as error:
        raise HTTPException(status_code=403 if "approval" in str(error).lower() else 400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail="The browser action failed.") from error


@app.post("/sessions/{session_id}/upload")
async def upload(session_id: str, selector: str = Form(...), file: UploadFile = File(...), claims: dict = Depends(authenticate)):
    try:
        contents = await file.read(20 * 1024 * 1024 + 1)
        return manager.upload(claims["sub"], session_id, file.filename or "upload", contents, selector, claims.get("approved") is True)
    except SecurityError as error:
        raise HTTPException(status_code=403 if "approval" in str(error).lower() else 400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail="The file upload failed.") from error
    finally:
        await file.close()


@app.get("/sessions/{session_id}/files/{file_id}")
def get_file(session_id: str, file_id: str, claims: dict = Depends(authenticate)):
    try:
        path = manager.file_for_user(claims["sub"], session_id, file_id)
        media_type = "image/png" if path.suffix == ".png" else "application/octet-stream"
        return FileResponse(path, filename=path.name, media_type=media_type, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
    except SecurityError as error:
        raise HTTPException(status_code=404, detail="File was not found.") from error


@app.delete("/sessions/{session_id}")
def close_session(session_id: str, claims: dict = Depends(authenticate)):
    try:
        manager.close(claims["sub"], session_id)
        return {"ok": True, "sessionId": session_id}
    except SecurityError as error:
        raise HTTPException(status_code=404, detail="Browser session was not found.") from error
