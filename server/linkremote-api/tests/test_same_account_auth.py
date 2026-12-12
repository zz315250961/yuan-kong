import json

from test_api import ApiTestCase
import app


class SameAccountAuthTests(ApiTestCase):
    def _post_json(self, path, token, body):
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        status, _, raw = self.request("POST", path, body=body, headers=headers)
        return status, json.loads(raw.decode("utf-8"))

    def test_same_account_ticket_issue_and_single_use_verify(self):
        token_controller, user_id = self.seed_session("owner@example.test")
        with app.db_connect() as conn:
            token_controlled = app.create_session(conn, user_id)
        self.seed_device(user_id, "123 456 789", "uuid-host-1", "Windows", "Workstation")

        status, issued = self._post_json(
            "/api/same-account-auth/issue",
            token_controller,
            {"target_id": "123456789", "challenge": "chal-1", "salt": "salt-1"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(issued["allowed"])
        ticket = issued["ticket"]
        self.assertTrue(len(ticket) >= 20)

        # Controlled peer verifies the single-use ticket.
        status, verified = self._post_json(
            "/api/same-account-auth/verify",
            token_controlled,
            {
                "ticket": ticket,
                "target_id": "123 456 789",
                "challenge": "chal-1",
                "salt": "salt-1",
            },
        )
        self.assertEqual(status, 200)
        self.assertTrue(verified["verified"])

        # Replaying the consumed ticket must fail.
        status, replay = self._post_json(
            "/api/same-account-auth/verify",
            token_controlled,
            {
                "ticket": ticket,
                "target_id": "123456789",
                "challenge": "chal-1",
                "salt": "salt-1",
            },
        )
        self.assertEqual(status, 200)
        self.assertFalse(replay["verified"])

    def test_unowned_target_and_cross_account_verify_are_denied(self):
        token_owner, owner_id = self.seed_session("owner@example.test")
        token_other, other_id = self.seed_session("other@example.test")
        self.seed_device(owner_id, "999888777", "uuid-owner", "Windows", "OwnerPC")
        self.seed_device(other_id, "111222333", "uuid-other", "Windows", "OtherPC")

        # Cannot issue ticket for another user's device.
        status, denied = self._post_json(
            "/api/same-account-auth/issue",
            token_owner,
            {"target_id": "111222333", "challenge": "c", "salt": "s"},
        )
        self.assertEqual(status, 200)
        self.assertFalse(denied["allowed"])
        self.assertNotIn("ticket", denied)

        # Issue valid ticket for owner's device, then try verifying with another account.
        status, issued = self._post_json(
            "/api/same-account-auth/issue",
            token_owner,
            {"target_id": "999888777", "challenge": "c", "salt": "s"},
        )
        self.assertTrue(issued["allowed"])
        ticket = issued["ticket"]

        status, wrong_account = self._post_json(
            "/api/same-account-auth/verify",
            token_other,
            {"ticket": ticket, "target_id": "999888777", "challenge": "c", "salt": "s"},
        )
        self.assertEqual(status, 200)
        self.assertFalse(wrong_account["verified"])

        # Ticket must also be burned after failed verification.
        status, after = self._post_json(
            "/api/same-account-auth/verify",
            token_owner,
            {"ticket": ticket, "target_id": "999888777", "challenge": "c", "salt": "s"},
        )
        self.assertFalse(after["verified"])

    def test_mismatched_binding_and_expired_or_unauthenticated_requests_fail(self):
        token, user_id = self.seed_session("owner@example.test")
        self.seed_device(user_id, "555666777", "uuid-1", "Android", "Phone")

        status, _ = self._post_json(
            "/api/same-account-auth/issue",
            None,
            {"target_id": "555666777", "challenge": "c1", "salt": "s1"},
        )
        self.assertEqual(status, 401)

        status, _ = self._post_json(
            "/api/same-account-auth/verify",
            None,
            {"ticket": "abc", "target_id": "555666777", "challenge": "c1", "salt": "s1"},
        )
        self.assertEqual(status, 401)

        status, issued = self._post_json(
            "/api/same-account-auth/issue",
            token,
            {"target_id": "555666777", "challenge": "c1", "salt": "s1"},
        )
        self.assertTrue(issued["allowed"])
        status, wrong_chal = self._post_json(
            "/api/same-account-auth/verify",
            token,
            {
                "ticket": issued["ticket"],
                "target_id": "555666777",
                "challenge": "wrong",
                "salt": "s1",
            },
        )
        self.assertFalse(wrong_chal["verified"])

        # Expired ticket cannot verify.
        with app.db_connect() as conn:
            conn.execute(
                "INSERT INTO same_account_tickets "
                "(ticket, user_id, target_id, challenge, salt, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    "expired-ticket-1",
                    user_id,
                    "555666777",
                    "c2",
                    "s2",
                    "2020-01-01T00:00:00.000Z",
                    "2020-01-01T00:01:00.000Z",
                ),
            )
        status, expired = self._post_json(
            "/api/same-account-auth/verify",
            token,
            {"ticket": "expired-ticket-1", "target_id": "555666777", "challenge": "c2", "salt": "s2"},
        )
        self.assertFalse(expired["verified"])
