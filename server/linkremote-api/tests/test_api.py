import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import quote

API_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_DIR))

import app


class ApiTestCase(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        app.DB_PATH = os.path.join(self.temp_dir.name, "test.db")
        app.RELEASE_MANIFEST_PATH = os.path.join(self.temp_dir.name, "release.json")
        app._rate_hits.clear()
        app.init_db()
        self.server = app.make_server(port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp_dir.cleanup()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        payload = None if body is None else json.dumps(body)
        merged = {"Content-Type": "application/json", **(headers or {})}
        conn.request(method, path, body=payload, headers=merged)
        response = conn.getresponse()
        raw = response.read()
        result = response.status, dict(response.getheaders()), raw
        conn.close()
        return result

    def seed_user(self, email, password="secret1"):
        salt = "test-salt"
        with app.db_connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO users "
                "(email, password_hash, salt, created_at) VALUES (?, ?, ?, ?)",
                (email, app.hash_password(password, salt), salt, app.now_iso()),
            )
            row = conn.execute(
                "SELECT id FROM users WHERE email = ?", (email,)
            ).fetchone()
        return row["id"]

    def seed_session(self, email):
        user_id = self.seed_user(email)
        with app.db_connect() as conn:
            token = app.create_session(conn, user_id)
        return token, user_id

    def seed_verification_code(self, email, code, purpose):
        with app.db_connect() as conn:
            conn.execute(
                "INSERT INTO verification_codes "
                "(email, code, purpose, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (email, code, purpose, app.now_iso(), app.expires_in_iso(600)),
            )

    def seed_device(self, user_id, remote_id, uuid, os_name, device_name):
        with app.db_connect() as conn:
            conn.execute(
                "INSERT INTO devices "
                "(id, uuid, user_id, os, device_name, last_login) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    remote_id,
                    uuid,
                    user_id,
                    os_name,
                    device_name,
                    "2026-09-01T00:00:00.000Z",
                ),
            )

    def web_login(self, email, password="secret1"):
        self.seed_user(email, password)
        status, headers, _ = self.request(
            "POST",
            "/api/web/login",
            {"username": email, "password": password},
            {"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        return headers["Set-Cookie"].split(";", 1)[0]

    def test_health_uses_an_ephemeral_test_database(self):
        status, _, raw = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["ok"])
        self.assertTrue(os.path.exists(app.DB_PATH))

    def test_head_serves_public_pages_without_a_response_body(self):
        for path in ("/remote/", "/remote/manage", "/api/health"):
            get_status, get_headers, get_body = self.request("GET", path)
            head_status, head_headers, head_body = self.request("HEAD", path)
            self.assertEqual(head_status, get_status)
            self.assertEqual(head_headers["Content-Length"], str(len(get_body)))
            self.assertEqual(head_headers["Content-Type"], get_headers["Content-Type"])
            self.assertEqual(head_body, b"")

    def test_update_manifest_selects_supported_platform_without_cross_app_api(self):
        Path(app.RELEASE_MANIFEST_PATH).write_text(json.dumps({
            "windows_x64": "https://zperme.top/download/LinkRemote-1.0.36-x86_64.exe",
            "android_arm64": "https://zperme.top/download/LinkRemote-1.0.36-android-signed.apk",
        }), encoding="utf-8")
        cases = {
            "/api/version/latest?platform=windows": ".exe",
            "/api/version/latest?platform=android": ".apk",
            "/api/version/latest": ".apk",  # older clients did not send a platform
        }
        for path, extension in cases.items():
            status, _, raw = self.request("GET", path)
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(raw)["url"].endswith(extension))
        status, _, raw = self.request("GET", "/api/version/latest?platform=ios")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw), {"url": ""})

    def test_web_login_sets_http_only_cookie_without_returning_token(self):
        self.seed_user("owner@example.test", "secret1")
        status, headers, raw = self.request(
            "POST",
            "/api/web/login",
            {"username": "owner@example.test", "password": "secret1"},
            {"Origin": f"http://127.0.0.1:{self.port}"},
        )
        body = json.loads(raw)
        cookie = headers.get("Set-Cookie", "")
        self.assertEqual(status, 200)
        self.assertNotIn("access_token", body)
        self.assertIn("linkremote_session=", cookie)
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        self.assertIn("Path=/remote", cookie)

    def test_website_prefix_keeps_native_api_routes_available(self):
        for path in ("/remote", "/remote/", "/remote/manage", "/remote/assets/control.js", "/remote/assets/app-icon-192.png"):
            status, _, _ = self.request("GET", path)
            self.assertEqual(status, 200, path)
        status, _, raw = self.request("GET", "/remote/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["ok"])
        status, _, raw = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["ok"])

    def test_prefixed_web_login_is_cookie_scoped_and_origin_checked(self):
        self.seed_user("prefixed@example.test", "secret1")
        status, headers, raw = self.request(
            "POST",
            "/remote/api/web/login",
            {"username": "prefixed@example.test", "password": "secret1"},
            {"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertIn("Path=/remote", headers["Set-Cookie"])
        self.assertNotIn("access_token", json.loads(raw))
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        status, _, _ = self.request(
            "POST", "/remote/api/web/logout", {},
            {"Cookie": cookie, "Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)

    def test_native_bearer_login_contract_remains_available(self):
        self.seed_user("native@example.test", "secret1")
        status, _, raw = self.request(
            "POST",
            "/api/login",
            {"username": "native@example.test", "password": "secret1"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(raw)["access_token"])

    def test_two_native_logins_without_ready_remote_ids_appear_in_account_and_web(self):
        self.seed_user("owner@example.test")
        tokens = []
        for uuid, os_name, name in (("desktop-install", "windows", "Office PC"),
                                    ("phone-install", "ios", "iPhone controller")):
            status, _, raw = self.request("POST", "/api/login", {
                "username": "owner@example.test", "password": "secret1",
                "id": "", "uuid": uuid,
                "deviceInfo": {"os": os_name, "name": name, "type": "client"},
            })
            self.assertEqual(status, 200)
            tokens.append(json.loads(raw)["access_token"])
        for token in tokens:
            status, _, raw = self.request("GET", "/api/peers", headers={
                "Authorization": f"Bearer {token}",
            })
            self.assertEqual(status, 200)
            self.assertEqual({d["uuid"] for d in json.loads(raw)["data"]},
                             {"desktop-install", "phone-install"})
        cookie = self.web_login("owner@example.test")
        status, _, raw = self.request("GET", "/remote/api/peers", headers={"Cookie": cookie})
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(raw)["data"]), 2)

    def test_authenticated_device_heartbeat_updates_login_device_without_manual_upsert(self):
        self.seed_user("owner@example.test")
        tokens = []
        for remote_id, uuid, os_name in (("111111111", "desktop-install", "windows"),
                                        ("222222222", "android-install", "android")):
            status, _, raw = self.request("POST", "/api/login", {
                "username": "owner@example.test", "password": "secret1",
                "id": remote_id, "uuid": uuid,
                "deviceInfo": {"os": os_name, "name": uuid, "type": "client"},
            })
            self.assertEqual(status, 200)
            tokens.append(json.loads(raw)["access_token"])
        status, _, _ = self.request("POST", "/api/heartbeat?account_device_request=12", {
            "id": "333333333", "uuid": "desktop-install",
            "deviceInfo": {"os": "windows", "name": "Renamed PC", "type": "client"},
        }, {"Authorization": f"Bearer {tokens[0]}"})
        self.assertEqual(status, 200)
        status, _, raw = self.request("GET", "/api/peers?account_device_request=13", headers={
            "Authorization": f"Bearer {tokens[1]}",
        })
        rows = {row["uuid"]: row for row in json.loads(raw)["data"]}
        self.assertEqual(status, 200)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows["desktop-install"]["id"], "333333333")
        self.assertEqual(rows["desktop-install"]["info"]["device_name"], "Renamed PC")
        auth = {"Authorization": f"Bearer {tokens[0]}"}
        self.assertEqual(self.request("POST", "/remote/api/currentUser?account_device_request=14",
                                      {"uuid": "desktop-install", "id": "333333333"}, auth)[0], 200)
        self.assertEqual(self.request("DELETE", "/remote/api/peers/desktop-install?account_device_request=15",
                                      headers=auth)[0], 200)
        status, _, raw = self.request("GET", "/api/peers?account_device_request=16", headers=auth)
        self.assertEqual(status, 200)
        self.assertEqual([row["uuid"] for row in json.loads(raw)["data"]], ["android-install"])

    def test_heartbeat_auth_scope_empty_updates_and_controller_role(self):
        tokens = {}
        for email, uuid, remote_id, os_name in (
                ("owner@example.test", "private-install", "111111111", "windows"),
                ("other@example.test", "other-install", "222222222", "android")):
            self.seed_user(email)
            status, _, raw = self.request("POST", "/api/login", {
                "username": email, "password": "secret1", "id": remote_id,
                "uuid": uuid, "deviceInfo": {"os": os_name, "name": email},
            })
            self.assertEqual(status, 200)
            tokens[email] = json.loads(raw)["access_token"]
        owner = {"Authorization": f"Bearer {tokens['owner@example.test']}"}
        other = {"Authorization": f"Bearer {tokens['other@example.test']}"}
        payload = {"id": "999999999", "uuid": "private-install", "username": "owner@example.test",
                   "deviceInfo": {"os": "ios", "name": "Other account claim"}}
        unauth_status, _, unauth_raw = self.request("POST", "/api/heartbeat", payload)
        self.assertEqual(unauth_status, 200)
        self.assertEqual(json.loads(unauth_raw), {})
        self.assertEqual(self.request("POST", "/api/heartbeat", payload,
                                      {"Authorization": "Bearer invalid-token"})[0], 401)
        self.assertEqual(self.request("POST", "/api/sysinfo", payload)[0], 200)
        self.assertEqual(self.request("POST", "/api/heartbeat", payload, other)[0], 200)
        status, _, raw = self.request("GET", "/api/peers", headers=owner)
        owner_rows = json.loads(raw)["data"]
        self.assertEqual(status, 200)
        self.assertEqual(len(owner_rows), 1)
        self.assertEqual(owner_rows[0]["id"], "111111111")
        self.assertEqual(owner_rows[0]["info"]["device_name"], "owner@example.test")
        self.assertEqual(owner_rows[0]["status"], 1)
        self.assertTrue(owner_rows[0]["can_connect"])
        self.assertEqual(self.request("POST", "/api/heartbeat", {"id": "", "uuid": "private-install"}, owner)[0], 200)
        self.assertEqual(json.loads(self.request("GET", "/api/peers", headers=owner)[2])["data"][0]["id"], "111111111")
        rows = json.loads(self.request("GET", "/api/peers", headers=other)[2])["data"]
        ios = next(row for row in rows if row["uuid"] == "private-install")
        self.assertTrue(ios["controller_only"])
        self.assertFalse(ios["can_connect"], "Even a nonempty iOS ID is not a controllable host")
        for invalid in ({"uuid": ""}, {"uuid": "0"}, {"uuid": "unknown"},
                        {"uuid": ["wrong"]}, {"uuid": "install", "id": []},
                        {"uuid": "install", "deviceInfo": []}):
            self.assertEqual(self.request("POST", "/api/heartbeat", invalid, owner)[0], 400)

    def test_web_register_sets_cookie_without_exposing_token(self):
        self.seed_verification_code("new@example.test", "123456", "register")
        status, headers, raw = self.request(
            "POST",
            "/api/web/register",
            {
                "username": "new@example.test",
                "password": "secret1",
                "code": "123456",
            },
            {"Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(status, 200)
        self.assertIn("linkremote_session=", headers.get("Set-Cookie", ""))
        self.assertNotIn("access_token", json.loads(raw))

    def test_cross_origin_cookie_mutation_is_rejected(self):
        cookie = self.web_login("owner@example.test", "secret1")
        status, _, _ = self.request(
            "POST",
            "/api/logout",
            {},
            {"Cookie": cookie, "Origin": "https://evil.example"},
        )
        self.assertEqual(status, 403)

    def test_cookie_can_read_current_user_and_devices(self):
        cookie = self.web_login("owner@example.test", "secret1")
        status, _, raw = self.request(
            "POST",
            "/api/currentUser",
            {},
            {
                "Cookie": cookie,
                "Origin": f"http://127.0.0.1:{self.port}",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["email"], "owner@example.test")

    def test_peer_list_includes_real_last_login(self):
        token, user_id = self.seed_session("owner@example.test")
        self.seed_device(user_id, "123456789", "owner-device", "Windows", "Office PC")
        status, _, raw = self.request(
            "GET", "/api/peers", headers={"Authorization": f"Bearer {token}"}
        )
        row = json.loads(raw)["data"][0]
        self.assertEqual(status, 200)
        self.assertEqual(row["last_login"], "2026-09-01T00:00:00.000Z")

    def test_user_cannot_delete_another_users_device(self):
        owner_token, owner_id = self.seed_session("owner@example.test")
        other_token, _ = self.seed_session("other@example.test")
        self.seed_device(owner_id, "111", "private-uuid", "Android", "Phone")
        status, _, _ = self.request(
            "DELETE",
            "/api/peers/private-uuid",
            headers={"Authorization": f"Bearer {other_token}"},
        )
        self.assertEqual(status, 200)
        status, _, raw = self.request(
            "GET",
            "/api/peers",
            headers={"Authorization": f"Bearer {owner_token}"},
        )
        self.assertEqual(len(json.loads(raw)["data"]), 1)

    def test_public_management_pages_and_assets_are_served(self):
        for path, content_type in (
            ("/", "text/html"),
            ("/manage", "text/html"),
            ("/assets/site.css", "text/css"),
            ("/assets/control.css", "text/css"),
            ("/assets/control.js", "text/javascript"),
            ("/assets/protocol.js", "text/javascript"),
            ("/assets/codec.js", "text/javascript"),
            ("/assets/app-icon-192.png", "image/png"),
            ("/assets/app-icon.png", "image/png"),
        ):
            status, headers, raw = self.request("GET", path)
            self.assertEqual(status, 200, path)
            self.assertIn(content_type, headers["Content-Type"])
            self.assertTrue(raw)

    def test_management_page_uses_strict_browser_security_headers(self):
        status, headers, _ = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
        self.assertIn("display-capture=()", headers["Permissions-Policy"])

    def test_unknown_and_traversal_paths_are_not_served(self):
        for path in ("/smtp.json", "/assets/../app.py", "/data/linkremote.db"):
            status, _, _ = self.request("GET", path)
            self.assertEqual(status, 404, path)

    def test_web_bundle_contains_required_account_and_device_contracts(self):
        _, _, html = self.request("GET", "/manage")
        _, _, js = self.request("GET", "/assets/control.js")
        html = html.decode("utf-8")
        js = js.decode("utf-8")
        for marker in (
            "login-form",
            "register-form",
            "reset-form",
            "profile-form",
            "device-grid",
            "login-remember",
            'autocomplete="username"',
            'autocomplete="current-password"',
            "hub-quick-login",
            "dialog-quick-login",
            "profile-forget",
        ):
            self.assertIn(marker, html)
        for endpoint in (
            "/api/web/login",
            "/api/web/quick-login",
            "/api/web/remembered",
            "/api/web/forget-device",
            "/api/web/register",
            "/api/web/logout",
            "/api/peers",
        ):
            self.assertIn(endpoint, js)
        # Never persist passwords or bearer tokens in browser storage.
        self.assertNotIn("access_token", js)

    def test_persistent_cookies_sliding_renewal_and_quick_login(self):
        self.seed_user("stay@example.test", "secret1")
        origin = f"http://127.0.0.1:{self.port}"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        conn.request(
            "POST",
            "/remote/api/web/login",
            body=json.dumps({"username": "stay@example.test", "password": "secret1", "remember_device": True}),
            headers={"Content-Type": "application/json", "Origin": origin},
        )
        resp = conn.getresponse()
        resp.read()
        set_cookies = resp.msg.get_all("Set-Cookie") or []
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertEqual(len(set_cookies), 2)
        rem_cookie = next(c for c in set_cookies if c.startswith("linkremote_remember="))
        ses_cookie = next(c for c in set_cookies if c.startswith("linkremote_session="))
        for c in (rem_cookie, ses_cookie):
            self.assertIn(f"Max-Age={app.COOKIE_MAX_AGE}", c)
            self.assertIn("Expires=", c)
            self.assertIn("HttpOnly", c)
            self.assertIn("Path=/remote", c)

        rem_kv = rem_cookie.split(";", 1)[0]
        ses_kv = ses_cookie.split(";", 1)[0]

        # Sliding renewal on /remote/api/currentUser re-issues persistent cookie.
        conn2 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        conn2.request("POST", "/remote/api/currentUser", body="{}", headers={
            "Content-Type": "application/json", "Origin": origin, "Cookie": ses_kv,
        })
        resp2 = conn2.getresponse()
        resp2.read()
        renew_cookie = resp2.msg.get("Set-Cookie") or ""
        conn2.close()
        self.assertEqual(resp2.status, 200)
        self.assertIn(f"Max-Age={app.COOKIE_MAX_AGE}", renew_cookie)

        # Normal logout keeps remembered device token so user can quick-login next time.
        status, _, _ = self.request("POST", "/remote/api/web/logout", {"forget_device": False}, {
            "Origin": origin, "Cookie": f"{ses_kv}; {rem_kv}",
        })
        self.assertEqual(status, 200)
        status, _, raw = self.request("GET", "/remote/api/web/remembered", headers={"Cookie": rem_kv})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["remembered"]["email"], "stay@example.test")

        # Quick login rotates remember token and issues fresh session cookie.
        conn3 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        conn3.request("POST", "/remote/api/web/quick-login", body="{}", headers={
            "Content-Type": "application/json", "Origin": origin, "Cookie": rem_kv,
        })
        resp3 = conn3.getresponse()
        body3 = json.loads(resp3.read())
        cookies3 = resp3.msg.get_all("Set-Cookie") or []
        conn3.close()
        self.assertEqual(resp3.status, 200)
        self.assertEqual(body3["user"]["email"], "stay@example.test")
        new_rem_kv = next(c for c in cookies3 if c.startswith("linkremote_remember=")).split(";", 1)[0]
        self.assertNotEqual(new_rem_kv, rem_kv)
        # Replaying old remember token fails.
        self.assertEqual(self.request("POST", "/remote/api/web/quick-login", {}, {
            "Origin": origin, "Cookie": rem_kv,
        })[0], 401)

        # Password reset revokes remembered device token immediately.
        self.seed_verification_code("stay@example.test", "654321", "reset")
        self.assertEqual(self.request("POST", "/api/reset-password", {
            "email": "stay@example.test", "code": "654321", "password": "new-password-2",
        })[0], 200)
        self.assertEqual(self.request("POST", "/remote/api/web/quick-login", {}, {
            "Origin": origin, "Cookie": new_rem_kv,
        })[0], 401)

        # Explicit forget_device logout clears remember token.
        status, headers, _ = self.request("POST", "/remote/api/web/login", {
            "username": "stay@example.test", "password": "new-password-2", "remember_device": True,
        }, {"Origin": origin})
        self.assertEqual(status, 200)
        conn4 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        conn4.request("POST", "/remote/api/web/login", body=json.dumps({
            "username": "stay@example.test", "password": "new-password-2", "remember_device": True,
        }), headers={"Content-Type": "application/json", "Origin": origin})
        r4 = conn4.getresponse(); r4.read(); c4 = r4.msg.get_all("Set-Cookie") or []; conn4.close()
        rem4 = next(c for c in c4 if c.startswith("linkremote_remember=")).split(";", 1)[0]
        ses4 = next(c for c in c4 if c.startswith("linkremote_session=")).split(";", 1)[0]
        status, _, _ = self.request("POST", "/remote/api/web/logout", {"forget_device": True}, {
            "Origin": origin, "Cookie": f"{ses4}; {rem4}",
        })
        self.assertEqual(status, 200)
        status, _, raw = self.request("GET", "/remote/api/web/remembered", headers={"Cookie": rem4})
        self.assertIsNone(json.loads(raw)["remembered"])

    def test_password_reset_invalidates_every_session_and_accepts_new_password(self):
        old_token, user_id = self.seed_session("owner@example.test")
        with app.db_connect() as conn:
            second_token = app.create_session(conn, user_id)
        self.seed_verification_code("owner@example.test", "123456", "reset")
        status, _, _ = self.request("POST", "/api/reset-password", {
            "email": "owner@example.test", "code": "123456", "password": "new-secret",
        })
        self.assertEqual(status, 200)
        for token in (old_token, second_token):
            status, _, _ = self.request("GET", "/api/peers", headers={"Authorization": f"Bearer {token}"})
            self.assertEqual(status, 401)
        for password, expected in (("secret1", 401), ("new-secret", 200)):
            status, _, _ = self.request("POST", "/api/login", {
                "username": "owner@example.test", "password": password,
            })
            self.assertEqual(status, expected)
        status, _, _ = self.request("POST", "/api/reset-password", {
            "email": "owner@example.test", "code": "123456", "password": "another-secret",
        })
        self.assertEqual(status, 400, "A consumed verification code must not work twice")

    def test_change_email_requires_password_and_preserves_session(self):
        token, _ = self.seed_session("owner@example.test")
        self.seed_verification_code("new@example.test", "123456", "change_email")
        body = {"new_email": "new@example.test", "code": "123456", "password": "wrong"}
        auth = {"Authorization": f"Bearer {token}"}
        status, _, _ = self.request("POST", "/api/change-email", body, auth)
        self.assertEqual(status, 400)
        body["password"] = "secret1"
        status, _, raw = self.request("POST", "/api/change-email", body, auth)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["user"]["email"], "new@example.test")
        status, _, raw = self.request("POST", "/api/currentUser", {}, auth)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["email"], "new@example.test")

    def test_failed_email_delivery_is_reported_and_does_not_block_retry(self):
        body = {"email": "new@example.test", "purpose": "register"}
        with patch.object(app, "send_verification_email", return_value=False):
            status, _, raw = self.request("POST", "/api/send-code", body)
        self.assertEqual(status, 503)
        self.assertIn("发送失败", json.loads(raw)["error"])
        with app.db_connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM verification_codes").fetchone()[0], 0)
        with patch.object(app, "send_verification_email", return_value=True):
            status, _, _ = self.request("POST", "/api/send-code", body)
        self.assertEqual(status, 200)
        status, _, _ = self.request("POST", "/api/send-code", body)
        self.assertEqual(status, 429)

    def test_code_attempt_limit_and_expiry_are_enforced(self):
        self.seed_verification_code("new@example.test", "123456", "register")
        body = {"username": "new@example.test", "password": "secret1", "code": "000000"}
        for _ in range(app.CODE_MAX_ATTEMPTS):
            status, _, _ = self.request("POST", "/api/register", body)
            self.assertEqual(status, 400)
        body["code"] = "123456"
        status, _, raw = self.request("POST", "/api/register", body)
        self.assertEqual(status, 400)
        self.assertIn("错误次数过多", json.loads(raw)["error"])
        self.seed_verification_code("expired@example.test", "123456", "register")
        with app.db_connect() as conn:
            conn.execute("UPDATE verification_codes SET expires_at = ?", ("2020-01-01T00:00:00.000Z",))
        body["username"] = "expired@example.test"
        status, _, _ = self.request("POST", "/api/register", body)
        self.assertEqual(status, 400)

    def test_malformed_field_types_return_validation_errors(self):
        token, _ = self.seed_session("owner@example.test")
        auth = {"Authorization": f"Bearer {token}"}
        cases = (
            ("/api/login", {"username": ["owner@example.test"], "password": 1234}),
            ("/api/register", {"username": "new@example.test", "password": {"value": "secret1"}}),
            ("/api/send-code", {"email": 123, "purpose": ["register"]}),
            ("/api/reset-password", {"email": {"value": "owner@example.test"}, "code": 123456}),
            ("/api/change-email", {"new_email": ["new@example.test"], "password": "secret1"}),
        )
        for path, body in cases:
            status, _, _ = self.request("POST", path, body, auth)
            self.assertEqual(status, 400, path)

    def test_device_deletion_decodes_url_identifier(self):
        token, user_id = self.seed_session("owner@example.test")
        self.seed_device(user_id, "123", "office/device + 1", "Windows", "Office")
        auth = {"Authorization": f"Bearer {token}"}
        status, _, _ = self.request("DELETE", "/api/peers/" + quote("office/device + 1", safe=""), headers=auth)
        self.assertEqual(status, 200)
        status, _, raw = self.request("GET", "/api/peers", headers=auth)
        self.assertEqual(json.loads(raw)["data"], [])

    def test_disabled_user_existing_session_is_rejected(self):
        token, user_id = self.seed_session("owner@example.test")
        with app.db_connect() as conn:
            conn.execute("UPDATE users SET status = 0 WHERE id = ?", (user_id,))
        status, _, _ = self.request("GET", "/api/peers", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(status, 401)

    def test_unauthenticated_heartbeat_returns_empty_ok_without_writing_devices(self):
        token, user_id = self.seed_session("owner@example.test")
        self.seed_device(user_id, "111111111", "existing-install", "windows", "Workstation")

        with app.db_connect() as conn:
            before = [dict(r) for r in conn.execute("SELECT * FROM devices ORDER BY uuid").fetchall()]

        # Native service heartbeat sends no Authorization header or session cookie.
        status, _, raw = self.request("POST", "/api/heartbeat", {
            "id": "999999999",
            "uuid": "native-service-uuid",
            "ver": 1000000500,
            "modified_at": 0,
        })
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw), {})

        # Prefixed route behaves identically.
        status, _, raw = self.request("POST", "/remote/api/heartbeat", {
            "id": "111111111",
            "uuid": "existing-install",
            "deviceInfo": {"os": "linux", "name": "Tampered"},
        })
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw), {})

        with app.db_connect() as conn:
            after = [dict(r) for r in conn.execute("SELECT * FROM devices ORDER BY uuid").fetchall()]
        self.assertEqual(after, before)

        # Invalid Bearer token or invalid session cookie must still return 401.
        for bad_headers in (
            {"Authorization": "Bearer expired-or-invalid-token"},
            {"Authorization": "Bearer "},
            {
                "Cookie": f"{app.WEB_COOKIE_NAME}=expired-session",
                "Origin": f"http://127.0.0.1:{self.port}",
            },
        ):
            status, _, _ = self.request("POST", "/api/heartbeat", {
                "id": "111111111",
                "uuid": "existing-install",
                "deviceInfo": {"os": "windows", "name": "Workstation"},
            }, bad_headers)
            self.assertEqual(status, 401, bad_headers)

        # Valid token continues to update devices and return {"ok": True}.
        status, _, raw = self.request("POST", "/api/heartbeat", {
            "id": "111111111",
            "uuid": "existing-install",
            "deviceInfo": {"os": "windows", "name": "Updated Name"},
        }, {"Authorization": f"Bearer {token}"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw), {"ok": True})
        with app.db_connect() as conn:
            row = conn.execute(
                "SELECT device_name FROM devices WHERE uuid = ? AND user_id = ?",
                ("existing-install", user_id),
            ).fetchone()
        self.assertEqual(row["device_name"], "Updated Name")


if __name__ == "__main__":
    unittest.main()
