from __future__ import annotations

import selectors
import socket
import socketserver
import threading

from .security import SecurityError, validate_target

MAX_SESSION_NETWORK_BYTES = 100 * 1024 * 1024


class _ProxyServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address, allowed_host):
        self.allowed_host = allowed_host
        self._connection_slots = threading.BoundedSemaphore(16)
        self._byte_lock = threading.Lock()
        self._bytes_transferred = 0
        super().__init__(address, _ConnectHandler)

    def consume_bytes(self, amount: int) -> bool:
        with self._byte_lock:
            if self._bytes_transferred + amount > MAX_SESSION_NETWORK_BYTES:
                return False
            self._bytes_transferred += amount
            return True

    def process_request(self, request, client_address):
        if not self._connection_slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._connection_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._connection_slots.release()


class _ConnectHandler(socketserver.BaseRequestHandler):
    def handle(self):
        request = self.request.makefile("rb")
        try:
            first_line = request.readline(8192).decode("latin-1").strip()
            parts = first_line.split(" ")
            if len(parts) != 3 or parts[0].upper() != "CONNECT":
                self._reply(403, "Only approved HTTPS connections are allowed")
                return
            authority = parts[1]
            host, separator, port_text = authority.rpartition(":")
            if not separator or not port_text.isdigit() or int(port_text) != 443:
                self._reply(403, "Only standard HTTPS connections are allowed")
                return
            host = host.strip("[]").lower().rstrip(".")
            if host != self.server.allowed_host:
                self._reply(403, "This destination is not allowlisted")
                return
            while True:
                line = request.readline(8192)
                if not line or line in {b"\r\n", b"\n"}:
                    break
            _, checked_host, address = validate_target(f"https://{host}/", [self.server.allowed_host])
            if checked_host != host:
                self._reply(403, "This destination is not allowlisted")
                return
            upstream = socket.create_connection((address, 443), timeout=10)
            try:
                self.request.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                self._relay(upstream)
            finally:
                upstream.close()
        except (OSError, UnicodeError, SecurityError, ValueError):
            self._reply(403, "The requested network destination was blocked")
        finally:
            request.close()

    def _reply(self, status: int, message: str):
        try:
            text = message.encode("ascii", "replace")[:200]
            self.request.sendall(b"HTTP/1.1 " + str(status).encode() + b" Blocked\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: " + str(len(text)).encode() + b"\r\n\r\n" + text)
        except OSError:
            pass

    def _relay(self, upstream: socket.socket):
        self.request.setblocking(False)
        upstream.setblocking(False)
        with selectors.DefaultSelector() as selector:
            selector.register(self.request, selectors.EVENT_READ, upstream)
            selector.register(upstream, selectors.EVENT_READ, self.request)
            while True:
                events = selector.select(timeout=60)
                if not events:
                    return
                for key, _ in events:
                    try:
                        data = key.fileobj.recv(32768)
                        if not data:
                            return
                        if not self.server.consume_bytes(len(data)):
                            return
                        key.data.sendall(data)
                    except OSError:
                        return


class EgressProxy:
    def __init__(self, allowed_host: str):
        self.allowed_host = allowed_host
        self.server = None
        self.thread = None

    def start(self) -> str:
        self.server = _ProxyServer(("127.0.0.1", 0), self.allowed_host)
        self.thread = threading.Thread(target=self.server.serve_forever, name="tess-egress-proxy", daemon=True)
        self.thread.start()
        host, port = self.server.server_address
        return f"http://{host}:{port}"

    def close(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.server = None
        if self.thread:
            self.thread.join(timeout=2)
            self.thread = None
