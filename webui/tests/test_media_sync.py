"""Media sync: the time, origin and position of videos and photos on a flight (logbook/media.py, attachments.py)."""
import shutil
import struct
import subprocess
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from logbook import media
from . import test_attachments, test_historical

TAKEOFF = datetime(2026, 12, 10, 13, 0, tzinfo=timezone.utc).timestamp()


def exif_jpeg(when="2026:12:10 14:01:00", zone="+01:00", make="Canon", model="EOS R6", gps=None):
    """A tiny JPEG holding only an EXIF block (big-endian TIFF): Make, Model, DateTimeOriginal, OffsetTimeOriginal and
    optionally GPS (lat, lon, alt)."""
    entries, blobs = {}, []

    def ascii_(text):
        return 2, len(text) + 1, text.encode() + b"\0"

    def rationals(*values):
        return 5, len(values), b"".join(struct.pack(">II", round(v * 10000), 10000) for v in values)

    ifd0 = {0x010F: ascii_(make), 0x0110: ascii_(model)}
    exif = {0x9003: ascii_(when)}
    if zone:
        exif[0x9011] = ascii_(zone)
    gpsd = None
    if gps:
        lat, lon, alt = gps
        dms = lambda v: (int(abs(v)), int(abs(v) * 60 % 60), abs(v) * 3600 % 60)  # noqa: E731
        gpsd = {1: ascii_("N" if lat >= 0 else "S"), 2: rationals(*dms(lat)), 3: ascii_("E" if lon >= 0 else "W"),
                4: rationals(*dms(lon)), 5: (1, 1, b"\0"), 6: rationals(alt)}

    def build(tags, start, extra):
        tags = {**tags, **extra}
        head = struct.pack(">H", len(tags))
        data_at = start + 2 + 12 * len(tags) + 4
        data = b""
        for tag in sorted(tags):
            kind, count, raw = tags[tag]
            if len(raw) <= 4:
                head += struct.pack(">HHI", tag, kind, count) + raw.ljust(4, b"\0")
            else:
                head += struct.pack(">HHII", tag, kind, count, data_at + len(data))
                data += raw + (b"\0" if len(raw) % 2 else b"")
        return head + b"\0\0\0\0" + data

    # layout: header (8) | IFD0 | Exif IFD | GPS IFD, each found by its offset
    pointers = {0x8769: (4, 1, b"\0\0\0\0")}
    if gpsd:
        pointers[0x8825] = (4, 1, b"\0\0\0\0")
    first = build(ifd0, 8, pointers)
    exif_at = 8 + len(first)
    pointers[0x8769] = (4, 1, struct.pack(">I", exif_at))
    second = build(exif, exif_at, {})
    if gpsd:
        pointers[0x8825] = (4, 1, struct.pack(">I", exif_at + len(second)))
    first = build(ifd0, 8, pointers)
    tiff = b"MM\0*" + struct.pack(">I", 8) + first + second + (build(gpsd, exif_at + len(second), {}) if gpsd else b"")
    app1 = b"Exif\0\0" + tiff
    return b"\xff\xd8\xff\xe1" + struct.pack(">H", len(app1) + 2) + app1 + b"\xff\xda\0\x02" + b"\0" * 64


def probed(start="2026-12-10T13:01:05Z", duration=120.0, width=1920, height=1080, make="GoPro", model="HERO12",
           spherical=False):
    return dict(start=media.parse_time(start), duration=duration, width=width, height=height, spherical=spherical,
                make=make, model=model, serial=None)


class MediaReadingTests(unittest.TestCase):
    def test_photo_exif_time_gps_and_camera(self):
        info = media.photo_info(exif_jpeg(gps=(52.1, 4.2, 30.0)))
        self.assertEqual(info["start"], datetime(2026, 12, 10, 13, 1, tzinfo=timezone.utc))
        self.assertEqual((info["time_source"], info["make"], info["model"]), ("exif", "Canon", "EOS R6"))
        self.assertAlmostEqual(info["lat"], 52.1, places=4)
        self.assertAlmostEqual(info["lon"], 4.2, places=4)
        self.assertAlmostEqual(info["alt"], 30.0, places=2)
        local = media.photo_info(exif_jpeg(zone=None))
        self.assertEqual(local["time_source"], "exif-local")
        self.assertEqual(media.photo_info(b"\xff\xd8\xff\xda\0\0"), {})

    def test_probe_json(self):
        info = media.parse_probe({"format": {"duration": "12.5", "tags": {"creation_time": "2026-12-10T13:01:05.000000Z"}},
                                  "streams": [{"codec_type": "video", "width": 1080, "height": 1920,
                                               "side_data_list": [{"rotation": -90}], "tags": {"handler_name": "Insta360"}}]})
        self.assertEqual((info["width"], info["height"], info["duration"], info["make"]), (1920, 1080, 12.5, "Insta360"))
        self.assertEqual(info["start"], datetime(2026, 12, 10, 13, 1, 5, tzinfo=timezone.utc))
        apple = media.parse_probe({"format": {"tags": {"com.apple.quicktime.creationdate": "2026-12-10T14:01:05+0100",
                                                       "creation_time": "1970-01-01T00:00:00Z"}},
                                   "streams": [{"codec_type": "video", "width": 4, "height": 2,
                                                "side_data_list": [{"side_data_type": "Spherical Mapping"}]}]})
        self.assertEqual(apple["start"], datetime(2026, 12, 10, 13, 1, 5, tzinfo=timezone.utc))
        self.assertTrue(apple["spherical"])
        self.assertIsNone(media.parse_time("1904-01-01T00:00:00Z"))

    def test_samsung_end_time_is_moved_to_the_start(self):
        # Samsung writes creation_time when the recording stops; the name holds the local start (UTC+1 here)
        end = datetime(2026, 12, 15, 14, 1, 52, tzinfo=timezone.utc).timestamp()
        self.assertEqual(media.recording_start(end, 25.07, "20261215_150127.mp4"), end - 25.07)
        self.assertEqual(media.recording_start(end, 25.07, "clip.mp4"), end)  # nothing tells
        self.assertEqual(media.recording_start(end, 25.07, "clip.mp4", end_stamped=True), end - 25.07)
        start = datetime(2026, 12, 15, 14, 1, 27, tzinfo=timezone.utc).timestamp()
        self.assertEqual(media.recording_start(start, 25.07, "20261215_150127.mp4"), start)  # already the start
        info = media.parse_probe({"format": {"duration": "25.07", "tags": {"creation_time": "2026-12-15T14:01:52.000000Z",
                                                                         "com.samsung.android.utc_offset": "+0100"}},
                                  "streams": [{"codec_type": "video", "width": 1920, "height": 1080}]})
        self.assertTrue(info["end_stamped"])
        self.assertEqual(info["make"], "Samsung")

    def test_whole_hours_off(self):
        self.assertEqual(media.hours_off(TAKEOFF - 7200 + 30, 300, TAKEOFF, TAKEOFF + 600), 7200)
        self.assertIsNone(media.hours_off(TAKEOFF + 30, 300, TAKEOFF, TAKEOFF + 600))  # on the flight already
        self.assertIsNone(media.hours_off(TAKEOFF - 20 * 3600, 300, TAKEOFF, TAKEOFF + 600))  # too far off


class MediaSyncTests(test_historical.AppTests):
    upload_file = test_attachments.AttachmentTests.upload_file
    log = test_attachments.AttachmentTests.log

    def setUp(self):
        super().setUp()
        self.log_target, self.flight = self.log()
        # The aircraft: at 52.0/4.0, 100 m up, from takeoff for 10 minutes
        track = [(TAKEOFF + s, 52.0, 4.0, 100.0) for s in range(0, 600, 2)]
        config = patch.dict(self.app.config, ATTACHMENT_FFPROBE="ffprobe", ATTACHMENT_TRACK=lambda con, fid: track)
        config.start()
        self.addCleanup(config.stop)

    def media(self):
        response = self.client.get(f'/api/flights/{self.flight["id"]}/media')
        self.assertEqual(response.status_code, 200, response.json)
        return {m["filename"]: m for m in response.json["media"]}

    def sync(self, aid, **body):
        return self.client.put(f"/api/attachments/{aid}/sync", json=body)

    def test_video_probed_once_and_synced_for_every_link(self):
        aid = self.upload_file([self.flight, self.log_target], b"\0" * 5000, "clip.mp4").json["id"]
        self.assertEqual(self.con.execute("SELECT compressed FROM attachments").fetchone()[0], 0)  # seekable
        with patch.object(media, "probe_video", return_value=probed()) as probe:
            first, again = self.media(), self.media()
        self.assertEqual(probe.call_count, 1)  # read once, then from attachment_media
        clip = first["clip.mp4"]
        self.assertEqual(clip, again["clip.mp4"])
        self.assertEqual((clip["kind"], clip["origin"], clip["start_utc"], clip["duration_s"]),
                         ("video", "ground", "2026-12-10T13:01:05.000Z", 120.0))
        self.assertTrue(clip["can_sync"])
        self.assertEqual(self.sync(aid, offset_s=-3.5).status_code, 200)
        self.assertEqual(self.media()["clip.mp4"]["start_utc"], "2026-12-10T13:01:01.500Z")
        listed = self.client.get(f'/api/attachments?kind=log&id={self.log_target["id"]}').json["files"][0]
        self.assertEqual(listed["media"]["start_utc"], "2026-12-10T13:01:01.500Z")  # the file's time, everywhere
        self.assertEqual(self.sync(aid, reset=True).json["offset_s"], 0)
        audit = self.con.execute("SELECT path, area FROM admin_audit").fetchall()
        self.assertEqual([(r["path"], r["area"]) for r in audit], [(f"/api/attachments/{aid}/sync", "logs")] * 2)

    def test_modules_add_to_the_media_and_to_a_change_of_its_time(self):
        """The hooks media, media_flight, media_sync and media_changed (modules/__init__.py)."""
        changed = []

        def saving(con, m, changes):
            if "offset_s" in changes:
                changes["offset_s"] += 1
        hooks = {"media": [("demo", lambda m: {"note": m["attachment_id"]})],
                 "media_flight": [("demo", lambda con, m, origin, start: {"fit": [origin, start]})],
                 "media_sync": [("demo", saving)], "media_changed": [("demo", lambda: changed.append(1))]}
        aid = self.upload_file([self.flight], b"\0" * 5000, "clip.mp4").json["id"]
        with patch.object(media, "probe_video", return_value=probed()):
            self.assertNotIn("note", self.media()["clip.mp4"])  # without a module
        with patch.dict(self.ns["MODULES"].hooks, hooks):
            clip = self.media()["clip.mp4"]
            self.assertEqual((clip["note"], clip["fit"]), (aid, ["ground", TAKEOFF + 65]))
            changed.clear()
            answer = self.sync(aid, offset_s=2).json
            self.assertEqual((answer["offset_s"], answer["note"], changed), (3, aid, [1]))

    def test_end_of_recording_times_corrected(self):
        self.upload_file([self.flight], b"\0" * 5000, "20261210_135905.mp4")
        with patch.object(media, "probe_video", return_value=probed()):  # 13:01:05Z, 120 s: the end
            self.assertEqual(self.media()["20261210_135905.mp4"]["start_utc"], "2026-12-10T12:59:05.000Z")
        # read before the correction existed: corrected once at start, then left alone
        self.con.execute("UPDATE attachment_media SET meta_start_utc='2026-12-10T13:01:05.000Z'")
        self.assertEqual(media.correct_end_times(self.con), 1)
        self.assertEqual(media.correct_end_times(self.con), 0)
        self.assertEqual(self.media()["20261210_135905.mp4"]["start_utc"], "2026-12-10T12:59:05.000Z")

    def test_gcs_video_starts_at_the_time_in_its_name(self):
        amsterdam = ZoneInfo("Europe/Amsterdam")
        self.assertEqual(media.iso(media.gcs_start("26_07_14__11_47_05__video__ISO_view.mp4", amsterdam)[0]),
                         "2026-07-14T09:47:05.000Z")  # summer time
        for other in ("clip.mp4", "26_12_10__14_01_05__audio__GCS.opus", "26_13_40__14_01_05__video__Top.mp4"):
            self.assertIsNone(media.gcs_start(other, amsterdam))
        names = [f"26_12_10__14_01_05__video__{label}.mp4" for label in ("Top_view", "ISO_view")]
        ids = [self.upload_file([self.flight], bytes([i]) * 5000, n).json["id"] for i, n in enumerate(names)]
        with patch.object(media, "probe_video", return_value=dict(probed(), start=None)):
            found = self.media()
        for n in names:
            self.assertEqual((found[n]["start_utc"], found[n]["source"]), ("2026-12-10T13:01:05.000Z", "name"))
        # read before this existed: filled in once at start-up, but not over a start set by hand
        self.con.execute("UPDATE attachment_media SET meta_start_utc=NULL, time_source=NULL")
        self.con.execute("UPDATE attachment_media SET offset_s=1 WHERE attachment_id=?", (ids[1],))
        self.assertEqual(media.fill_gcs_times(self.con, amsterdam), 1)
        self.assertEqual(media.fill_gcs_times(self.con, amsterdam), 0)
        found = self.media()
        self.assertEqual([found[n]["meta_start_utc"] for n in names], ["2026-12-10T13:01:05.000Z", None])

    def test_gcs_video_tagged_by_the_upload_starts_to_the_millisecond(self):
        # the Paparazzi Center upload writes the exact start in the comment; the name keeps whole seconds
        info = media.parse_probe({"format": {"tags": {"comment": "start_unix_time=1796907665.437"}},
                                  "streams": [{"codec_type": "video", "width": 4, "height": 2}]})
        self.assertEqual(info["start_unix_time"], 1796907665.437)
        amsterdam = ZoneInfo("Europe/Amsterdam")
        name = "26_12_14__11_47_05__video__Top_view.mp4"
        self.assertEqual(media.gcs_start(name, amsterdam, 1797245225.437)[1], "video")
        self.assertEqual(media.gcs_start(name, amsterdam, 1797245225.437 + 60)[1], "name")  # not this file's time
        self.upload_file([self.flight], b"v" * 5000, "26_12_10__14_01_05__video__Top_view.mp4")
        with patch.object(media, "probe_video", return_value=dict(probed(), start=None, start_unix_time=1796907665.437)):
            found = self.media()["26_12_10__14_01_05__video__Top_view.mp4"]
        self.assertEqual((found["start_utc"], found["source"]), ("2026-12-10T13:01:05.437Z", "video"))

    def test_failed_probe_kept_and_no_ffmpeg_means_plain_file(self):
        self.upload_file([self.flight], b"\0" * 5000, "broken.mp4")
        with patch.object(media, "probe_video", side_effect=ValueError("ffprobe could not read the file")) as probe:
            self.assertEqual(self.media()["broken.mp4"]["probe_error"], "ffprobe could not read the file")
            self.media()
        self.assertEqual(probe.call_count, 1)
        self.upload_file([self.flight], b"\0" * 5000, "other.mp4")
        with patch.dict(self.app.config, ATTACHMENT_FFPROBE=None), patch.object(media, "probe_video") as probe:
            self.assertNotIn("other.mp4", self.media())
        probe.assert_not_called()

    def test_local_time_as_utc_is_proposed_not_applied(self):
        self.upload_file([self.flight], b"\0" * 5000, "gopro.mp4")
        with patch.object(media, "probe_video", return_value=probed(start="2026-12-10T15:01:05Z")):
            clip = self.media()["gopro.mp4"]
        self.assertEqual((clip["suggest_offset_s"], clip["offset_s"]), (-7200, 0))
        # a photo with its time zone (or GPS time) taken an hour before the flight is not "an hour off"
        self.upload_file([self.flight], b"\0" * 5000, "early.jpg")
        early = dict(start=media.parse_time("2026-12-10T12:01:05Z"), time_source="exif")
        with patch.object(media, "read_photo", return_value=early):
            self.assertIsNone(self.media()["early.jpg"]["suggest_offset_s"])
        self.con.execute("UPDATE attachment_media SET time_source='exif-local' WHERE time_source='exif'")
        self.assertEqual(self.media()["early.jpg"]["suggest_offset_s"], 3600)

    def test_origin_guess_and_memory_per_camera(self):
        first = self.upload_file([self.flight], exif_jpeg(), "a.jpg").json["id"]
        self.assertEqual(self.media()["a.jpg"]["origin"], "ground")  # any other camera: ground
        response = self.sync(first, origin="onboard")
        self.assertTrue(response.json["camera_remembered"])
        self.upload_file([self.flight], exif_jpeg(when="2026:12:10 14:02:00"), "b.jpg")
        found = self.media()
        self.assertEqual((found["a.jpg"]["origin_set"], found["b.jpg"]["origin"], found["b.jpg"]["origin_set"]),
                         ("manual", "onboard", "guessed"))
        # Insta360: onboard by default, and a change is not remembered for the camera
        insta = self.upload_file([self.flight], b"\0" * 5000, "VID_360.mp4").json["id"]
        with patch.object(media, "probe_video", return_value=probed(width=5760, height=2880, make="Insta360", model="X4")):
            self.assertEqual(self.media()["VID_360.mp4"]["kind"], "video360")
        self.assertEqual(self.media()["VID_360.mp4"]["origin"], "onboard")
        self.assertFalse(self.sync(insta, origin="ground").json["camera_remembered"])
        self.assertEqual(self.sync(insta, projection="flat").json["kind"], "video")

    def test_gps_decides_onboard_or_ground(self):
        self.upload_file([self.flight], exif_jpeg(model="A", gps=(52.0, 4.0, 98.0)), "air.jpg")
        self.upload_file([self.flight], exif_jpeg(model="B", gps=(52.01, 4.0, 2.0)), "field.jpg")
        found = self.media()
        self.assertEqual((found["air.jpg"]["origin"], found["field.jpg"]["origin"]), ("onboard", "ground"))
        self.assertEqual(found["field.jpg"]["position_source"], "exif")

    def test_ground_point_and_access(self):
        aid = self.upload_file([self.flight], exif_jpeg(), "pic.jpg").json["id"]
        self.assertEqual(self.sync(aid, lat=52.001, lon=4.002).json["position_source"], "manual")
        self.assertEqual(self.sync(aid, lat=91, lon=0).status_code, 400)
        self.assertEqual(self.sync(aid, offset_s="x").status_code, 400)
        self.sign_in(3)  # view only: sees the file, may not change its time
        self.assertTrue("pic.jpg" in self.media() and not self.media()["pic.jpg"]["can_sync"])
        self.assertEqual(self.sync(aid, offset_s=5).status_code, 403)
        self.sign_in(4)  # outside the project
        self.assertEqual(self.client.get(f'/api/flights/{self.flight["id"]}/media').status_code, 404)
        self.assertEqual(self.sync(aid, offset_s=5).status_code, 404)

    def test_insv_is_kept_uncompressed_and_not_playable(self):
        self.upload_file([self.flight], b"abc" * 20000, "VID_001.insv")
        self.assertEqual(self.con.execute("SELECT compressed FROM attachments").fetchone()[0], 0)
        with patch.object(media, "probe_video", return_value=probed(width=3840, height=1920, make="Insta360")):
            clip = self.media()["VID_001.insv"]
        self.assertFalse(clip["playable"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg")
    def test_real_ffprobe(self):
        with tempfile.TemporaryDirectory() as tmp:
            clip = Path(tmp) / "pano.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=256x128:rate=10", "-t", "2",
                            "-metadata", "creation_time=2026-12-10T13:02:00Z", "-pix_fmt", "yuv420p", "-y", str(clip)],
                           check=True, timeout=60)
            content = clip.read_bytes()
        self.upload_file([self.flight], content, "pano.mp4")
        with patch.dict(self.app.config, ATTACHMENT_FFPROBE=shutil.which("ffprobe")):
            found = self.media()["pano.mp4"]
        self.assertEqual((found["kind"], found["origin"], found["start_utc"]), ("video360", "onboard", "2026-12-10T13:02:00.000Z"))
        self.assertAlmostEqual(found["duration_s"], 2.0, delta=0.2)


if __name__ == "__main__":
    unittest.main()
