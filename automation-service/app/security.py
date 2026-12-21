from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import os
import socket
import time
from urllib.parse import urlsplit, urlunsplit


class SecurityError(ValueError):
    pass


def _decode_segment(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def verify_assertion(token: str, secret: str | None = None, now: int | None = None) -> dict:
    key = (secret if secret is not None else os.getenv("TESS_BROWSER_AUTOMATION_SECRET", "")).encode()
    if len(key) < 32:
        raise SecurityError("Automation service authentication is not configured.")
    if not isinstance(token, str) or len(token) > 4096:
        raise SecurityError("Invalid service assertion.")
    try:
        header_part, payload_part, signature_part = token.split(".")
        header = json.loads(_decode_segment(header_part))
        claims = json.loads(_decode_segment(payload_part))
        supplied = _decode_segment(signature_part)
    except (ValueError, TypeError, json.JSONDecodeError) as error:
        raise SecurityError("Invalid service assertion.") from error
    signed = f"{header_part}.{payload_part}".encode()
    expected = hmac.new(key, signed, hashlib.sha256).digest()
    if not isinstance(header, dict) or not isinstance(claims, dict) or not hmac.compare_digest(expected, supplied) or header != {"alg": "HS256", "typ": "JWT"}:
        raise SecurityError("Invalid service assertion.")
    current = int(time.time()) if now is None else now
    if claims.get("iss") != "taskflow-tess" or claims.get("aud") != "tess-browser-automation":
        raise SecurityError("Invalid service assertion audience.")
    subject = claims.get("sub")
    if not isinstance(subject, str) or not 1 <= len(subject) <= 128 or not all(char.isalnum() or char in "_-" for char in subject):
        raise SecurityError("Invalid service assertion subject.")
    if not isinstance(claims.get("iat"), int) or not isinstance(claims.get("exp"), int):
        raise SecurityError("Invalid service assertion lifetime.")
    if claims["iat"] > current + 10 or claims["exp"] <= current or claims["exp"] - claims["iat"] > 120:
        raise SecurityError("Expired or invalid service assertion.")
    if not isinstance(claims.get("jti"), str) or len(claims["jti"]) < 16:
        raise SecurityError("Invalid service assertion identifier.")
    return claims


def validate_allowed_hosts(hosts: list[str]) -> list[str]:
    if not isinstance(hosts, list) or len(hosts) > 10:
        raise SecurityError("Configure up to 10 allowed website domains first.")
    normalized = []
    for host in hosts:
        if not isinstance(host, str) or len(host) > 253:
            raise SecurityError("An allowed domain is invalid.")
        candidate = host.strip().lower().rstrip(".")
        if not candidate or any(char in candidate for char in "/:@?#"):
            raise SecurityError("Enter domain names only, without a scheme or path.")
        try:
            candidate.encode("idna").decode("ascii")
        except UnicodeError as error:
            raise SecurityError("An allowed domain is invalid.") from error
        if not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in candidate.split(".")):
            raise SecurityError("An allowed domain is invalid.")
        if candidate not in normalized:
            normalized.append(candidate)
    return normalized


def validate_target(url: str, allowed_hosts: list[str], resolve: bool = True) -> tuple[str, str, str]:
    if not isinstance(url, str) or len(url) > 2048:
        raise SecurityError("Website address is invalid or too long.")
    try:
        parsed = urlsplit(url.strip())
        host = (parsed.hostname or "").lower().rstrip(".")
        port = parsed.port
    except ValueError as error:
        raise SecurityError("Website address is invalid.") from error
    if parsed.scheme != "https" or not host or parsed.username or parsed.password:
        raise SecurityError("Use an HTTPS website address without embedded credentials.")
    if port not in {None, 443}:
        raise SecurityError("Only standard HTTPS ports are allowed.")
    allowed = validate_allowed_hosts(allowed_hosts)
    if host not in allowed:
        raise SecurityError("This domain is not in your TESS browser-automation allowlist.")
    if resolve:
        try:
            literal = ipaddress.ip_address(host)
            addresses = [literal]
        except ValueError:
            try:
                records = socket.getaddrinfo(host, port or 443, type=socket.SOCK_STREAM)
                addresses = [ipaddress.ip_address(record[4][0]) for record in records]
            except (OSError, ValueError) as error:
                raise SecurityError("This website could not be resolved safely.") from error
        if not addresses:
            raise SecurityError("This website could not be resolved safely.")
        if any(not address.is_global for address in addresses):
            raise SecurityError("Private, reserved, and local network addresses are blocked.")
        ipv4 = next((str(address) for address in addresses if address.version == 4), None)
        if not ipv4:
            raise SecurityError("This website has no safe public IPv4 address.")
    else:
        ipv4 = ""
    safe_url = urlunsplit((parsed.scheme, parsed.netloc, parsed.path or "/", parsed.query, ""))
    return safe_url, host, ipv4
