import json
import unittest

from accounts import accounts

from .test_historical import AppTests


class AccountMergeTests(AppTests):
    """Admins merge two accounts of one person and move a wrongly matched TU Delft sign-in."""

    def setUp(self):
        super().setUp()
        con = self.con
        # user 5 ("Uploader") is a second account of user 2 ("Pilot"), created by a TU Delft login
        con.execute("UPDATE users SET provider='saml', subject='netid-pilot', email='pilot@example.org' WHERE id=5")
        con.execute("UPDATE users SET password_hash='hash' WHERE id=2")
        con.execute("INSERT INTO project_members(project_id,user_id,role) VALUES (2,5,'view')")
        con.execute("INSERT INTO logs(id,name,sha256,data_path,status,uploaded_at,uploaded_by,project_id)"
                    " VALUES (1,'a.data','s1','a.gz','done','now',5,1), (2,'b.data','s2','b.gz','done','now',2,1)")
        con.execute("INSERT INTO log_uploaders(log_id,user_id,uploaded_at) VALUES (2,5,'now')")
        con.execute("INSERT INTO aircraft(id,log_id,name,ac_id) VALUES (1,1,'Drone',5)")
        con.execute("INSERT INTO flights(id,aircraft_id,idx,pic_user_id,gcs_user_id) VALUES (1,1,0,5,2)")
        con.execute("INSERT INTO user_aliases(user_id,alias) VALUES (5,'P. Lot')")
        con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (5,'script','h','logdb_x','now')")
        con.execute("INSERT INTO qualification_types(id,name,requires_evidence) VALUES (1,'A2',0)")
        con.executemany("INSERT INTO qualification_submissions(id,user_id,type_id,valid_until,status,submitted_at)"
                        " VALUES (?,?,1,?,'approved','now')", [(1, 2, "2026-01-01"), (2, 5, "2028-01-01")])
        con.commit()
        self.sign_in(1)

    def preview(self, source, into):
        return self.client.get(f"/api/admin/users/{source}/merge?into={into}")

    def test_merge_moves_everything_and_keeps_both_sign_ins(self):
        plan = self.preview(5, 2).json
        self.assertEqual((plan["crew"], plan["uploads"], plan["api_keys"]), ({"pic": 1, "pac": 0, "gcs": 0}, 2, 1))
        self.assertEqual(plan["aliases"], ["P. Lot", "Uploader"])
        self.assertEqual(plan["sign_in"], "password and TU Delft")
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM users WHERE id=5").fetchone()[0], 1)  # preview only
        response = self.client.post("/api/admin/users/5/merge", json=dict(into=2))
        self.assertEqual(response.status_code, 200, response.json)
        con = self.con
        self.assertIsNone(con.execute("SELECT 1 FROM users WHERE id=5").fetchone())
        kept = con.execute("SELECT * FROM users WHERE id=2").fetchone()
        self.assertEqual((kept["provider"], kept["subject"], kept["password_hash"], kept["email"]),
                         ("local", "netid-pilot", "hash", "pilot@example.org"))
        self.assertEqual(con.execute("SELECT pic_user_id FROM flights WHERE id=1").fetchone()[0], 2)
        self.assertEqual(con.execute("SELECT uploaded_by FROM logs WHERE id=1").fetchone()[0], 2)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM log_uploaders").fetchone()[0], 0)  # 2 uploaded it first
        self.assertEqual(dict(con.execute("SELECT project_id, role FROM project_members WHERE user_id=2").fetchall()),
                         {1: "full", 2: "view"})
        self.assertEqual(dict(con.execute("SELECT id, status FROM qualification_submissions").fetchall()),
                         {1: "superseded", 2: "approved"})  # the one valid longest stays
        self.assertEqual(con.execute("SELECT user_id FROM api_keys").fetchone()[0], 2)
        self.assertEqual(sorted(r[0] for r in con.execute("SELECT alias FROM user_aliases WHERE user_id=2")),
                         ["P. Lot", "Uploader"])
        audit = con.execute("SELECT subject_id, actor_id, action, details_json FROM qualification_audit").fetchone()
        self.assertEqual((audit[0], audit[1], audit[2]), (2, 1, "account_merged"))
        self.assertEqual(json.loads(audit[3])["merged_user"], {"id": 5, "name": "Uploader"})

    def test_merge_keeps_one_profile_and_clean_supervisors(self):
        con = self.con
        for uid, number in ((2, "kept"), (5, "dropped"), (3, None)):
            con.execute("INSERT INTO user_profiles (user_id, number, indefinite) VALUES (?, ?, 1)", (uid, number))
        # 2 and 5 are one person: 5 supervised 3 and was supervised by 2; 3 lists both
        con.executemany("INSERT INTO user_supervisors (user_id, supervisor_id) VALUES (?, ?)",
                        [(3, 2), (3, 5), (5, 2)])
        con.commit()
        response = self.client.post("/api/admin/users/5/merge", json=dict(into=2))
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(con.execute("SELECT number FROM user_profiles WHERE user_id=2").fetchone()[0], "kept")
        self.assertEqual(sorted(tuple(r) for r in con.execute("SELECT user_id, supervisor_id FROM user_supervisors")),
                         [(3, 2)])

    def test_merge_moves_a_profile_to_an_account_without_one(self):
        self.con.execute("INSERT INTO user_profiles (user_id, number, indefinite) VALUES (5, 'moved', 1)")
        self.con.commit()
        self.assertEqual(self.client.post("/api/admin/users/5/merge", json=dict(into=2)).status_code, 200)
        self.assertEqual(self.con.execute("SELECT number FROM user_profiles WHERE user_id=2").fetchone()[0], "moved")

    def test_merge_keeps_the_newest_seen_welcome_message(self):
        self.con.executemany("INSERT INTO welcome_seen (user_id, version, seen_at) VALUES (?, ?, 'now')",
                             [(2, 1), (5, 3)])
        self.con.commit()
        self.assertEqual(self.client.post("/api/admin/users/5/merge", json=dict(into=2)).status_code, 200)
        self.assertEqual([tuple(r) for r in self.con.execute("SELECT user_id, version FROM welcome_seen")], [(2, 3)])

    def test_merge_keeps_dismissed_notices(self):
        self.con.executemany("INSERT INTO notices (id, title, body, version, created_at) VALUES (?, 'N', 'x', 3, 'now')",
                             [(1,), (2,)])
        self.con.executemany("INSERT INTO notice_dismissals (notice_id, user_id, version, dismissed_at)"
                             " VALUES (?, ?, ?, 'now')", [(1, 2, 1), (1, 5, 3), (2, 5, 2)])
        self.con.commit()
        self.assertEqual(self.client.post("/api/admin/users/5/merge", json=dict(into=2)).status_code, 200)
        self.assertEqual(sorted(tuple(r) for r in self.con.execute(
            "SELECT notice_id, user_id, version FROM notice_dismissals")), [(1, 2, 3), (2, 2, 2)])

    def test_merge_refusals(self):
        self.assertEqual(self.preview(2, 2).status_code, 400)
        self.assertEqual(self.preview(1, 2).status_code, 400)  # your own account cannot be merged away
        self.con.execute("UPDATE users SET subject='netid-other' WHERE id=2")
        self.con.commit()
        self.assertIn("different TU Delft", self.preview(5, 2).json["error"])
        self.con.execute("UPDATE users SET subject=NULL, is_external=1 WHERE id=3")
        self.con.commit()
        self.assertEqual(self.client.post("/api/admin/users/3/merge", json=dict(into=4)).status_code, 400)
        self.sign_in(2)
        self.assertEqual(self.preview(5, 3).status_code, 403)  # admins only

    def test_remove_tu_delft_sign_in(self):
        con = self.con
        con.execute("UPDATE users SET display_name='Typo', saml_attributes='{}', saml_attributes_at='now' WHERE id=5")
        con.commit()
        remove = lambda uid: self.client.delete(f"/api/admin/users/{uid}/sso")  # noqa: E731
        self.assertEqual(remove(3).status_code, 400)  # no TU Delft sign-in on 3
        self.sign_in(2)
        self.assertEqual(remove(5).status_code, 403)  # administrators only
        self.sign_in(1)
        self.assertEqual(remove(5).status_code, 200)
        self.assertEqual(tuple(con.execute("SELECT subject, provider, saml_attributes, saml_attributes_at, email"
                                           " FROM users WHERE id=5").fetchone()),
                         (None, "local", None, None, "pilot@example.org"))  # everything else stays
        self.assertEqual(con.execute("SELECT COUNT(*) FROM flights WHERE pic_user_id=5").fetchone()[0], 1)
        body = dict(username="uploader", display_name="Right Name", email="pilot@example.org", default_project_id=None)
        self.assertEqual(self.client.put("/api/admin/users/5/profile", json=body).status_code, 200)  # editable again
        self.assertEqual([r[0] for r in con.execute("SELECT action FROM qualification_audit")], ["sso_removed"])
        # the last administrator keeps a way to sign in
        con.execute("UPDATE users SET is_admin=0 WHERE id!=1")
        con.execute("UPDATE users SET subject='netid-admin', password_hash=NULL WHERE id=1")
        con.commit()
        self.assertEqual(remove(1).status_code, 400)

    def test_move_tu_delft_sign_in_to_another_or_a_new_account(self):
        move = lambda source, **body: self.client.post(f"/api/admin/users/{source}/sso-move", json=body)  # noqa: E731
        self.assertEqual(move(3, to=4).status_code, 400)  # no TU Delft sign-in on 3
        response = move(5, to=3, clear_email=True)
        self.assertEqual(response.status_code, 200, response.json)
        con = self.con
        self.assertEqual(tuple(con.execute("SELECT subject, provider, email FROM users WHERE id=3").fetchone()),
                         ("netid-pilot", "saml", "pilot@example.org"))
        self.assertEqual(tuple(con.execute("SELECT subject, provider, email FROM users WHERE id=5").fetchone()),
                         (None, "local", None))
        self.assertEqual(move(3, to=2).status_code, 200)  # the password stays a local account with TU Delft
        self.assertEqual(con.execute("SELECT provider FROM users WHERE id=2").fetchone()[0], "local")
        con.execute("UPDATE users SET subject='netid-x' WHERE id=4")
        con.commit()
        self.assertEqual(move(2, to=4).status_code, 409)  # 4 already has one
        self.assertEqual(move(2, to=None, username="admin").status_code, 409)
        response = move(2, to=None, username="pilot-tud", display_name="P. Pilot")
        new = con.execute("SELECT * FROM users WHERE id=?", (response.json["user_id"],)).fetchone()
        self.assertEqual((new["username"], new["display_name"], new["subject"], new["provider"]),
                         ("pilot-tud", "P. Pilot", "netid-pilot", "saml"))
        with self.app.test_request_context():
            user, error = accounts.login_saml_identity(dict(subject="netid-pilot", email="pilot@example.org"))
        self.assertEqual((user["id"], error), (new["id"], None))  # the next TU Delft login goes there
        self.assertEqual([r[0] for r in con.execute("SELECT action FROM qualification_audit")], ["sso_moved"] * 3)


if __name__ == "__main__":
    unittest.main()
