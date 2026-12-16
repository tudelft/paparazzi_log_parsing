"""The motor sound of an onboard video against the motor power in the log (logbook/motor_sound.py)."""
import gzip
import json
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import numpy as np

from logbook import media, motor_sound
from . import test_attachments, test_historical, test_media_sync

TAKEOFF = datetime(2026, 12, 10, 13, 0, tzinfo=timezone.utc).timestamp()
BASE = TAKEOFF - 100  # UTC of log time 0
STEP = motor_sound.STEP_S


def motor_power(seconds=900, seed=1):
    """Made-up motor power [W] per 0.5 s: on from 60 s to 700 s, with irregular climbs and descents."""
    rng = np.random.default_rng(seed)
    level = np.repeat(rng.uniform(150, 900, int(seconds / 12) + 1), int(12 / STEP))[:int(seconds / STEP)]
    level = np.convolve(level, np.ones(5) / 5, "same")
    t = np.arange(len(level)) * STEP
    return np.where((t > 60) & (t < 700), level, 5.0)


def sound_of(power, start_s, length_s, seed=2):
    """The loudness [dB] of a video starting start_s into the log: follows the power, with noise."""
    part = power[int(start_s / STEP):int((start_s + length_s) / STEP)]
    return 12 * np.log10(part / 1000) - 10 + np.random.default_rng(seed).normal(0, 1.5, len(part))


PROTOCOLS = {  # message: (fields, the logged values for a power p in W)
    "ENERGY": ("throttle voltage current power charge energy", lambda p: f"50 22.0 {p / 22:.3f} {p:.2f} 1.0 20.0"),
    "ENERGY without power": ("throttle voltage current power charge energy",
                             lambda p: f"50 22.0 {p / 22:.3f} 0.0 1.0 20.0"),
    "ENERGY old": ("bat amps energy", lambda p: f"220 {p / 22 * 100:.0f} 500"),
    "BAT": ("throttle voltage amps flight_time energy", lambda p: f"50 220 {p / 22 * 100:.0f} 10 500"),
    "ESC": ("amps bat_volts power rpm motor_volts energy motor_id",
            lambda p: f"{p / 88:.3f} 22.0 {p / 4:.2f} {p * 10:.0f} 20.0 1.0 0"),
    "ESC_TELEMETRY": ("idx age rpm voltage current",
                      lambda p: f"0,1 0,255 {p * 10:.0f},9 22.0,22.0 {p / 44:.3f},99.0"),
    "ROTORCRAFT_CMD": ("cmd_roll cmd_pitch cmd_yaw cmd_thrust", lambda p: f"-5 10 3 {p * 8:.0f}"),
    "ACTUATORS": ("values", lambda p: f"{1000 + p:.0f},{1000 + p:.0f},1500"),
}


def write_log(folder, power, message="ENERGY", fields=None, values=None):
    """A small stored Paparazzi log (.data.gz, .log.gz) with one motor message at 2 Hz between others."""
    known, value = PROTOCOLS[message]
    fields, values, name = fields or known, values or value, message.split()[0]
    log = ('<configuration><protocol><msg_class name="telemetry"><message name="ATTITUDE"><field name="phi" type="float"/>'
           f'</message><message name="{name}">' + "".join(f'<field name="{f}" type="float"/>' for f in fields.split())
           + "</message></msg_class></protocol></configuration>")
    lines = []
    for k, p in enumerate(power):
        t = k * STEP + 0.1
        lines += [f"{t:.3f} 7 ATTITUDE 0.1", f"{t:.3f} 7 {name} {values(p)}", f"{t:.3f} 8 {name} {values(500 - p / 3)}"]
    data = Path(folder) / "test.data.gz"
    data.write_bytes(gzip.compress(("\n".join(lines) + "\n").encode()))
    (Path(folder) / "test.log.gz").write_bytes(gzip.compress(log.encode()))
    return data, Path(folder) / "test.log.gz"


class MotorSoundTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.power = motor_power()

    def flight(self, **changes):
        data, log = self.folder / "test.data.gz", self.folder / "test.log.gz"
        return {**dict(data=data, log=log, ac_id=7, base=BASE, start=TAKEOFF, end=TAKEOFF + 600, power=[]), **changes}

    def test_start_found_from_every_motor_message_old_and_new(self):
        levels = sound_of(self.power, 163, 300)
        for message in PROTOCOLS:
            with self.subTest(message):
                write_log(self.folder, self.power, message)
                result, found, source = motor_sound.compare(levels, [self.flight()])
                self.assertEqual((result, source), ("match", message.split()[0]))
                self.assertAlmostEqual(found["start"], BASE + 163, delta=1)

    def test_video_that_starts_before_the_log_or_ends_after_it(self):
        power = np.concatenate([np.full(400, 5.0), self.power, np.full(400, 5.0)])
        write_log(self.folder, self.power)
        for start in (-150, 400):
            result, found, _ = motor_sound.compare(sound_of(power, start + 200, 600), [self.flight()])
            self.assertEqual(result, "match")
            self.assertAlmostEqual(found["start"], BASE + start, delta=1)

    def test_nothing_suggested_without_a_clear_match(self):
        write_log(self.folder, self.power)
        noise = np.random.default_rng(3).normal(-30, 4, 600)
        self.assertEqual(motor_sound.compare(noise, [self.flight()])[0], "unclear")
        self.assertEqual(motor_sound.compare(np.full(600, -30.0), [self.flight()])[0], "unclear")  # no change at all
        self.assertEqual(motor_sound.compare(sound_of(self.power, 163, 40), [self.flight()])[0], "unclear")  # too short
        # the same manoeuvre over and over: it fits, but at many times
        t = np.arange(1800) * STEP
        wave = 400 + 300 * np.sin(2 * np.pi * t / 40)
        write_log(self.folder, wave)
        result, found, _ = motor_sound.compare(sound_of(wave, 163, 300), [self.flight()])
        self.assertEqual(result, "unclear")
        self.assertGreater(found["next"], 0.7)
        # a match on another flight of the same log, which the video is not linked to
        write_log(self.folder, self.power)
        other = self.flight(start=BASE + 750, end=BASE + 800)
        self.assertEqual(motor_sound.compare(sound_of(self.power, 163, 300), [other])[0], "unclear")

    def test_clear(self):
        for score, rival, clear in ((0.79, 0.30, True), (0.91, 0.66, True), (0.99, 0.88, True), (0.75, 0.6, False),
                                    (0.65, 0.0, False), (0.95, 0.94, False), (0.99, 0.97, False)):
            self.assertEqual(motor_sound.clear(dict(score=score, next=rival)), clear, (score, rival))

    def test_logs_without_motor_data_and_other_formats(self):
        levels = sound_of(self.power, 163, 300)
        write_log(self.folder, np.full(1800, 0.0))  # no current sensor
        self.assertEqual(motor_sound.compare(levels, [self.flight()])[0], "no-motor")
        (self.folder / "test.log.gz").write_bytes(gzip.compress(b"<configuration/>"))
        self.assertEqual(motor_sound.compare(levels, [self.flight()])[0], "no-motor")
        path = [(k * STEP, p) for k, p in enumerate(self.power)]  # PX4 etc.: battery power on the path
        result, found, source = motor_sound.compare(levels, [self.flight(log=None, power=path)])
        self.assertEqual((result, source), ("match", "battery"))
        self.assertAlmostEqual(found["start"], BASE + 163, delta=1)

    def test_gaps_in_the_power(self):
        means = {k: p for k, p in enumerate(self.power) if not 300 < k < 400 and k % 4 == 0}  # 0.5 Hz, 50 s lost
        start, series = motor_sound.power_series(means)
        self.assertEqual(start, 0)
        self.assertEqual(int(np.isnan(series).sum()), 99)
        found = motor_sound.match(sound_of(self.power, 163, 300), [(BASE, series)])
        self.assertAlmostEqual(found["start"], BASE + 163, delta=2)

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_real_sound(self):
        levels = sound_of(self.power, 163, 120)
        rng = np.random.default_rng(4)
        step = int(motor_sound.RATE * STEP)
        pcm = np.concatenate([np.clip(rng.normal(0, 10 ** (v / 20), step), -1, 1) for v in levels])
        raw, clip = self.folder / "a.raw", self.folder / "clip.mp4"
        raw.write_bytes((pcm * 32767).astype("<i2").tobytes())
        picture = ["-f", "lavfi", "-i", "color=size=64x32:rate=2"]
        subprocess.run(["ffmpeg", "-v", "error", *picture, "-f", "s16le", "-ar", str(motor_sound.RATE), "-ac", "1",
                        "-i", str(raw), "-shortest", "-pix_fmt", "yuv420p", "-y", str(clip)], check=True, timeout=60)
        read = motor_sound.unpack(motor_sound.pack(motor_sound.loudness(clip, "ffmpeg")))
        self.assertAlmostEqual(len(read), len(levels), delta=3)
        n = min(len(read), len(levels))
        self.assertGreater(np.corrcoef(read[:n], levels[:n])[0, 1], 0.95)
        subprocess.run(["ffmpeg", "-v", "error", *picture, "-t", "2", "-y", str(clip)], check=True, timeout=60)
        with self.assertRaises(motor_sound.NoAudio):
            motor_sound.loudness(clip, "ffmpeg")


class MotorSoundSuggestionTests(test_historical.AppTests):
    upload_file = test_attachments.AttachmentTests.upload_file
    log = test_attachments.AttachmentTests.log

    def setUp(self):
        super().setUp()
        self.log_target, self.flight = self.log()
        self.power = motor_power()
        root = self.ns["STORAGE_DIR"]
        root.mkdir(parents=True, exist_ok=True)
        write_log(root, self.power)
        path = [dict(time_s=float(t), utc=media.iso(datetime.fromtimestamp(BASE + t, timezone.utc)))
                for t in range(100, 700, 2)]
        (root / "paths.json.gz").write_bytes(gzip.compress(json.dumps([path]).encode()))
        self.con.execute("UPDATE logs SET paths_file='paths.json.gz'")
        self.con.execute("UPDATE flights SET path_idx=0")
        self.con.commit()
        config = patch.dict(self.app.config, ATTACHMENT_FFPROBE="ffprobe")
        config.start()
        self.addCleanup(config.stop)

    def media(self, **probe):
        with patch.object(media, "probe_video", return_value=test_media_sync.probed(
                **{**dict(start="2026-12-10T12:57:00Z", duration=300.0, make="Insta360"), **probe})):
            return self.client.get(f'/api/flights/{self.flight["id"]}/media').json["media"][0]

    def run_round(self, levels=None, **kw):
        """One round of the background thread; how many videos had their sound read."""
        levels = sound_of(self.power, 163, 300) if levels is None else levels
        with patch.object(motor_sound, "loudness", return_value=levels, **kw) as read:
            for row, key in motor_sound.waiting(self.con):
                motor_sound.check(self.con, row, key, self.ns["STORAGE_DIR"], "ffmpeg", self.ns["motor_log"],
                                  self.ns["now"])
        return read.call_count

    def change(self, sql):
        with self.con:
            self.con.execute(sql)

    def test_suggested_once_compared_and_gone_after_sync(self):
        aid = self.upload_file([self.flight], b"\0" * 5000, "pano.mp4").json["id"]
        self.assertIsNone(self.media()["suggest_sound"])  # not compared during the request
        self.assertEqual(self.run_round(), 1)
        clip = self.media()
        # 12:57:00 in the file; the sound fits 163 s into the log: 13:01:03
        self.assertAlmostEqual(clip["suggest_sound"]["offset_s"], 243, delta=1)
        self.assertEqual(clip["suggest_sound"]["offset_s"], clip["suggest_sound"]["shift_s"])
        self.assertEqual((clip["offset_s"], clip["start_utc"]), (0, "2026-12-10T12:57:00.000Z"))  # nothing changed
        self.assertEqual(motor_sound.waiting(self.con), [])
        # linked to its log too, or the log got another date: compared again without reading the sound again
        self.change("UPDATE logs SET date_override='2026-12-10', start_utc='2026-12-10T12:00:00Z'")
        self.assertEqual((len(motor_sound.waiting(self.con)), self.run_round()), (1, 0))
        self.client.put(f"/api/attachments/{aid}/sync", json={"offset_s": 100})
        self.assertIsNone(self.media()["suggest_sound"])  # synced by hand
        self.change("DELETE FROM attachment_sound")
        self.assertEqual(motor_sound.waiting(self.con), [])
        self.client.put(f"/api/attachments/{aid}/sync", json={"reset": True})  # no longer synced by hand
        self.assertEqual(self.run_round(), 1)
        self.assertAlmostEqual(self.media()["suggest_sound"]["offset_s"], 243, delta=1)

    def test_no_suggestion_when_the_time_is_right_or_from_the_ground(self):
        aid = self.upload_file([self.flight], b"\0" * 5000, "pano.mp4").json["id"]
        self.media(start="2026-12-10T13:01:01Z")
        self.run_round()
        self.assertEqual(self.con.execute("SELECT result FROM attachment_sound").fetchone()[0], "match")
        self.assertIsNone(self.media()["suggest_sound"])
        self.change("UPDATE attachment_media SET meta_start_utc=NULL")  # no time in the file at all
        found = self.media()["suggest_sound"]
        self.assertIsNone(found["shift_s"])
        self.assertAlmostEqual(found["offset_s"], BASE + 163, delta=1)
        self.client.put(f"/api/attachments/{aid}/sync", json={"origin": "ground"})
        self.assertIsNone(self.media()["suggest_sound"])
        self.change("DELETE FROM attachment_sound")
        self.assertEqual(motor_sound.waiting(self.con), [])

    def test_log_storage_away_is_tried_again_without_reading_the_sound(self):
        self.upload_file([self.flight], b"\0" * 5000, "pano.mp4")
        self.media()
        data = self.ns["STORAGE_DIR"] / "test.data.gz"
        away = data.rename(data.with_name("away"))
        with patch.object(motor_sound.storage, "STORED_FILE_RETRIES", ()):
            self.assertEqual(self.run_round(), 0)
        self.assertEqual(len(motor_sound.waiting(self.con)), 1)
        away.rename(data)
        self.assertEqual(self.run_round(), 1)
        self.assertEqual(motor_sound.waiting(self.con), [])

    def test_failed_and_silent_videos_are_kept(self):
        self.upload_file([self.flight], b"\0" * 5000, "pano.mp4")
        self.media()
        for error, result in ((motor_sound.NoAudio("none"), "no-audio"), (ValueError("broken"), "error")):
            self.change("DELETE FROM attachment_sound")
            with self.assertLogs(motor_sound.log, "ERROR") if result == "error" else self.assertNoLogs(motor_sound.log):
                self.run_round(side_effect=error)
            self.assertEqual(self.con.execute("SELECT result FROM attachment_sound").fetchone()[0], result)
            self.assertEqual(motor_sound.waiting(self.con), [])
            self.assertIsNone(self.media()["suggest_sound"])


if __name__ == "__main__":
    unittest.main()
