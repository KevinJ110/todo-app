import socket
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.browser_manager import BrowserManager
from app.egress_proxy import EgressProxy
from app.security import SecurityError


class FakeBody:
    text = "Mock public page"


class FakeDriver:
    def __init__(self):
        self.title = "Mock report"
        self.current_url = "https://reports.example.test/"
        self.closed = False

    def set_page_load_timeout(self, _seconds):
        pass

    def get(self, url):
        self.current_url = url

    def find_element(self, *_args):
        return FakeBody()

    def quit(self):
        self.closed = True


class BrowserManagerTests(unittest.TestCase):
    def setUp(self):
        self.driver = FakeDriver()
        self.manager = BrowserManager(driver_factory=lambda *_args: self.driver)
        self.target_patch = patch("app.browser_manager.validate_target", return_value=("https://reports.example.test/", "reports.example.test", "93.184.216.34"))
        self.target_patch.start()
        self.addCleanup(self.target_patch.stop)

    def tearDown(self):
        for session in list(self.manager._sessions.values()):
            self.manager.close(session.owner_id, session.session_id)

    def test_session_is_listed_only_to_its_owner(self):
        result = self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])
        session_id = result["sessionId"]
        self.assertEqual(len(self.manager.list_for_user("user_a")), 1)
        self.assertEqual(self.manager.list_for_user("user_b"), [])
        with self.assertRaises(SecurityError):
            self.manager.status("user_b", session_id)

    def test_owner_can_close_session_and_driver(self):
        result = self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])
        self.manager.close("user_a", result["sessionId"])
        self.assertTrue(self.driver.closed)
        self.assertEqual(self.manager.list_for_user("user_a"), [])

    def test_mutating_browser_actions_require_approval(self):
        result = self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])
        with self.assertRaisesRegex(SecurityError, "explicit user approval"):
            self.manager.perform("user_a", result["sessionId"], "click", "button[type=submit]")

    def test_egress_proxy_blocks_private_dns_results(self):
        proxy = EgressProxy("reports.example.test")
        address = proxy.start()
        try:
            with socket.create_connection(("127.0.0.1", int(address.rsplit(":", 1)[1])), timeout=2) as client:
                with patch("app.security.socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]):
                    client.sendall(b"CONNECT reports.example.test:443 HTTP/1.1\r\nHost: reports.example.test\r\n\r\n")
                    self.assertTrue(client.recv(256).startswith(b"HTTP/1.1 403"))
        finally:
            proxy.close()

    def test_session_count_is_limited_per_user(self):
        self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])
        self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])
        with self.assertRaises(SecurityError):
            self.manager.create("user_a", "https://reports.example.test/", ["reports.example.test"])


if __name__ == "__main__":
    unittest.main()
