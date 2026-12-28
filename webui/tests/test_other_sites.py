"""Other sites cannot change data or run script through a signed-in person's browser."""
import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

from .test_historical import AppTests

STATIC = Path(__file__).resolve().parents[1] / "static"


class OtherSiteTests(AppTests):
    def change(self, date="2010-01-01", **headers):
        return self.client.post("/api/historical", json={**self.body, "date": date}, headers=headers).status_code

    def test_changes_from_other_sites_are_refused(self):
        for site in ("same-site", "cross-site"):
            self.assertEqual(self.change(**{"Sec-Fetch-Site": site}), 403)
        for origin in ("https://other.example.org", "null"):
            self.assertEqual(self.change(Origin=origin), 403)
        login = self.client.post("/login", data={"username": "x"}, headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(login.status_code, 403)
        self.assertEqual(self.client.get("/api/logbook").json, [])

    def test_own_pages_and_scripts_may_change(self):
        own = ({"Sec-Fetch-Site": "same-origin"}, {"Sec-Fetch-Site": "none"}, {"Origin": "http://localhost"}, {})
        for day, headers in enumerate(own, start=1):
            self.assertEqual(self.change(date=f"2010-01-0{day}", **headers), 201, headers)

    def test_reading_and_api_keys_are_not_checked(self):
        other = {"Sec-Fetch-Site": "cross-site"}
        self.assertEqual(self.client.get("/api/logbook", headers=other).status_code, 200)
        key = self.client.post("/api/logs/check", json={}, headers={**other, "Authorization": "Bearer nope"})
        self.assertEqual(key.status_code, 401)  # refused as a key, not as another site


class PageTests(unittest.TestCase):
    def test_revoke_button_holds_no_key_name(self):
        self.assertEqual(re.findall(r'onclick="(revoke\([^"]*)"', (STATIC / "account.html").read_text()),
                         ["revoke(${k.id})"])

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_profile_returns_only_to_own_pages(self):
        function = re.search(r"function safeNext\(\) \{.*?\n\}", (STATIC / "profile.html").read_text(), re.S).group()
        targets = {"/flights?a=1": "/flights?a=1", "/\\example.org": "/", "//example.org": "/", "/\t/example.org": "/",
                   "https://example.org": "/", "/profile": "/", None: "/account?tab=profile"}
        script = f"let next; {function}; console.log(JSON.stringify({json.dumps(list(targets))}.map(n => (next = n, safeNext()))))"
        out = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), list(targets.values()))


if __name__ == "__main__":
    unittest.main()
