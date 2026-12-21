import base64
import hashlib
import hmac
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.security import SecurityError, validate_allowed_hosts, validate_target, verify_assertion


SECRET = "a" * 40


def token_for(claims):
    encode = lambda value: base64.urlsafe_b64encode(value).decode().rstrip("=")
    header = encode(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = encode(json.dumps(claims, separators=(",", ":")).encode())
    signed = f"{header}.{payload}"
    signature = encode(hmac.new(SECRET.encode(), signed.encode(), hashlib.sha256).digest())
    return f"{signed}.{signature}"


class AssertionTests(unittest.TestCase):
    def setUp(self):
        self.claims = {"iss": "taskflow-tess", "aud": "tess-browser-automation", "sub": "user_123", "iat": 100, "exp": 160, "jti": "0123456789abcdef"}

    def test_accepts_valid_short_lived_assertion(self):
        self.assertEqual(verify_assertion(token_for(self.claims), SECRET, now=120)["sub"], "user_123")

    def test_rejects_tampered_assertion(self):
        with self.assertRaises(SecurityError):
            verify_assertion(token_for(self.claims)[:-2] + "aa", SECRET, now=120)

    def test_rejects_expired_and_long_lived_assertions(self):
        with self.assertRaises(SecurityError):
            verify_assertion(token_for(self.claims), SECRET, now=160)
        long_lived = {**self.claims, "exp": 300}
        with self.assertRaises(SecurityError):
            verify_assertion(token_for(long_lived), SECRET, now=120)

    def test_rejects_short_shared_secret(self):
        with self.assertRaises(SecurityError):
            verify_assertion(token_for(self.claims), "short", now=120)


class TargetValidationTests(unittest.TestCase):
    def test_normalizes_exact_allowlist_host(self):
        with patch("app.security.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 443))]):
            url, host, address = validate_target("https://reports.example.test/export#top", ["reports.example.test"])
        self.assertEqual((url, host, address), ("https://reports.example.test/export", "reports.example.test", "93.184.216.34"))

    def test_rejects_unapproved_hosts_and_credentials(self):
        with self.assertRaises(SecurityError):
            validate_target("https://other.example.test/", ["reports.example.test"], resolve=False)
        with self.assertRaises(SecurityError):
            validate_target("https://user:pass@reports.example.test/", ["reports.example.test"], resolve=False)

    def test_rejects_private_dns_results_and_nonstandard_ports(self):
        with patch("app.security.socket.getaddrinfo", return_value=[(2, 1, 6, "", ("127.0.0.1", 443))]):
            with self.assertRaises(SecurityError):
                validate_target("https://reports.example.test/", ["reports.example.test"])
        with self.assertRaises(SecurityError):
            validate_target("https://reports.example.test:8443/", ["reports.example.test"], resolve=False)

    def test_domain_list_is_bounded_and_deduplicated(self):
        self.assertEqual(validate_allowed_hosts(["reports.example.test", "reports.example.test"]), ["reports.example.test"])
        with self.assertRaises(SecurityError):
            validate_allowed_hosts(["reports.example.test/path"])
        with self.assertRaises(SecurityError):
            validate_allowed_hosts([f"a{i}.example.test" for i in range(11)])


if __name__ == "__main__":
    unittest.main()
