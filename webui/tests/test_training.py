import datetime
import hashlib
import io
import json
import os
import re
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import web
from core import mail
from training import training
from .test_historical import AppTests
from .test_qualifications import PNG


class TrainingTests(AppTests):
    def setUp(self):
        super().setUp()
        self.sign_in(1)
        settings = patch.dict(os.environ, LOGDB_TRAINING="1")
        settings.start()
        self.addCleanup(settings.stop)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        old = self.app.config.get("TRAINING_IMAGE_DIR")
        self.app.config["TRAINING_IMAGE_DIR"] = Path(folder.name)
        self.addCleanup(self.app.config.__setitem__, "TRAINING_IMAGE_DIR", old)
        created = self.client.post("/api/qualification-types", json={
            "name": "Briefing", "requires_evidence": False, "requires_start": False, "requires_expiry": True})
        self.assertEqual(created.status_code, 200, created.json)
        self.type_id = created.json["id"]

    def add_training(self, **body):
        payload = {"name": "Safety", "type_id": self.type_id, "valid_days": 365, **body}
        r = self.client.post("/api/admin/trainings", json=payload)
        self.assertEqual(r.status_code, 201, r.json)
        return r.json["id"]

    def add_question(self, tid, **body):
        payload = {"prompt": "Pick the safe option", "kind": "single", "points": 1,
                   "choices": [{"label": "Safe", "correct": True}, {"label": "Unsafe", "correct": False}], **body}
        r = self.client.post(f"/api/admin/trainings/{tid}/questions", json=payload)
        self.assertEqual(r.status_code, 201, r.json)
        return r.json["id"]

    def sample_payload(self, **overrides):
        data = {
            "name": "Imported briefing",
            "description": "Mock questions only.",
            "pass_score": 1,
            "valid_days": 30,
            "ask_briefed_by": False,
            "questions": [{
                "prompt": "Which is safe?",
                "kind": "single",
                "points": 1,
                "image": "plot.png",
                "choices": [{"label": "Safe", "correct": True}, {"label": "Unsafe"}],
            }],
        }
        data.update(overrides)
        return data

    def import_file(self, payload, images=None, preview=False, replace=False, type_id=None, as_zip=True):
        data = {"file": None}
        if as_zip:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.writestr("training.json", json.dumps(payload))
                for name, blob in (images or {"plot.png": PNG}).items():
                    zf.writestr(name, blob)
            buf.seek(0)
            data["file"] = (buf, "training.zip")
        else:
            data["file"] = (io.BytesIO(json.dumps(payload).encode("utf-8")), "training.json")
        if preview:
            data["preview"] = "1"
        if replace:
            data["replace"] = "1"
        if type_id is not None:
            data["type_id"] = str(type_id)
        return self.client.post("/api/admin/trainings/import", data=data,
                                content_type="multipart/form-data")

    def test_hidden_when_disabled(self):
        with patch.dict(os.environ, LOGDB_TRAINING="0"):
            self.assertEqual(self.client.get("/training").status_code, 404)
            self.assertEqual(self.client.get("/api/trainings").status_code, 404)
            self.assertFalse(self.client.get("/api/me").json["training"])

    def test_page_loads_every_training_script(self):
        with self.client.get("/training") as response:
            loaded = re.findall(r'src="/(training-[\w-]+\.js)"', response.get_data(as_text=True))
        on_disk = sorted(path.name for path in web.PAGES_DIR.glob("training-*.js"))
        self.assertEqual(sorted(loaded), on_disk)
        for name in loaded:
            with self.client.get("/" + name) as response:
                self.assertEqual(response.status_code, 200, name)
                self.assertEqual(response.headers["Cache-Control"], "no-cache", name)

    def test_me_flag_and_pass_grants_qualification(self):
        self.assertTrue(self.client.get("/api/me").json["training"])
        self.assertEqual(self.client.get("/training").status_code, 200)
        tid = self.add_training()
        qid = self.add_question(tid)
        quiz = self.client.get(f"/api/trainings/{tid}")
        self.assertEqual(quiz.status_code, 200)
        self.assertTrue(all("correct" in c for c in quiz.json["questions"][0]["choices"]))
        self.sign_in(2)
        taker = self.client.get(f"/api/trainings/{tid}")
        self.assertEqual(taker.status_code, 200)
        self.assertFalse(any("correct" in c for q in taker.json["questions"] for c in q["choices"]))
        safe = next(c["id"] for c in quiz.json["questions"][0]["choices"] if c["correct"])
        fail = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): safe + 1}})
        self.assertEqual(fail.status_code, 200, fail.json)
        self.assertFalse(fail.json["passed"])
        self.assertEqual(fail.json["attempts"], 1)
        progress = self.con.execute("SELECT attempts, passed_at, answers_json FROM training_progress"
                                    " WHERE user_id=2 AND training_id=?", (tid,)).fetchone()
        self.assertEqual(progress["attempts"], 1)
        self.assertIsNone(progress["passed_at"])
        self.assertIsNone(progress["answers_json"])
        passed = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): safe}})
        self.assertEqual(passed.status_code, 200, passed.json)
        self.assertTrue(passed.json["passed"])
        self.assertEqual(passed.json["attempts"], 2)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit",
                                          json={"answers": {str(qid): safe}}).status_code, 409)
        row = self.con.execute("SELECT status, valid_from, valid_until, note, filename FROM qualification_submissions"
                               " WHERE id=?", (passed.json["qualification_id"],)).fetchone()
        today = datetime.datetime.now(datetime.timezone.utc).date()
        self.assertEqual(row["status"], "approved")
        self.assertEqual(row["valid_from"], today.isoformat())
        self.assertEqual(row["valid_until"], (today + datetime.timedelta(days=365)).isoformat())
        self.assertIsNone(row["filename"])
        self.assertIn('Training "Safety" passed', row["note"])
        self.assertIn(today.isoformat(), row["note"])
        quals = self.client.get("/api/users/2/qualifications").json["items"]
        match = next(q for q in quals if q["id"] == passed.json["qualification_id"])
        self.assertEqual(match["training_id"], tid)
        self.assertEqual(match["training_user_id"], 2)
        self.assertIn('Training "Safety" passed', match["note"])
        own = self.client.get(f"/api/trainings/{tid}").json  # the person's own pass: score and validity
        self.assertEqual(own["pass_score_text"], "1/1")
        self.assertEqual(own["valid_until"], (today + datetime.timedelta(days=365)).isoformat())
        listed = self.client.get("/api/trainings").json["trainings"]
        self.assertEqual(listed[0]["attempts"], 2)
        self.assertTrue(listed[0]["passed_at"])

    def test_ranking_and_multi_and_images(self):
        tid = self.add_training(type_id=None, valid_days=None)
        multi = self.add_question(tid, prompt="Select both", kind="multi",
                                  choices=[{"label": "A", "correct": True}, {"label": "B", "correct": True},
                                           {"label": "C", "correct": False}])
        ranking = self.add_question(tid, prompt="Order these", kind="ranking",
                                    choices=[{"label": "First"}, {"label": "Second"}, {"label": "Third"}])
        image = self.client.post(f"/api/admin/trainings/{tid}/questions/{multi}/image",
                                 data={"image": (io.BytesIO(PNG), "plot.png")})
        self.assertEqual(image.status_code, 200, image.json)
        self.sign_in(1)
        admin_q = {q["id"]: q for q in self.client.get(f"/api/trainings/{tid}").json["questions"]}
        order = [c["id"] for c in admin_q[ranking]["choices"]]
        correct_multi = [c["id"] for c in admin_q[multi]["choices"] if c["correct"]]
        self.sign_in(2)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(len(quiz["questions"]), 2)
        wrong = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {
            str(multi): correct_multi, str(ranking): list(reversed(order))}})
        self.assertFalse(wrong.json["passed"])
        ok = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {
            str(multi): correct_multi, str(ranking): order}})
        self.assertTrue(ok.json["passed"], ok.json)
        self.assertIsNone(ok.json["qualification_id"])
        pictures = next(q["images"] for q in quiz["questions"] if q["id"] == multi)
        pic = self.client.get(f"/api/trainings/images/{pictures[0]}")
        self.assertEqual(pic.status_code, 200)
        self.assertEqual(pic.data[:8], PNG[:8])

    def test_several_pictures_per_question(self):
        tid = self.add_training(type_id=None, valid_days=None)
        qid = self.add_question(tid)
        url = f"/api/admin/trainings/{tid}/questions/{qid}/image"
        two = self.client.post(url, data={"image": [(io.BytesIO(PNG), "a.png"), (io.BytesIO(PNG), "b.png")]})
        self.assertEqual(two.status_code, 200, two.json)
        self.assertEqual(self.client.post(url, data={"image": (io.BytesIO(PNG), "c.png")}).status_code, 200)
        ids = self.client.get(f"/api/trainings/{tid}").json["questions"][0]["images"]
        self.assertEqual(len(ids), 3)
        self.assertEqual(self.client.delete(f"{url[:-6]}/images/{ids[1]}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["questions"][0]["images"], [ids[0], ids[2]])
        self.assertEqual(self.client.get(f"/api/trainings/images/{ids[1]}").status_code, 404)
        too_many = self.client.post(url, data={"image": [(io.BytesIO(PNG), f"{i}.png") for i in range(5)]})
        self.assertEqual(too_many.status_code, 400, too_many.json)
        self.assertEqual(len(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir())), 2)
        self.sign_in(2)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["questions"][0]["images"], [ids[0], ids[2]])
        self.assertEqual(self.client.get(f"/api/trainings/images/{ids[0]}").status_code, 200)
        self.sign_in(1)
        self.client.delete(f"/api/admin/trainings/{tid}/questions/{qid}")
        self.assertEqual(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir()), [])

    def test_import_several_pictures_and_reading_pictures(self):
        reading = "# Van\n![Power button](pics/power.png)\n![](leds.png)\n\nMissing: ![x](gone.png)"
        question = {**self.sample_payload()["questions"][0], "image": None, "images": ["plot.png", "two.png"]}
        payload = self.sample_payload(questions=[question], reading=reading.replace("Missing: ", ""))
        files = {"plot.png": PNG, "two.png": PNG, "pics/power.png": PNG, "leds.png": PNG, "gone.png": PNG}
        both = self.import_file({**payload, "questions": [{**question, "image": "plot.png"}]}, images=files)
        self.assertEqual(both.status_code, 400, both.json)
        missing = self.import_file(payload, images={"plot.png": PNG, "two.png": PNG})
        self.assertIn("pics/power.png", missing.json["error"])
        created = self.import_file(payload, images=files, type_id=self.type_id)
        self.assertEqual(created.status_code, 201, created.json)
        self.assertEqual(created.json["image_count"], 5)
        tid = created.json["id"]
        t = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(len(t["questions"][0]["images"]), 2)
        self.assertEqual(sorted(p["name"] for p in t["pictures"]), ["gone.png", "leds.png", "pics/power.png"])
        pics = {p["name"]: p["id"] for p in t["pictures"]}
        self.assertIn(f'<div class="pictures"><figure><a href="/api/trainings/images/{pics["pics/power.png"]}"',
                      t["reading_html"])
        self.assertIn("<figcaption>Power button</figcaption>", t["reading_html"])
        # a picture removed in Edit training: the line says so; uploading one of that name replaces it
        self.assertEqual(self.client.delete(f"/api/admin/trainings/{tid}/pictures/{pics['leds.png']}").status_code, 200)
        self.assertIn("Picture not found: leds.png", self.client.get(f"/api/trainings/{tid}").json["reading_html"])
        up = self.client.post(f"/api/admin/trainings/{tid}/pictures",
                              data={"image": [(io.BytesIO(PNG), "leds.png"), (io.BytesIO(PNG), "gone.png")]})
        self.assertEqual(sorted(p["name"] for p in up.json["pictures"]), ["gone.png", "leds.png", "pics/power.png"])
        self.assertEqual(len(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir())), 5)
        self.sign_in(2)
        self.assertEqual(self.client.get(f"/api/trainings/images/{pics['pics/power.png']}").data, PNG)
        self.assertEqual(self.client.post(f"/api/admin/trainings/{tid}/pictures",
                                          data={"image": (io.BytesIO(PNG), "x.png")}).status_code, 403)
        self.sign_in(1)
        exported = self.client.get(f"/api/admin/trainings/{tid}/export")
        with zipfile.ZipFile(io.BytesIO(exported.data)) as zf:
            json_name = next(n for n in zf.namelist() if n.endswith(".json"))
            manifest = json.loads(zf.read(json_name))
            images = {n: zf.read(n) for n in zf.namelist() if n != json_name}
        self.assertEqual(len(manifest["questions"][0]["images"]), 2)
        self.assertNotIn("image", manifest["questions"][0])
        self.assertTrue({"pics/power.png", "leds.png", "gone.png"} <= set(images))
        replaced = self.import_file(manifest, images=images, type_id=self.type_id, replace=True)
        self.assertEqual(replaced.status_code, 200, replaced.json)
        self.assertEqual(len(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir())), 5)  # old files gone
        self.client.delete(f"/api/admin/trainings/{tid}")
        self.assertEqual(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir()), [])

    def test_old_single_question_image_moves_to_training_images(self):
        from core import db
        tid = self.add_training(type_id=None, valid_days=None)
        qid = self.add_question(tid)
        self.con.execute("ALTER TABLE training_questions ADD COLUMN image_path TEXT")
        self.con.execute("ALTER TABLE training_questions ADD COLUMN image_mime TEXT")
        self.con.execute("UPDATE training_questions SET image_path='old.png', image_mime='image/png' WHERE id=?", (qid,))
        db.move_question_images(self.con)
        db.move_question_images(self.con)  # a second start changes nothing
        rows = self.con.execute("SELECT training_id, question_id, path, mime FROM training_images").fetchall()
        self.assertEqual([tuple(r) for r in rows], [(tid, qid, "old.png", "image/png")])
        cols = {r["name"] for r in self.con.execute("PRAGMA table_info(training_questions)")}
        self.assertNotIn("image_path", cols)

    def test_picture_lines_only_with_pictures(self):
        from accounts import welcome
        self.assertEqual(welcome.render("![a](b.png)", footer=False), "<p>![a](b.png)</p>")
        self.assertEqual(training.reading_html("![<a>](b.png)", {"b.png": 3}),
                         '<div class="pictures"><figure><a href="/api/trainings/images/3" target="_blank"'
                         ' rel="noopener"><img src="/api/trainings/images/3" alt="&lt;a&gt;" loading="lazy"></a>'
                         '<figcaption>&lt;a&gt;</figcaption></figure></div>')

    def test_reading_pages_one_per_level_two_heading(self):
        self.assertEqual(training.reading_pages("Intro\n# Title\n### Sub\nText"), [])
        pages = training.reading_pages("Intro\n\n## **Size**\nBig\n### Height\n2 m\n\n## Key\n![Key](key.jpg)",
                                       {"key.jpg": 4})
        self.assertEqual([p["title"] for p in pages], ["Size", "Key"])
        self.assertEqual(pages[0]["html"], "<p>Intro</p><h3><strong>Size</strong></h3><p>Big</p><h3>Height</h3><p>2 m</p>")
        self.assertTrue(pages[1]["html"].startswith("<h3>Key</h3>") and "/api/trainings/images/4" in pages[1]["html"])

    def test_inactive_hidden_and_api_keys_blocked(self):
        tid = self.add_training()
        self.add_question(tid)
        self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json={
            "name": "Safety", "type_id": self.type_id, "valid_days": 365, "active": False}).status_code, 200)
        self.sign_in(2)
        self.assertEqual(self.client.get("/api/trainings").json["trainings"], [])
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").status_code, 404)
        self.sign_in(1)
        self.con.execute("INSERT INTO api_keys(user_id,name,key_hash,prefix,created_at) VALUES (1,'test',?,'test','now')",
                         (hashlib.sha256(b"logdb_test-key").hexdigest(),))
        self.con.commit()
        headers = {"Authorization": "Bearer logdb_test-key"}
        self.assertEqual(self.client.get("/api/trainings", headers=headers).status_code, 403)
        self.assertEqual(self.client.post("/api/admin/trainings", headers=headers,
                                         json={"name": "Other"}).status_code, 403)
        self.assertEqual(self.client.post("/api/admin/trainings/import", headers=headers,
                                          data={"file": (io.BytesIO(b"{}"), "t.json")}).status_code, 403)

    def test_briefed_by_stored_on_pass_only(self):
        self.assertEqual(self.client.post("/api/admin/trainings", json={
            "name": "Needs briefers", "ask_briefed_by": True, "briefers": []}).status_code, 400)
        tid = self.add_training(ask_briefed_by=True, briefers=[1, 3])
        qid = self.add_question(tid)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual({b["id"] for b in quiz["briefers"]}, {1, 3})
        safe = next(c["id"] for c in quiz["questions"][0]["choices"] if c["correct"])
        self.sign_in(2)
        missing = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): safe}})
        self.assertEqual(missing.status_code, 400, missing.json)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit",
                                          json={"answers": {str(qid): safe}, "briefed_by": 2}).status_code, 400)
        fail = self.client.post(f"/api/trainings/{tid}/submit",
                                json={"answers": {str(qid): safe + 1}, "briefed_by": 1})
        self.assertFalse(fail.json["passed"])
        self.assertIsNone(self.con.execute("SELECT briefed_by FROM training_progress"
                                           " WHERE user_id=2 AND training_id=?", (tid,)).fetchone()["briefed_by"])
        passed = self.client.post(f"/api/trainings/{tid}/submit",
                                  json={"answers": {str(qid): safe}, "briefed_by": 1})
        self.assertTrue(passed.json["passed"], passed.json)
        self.assertEqual(self.con.execute("SELECT briefed_by FROM training_progress"
                                          " WHERE user_id=2 AND training_id=?", (tid,)).fetchone()["briefed_by"], 1)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["briefed_by_name"], "Admin")
        self.sign_in(1)
        results = self.client.get(f"/api/admin/trainings/{tid}/results").json["results"]
        self.assertEqual(results[0]["briefed_by_name"], "Admin")

    def test_no_bundled_catalog(self):
        self.assertFalse((Path(training.__file__).parent / "trainings").exists())
        self.assertFalse(hasattr(training, "seed_catalog"))
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM trainings").fetchone()[0], 0)

    def test_import_preview_then_import_and_reject_duplicate(self):
        payload = self.sample_payload()
        preview = self.import_file(payload, preview=True, type_id=self.type_id)
        self.assertEqual(preview.status_code, 200, preview.json)
        self.assertTrue(preview.json["preview"])
        self.assertEqual(preview.json["action"], "create")
        self.assertEqual(preview.json["question_count"], 1)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM trainings").fetchone()[0], 0)
        created = self.import_file(payload, type_id=self.type_id)
        self.assertEqual(created.status_code, 201, created.json)
        tid = created.json["id"]
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(len(quiz["questions"]), 1)
        self.assertEqual(len(quiz["questions"][0]["images"]), 1)
        duplicate = self.import_file(payload, type_id=self.type_id)
        self.assertEqual(duplicate.status_code, 409, duplicate.json)
        admin_q = self.client.get(f"/api/trainings/{tid}").json["questions"][0]
        qid = admin_q["id"]
        safe = next(c["id"] for c in admin_q["choices"] if c["correct"])
        self.sign_in(2)
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit",
                                         json={"answers": {str(qid): safe}}).json["passed"])
        self.sign_in(1)
        replaced = self.import_file(self.sample_payload(description="Replaced"), type_id=self.type_id, replace=True)
        self.assertEqual(replaced.status_code, 200, replaced.json)
        self.assertEqual(replaced.json["action"], "replace")
        self.assertEqual(replaced.json["id"], tid)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM trainings").fetchone()[0], 1)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["description"], "Replaced")
        progress = self.con.execute("SELECT passed_at FROM training_progress WHERE user_id=2 AND training_id=?",
                                    (tid,)).fetchone()
        self.assertIsNotNone(progress["passed_at"])
        self.sign_in(2)  # the kept pass answered questions that were replaced: no score rather than 0
        own = self.client.get(f"/api/trainings/{tid}").json
        self.assertTrue(own["passed_at"])
        self.assertIsNone(own["pass_score_text"])

    def test_failed_import_removes_written_images(self):
        question = self.sample_payload()["questions"][0]
        payload = self.sample_payload(questions=[question, {**question, "image": "two.png"}])
        real, calls = training.check_image_bytes, []

        def fail_on_last_write(name, data):
            calls.append(name)
            if len(calls) == 4:  # two checks while parsing, then the second write
                raise training.TrainingError("disk full")
            return real(name, data)

        with patch.object(training, "check_image_bytes", fail_on_last_write):
            r = self.import_file(payload, images={"plot.png": PNG, "two.png": PNG}, type_id=self.type_id)
        self.assertEqual(r.status_code, 400, r.json)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM trainings").fetchone()[0], 0)
        self.assertEqual(list(Path(self.app.config["TRAINING_IMAGE_DIR"]).iterdir()), [])

    def correct_answers(self, tid, questions):
        """Right answers for the questions a taker was given, from the admin view of the training."""
        with self.client.session_transaction() as session:
            uid = session["uid"]
        self.sign_in(1)
        keys = {q["id"]: q for q in self.client.get(f"/api/trainings/{tid}").json["questions"]}
        self.sign_in(uid)
        return {str(q["id"]): next(c["id"] for c in keys[q["id"]]["choices"] if c["correct"]) for q in questions}

    def test_subset_and_shuffle_stay_fixed_during_an_attempt(self):
        tid = self.add_training(pass_score=8)  # 8 of 10 points
        for i in range(10):
            self.add_question(tid, prompt=f"Q{i}")
        settings = self.client.get(f"/api/trainings/{tid}").json
        body = {k: settings[k] for k in ("name", "type_id", "valid_days", "pass_score")}
        self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json={
            **body, "question_count": 5, "shuffle_questions": True}).status_code, 200)
        self.sign_in(2)
        first = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(len(first["questions"]), 5)
        self.assertEqual((first["needed"], first["asked_points"]), (4, 5))  # 8/10 scaled to the 5 points drawn
        again = self.client.get(f"/api/trainings/{tid}").json  # a reload keeps the attempt
        self.assertEqual([(q["id"], [c["id"] for c in q["choices"]]) for q in again["questions"]],
                         [(q["id"], [c["id"] for c in q["choices"]]) for q in first["questions"]])
        right = self.correct_answers(tid, first["questions"])
        other = next(str(q["id"]) for q in self.client.get(f"/api/trainings/{tid}").json["questions"])
        not_drawn = next(i for i in range(1, 100) if str(i) not in right and self.con.execute(
            "SELECT 1 FROM training_questions WHERE id=? AND training_id=?", (i, tid)).fetchone())
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit",
                                          json={"answers": {str(not_drawn): 1}}).status_code, 400)
        wrong = dict(right)
        wrong[other] = wrong[other] + 1  # one wrong of five: 4 >= 4 still passes
        passed = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": wrong}).json
        self.assertEqual((passed["passed"], passed["score"], passed["total"], passed["needed"]), (True, 4, 5, 4))
        self.assertIsNone(self.con.execute("SELECT draw_json FROM training_progress WHERE user_id=2").fetchone()[0])

    def test_practice_after_a_pass_changes_nothing(self):
        tid = self.add_training()
        self.add_question(tid)
        self.sign_in(2)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        right = self.correct_answers(tid, quiz["questions"])
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json={"answers": right}).json["passed"])
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["questions"], [])
        practice = self.client.get(f"/api/trainings/{tid}?practice=1").json
        self.assertTrue(practice["practice"])
        self.assertEqual(len(practice["questions"]), 1)
        before = dict(self.con.execute("SELECT * FROM training_progress WHERE user_id=2").fetchone())
        wrong = {k: v + 1 for k, v in right.items()}
        result = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": wrong, "practice": True}).json
        self.assertEqual((result["practice"], result["passed"], result["score"]), (True, False, 0))
        self.assertEqual(dict(self.con.execute("SELECT * FROM training_progress WHERE user_id=2").fetchone()), before)

    def test_admin_can_practise_after_a_pass(self):
        tid = self.add_training()
        self.add_question(tid)
        self.sign_in(1)  # an admin gets the editor's questions (with the answers) besides their own test
        quiz = self.client.get(f"/api/trainings/{tid}").json
        right = {str(q["id"]): next(c["id"] for c in q["choices"] if c["correct"]) for q in quiz["questions"]}
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json={"answers": right}).json["passed"])
        practice = self.client.get(f"/api/trainings/{tid}?practice=1").json
        self.assertTrue(practice.get("practice"))  # used to be the editor's view: Practice again did nothing
        self.assertEqual(len(practice["test_questions"]), 1)
        self.assertNotIn("correct", practice["test_questions"][0]["choices"][0])  # no answers in a practice draw
        self.assertIn("access_mail_to", practice)  # admin settings stay
        self.assertIn("correct", self.client.get(f"/api/trainings/{tid}").json["questions"][0]["choices"][0])

    def test_admin_takes_the_training_as_anyone(self):
        tid = self.add_training(pass_score=8)
        for i in range(10):
            self.add_question(tid, prompt=f"Q{i}")
        settings = self.client.get(f"/api/trainings/{tid}").json
        body = {k: settings[k] for k in ("name", "type_id", "valid_days", "pass_score")}
        self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json={
            **body, "question_count": 5, "shuffle_questions": True}).status_code, 200)
        d = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(len(d["questions"]), 10)  # the editor's list, in order, with the answers
        self.assertIn("correct", d["questions"][0]["choices"][0])
        test = d["test_questions"]  # the Training tab: their own draw, without the answers
        self.assertEqual(len(test), 5)
        self.assertNotIn("correct", test[0]["choices"][0])
        self.assertEqual((d["needed"], d["asked_points"]), (4, 5))
        again = self.client.get(f"/api/trainings/{tid}").json["test_questions"]  # a reload keeps the attempt
        self.assertEqual([(q["id"], [c["id"] for c in q["choices"]]) for q in again],
                         [(q["id"], [c["id"] for c in q["choices"]]) for q in test])
        keys = {q["id"]: q for q in d["questions"]}
        right = {str(q["id"]): next(c["id"] for c in keys[q["id"]]["choices"] if c["correct"]) for q in test}
        result = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": right}).json
        self.assertEqual((result["passed"], result["total"]), (True, 5))

    def test_question_order(self):
        tid = self.add_training()
        a, b, c = (self.add_question(tid, prompt=p) for p in ("A", "B", "C"))
        url = f"/api/admin/trainings/{tid}/question-order"
        self.assertEqual(self.client.put(url, json={"question_ids": [c, a, b]}).status_code, 200)
        self.assertEqual([q["prompt"] for q in self.client.get(f"/api/trainings/{tid}").json["questions"]], ["C", "A", "B"])
        for bad in ([c, a], [c, a, a], [c, a, b, 999], ["x"]):  # every question exactly once
            self.assertEqual(self.client.put(url, json={"question_ids": bad}).status_code, 400)
        self.sign_in(2)
        self.assertEqual(self.client.put(url, json={"question_ids": [a, b, c]}).status_code, 403)

    def test_training_order(self):
        a, b, c = (self.add_training(name=n) for n in ("A", "B", "C"))
        url = "/api/admin/trainings/order"
        self.assertEqual(self.client.put(url, json={"training_ids": [c, a, b]}).status_code, 200)
        self.assertEqual([t["name"] for t in self.client.get("/api/trainings").json["trainings"]], ["C", "A", "B"])
        for bad in ([c, a], [c, a, a], [c, a, b, 999], ["x"]):  # every training exactly once
            self.assertEqual(self.client.put(url, json={"training_ids": bad}).status_code, 400)
        self.sign_in(2)
        self.assertEqual(self.client.put(url, json={"training_ids": [a, b, c]}).status_code, 403)

    def test_deleting_a_question_cannot_leave_pass_score_unreachable(self):
        tid = self.add_training(pass_score=2)
        self.add_question(tid)
        last = self.add_question(tid)
        r = self.client.delete(f"/api/admin/trainings/{tid}/questions/{last}")
        self.assertEqual(r.status_code, 400, r.json)
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM training_questions WHERE training_id=?",
                                          (tid,)).fetchone()[0], 2)

    def test_reading_material_must_be_confirmed_before_the_test(self):
        pdf = b"%PDF-1.4 mock reading"
        payload = self.sample_payload(reading="Read the rules.", reading_file="rules.pdf")
        preview = self.import_file(payload, images={"plot.png": PNG, "rules.pdf": pdf}, preview=True)
        self.assertEqual((preview.json["reading_chars"], preview.json["reading_file"]), (15, "rules.pdf"))
        tid = self.import_file(payload, images={"plot.png": PNG, "rules.pdf": pdf}).json["id"]
        admin_q = self.client.get(f"/api/trainings/{tid}").json["questions"][0]
        right = {str(admin_q["id"]): next(c["id"] for c in admin_q["choices"] if c["correct"])}
        self.sign_in(2)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual((quiz["reading"], quiz["reading_file"], quiz["must_read"]), ("Read the rules.", True, True))
        self.assertEqual(quiz["reading_html"], "<p>Read the rules.</p>")
        self.assertEqual(quiz["reading_pages"], [])
        self.assertEqual(self.client.get(f"/api/trainings/{tid}/reading-file").data, pdf)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit", json={"answers": right}).status_code, 409)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/read").status_code, 200)
        self.assertFalse(self.client.get(f"/api/trainings/{tid}").json["must_read"])
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json={"answers": right}).json["passed"])
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/admin/trainings/{tid}/progress/2").status_code, 200)
        exported = zipfile.ZipFile(io.BytesIO(self.client.get(f"/api/admin/trainings/{tid}/export").data))
        manifest = json.loads(exported.read(next(n for n in exported.namelist() if n.endswith(".json"))))
        self.assertEqual((manifest["reading"], exported.read(manifest["reading_file"])), ("Read the rules.", pdf))
        self.sign_in(2)
        self.assertTrue(self.client.get(f"/api/trainings/{tid}").json["must_read"])  # a retake reads again
        self.sign_in(1)
        bad = self.import_file(self.sample_payload(name="Other", reading_file="rules.pdf"),
                               images={"plot.png": PNG, "rules.pdf": b"not a pdf"})
        self.assertEqual(bad.status_code, 400, bad.json)
        missing = self.import_file(self.sample_payload(name="Other", reading_file="gone.pdf"))
        self.assertEqual(missing.status_code, 400, missing.json)
        self.assertFalse(self.client.get(f"/api/trainings/{self.add_training(name='Plain')}").json["must_read"])

    def test_reading_pdf_upload_replace_remove_and_admin_on_inactive_training(self):
        tid = self.add_training(reading="Rules.")
        qid = self.add_question(tid)
        url = f"/api/admin/trainings/{tid}/reading-file"
        upload = lambda blob, name="rules.pdf": self.client.post(url, data={"file": (io.BytesIO(blob), name)},
                                                                  content_type="multipart/form-data")
        self.assertEqual(upload(b"not a pdf").status_code, 400)
        self.assertEqual(upload(b"%PDF-1.4 a", "rules.txt").status_code, 400)
        self.assertEqual(upload(b"%PDF-1.4 first").json["reading_name"], "rules.pdf")
        first = self.con.execute("SELECT reading_path FROM trainings WHERE id=?", (tid,)).fetchone()[0]
        self.assertEqual(upload(b"%PDF-1.4 second", "rules-2026.pdf").status_code, 200)
        self.assertFalse((self.app.config["TRAINING_IMAGE_DIR"] / first).exists())  # old file removed
        self.assertEqual(self.client.get(f"/api/trainings/{tid}/reading-file").data, b"%PDF-1.4 second")
        self.sign_in(2)
        self.assertEqual(upload(b"%PDF-1.4 x").status_code, 403)
        self.sign_in(1)
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}/reading-file").status_code, 404)
        self.assertEqual(os.listdir(self.app.config["TRAINING_IMAGE_DIR"]), [])
        # an admin can try an inactive training end to end
        self.con.execute("UPDATE trainings SET active=0 WHERE id=?", (tid,))
        self.con.commit()
        right = next(c["id"] for c in self.client.get(f"/api/trainings/{tid}").json["questions"][0]["choices"] if c["correct"])
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/read").status_code, 200)
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): right}}).json["passed"])
        self.sign_in(2)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/read").status_code, 404)

    def test_import_rejects_bad_questions_and_evidence_types(self):
        bad = self.import_file(self.sample_payload(questions=[{
            "prompt": "Broken", "kind": "single",
            "choices": [{"label": "A", "correct": True}, {"label": "B", "correct": True}]}]))
        self.assertEqual(bad.status_code, 400)
        self.assertIn("exactly one correct", bad.json["error"])
        evidence = self.client.post("/api/qualification-types", json={
            "name": "Licence", "requires_evidence": True, "requires_start": False, "requires_expiry": False})
        self.assertEqual(evidence.status_code, 200, evidence.json)
        types = self.client.get("/api/trainings").json["types"]
        self.assertTrue(all(t["id"] != evidence.json["id"] for t in types))
        blocked = self.import_file(self.sample_payload(valid_days=None), type_id=evidence.json["id"])
        self.assertEqual(blocked.status_code, 400)
        self.assertIn("evidence", blocked.json["error"].lower())
        named = self.import_file({**self.sample_payload(), "qualification": "Briefing"})
        self.assertEqual(named.status_code, 400)
        self.assertIn("qualification", named.json["error"].lower())
        too_high = self.import_file(self.sample_payload(pass_score=99))
        self.assertEqual(too_high.status_code, 400)
        self.assertIn("pass score", too_high.json["error"].lower())

    def test_export_round_trip(self):
        tid = self.add_training()
        qid = self.add_question(tid)
        self.client.post(f"/api/admin/trainings/{tid}/questions/{qid}/image",
                         data={"image": (io.BytesIO(PNG), "plot.png")})
        exported = self.client.get(f"/api/admin/trainings/{tid}/export")
        self.assertEqual(exported.status_code, 200)
        self.assertIn("zip", exported.content_type)
        with zipfile.ZipFile(io.BytesIO(exported.data)) as zf:
            json_name = next(n for n in zf.namelist() if n.endswith(".json"))
            payload = json.loads(zf.read(json_name))
            images = {n: zf.read(n) for n in zf.namelist() if n != json_name}
        payload["name"] = "Round trip"
        again = self.import_file(payload, images=images, type_id=self.type_id)
        self.assertEqual(again.status_code, 201, again.json)

    def test_retake_after_expiry_and_admin_reset(self):
        tid = self.add_training(valid_days=1)
        qid = self.add_question(tid)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        safe = next(c["id"] for c in quiz["questions"][0]["choices"] if c["correct"])
        self.sign_in(2)
        passed = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): safe}})
        self.assertTrue(passed.json["passed"], passed.json)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit",
                                          json={"answers": {str(qid): safe}}).status_code, 409)
        yesterday = (datetime.datetime.now(datetime.timezone.utc).date()
                     - datetime.timedelta(days=1)).isoformat()
        self.con.execute("UPDATE qualification_submissions SET valid_until=? WHERE id=?",
                         (yesterday, passed.json["qualification_id"]))
        self.con.commit()
        again = self.client.get(f"/api/trainings/{tid}").json
        self.assertIsNone(again["passed_at"])
        self.assertTrue(again["expired_pass"])
        self.assertEqual(len(again["questions"]), 1)
        renewed = self.client.post(f"/api/trainings/{tid}/submit", json={"answers": {str(qid): safe}})
        self.assertTrue(renewed.json["passed"], renewed.json)
        self.sign_in(1)
        reset = self.client.delete(f"/api/admin/trainings/{tid}/progress/2")
        self.assertEqual(reset.status_code, 200, reset.json)
        status = self.con.execute("SELECT status FROM qualification_submissions WHERE id=?",
                                  (renewed.json["qualification_id"],)).fetchone()["status"]
        self.assertEqual(status, "withdrawn")
        audit = self.con.execute("SELECT subject_id, actor_id, action FROM qualification_audit"
                                 " WHERE action='training-reset' ORDER BY id DESC LIMIT 1").fetchone()
        self.assertEqual(audit["subject_id"], 2)
        self.assertEqual(audit["actor_id"], 1)
        self.sign_in(2)
        self.assertIsNone(self.client.get(f"/api/trainings/{tid}").json["passed_at"])
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit",
                                         json={"answers": {str(qid): safe}}).json["passed"])

    def test_expiry_type_needs_valid_days(self):
        r = self.client.post("/api/admin/trainings", json={"name": "No days", "type_id": self.type_id})
        self.assertEqual(r.status_code, 400)
        self.assertIn("validity days", r.json["error"].lower())

    def test_pass_needs_approval_then_reject_allows_retake(self):
        self.assertEqual(self.client.post("/api/admin/trainings", json={
            "name": "Needs review", "needs_approval": True}).status_code, 400)
        tid = self.add_training(needs_approval=True, ask_briefed_by=True, briefers=[1])
        qid = self.add_question(tid)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        safe = next(c["id"] for c in quiz["questions"][0]["choices"] if c["correct"])
        self.sign_in(2)
        passed = self.client.post(f"/api/trainings/{tid}/submit",
                                  json={"answers": {str(qid): safe}, "briefed_by": 1})
        self.assertEqual(passed.status_code, 200, passed.json)
        self.assertTrue(passed.json["passed"])
        self.assertTrue(passed.json["awaiting_approval"])
        sid = passed.json["qualification_id"]
        row = self.con.execute("SELECT status, filename, note FROM qualification_submissions WHERE id=?",
                               (sid,)).fetchone()
        self.assertEqual(row["status"], "pending")
        self.assertIsNone(row["filename"])
        self.assertIn('Training "Safety"', row["note"])
        self.assertIn("passed", row["note"])
        self.assertIn("briefed by", row["note"])
        detail = self.client.get(f"/api/trainings/{tid}").json
        self.assertTrue(detail["awaiting_approval"])
        self.assertIsNone(detail["passed_at"])
        self.assertEqual(detail["questions"], [])
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit",
                                          json={"answers": {str(qid): safe}, "briefed_by": 1}).status_code, 409)
        self.sign_in(1)
        pending = self.client.get("/api/admin/qualification-pending").json["submissions"]
        self.assertTrue(any(s["id"] == sid and s["evidence_label"] for s in pending))
        reject = self.client.post(f"/api/qualification-submissions/{sid}/review", json={"action": "reject"})
        self.assertEqual(reject.status_code, 200, reject.json)
        self.sign_in(2)
        again = self.client.get(f"/api/trainings/{tid}").json
        self.assertFalse(again["awaiting_approval"])
        self.assertEqual(len(again["questions"]), 1)
        approved = self.client.post(f"/api/trainings/{tid}/submit",
                                    json={"answers": {str(qid): safe}, "briefed_by": 1})
        self.assertTrue(approved.json["passed"], approved.json)
        self.assertTrue(approved.json["awaiting_approval"])
        self.sign_in(1)
        ok = self.client.post(
            f"/api/qualification-submissions/{approved.json['qualification_id']}/review",
            json={"action": "approve"})
        self.assertEqual(ok.status_code, 200, ok.json)
        self.sign_in(2)
        done = self.client.get(f"/api/trainings/{tid}").json
        self.assertTrue(done["passed_at"])
        self.assertFalse(done["awaiting_approval"])

    def access_setup(self, **body):
        mail_env = patch.dict(os.environ, {"LOGDB_SMTP_HOST": "relay.example.org", "LOGDB_MAIL_FROM": "logbook@example.org"})
        mail_env.start()
        self.addCleanup(mail_env.stop)
        self.con.execute("UPDATE users SET email=lower(username)||'@example.org'")
        self.con.commit()
        self.assertEqual(self.client.post("/api/admin/trainings", json={
            "name": "Bad", "access_mail_to": "not-an-address", "access_mail_text": "x"}).status_code, 400)
        self.assertEqual(self.client.post("/api/admin/trainings", json={
            "name": "Bad", "access_mail_to": "desk@example.org"}).status_code, 400)
        tid = self.add_training(access_mail_to="desk@example.org; keys@example.org",
                                access_mail_text="{name} ({email}) passed {training} on {date}.", **body)
        qid = self.add_question(tid)
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(quiz["access_mail_to"], "desk@example.org, keys@example.org")
        safe = next(c["id"] for c in quiz["questions"][0]["choices"] if c["correct"])
        return tid, {"answers": {str(qid): safe}}

    def access_mails(self):
        return self.con.execute("SELECT * FROM mail_outbox WHERE kind='access'").fetchall()

    def test_access_mail_only_after_no(self):
        tid, answers = self.access_setup(access_question="Do you already have access to the flight lab?",
                                         access_mail_cc=True)
        self.sign_in(2)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["access_question"],
                         "Do you already have access to the flight lab?")
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit", json=answers).status_code, 400)
        r = self.client.post(f"/api/trainings/{tid}/submit", json={**answers, "access_answer": "yes"})
        self.assertTrue(r.json["passed"], r.json)
        self.assertEqual(self.access_mails(), [])
        self.sign_in(1)
        self.assertEqual(self.client.delete(f"/api/admin/trainings/{tid}/progress/2").status_code, 200)
        self.sign_in(2)
        r = self.client.post(f"/api/trainings/{tid}/submit", json={**answers, "access_answer": "no"})
        self.assertTrue(r.json["passed"], r.json)
        row, = self.access_mails()
        self.assertEqual((row["to_addr"], row["cc_addr"], row["reply_to"]),
                         ("desk@example.org, keys@example.org", "pic@example.org", "pic@example.org"))
        self.assertTrue(row["subject"].startswith("Access request: "), row["subject"])
        self.assertIn("(pic@example.org) passed Safety on ", row["body"])
        self.assertRegex(row["body"], r"\n\nRequest details:\nType: new\nNote: -\nPerson: Pilot\nEmail: pic@example.org\n"
                                      r"Username: pic\nNumber: -\nDepartment: -\nRole: -\nSupervisor: -\nSupervisor email: -\n"
                                      r"Until: -\nPrevious until: -\nTraining: Safety\n"
                                      r"Passed: \d{4}-\d\d-\d\d\nValid until: (\d{4}-\d\d-\d\d|-)\nBriefed by: -\n"
                                      r"Reference: T\d+-U2-\d{4}-\d\d-\d\d$")
        sent = []
        smtp = type("FakeSMTP", (), {"send_message": lambda _, m: sent.append(m), "quit": lambda _: None})()
        mail.send_due(self.con, lambda: smtp)
        msg, = sent
        self.assertEqual((msg["To"], msg["Cc"], msg["Reply-To"]),
                         ("desk@example.org, keys@example.org", "pic@example.org", "pic@example.org"))
        self.assertIn(mail.ACCESS_NOTE, msg.get_body(("plain",)).get_content())
        page = msg.get_body(("html",)).get_content()
        self.assertIn("max-width:960px", page)
        self.assertIn('background:#f5f6f8;border:1px solid #dfe3e8;border-radius:6px', page)  # the details box
        text = re.sub(r"<[^>]+>", "", re.sub(r"</div>|<br>", "\n", page[page.index("Request details:"):]))
        self.assertIn("Request details:\nType: new\nNote: -\nPerson: Pilot\nEmail: pic@example.org\nUsername: pic\n",
                      text)  # same lines as text

    def test_access_mail_tags_from_the_person_profile(self):
        tid, _ = self.access_setup()
        self.con.execute("UPDATE trainings SET valid_days=365, access_mail_text=? WHERE id=?",
                         ("{name} {username} {number} {department} {role} {supervisor} {end_date} {training} {date}"
                          " {valid_until} {briefed_by}", tid))
        dept = self.con.execute("INSERT INTO profile_departments (name) VALUES ('Control and Simulation')").lastrowid
        role = self.con.execute("INSERT INTO profile_roles (name) VALUES ('Visiting Student')").lastrowid
        self.con.execute("INSERT INTO user_profiles (user_id, role_id, department_id, end_date, number)"
                         " VALUES (2, ?, ?, '2027-08-31', 'S1234567')", (role, dept))
        self.con.execute("INSERT INTO user_supervisors (user_id, supervisor_id) VALUES (2, 1)")
        self.con.execute("INSERT INTO user_supervisors (user_id, external_name) VALUES (2, 'Ext Supervisor')")
        row = self.con.execute("SELECT * FROM trainings WHERE id=?", (tid,)).fetchone()
        admin, admin_email = self.con.execute("SELECT COALESCE(display_name, username), email FROM users WHERE id=1").fetchone()
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="1"):
            self.assertTrue(training.queue_access_mail(self.con, 2, row, None, "2026-11-14T10:00:00Z", "Briefer B"))
        body = self.access_mails()[-1]["body"]
        self.assertTrue(body.startswith(f"Pilot pic S1234567 Control and Simulation Visiting Student {admin}, Ext Supervisor"
                                        " 2027-08-31 Safety 2026-11-14 2027-11-14 Briefer B\n\n"), body)
        self.assertIn(f"\nNumber: S1234567\nDepartment: Control and Simulation\nRole: Visiting Student\n"
                      f"Supervisor: {admin}, Ext Supervisor\nSupervisor email: {admin_email}\nUntil: 2027-08-31\nPrevious until: -\nTraining: Safety\nPassed: 2026-11-14\n"
                      "Valid until: 2027-11-14\nBriefed by: Briefer B\n", body)
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="0"):  # profiles off: the stored profile is not used
            training.queue_access_mail(self.con, 2, row, None, "2026-11-14T10:00:00Z")
        self.assertIn("\nNumber: -\nDepartment: -\n", self.access_mails()[-1]["body"])

    def test_access_mail_cc_addresses(self):
        tid, answers = self.access_setup(access_mail_cc=True, access_mail_cc_to="secretary@example.org; desk2@example.org")
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertEqual(quiz["access_mail_cc_to"], "secretary@example.org, desk2@example.org")
        for bad in ({"access_mail_cc_to": "not-an-address"}, {"access_mail_to": "", "access_mail_text": "",
                                                              "access_mail_cc_to": "a@example.org"}):
            body = {"name": "Safety", "type_id": self.type_id, "valid_days": 365, "access_mail_to": "desk@example.org",
                    "access_mail_text": "x", **bad}
            self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json=body).status_code, 400, bad)
        self.sign_in(2)
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json=answers).json["passed"])
        row, = self.access_mails()
        self.assertEqual(row["cc_addr"], "secretary@example.org, desk2@example.org, pic@example.org")

    def test_test_access_mail(self):
        tid, _ = self.access_setup(access_mail_cc=True)
        url = f"/api/admin/trainings/{tid}/test-access-mail"
        form = {"user_id": 2, "access_mail_to": "flow@example.org", "access_mail_text": "Unsaved {name}."}
        queued = self.con.execute("SELECT COUNT(*) FROM mail_outbox").fetchone()[0]
        r = self.client.post(url, json={**form, "send_to": "to"})
        self.assertEqual((r.status_code, r.json["to"]), (200, "flow@example.org"))
        row = self.access_mails()[-1]
        self.assertEqual((row["to_addr"], row["cc_addr"], row["reply_to"]), ("flow@example.org", None, "pic@example.org"))
        self.assertTrue(row["subject"].startswith("Access request: Pilot passed "), row["subject"])
        self.assertTrue(row["body"].startswith("Unsaved Pilot.\n\nRequest details:\n"), row["body"])
        self.assertRegex(row["body"], r"\nReference: T\d+-U2-\d{4}-\d\d-\d\d-test$")
        self.assertEqual(self.con.execute("SELECT COUNT(*) FROM mail_outbox").fetchone()[0], queued + 1)  # no copies
        form["access_mail_cc_to"] = "secretary@example.org"
        self.assertIsNone(self.client.post(url, json={**form, "send_to": "to"}).json["cc"])
        r = self.client.post(url, json={**form, "send_to": "to", "include_cc": True})
        self.assertEqual((r.json["cc"], self.access_mails()[-1]["cc_addr"]), ("secretary@example.org",) * 2)
        me = self.con.execute("SELECT email FROM users WHERE id=1").fetchone()[0]
        r = self.client.post(url, json={**form, "send_to": "me", "include_cc": True})
        self.assertEqual((r.json["to"], r.json["cc"]), (me, None))
        for bad in ({"user_id": 999}, {"send_to": "x"}, {"access_mail_text": ""}):
            self.assertEqual(self.client.post(url, json={**form, "send_to": "to", **bad}).status_code, 400, bad)
        self.sign_in(2)
        self.assertEqual(self.client.post(url, json={**form, "send_to": "to"}).status_code, 403)

    def test_access_mail_waits_for_approval(self):
        tid, answers = self.access_setup(needs_approval=True)
        self.sign_in(2)
        self.assertIsNone(self.client.get(f"/api/trainings/{tid}").json["access_question"])
        r = self.client.post(f"/api/trainings/{tid}/submit", json=answers)
        self.assertTrue(r.json["awaiting_approval"], r.json)
        self.assertEqual(self.access_mails(), [])
        self.sign_in(1)
        self.assertEqual(self.client.post(f"/api/qualification-submissions/{r.json['qualification_id']}/review",
                                          json={"action": "approve"}).status_code, 200)
        row, = self.access_mails()
        self.assertIsNone(row["cc_addr"])
        self.assertEqual(row["reply_to"], "pic@example.org")

    def extension_setup(self, mode, **body):
        """A training with an access mail offering extensions in `mode`; the Pilot (2) passed it and has a profile
        (Master Student, at most 2 years ahead) ending in 20 days."""
        tid, answers = self.access_setup(access_extension=mode, **body)
        profiles_env = patch.dict(os.environ, LOGDB_PERSON_PROFILE="1")
        profiles_env.start()
        self.addCleanup(profiles_env.stop)
        role = self.con.execute("INSERT INTO profile_roles (name, max_years) VALUES ('Master Student', 2)").lastrowid
        self.end = (datetime.date.today() + datetime.timedelta(days=20)).isoformat()
        self.con.execute("INSERT INTO user_profiles (user_id, role_id, department_text, end_date, number)"
                         " VALUES (2, ?, 'Dept', ?, 'S1')", (role, self.end))
        self.con.commit()
        self.sign_in(2)
        self.assertTrue(self.client.post(f"/api/trainings/{tid}/submit", json={**answers, "access_answer": "no"})
                        .json["passed"])
        self.con.execute("DELETE FROM mail_outbox")
        self.con.commit()
        self.later = (datetime.date.today() + datetime.timedelta(days=200)).isoformat()
        return tid, answers

    def profile_end(self):
        return self.con.execute("SELECT end_date FROM user_profiles WHERE user_id=2").fetchone()[0]

    def test_extension_settings(self):
        tid = self.add_training()
        base = {"name": "Safety", "type_id": self.type_id, "valid_days": 365}
        for bad in ({"access_extension": "direct"}, {"access_extension": "x", "access_mail_to": "desk@example.org",
                                                     "access_mail_text": "x"}):
            self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json={**base, **bad}).status_code, 400, bad)
        self.assertEqual(self.client.put(f"/api/admin/trainings/{tid}", json={
            **base, "access_extension": "approval", "access_mail_to": "desk@example.org",
            "access_mail_text": "x"}).status_code, 200)
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["access_extension"], "approval")

    def test_extension_sent_directly(self):
        tid, _ = self.extension_setup("direct", access_question="Do you already have access?", access_mail_cc=True)
        offer = self.client.get(f"/api/trainings/{tid}").json["extension"]
        self.assertEqual((offer["mode"], offer["end_date"], offer["open"]), ("direct", self.end, None))
        url = f"/api/trainings/{tid}/extension"
        too_late = (datetime.date.today() + datetime.timedelta(days=3 * 366)).isoformat()
        for bad in ({"end_date": self.end}, {"end_date": "2027-13-01"}, {"end_date": too_late},
                    {"end_date": self.later, "note": "x" * 301}):
            self.assertEqual(self.client.post(url, json=bad).status_code, 400, bad)
        r = self.client.post(url, json={"end_date": self.later, "note": "Project  extended\nby a year"})
        self.assertEqual((r.status_code, r.json["status"]), (200, "sent"), r.json)
        self.assertEqual(self.profile_end(), self.later)
        row, = self.access_mails()
        self.assertEqual(row["subject"], f"Access request: Pilot, extension of Safety until {self.later}")
        self.assertEqual(row["cc_addr"], "pic@example.org")
        self.assertIn(f"\n\nRequest details:\nType: extension\nNote: Project extended by a year\nPerson: Pilot\n",
                      row["body"])
        self.assertIn(f"\nUntil: {self.later}\nPrevious until: {self.end}\nTraining: Safety\n", row["body"])
        self.assertRegex(row["body"], rf"\nReference: T{tid}-U2-\d{{4}}-\d\d-\d\d-E{r.json['id']}$")
        even_later = (datetime.date.today() + datetime.timedelta(days=300)).isoformat()
        self.assertEqual(self.client.post(url, json={"end_date": even_later}).status_code, 409)  # once a day
        history = self.client.get  # the Decided view lists it as automatic
        self.sign_in(1)
        items = history("/api/admin/approval-history?kind=extension").json["items"]
        self.assertEqual([(i["outcome"], i["automatic"], i["end_date"]) for i in items], [("approved", True, self.later)])
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="0"):  # no end date to extend without profiles
            self.sign_in(2)
            self.assertIsNone(self.client.get(f"/api/trainings/{tid}").json["extension"])
            self.assertEqual(self.client.post(url, json={"end_date": even_later}).status_code, 409)

    def test_queue_shows_work_supervisor_and_end_date(self):
        tid, _ = self.extension_setup("approval")
        self.con.execute("UPDATE user_profiles SET work='Drone landing' WHERE user_id=2")
        self.con.execute("INSERT INTO user_supervisors (user_id, external_name) VALUES (2, 'Dr. Ext')")
        self.con.commit()
        self.client.post(f"/api/trainings/{tid}/extension", json={"end_date": self.later})
        self.sign_in(1)
        item, = self.client.get("/api/admin/extension-pending").json["extensions"]
        self.assertEqual((item["work"], item["supervisors"], item["until"]), ("Drone landing", "Dr. Ext", self.end))
        for item in self.client.get("/api/admin/qualification-pending").json["submissions"]:
            self.assertEqual((item["work"], item["supervisors"]), ("Drone landing", "Dr. Ext"))
        with patch.dict(os.environ, LOGDB_PERSON_PROFILE="0"):
            item, = self.client.get("/api/admin/extension-pending").json["extensions"]
            self.assertNotIn("work", item)

    def test_extension_after_approval(self):
        tid, _ = self.extension_setup("approval")
        url = f"/api/trainings/{tid}/extension"
        self.assertEqual(self.client.post(url, json={"end_date": self.later}).json["status"], "pending")
        self.assertEqual((self.profile_end(), self.access_mails()), (self.end, []))
        self.assertEqual(self.client.get(f"/api/trainings/{tid}").json["extension"]["open"]["status"], "pending")
        self.assertEqual(self.client.get("/api/admin/extension-pending").status_code, 403)
        self.sign_in(1)
        first, = self.client.get("/api/admin/extension-pending").json["extensions"]
        self.assertEqual((first["person"], first["training"], first["end_date"], first["previous_end"]),
                         ("Pilot", "Safety", self.later, self.end))
        r = self.client.post(f"/api/training-extensions/{first['id']}/review", json={"action": "reject", "reason": "No"})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual((self.profile_end(), self.access_mails()), (self.end, []))
        self.assertEqual(self.client.post(f"/api/training-extensions/{first['id']}/review",
                                          json={"action": "approve"}).status_code, 409)
        self.sign_in(2)
        self.assertEqual(self.client.post(url, json={"end_date": self.later}).status_code, 200)
        self.sign_in(1)
        second, = self.client.get("/api/admin/extension-pending").json["extensions"]
        self.assertEqual(self.client.post(f"/api/training-extensions/{second['id']}/review",
                                          json={"action": "approve"}).status_code, 200)
        self.assertEqual(self.profile_end(), self.later)
        row, = self.access_mails()
        self.assertIn("Type: extension", row["body"])
        items = self.client.get("/api/admin/approval-history?kind=extension").json["items"]
        self.assertEqual(sorted((i["outcome"], i["automatic"]) for i in items), [("approved", False), ("rejected", False)])

    def test_revoking_the_qualification_withdraws_the_extension_and_allows_a_retake(self):
        tid, _ = self.extension_setup("approval")
        url = f"/api/trainings/{tid}"
        self.assertEqual(self.client.post(url + "/extension", json={"end_date": self.later}).json["status"], "pending")
        self.assertIsNotNone(self.client.get(url).json["passed_at"])
        sid = self.con.execute("SELECT submission_id FROM training_progress WHERE user_id=2 AND training_id=?",
                               (tid,)).fetchone()[0]
        self.sign_in(1)
        r = self.client.post(f"/api/qualification-submissions/{sid}/revoke", json={"reason": "Practical part missing"})
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(self.client.get("/api/admin/extension-pending").json["extensions"], [])
        self.sign_in(2)
        training = self.client.get(url).json
        self.assertIsNone(training["passed_at"])
        self.assertTrue(training["questions"])

    def test_extension_after_retaking_the_test(self):
        tid, answers = self.extension_setup("retake", access_question="Do you already have access?")
        before = self.client.get(f"/api/trainings/{tid}").json
        self.assertFalse(before["extension_retake"])
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit", json=answers).status_code, 409)
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/extension", json={"end_date": self.later})
                         .json["status"], "retake")
        quiz = self.client.get(f"/api/trainings/{tid}").json
        self.assertTrue(quiz["extension_retake"])
        self.assertTrue(quiz["questions"])
        self.assertIsNone(quiz["access_question"])  # not asked: the person already has access
        self.assertEqual(self.access_mails(), [])
        r = self.client.post(f"/api/trainings/{tid}/submit", json=answers)
        self.assertTrue(r.json["passed"], r.json)
        self.assertEqual(self.profile_end(), self.later)
        row, = self.access_mails()
        self.assertIn("Type: extension", row["body"])
        after = self.client.get(f"/api/trainings/{tid}").json
        self.assertFalse(after["extension_retake"])
        self.assertIsNone(after["extension"]["open"])
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/submit", json=answers).status_code, 409)
        # withdrawing a retake closes the test again
        self.assertEqual(self.client.post(f"/api/trainings/{tid}/extension", json={
            "end_date": (datetime.date.today() + datetime.timedelta(days=300)).isoformat()}).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/trainings/{tid}/extension").status_code, 200)
        self.assertFalse(self.client.get(f"/api/trainings/{tid}").json["extension_retake"])
        self.assertEqual(self.client.delete(f"/api/trainings/{tid}/extension").status_code, 404)

    def test_end_date_reminder_links_the_extension(self):
        tid, _ = self.extension_setup("direct")
        today = datetime.date.today() + datetime.timedelta(days=13)  # the end date is 7 days ahead
        mail.queue_reminders(self.con, today)
        row = self.con.execute("SELECT body FROM mail_outbox WHERE user_id=2 AND kind='expiry'").fetchone()
        self.assertIn("request an access extension for Safety", row["body"])
        self.assertTrue(row["body"].endswith(f"/training?id={tid}&extend=1"), row["body"])


class ScoreTests(unittest.TestCase):
    def test_answer_correct_helpers(self):
        choices = [{"id": 1, "label": "A", "correct": 1, "sort_order": 0},
                   {"id": 2, "label": "B", "correct": 0, "sort_order": 1},
                   {"id": 3, "label": "C", "correct": 1, "sort_order": 2}]
        self.assertTrue(training.answer_correct("single", choices, 1))
        self.assertFalse(training.answer_correct("single", choices, 2))
        self.assertTrue(training.answer_correct("multi", choices, [1, 3]))
        self.assertFalse(training.answer_correct("multi", choices, [1]))
        self.assertTrue(training.answer_correct("ranking", choices, [1, 2, 3]))
        self.assertFalse(training.answer_correct("ranking", choices, [3, 2, 1]))
        earned, total = training.score_answers(
            [{"id": 10, "kind": "single", "points": 2}], {10: choices}, {10: 1})
        self.assertEqual((earned, total), (2, 2))


class AccessRoleConditionTests(unittest.TestCase):
    TEXT = ("Please add {name} to:\n{if role: PhD Student, PostDoc, Staff}\n  **062 Employee**\n"
            "{elif role: Extern}\n  Guest\n{else}\n  **061 Student**\n{end}\nThanks")

    def fill(self, role):
        values = {key: "-" for key in training.PLACEHOLDERS}
        values.update({"{name}": "Jan", "{role}": role})
        return training.fill_access(self.TEXT, values)

    def test_part_per_role(self):
        self.assertEqual(self.fill("phd student"), "Please add Jan to:\n  **062 Employee**\nThanks")
        self.assertEqual(self.fill("Extern"), "Please add Jan to:\n  Guest\nThanks")
        self.assertEqual(self.fill("-"), "Please add Jan to:\n  **061 Student**\nThanks")

    def test_unbalanced_conditions_refused(self):
        for text in ("{if role: Staff}\na", "{else}\na\n{end}", "{if role: A}\n{if role: B}\n{end}", "{if role:}\n{end}"):
            with self.assertRaises(training.TrainingError):
                training.access_fields({"access_mail_to": "a@example.org", "access_mail_text": text})
