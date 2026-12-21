from __future__ import annotations

import re
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .egress_proxy import EgressProxy
from .security import SecurityError, validate_target

MAX_GLOBAL_SESSIONS = 4
MAX_USER_SESSIONS = 2
SESSION_IDLE_SECONDS = 15 * 60
MAX_PAGE_TEXT = 12000
MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
MAX_SESSION_FILES = 20
MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024
ALLOWED_DOWNLOAD_EXTENSIONS = {".pdf", ".csv", ".txt", ".docx", ".xlsx", ".png", ".jpg", ".jpeg"}
ALLOWED_UPLOAD_EXTENSIONS = ALLOWED_DOWNLOAD_EXTENSIONS | {".ods"}
SENSITIVE_ACTIONS = {"click", "fill", "select", "download", "upload"}


@dataclass
class BrowserSession:
    session_id: str
    owner_id: str
    driver: Any
    allowed_hosts: list[str]
    ipv4_by_host: dict[str, str]
    directory: Path
    proxy: EgressProxy
    created_at: float = field(default_factory=time.time)
    last_used: float = field(default_factory=time.time)
    lock: threading.RLock = field(default_factory=threading.RLock)
    files: dict[str, Path] = field(default_factory=dict)


class BrowserManager:
    def __init__(self, driver_factory=None):
        self._sessions: dict[str, BrowserSession] = {}
        self._lock = threading.RLock()
        self._driver_factory = driver_factory or self._create_driver

    @staticmethod
    def _create_driver(download_directory: str, proxy_url: str):
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
        from selenium.webdriver.chrome.service import Service

        options = Options()
        options.binary_location = "/usr/bin/chromium"
        options.add_argument("--headless=new")
        options.add_argument("--disable-gpu")
        options.add_argument("--disable-dev-shm-usage")
        options.add_argument("--disable-background-networking")
        options.add_argument("--disable-extensions")
        options.add_argument("--disable-sync")
        options.add_argument("--no-first-run")
        options.add_argument("--no-default-browser-check")
        options.add_argument("--window-size=1280,900")
        options.add_argument("--disable-quic")
        options.add_argument("--proxy-bypass-list=<-loopback>")
        options.add_argument(f"--proxy-server={proxy_url}")
        options.add_argument("--host-resolver-rules=MAP * ~NOTFOUND")
        options.add_experimental_option("prefs", {
            "webrtc.ip_handling_policy": "disable_non_proxied_udp",
            "webrtc.multiple_routes_enabled": False,
            "download.default_directory": download_directory,
            "download.prompt_for_download": False,
            "download.directory_upgrade": True,
            "safebrowsing.enabled": True,
        })
        return webdriver.Chrome(service=Service("/usr/bin/chromedriver"), options=options)

    def create(self, owner_id: str, url: str, allowed_hosts: list[str]) -> dict:
        safe_url, host, ipv4 = validate_target(url, allowed_hosts)
        with self._lock:
            self._reap_locked()
            owned = sum(session.owner_id == owner_id for session in self._sessions.values())
            if len(self._sessions) >= MAX_GLOBAL_SESSIONS or owned >= MAX_USER_SESSIONS:
                raise SecurityError("The browser-session limit has been reached. Close an existing session first.")
            session_id = str(uuid.uuid4())
            directory = Path(tempfile.mkdtemp(prefix="tess-browser-"))
            proxy = EgressProxy(host)
            driver = None
            try:
                proxy_url = proxy.start()
                driver = self._driver_factory(str(directory), proxy_url)
                driver.set_page_load_timeout(20)
                session = BrowserSession(session_id, owner_id, driver, [host], {host: ipv4}, directory, proxy)
                self._sessions[session_id] = session
            except Exception as error:
                proxy.close()
                if driver:
                    try:
                        driver.quit()
                    except Exception:
                        pass
                shutil.rmtree(directory, ignore_errors=True)
                raise RuntimeError("A browser session could not be started.") from error
        try:
            return self.navigate(owner_id, session_id, safe_url)
        except Exception:
            try:
                self.close(owner_id, session_id)
            except Exception:
                pass
            raise

    def _get_owned(self, owner_id: str, session_id: str) -> BrowserSession:
        if not re.fullmatch(r"[0-9a-f-]{36}", session_id or ""):
            raise SecurityError("Browser session was not found.")
        with self._lock:
            session = self._sessions.get(session_id)
            if not session or session.owner_id != owner_id:
                raise SecurityError("Browser session was not found.")
            session.last_used = time.time()
            return session

    def list_for_user(self, owner_id: str) -> list[dict]:
        with self._lock:
            self._reap_locked()
            return [self._status(session) for session in self._sessions.values() if session.owner_id == owner_id]

    def status(self, owner_id: str, session_id: str) -> dict:
        session = self._get_owned(owner_id, session_id)
        with session.lock:
            return self._status(session)

    @staticmethod
    def _status(session: BrowserSession) -> dict:
        try:
            return {
                "sessionId": session.session_id,
                "title": str(session.driver.title or "")[:200],
                "url": f"https://{session.allowed_hosts[0]}/",
                "createdAt": int(session.created_at * 1000),
                "lastUsedAt": int(session.last_used * 1000),
            }
        except Exception:
            return {"sessionId": session.session_id, "title": "Unavailable", "url": "", "createdAt": int(session.created_at * 1000), "lastUsedAt": int(session.last_used * 1000)}

    def navigate(self, owner_id: str, session_id: str, url: str) -> dict:
        session = self._get_owned(owner_id, session_id)
        safe_url, host, ipv4 = validate_target(url, session.allowed_hosts)
        if session.ipv4_by_host.get(host) != ipv4:
            raise SecurityError("The website address changed unexpectedly. Start a new browser session and review its domain first.")
        with session.lock:
            session.driver.get(safe_url)
            final = session.driver.current_url
            _, final_host, _ = validate_target(final, session.allowed_hosts, resolve=False)
            if final_host != host:
                raise SecurityError("Cross-domain redirects are blocked. Open the destination domain explicitly.")
            session.last_used = time.time()
            return self._page_summary(session)

    @staticmethod
    def _page_summary(session: BrowserSession) -> dict:
        title = str(session.driver.title or "")[:200]
        text = str(session.driver.find_element("tag name", "body").text or "")[:MAX_PAGE_TEXT]
        return {"sessionId": session.session_id, "title": title, "url": f"https://{session.allowed_hosts[0]}/", "text": text}

    def read(self, owner_id: str, session_id: str, selector: str = "body") -> dict:
        session = self._get_owned(owner_id, session_id)
        if not isinstance(selector, str) or len(selector) > 300:
            raise SecurityError("The page selector is invalid.")
        with session.lock:
            from selenium.webdriver.common.by import By
            element = session.driver.find_element(By.CSS_SELECTOR, selector)
            session.last_used = time.time()
            return {"title": str(session.driver.title or "")[:200], "url": f"https://{session.allowed_hosts[0]}/", "text": str(element.text or "")[:MAX_PAGE_TEXT]}

    @staticmethod
    def _register_file(session: BrowserSession, file_id: str, path: Path):
        file_size = path.stat().st_size
        current_size = sum(item.stat().st_size for item in session.files.values() if item.is_file())
        if file_size > MAX_DOWNLOAD_BYTES or len(session.files) >= MAX_SESSION_FILES or current_size + file_size > MAX_SESSION_FILE_BYTES:
            path.unlink(missing_ok=True)
            raise SecurityError("This browser session has reached its temporary file limit. Close it and start a new session.")
        session.files[file_id] = path

    def perform(self, owner_id: str, session_id: str, action: str, selector: str = "", value: str = "", approved: bool = False) -> dict:
        session = self._get_owned(owner_id, session_id)
        if action in SENSITIVE_ACTIONS and not approved:
            raise SecurityError("This action requires explicit user approval.")
        with session.lock:
            from selenium.webdriver.common.by import By
            if action == "screenshot":
                file_id = str(uuid.uuid4())
                path = session.directory / f"{file_id}.png"
                if not session.driver.save_screenshot(str(path)):
                    raise RuntimeError("The screenshot could not be captured.")
                self._register_file(session, file_id, path)
                result = {"ok": True, "fileId": file_id, "filename": "page-screenshot.png", "contentType": "image/png"}
            elif action == "extract":
                result = self.read(owner_id, session_id, selector or "body")
            elif action == "scroll":
                amount = max(-2000, min(2000, int(value or 600)))
                session.driver.execute_script("window.scrollBy(0, arguments[0])", amount)
                result = {"ok": True, "scrolledBy": amount}
            elif action in {"click", "fill", "select", "download"}:
                if not selector or len(selector) > 300:
                    raise SecurityError("A valid CSS selector is required for this action.")
                element = session.driver.find_element(By.CSS_SELECTOR, selector)
                if action == "click":
                    element.click()
                    result = {"ok": True, "action": "click", "url": f"https://{session.allowed_hosts[0]}/"}
                elif action == "fill":
                    if str(element.get_attribute("type") or "").lower() in {"password", "file", "hidden"}:
                        raise SecurityError("Password, file, and hidden fields cannot be filled by TESS.")
                    if len(value) > 1000:
                        raise SecurityError("Text to enter is too long.")
                    element.clear()
                    element.send_keys(value)
                    result = {"ok": True, "action": "fill", "fieldUpdated": True}
                elif action == "select":
                    from selenium.webdriver.support.ui import Select
                    if len(value) > 250:
                        raise SecurityError("The selected option is invalid.")
                    Select(element).select_by_visible_text(value)
                    result = {"ok": True, "action": "select", "fieldUpdated": True}
                else:
                    result = self._download(session, element)
            else:
                raise SecurityError("That browser action is not supported.")
            session.last_used = time.time()
            return result

    @staticmethod
    def _download(session: BrowserSession, element) -> dict:
        before = set(session.directory.iterdir())
        element.click()
        deadline = time.time() + 20
        file_path = None
        while time.time() < deadline:
            partials = list(session.directory.glob("*.crdownload"))
            candidates = [path for path in session.directory.iterdir() if path.is_file() and path not in before and path.suffix.lower() != ".crdownload"]
            if candidates and not partials:
                file_path = max(candidates, key=lambda item: item.stat().st_mtime)
                break
            time.sleep(0.2)
        if not file_path or file_path.suffix.lower() not in ALLOWED_DOWNLOAD_EXTENSIONS or file_path.stat().st_size > MAX_DOWNLOAD_BYTES:
            if file_path:
                file_path.unlink(missing_ok=True)
            raise SecurityError("The download did not complete or its file type/size is not allowed.")
        file_id = str(uuid.uuid4())
        display_name = Path(file_path.name).name[:160]
        destination = session.directory / f"{file_id}{file_path.suffix.lower()}"
        file_path.rename(destination)
        BrowserManager._register_file(session, file_id, destination)
        return {"ok": True, "fileId": file_id, "filename": display_name, "size": destination.stat().st_size}

    def upload(self, owner_id: str, session_id: str, filename: str, contents: bytes, selector: str, approved: bool = False) -> dict:
        session = self._get_owned(owner_id, session_id)
        if not approved:
            raise SecurityError("File upload requires explicit user approval.")
        if not isinstance(contents, bytes) or not contents or len(contents) > MAX_DOWNLOAD_BYTES:
            raise SecurityError("The selected file is empty or exceeds the 20 MB limit.")
        if not isinstance(selector, str) or not selector or len(selector) > 300:
            raise SecurityError("A valid file-input selector is required.")
        suffix = Path(filename.replace("\\", "/")).suffix.lower()
        if suffix not in ALLOWED_UPLOAD_EXTENSIONS:
            raise SecurityError("This file type cannot be uploaded through TESS.")
        safe_name = f"{uuid.uuid4()}{suffix}"
        path = session.directory / safe_name
        path.write_bytes(contents)
        try:
            with session.lock:
                from selenium.webdriver.common.by import By
                element = session.driver.find_element(By.CSS_SELECTOR, selector)
                if str(element.get_attribute("type") or "").lower() != "file":
                    raise SecurityError("The target element is not a file input.")
                element.send_keys(str(path))
        finally:
            path.unlink(missing_ok=True)
        return {"ok": True, "action": "upload", "filename": Path(filename.replace("\\", "/")).name}

    def file_for_user(self, owner_id: str, session_id: str, file_id: str) -> Path:
        session = self._get_owned(owner_id, session_id)
        if not re.fullmatch(r"[0-9a-f-]{36}", file_id or ""):
            raise SecurityError("File was not found.")
        path = session.files.get(file_id)
        if not path or not path.is_file() or path.parent != session.directory:
            raise SecurityError("File was not found.")
        return path

    def close(self, owner_id: str, session_id: str) -> bool:
        session = self._get_owned(owner_id, session_id)
        with session.lock:
            try:
                session.driver.quit()
            finally:
                session.proxy.close()
                with self._lock:
                    self._sessions.pop(session_id, None)
                shutil.rmtree(session.directory, ignore_errors=True)
        return True

    def cleanup_expired(self) -> int:
        with self._lock:
            return self._reap_locked()

    def _reap_locked(self) -> int:
        expired = [session for session in self._sessions.values() if time.time() - session.last_used > SESSION_IDLE_SECONDS]
        for session in expired:
            self._sessions.pop(session.session_id, None)
            try:
                session.driver.quit()
            except Exception:
                pass
            session.proxy.close()
            shutil.rmtree(session.directory, ignore_errors=True)
        return len(expired)
