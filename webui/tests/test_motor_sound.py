"""The motor sound of a video against the motor speed or power in the log (logbook/motor_sound.py)."""
import gzip
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import numpy as np

from core import db
from logbook import mav_parse, media, motor_sound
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


def stored(levels):
    """What is kept of a video with this loudness per STEP_S and no tones."""
    return np.repeat(levels, round(STEP / motor_sound.FINE_S)), np.zeros((5 * len(levels), motor_sound.TONES), "uint16")


def compare(levels, flights, ground=None):
    """(result, dict, source) of a video with this loudness per STEP_S, or (loudness, tones)."""
    found = motor_sound.compare(levels if isinstance(levels, tuple) else stored(levels),
                                motor_sound.read_motors(flights), flights, ground)
    return found["result"], found, found["source"]


def motor_speeds(seconds=400, motors=4, seed=5):
    """Made-up speeds [rpm] of the motors at 10 Hz, on from 30 s: (times, array (times, motors))."""
    rng = np.random.default_rng(seed)
    t = np.arange(seconds * 10) / 10
    common = np.interp(t, np.arange(0, seconds + 2, 1.5), rng.normal(0, 350, int((seconds + 2) / 1.5) + 1)[:len(
        np.arange(0, seconds + 2, 1.5))])
    own = [np.interp(t, np.arange(0, seconds + 2, 1.0), rng.normal(0, 150, seconds + 2)) for _ in range(motors)]
    return t, np.where(t[:, None] > 30, 4500 + common[:, None] + np.array(own).T, 0)


def propellers(t, speeds, start_s, length_s, blades=2, away=None, noise=0.5, seed=6):
    """The sound (mono, -1 to 1) of a video that starts start_s into the log. away(t): distance [m] to the aircraft."""
    at = start_s + np.arange(int(length_s * motor_sound.RATE)) / motor_sound.RATE
    if away:  # what is heard now was sent before
        sent = np.arange(start_s - 5, start_s + length_s + 1, 0.05)
        at = np.interp(at, sent + away(sent) / motor_sound.SOUND_MS, sent)
    result = np.random.default_rng(seed).normal(0, noise, len(at))
    for motor in speeds.T:
        turns = np.concatenate([[0], np.cumsum((motor[1:] + motor[:-1]) / 2 / 60 * np.diff(t))])
        phase = 2 * np.pi * np.interp(at, t, turns) * blades
        result += np.where(np.interp(at, t, motor) > 500, np.sin(phase) + 0.5 * np.sin(2 * phase), 0)
    return (result / 20).astype("float32")


def video(samples):
    """(loudness, tones) as sound() gives them."""
    blocks = samples[:len(samples) // 800 * 800].reshape(-1, 800)
    return 20 * np.log10(np.sqrt(np.mean(blocks ** 2, axis=1)) + 1e-9), motor_sound.tones(samples)


def write_speeds(folder, t, speeds, message="ESC_TELEMETRY", unit=10, every=1):
    """A stored log with the motor speeds: ESC_TELEMETRY (arrays, with 0.2 s old values), ESC (one motor each) or
    ACTUATORS_T4_IN (a field per motor)."""
    fields = {"ESC_TELEMETRY": "idx age rpm", "ESC": "amps bat_volts power rpm motor_volts energy motor_id",
              "ACTUATORS_T4_IN": "esc_1_rpm esc_2_rpm esc_3_rpm esc_4_rpm servo_1_angle"}[message].split()
    lines = []
    for k in range(0, len(t), every):
        values = [f"{v / unit:.0f}" for v in speeds[k]]
        if message == "ESC":
            lines += [f"{t[k]:.3f} 7 ESC 0 22 0 {v} 0 0 {i}" for i, v in enumerate(values)]
        elif message == "ESC_TELEMETRY":
            lines.append(f"{t[k] + 0.2:.3f} 7 ESC_TELEMETRY 1,2,3,4,5 20,20,20,20,255 {','.join(values)},444")
        else:
            lines.append(f"{t[k]:.3f} 7 ACTUATORS_T4_IN {' '.join(values)} 90")
    data, log = Path(folder) / "test.data.gz", Path(folder) / "test.log.gz"
    data.write_bytes(gzip.compress(("\n".join(lines) + "\n").encode()))
    log.write_bytes(gzip.compress((f'<configuration><protocol><msg_class name="telemetry"><message name="{message}">'
                                   + "".join(f'<field name="{f}" type="float"/>' for f in fields)
                                   + "</message></msg_class></protocol></configuration>").encode()))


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
    log = ('<configuration><protocol><msg_class name="telemetry"><message name="ATTITUDE">'
           f'<field name="phi" type="float"/></message><message name="{name}">'
           + "".join(f'<field name="{f}" type="float"/>' for f in fields.split())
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
                result, found, source = compare(levels, [self.flight()])
                self.assertEqual((result, source), ("match", message.split()[0]))
                self.assertAlmostEqual(found["start"], BASE + 163, delta=1)

    def test_video_that_starts_before_the_log_or_ends_after_it(self):
        power = np.concatenate([np.full(400, 5.0), self.power, np.full(400, 5.0)])
        write_log(self.folder, self.power)
        for start in (-150, 400):
            result, found, _ = compare(sound_of(power, start + 200, 600), [self.flight()])
            self.assertEqual(result, "match")
            self.assertAlmostEqual(found["start"], BASE + start, delta=1)

    def test_nothing_suggested_without_a_clear_match(self):
        write_log(self.folder, self.power)
        noise = np.random.default_rng(3).normal(-30, 4, 600)
        self.assertEqual(compare(noise, [self.flight()])[0], "unclear")
        self.assertEqual(compare(np.full(600, -30.0), [self.flight()])[0], "unclear")  # no change at all
        self.assertEqual(compare(sound_of(self.power, 163, 40), [self.flight()])[0], "unclear")  # too short
        # the same manoeuvre over and over: it fits, but at many times
        t = np.arange(1800) * STEP
        wave = 400 + 300 * np.sin(2 * np.pi * t / 40)
        write_log(self.folder, wave)
        result, found, _ = compare(sound_of(wave, 163, 300), [self.flight()])
        self.assertEqual(result, "unclear")
        self.assertGreater(found["next"], 0.7)
        # a match on another flight of the same log, which the video is not linked to
        write_log(self.folder, self.power)
        other = self.flight(start=BASE + 750, end=BASE + 800)
        self.assertEqual(compare(sound_of(self.power, 163, 300), [other])[0], "unclear")

    def test_clear(self):
        for score, rival, clear in ((0.79, 0.30, True), (0.91, 0.66, True), (0.99, 0.88, True), (0.75, 0.6, False),
                                    (0.65, 0.0, False), (0.95, 0.94, False), (0.99, 0.97, False)):
            self.assertEqual(motor_sound.clear(dict(score=score, next=rival)), clear, (score, rival))

    def test_logs_without_motor_data_and_other_formats(self):
        levels = sound_of(self.power, 163, 300)
        write_log(self.folder, np.full(1800, 0.0))  # no current sensor
        self.assertEqual(compare(levels, [self.flight()])[0], "no-motor")
        (self.folder / "test.log.gz").write_bytes(gzip.compress(b"<configuration/>"))
        self.assertEqual(compare(levels, [self.flight()])[0], "no-motor")
        path = [(k * STEP, p) for k, p in enumerate(self.power)]  # PX4 etc.: battery power on the path
        result, found, source = compare(levels, [self.flight(log=None, power=path)])
        self.assertEqual((result, source), ("match", "battery"))
        self.assertAlmostEqual(found["start"], BASE + 163, delta=1)

    def test_gaps_in_the_power(self):
        means = {5 * k: p for k, p in enumerate(self.power) if not 300 < k < 400 and k % 4 == 0}  # 0.5 Hz, 50 s lost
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
        fine, tones = motor_sound.unpack(*motor_sound.pack(*motor_sound.sound(clip, "ffmpeg")))
        self.assertAlmostEqual(len(fine), len(tones), delta=3)
        read = motor_sound.coarse(fine)
        self.assertAlmostEqual(len(read), len(levels), delta=3)
        n = min(len(read), len(levels))
        self.assertGreater(np.corrcoef(read[:n], levels[:n])[0, 1], 0.95)
        subprocess.run(["ffmpeg", "-v", "error", *picture, "-t", "2", "-y", str(clip)], check=True, timeout=60)
        with self.assertRaises(motor_sound.NoAudio):
            motor_sound.sound(clip, "ffmpeg")


class BlackboxSpeedTests(unittest.TestCase):
    """The motor speed of an INDIFlight Blackbox log (omega, rad/s) is read in rpm, of the log with the flight's clock."""

    @unittest.skipUnless(Path(mav_parse.blackbox_decode_bin()).is_file(), "blackbox_decode not built")
    def test_omega_in_rpm(self):
        src = Path(__file__).parent / "fixtures" / "blackbox_tiny.bfl"
        epoch = mav_parse._blackbox_epoch(mav_parse._blackbox_headers(src))
        with tempfile.TemporaryDirectory() as tmp:
            gz = Path(tmp) / "log.bfl.gz"
            with open(src, "rb") as a, gzip.open(gz, "wb") as b:
                shutil.copyfileobj(a, b)
            found = motor_sound.read_motors([dict(data=gz, log=None, ac_id=None, power=[], base=epoch + 86400,
                                                  blackbox=mav_parse.blackbox_decode_bin())])[0][1]
        self.assertEqual(found["speed_source"], "omega")
        self.assertEqual(len(found["speeds"]), 2)  # the two motors that turn; the unused ones log 0
        times, rpm = found["speeds"][0]
        self.assertEqual(times[0], 0)
        self.assertAlmostEqual(rpm[0], 304 * 60 / (2 * np.pi), places=3)


class PitchTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.t, self.speeds = motor_speeds()

    def flight(self, **changes):
        return {**dict(data=self.folder / "test.data.gz", log=self.folder / "test.log.gz", ac_id=7, base=BASE,
                       start=BASE + 30, end=BASE + 400, power=[], track=[]), **changes}

    def found(self, samples, ground=None, **changes):
        return compare(video(samples), [self.flight(**changes)], ground)[1]

    def test_exact_for_every_message_unit_and_number_of_blades(self):
        for message, unit, blades in (("ESC_TELEMETRY", 10, 2), ("ESC", 1, 3), ("ACTUATORS_T4_IN", 1, 4),
                                      ("ESC", 1 / 7, 2)):
            with self.subTest(message=message, unit=unit, blades=blades):
                write_speeds(self.folder, self.t, self.speeds, message, unit)
                found = self.found(propellers(self.t, self.speeds, 63.37, 90, blades))
                self.assertEqual((found["result"], found["method"], found["source"]), ("match", "pitch", message))
                self.assertAlmostEqual(found["start"], BASE + 63.37, delta=0.05)
                self.assertLess(found["error"], 0.1)

    def test_ground_station_log_with_few_messages(self):
        write_speeds(self.folder, self.t, self.speeds, every=5)  # 2 Hz
        found = self.found(propellers(self.t, self.speeds, 120, 90))
        self.assertEqual(found["result"], "match")
        self.assertAlmostEqual(found["start"], BASE + 120, delta=0.1)

    def test_phone_on_the_ground_hears_the_aircraft_late_and_at_another_pitch(self):
        write_speeds(self.folder, self.t, self.speeds)
        lat, lon = 52.0, 4.0
        def away(t):
            return 150 + 130 * np.sin(np.asarray(t) / 12)  # up to 11 m/s
        track = [(float(t), lat + float(away(t)) / 111195, lon, 5.0) for t in np.arange(0, 400, 0.5)]
        track[0] = (0.0, lat, lon, 5.0)  # the takeoff point: where the phone is
        samples, own = propellers(self.t, self.speeds, 100, 120, away=away), BASE + 100
        found = self.found(samples, (own + 1.4, None, None), track=track)
        self.assertEqual((found["result"], found["method"]), ("match", "pitch"))
        self.assertAlmostEqual(found["start"], own, delta=0.06)
        at_place = self.found(samples, (own + 1.4, lat, lon), track=track[1:])  # a video with its own position
        self.assertAlmostEqual(at_place["start"], own, delta=0.06)
        self.assertEqual(self.found(samples, (own + 12, None, None), track=track)["result"], "unclear")  # too far off

    def test_no_suggestion_for_another_moment_another_flight_or_noise(self):
        write_speeds(self.folder, self.t, self.speeds)
        here = propellers(self.t, self.speeds, 100, 90)
        for own in (60, 150, 250):
            self.assertEqual(self.found(here, (BASE + own, None, None))["result"], "unclear", own)
        other = propellers(*motor_speeds(seed=9), 100, 90)
        for ground in (None, (BASE + 100, None, None)):
            self.assertEqual(self.found(other, ground)["result"], "unclear")
        noise = np.random.default_rng(3).normal(0, 0.1, 90 * motor_sound.RATE).astype("float32")
        self.assertEqual(self.found(noise)["result"], "unclear")
        steady = np.where(self.speeds > 0, 4500.0, 0)  # hovering: the same pitch all the time
        write_speeds(self.folder, self.t, steady)
        self.assertEqual(self.found(propellers(self.t, steady, 100, 90))["result"], "unclear")

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_sound_that_starts_later_than_the_picture(self):
        write_speeds(self.folder, self.t, self.speeds)
        sound, clip = self.folder / "a.wav", self.folder / "clip.mp4"
        with wave.open(str(sound), "wb") as f:
            f.setparams((1, 2, motor_sound.RATE, 0, "NONE", ""))
            samples = (propellers(self.t, self.speeds, 120, 80) * 32767).clip(-32767, 32767)
            f.writeframes(samples.astype("<i2").tobytes())
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=64x32:rate=10", "-itsoffset", "0.7",
                        "-i", str(sound), "-shortest", "-pix_fmt", "yuv420p", "-y", str(clip)], check=True, timeout=60)
        found = compare(motor_sound.sound(clip, "ffmpeg"), [self.flight()])[1]
        self.assertEqual(found["result"], "match")
        self.assertAlmostEqual(found["start"], BASE + 119.3, delta=0.06)

    def test_clear_pitch(self):
        for agree, parts, lead, score, clear in (
                (12, 12, 2, .1, True), (9, 12, 2, .1, True), (8, 12, 4, .1, False), (3, 3, 2, .1, True),
                (2, 3, 4, .1, False), (2, 2, 4, .1, False), (12, 12, 1.4, .1, False), (3, 3, 2, .03, False)):
            self.assertEqual(motor_sound.clear_pitch(dict(agree=agree, parts=parts, lead=lead, score=score)), clear)
        for agree, parts, lead, score, maybe in ((3, 3, 1.2, .02, True), (4, 6, 3, .06, True), (2, 6, 3, .06, False),
                                                 (3, 3, 1.1, .02, False), (3, 3, 2, .01, False)):
            self.assertEqual(motor_sound.maybe_pitch(dict(agree=agree, parts=parts, lead=lead, score=score)), maybe)

    def test_ground_video_is_not_compared_by_loudness(self):
        power = motor_power()
        write_log(self.folder, power)
        self.assertEqual(compare(sound_of(power, 163, 300), [self.flight()], (BASE + 162, None, None))[0], "no-motor")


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
        self.write_path()
        self.con.execute("UPDATE flights SET path_idx=0")
        self.con.commit()
        config = patch.dict(self.app.config, ATTACHMENT_FFPROBE="ffprobe", ATTACHMENT_FFMPEG="ffmpeg")
        config.start()
        self.addCleanup(config.stop)

    def write_path(self, clock=0):
        """The flight's path as parsed, with the log's clock this many seconds later."""
        path = [dict(time_s=float(t), utc=self.at(t + clock)) for t in range(100, 700, 2)]
        name = f"paths{clock}.json.gz"
        (self.ns["STORAGE_DIR"] / name).write_bytes(gzip.compress(json.dumps([path]).encode()))
        self.change(f"UPDATE logs SET paths_file='{name}'")

    def media(self, **probe):
        with patch.object(media, "probe_video", return_value=test_media_sync.probed(
                **{**dict(start="2026-12-10T12:57:00Z", duration=300.0, make="Insta360"), **probe})):
            return self.client.get(f'/api/flights/{self.flight["id"]}/media').json["media"][0]

    def run_round(self, levels=None, **kw):
        """One round of the background thread; how many videos had their sound read."""
        levels = sound_of(self.power, 163, 300) if levels is None else levels
        with patch.object(motor_sound, "sound", return_value=levels if isinstance(levels, tuple) else stored(levels),
                          **kw) as read:
            for row, key in motor_sound.waiting(self.con):
                motor_sound.check(self.con, row, key, self.ns["STORAGE_DIR"], "ffmpeg", self.ns["motor_log"],
                                  self.ns["now"])
        return read.call_count

    def change(self, sql):
        with self.con:
            self.con.execute(sql)

    def said(self, **probe):
        """The motor sound row of the Sync dialog, without the numbers."""
        found = self.media(**probe)["motor_sound"]
        return found["state"], found.get("reason", found.get("mark", found.get("busy")))

    def test_suggested_once_compared_also_after_sync_by_hand(self):
        aid = self.upload_file([self.flight], b"\0" * 5000, "pano.mp4").json["id"]
        self.assertEqual(self.said(), ("waiting", False))  # not compared during the request
        self.assertEqual(self.run_round(), 1)
        clip = self.media()
        # 12:57:00 in the file; the sound fits 163 s into the log: 13:01:03
        self.assertAlmostEqual(clip["motor_sound"]["offset_s"], 243, delta=1)
        self.assertEqual(self.said(), ("match", True))
        self.assertEqual((clip["offset_s"], clip["start_utc"]), (0, "2026-12-10T12:57:00.000Z"))  # nothing changed
        self.assertEqual(motor_sound.waiting(self.con), [])
        # the log got another date: compared again without reading the sound again, and the old result is not shown
        self.change("UPDATE logs SET date_override='2026-12-10', start_utc='2026-12-10T12:00:00Z'")
        self.assertEqual(self.said(), ("waiting", False))
        self.assertEqual((len(motor_sound.waiting(self.con)), self.run_round()), (1, 0))
        # synced by hand: still in the dialog, without the mark in the menu
        self.client.put(f"/api/attachments/{aid}/sync", json={"offset_s": 100})
        self.assertEqual(self.said(), ("match", False))
        self.change("DELETE FROM attachment_sound")
        self.assertEqual(self.run_round(), 1)
        self.assertAlmostEqual(self.media()["motor_sound"]["offset_s"], 243, delta=1)
        self.client.put(f"/api/attachments/{aid}/sync", json={"reset": True})
        self.assertEqual(self.said(), ("match", True))

    def test_no_mark_when_the_time_is_right(self):
        aid = self.upload_file([self.flight], b"\0" * 5000, "pano.mp4").json["id"]
        self.media(start="2026-12-10T13:01:02.700Z")
        self.run_round()
        self.assertEqual(self.said(), ("match", False))
        self.change("UPDATE attachment_media SET meta_start_utc=NULL")  # no time in the file at all
        self.assertEqual(self.said(), ("match", True))
        self.assertAlmostEqual(self.media()["motor_sound"]["offset_s"], BASE + 163, delta=1)
        self.client.put(f"/api/attachments/{aid}/sync", json={"origin": "ground"})
        self.assertEqual(self.said(), ("none", "no-time"))
        self.assertEqual(motor_sound.waiting(self.con), [])

    def test_uncertain_match_is_shown_without_a_mark(self):
        self.upload_file([self.flight], b"\0" * 5000, "pano.mp4")
        self.media()
        self.run_round(sound_of(self.power, 163, 200))  # too short to be clear by loudness
        self.assertEqual(self.said(), ("unclear", False))
        self.assertAlmostEqual(self.media()["motor_sound"]["offset_s"], 243, delta=1.5)

    def test_reasons_without_a_result(self):
        self.upload_file([self.flight], b"\0" * 5000, "pano.mp4")
        self.media()
        noise = -40 + np.random.default_rng(3).normal(0, 4, 3000)
        silent = dict(side_effect=motor_sound.NoAudio("-"))
        for levels, kw, reason in ((noise, {}, "nothing-fits"), (None, silent, "no-audio")):
            self.change("DELETE FROM attachment_sound")
            self.run_round(levels, **kw)
            self.assertEqual(self.said(), ("none", reason))
        self.change("DELETE FROM attachment_sound")
        with patch.object(motor_sound, "read_motors", return_value=[]):
            self.run_round()
        self.assertEqual(self.said(), ("none", "no-motor"))
        with patch.dict(self.app.config, ATTACHMENT_FFMPEG=None):
            self.assertIsNone(self.media()["motor_sound"])

    def test_asked_for_in_the_dialog_comes_first(self):
        ids = [self.upload_file([self.flight], bytes([n]) * 5000, f"pano{n}.mp4").json["id"] for n in range(3)]
        self.media()
        url = f"/api/attachments/{ids[0]}/motor-sound"
        self.change(f"UPDATE attachment_media SET synced_by=1 WHERE attachment_id={ids[2]}")
        order = []

        def check(con, row, key, *rest):
            order.append(row["id"])
            if len(order) == 1:  # somebody asks while another video is compared
                self.assertEqual(self.client.post(url).json["motor_sound"], dict(state="waiting", busy=True))
            return real(con, row, key, *rest)
        real = motor_sound.check
        args = self.ns["STORAGE_DIR"], "ffmpeg", self.ns["motor_log"], self.ns["now"]
        extra = self.upload_file([self.flight], b"\4" * 5000, "pano4.mp4").json["id"]
        self.media()
        with patch.object(motor_sound, "check", check), \
                patch.object(motor_sound, "sound", return_value=stored(sound_of(self.power, 163, 300))) as read:
            motor_sound.work(self.con, *args, pause=0)
            self.assertEqual(order, [extra, ids[0], ids[1], ids[2]])  # asked for, newest, synced by hand
            self.assertEqual(self.client.get(url).json["motor_sound"]["state"], "match")
            self.client.post(url)  # nothing to do: not read again, and not busy for ever
            motor_sound.work(self.con, *args, pause=0)
            self.assertEqual((read.call_count, self.client.get(url).json["motor_sound"]["state"]), (4, "match"))
            # a failed one is tried again only when asked
            self.change(f"UPDATE attachment_sound SET result='error', start_utc=NULL WHERE attachment_id={ids[0]}")
            self.assertEqual(self.client.get(url).json["motor_sound"], dict(state="none", reason="error"))
            motor_sound.work(self.con, *args, pause=0)
            self.assertEqual(len(order), 4)
            self.client.post(url)
            motor_sound.work(self.con, *args, pause=0)
            self.assertEqual((len(order), self.client.get(url).json["motor_sound"]["state"]), (5, "match"))

    def test_asking_needs_the_right_to_sync(self):
        aid = self.upload_file([self.flight], b"\0" * 5000, "pano.mp4").json["id"]
        self.media()
        with patch("logbook.attachments.can_change", return_value=False):
            self.assertEqual(self.client.post(f"/api/attachments/{aid}/motor-sound").status_code, 403)
            self.assertEqual(self.client.get(f"/api/attachments/{aid}/motor-sound").status_code, 200)
        self.assertEqual(motor_sound._asked, set())

    def phone(self):
        """A phone video that starts 120 s into the log, with a file time 1.3 s late; compared once."""
        t, speeds = motor_speeds()
        write_speeds(self.ns["STORAGE_DIR"], t, speeds)
        aid = self.upload_file([self.flight], b"\0" * 5000, "phone.mp4").json["id"]
        self.media(start=self.at(121.3), duration=90.0, make="Phone")
        self.assertEqual(self.run_round(video(propellers(t, speeds, 120, 90))), 1)
        return aid

    @staticmethod
    def at(seconds):
        return media.iso(datetime.fromtimestamp(BASE + seconds, timezone.utc))

    def sync(self, aid, **body):
        """(offset_s, by_sound) after a change in the Sync dialog."""
        answer = self.client.put(f"/api/attachments/{aid}/sync", json=body).json
        return answer["offset_s"], answer["by_sound"]

    def test_clear_pitch_sets_the_time_and_follows_the_log(self):
        self.phone()
        clip = self.media()
        self.assertEqual((clip["origin"], clip["motor_sound"]["method"], clip["by_sound"]), ("ground", "pitch", True))
        self.assertAlmostEqual(clip["offset_s"], -1.3, delta=0.06)
        self.assertEqual(self.said(), ("match", False))  # no mark: it is in step
        self.assertEqual(motor_sound.waiting(self.con), [])  # the new time is no reason to compare again
        # a re-parse moved the log's clock by half a second: compared again, not read again, and moved along
        self.write_path(clock=0.5)
        self.change("UPDATE logs SET start_utc='%s', parser_version='next'" % self.at(0.5))
        self.assertEqual(self.run_round(), 0)
        self.assertAlmostEqual(self.media()["offset_s"], -0.8, delta=0.06)
        # no clear match any more: the time stays
        self.change("UPDATE attachment_sound SET flights='old'")
        with patch.object(motor_sound, "clear_pitch", return_value=False):
            self.run_round()
        clip = self.media()
        self.assertEqual((clip["motor_sound"]["state"], clip["by_sound"]), ("unclear", True))
        self.assertAlmostEqual(clip["offset_s"], -0.8, delta=0.06)

    def test_time_set_by_hand_or_reset_is_left_alone(self):
        aid = self.phone()
        fits = self.media()["offset_s"]
        for body, saved in ((dict(offset_s=5), (5, False)), (dict(reset=True), (0, False))):
            self.assertEqual(self.sync(aid, **body), saved)
            self.run_round()
            self.assertEqual(motor_sound.follow(self.con), [])
            self.assertEqual(self.media()["offset_s"], saved[0])
        self.assertEqual(self.said(), ("match", True))  # after a reset it is suggested again
        self.assertEqual(self.sync(aid, offset_s=fits), (fits, True))  # Use this: it follows again

    def test_compared_before_is_set_once_current(self):
        self.phone()
        self.change("UPDATE attachment_media SET offset_s=0, by_sound=NULL")
        flights = self.con.execute("SELECT flights FROM attachment_sound").fetchone()[0]
        self.change("UPDATE attachment_sound SET flights='old'")
        self.assertEqual(motor_sound.follow(self.con), [])
        self.change(f"UPDATE attachment_sound SET flights='{flights}'")
        self.assertEqual(len(motor_sound.follow(self.con)), 1)
        self.assertEqual(motor_sound.follow(self.con), [])
        self.assertAlmostEqual(self.media()["offset_s"], -1.3, delta=0.06)

    def test_ground_video_without_motor_speed_is_not_read(self):
        self.upload_file([self.flight], b"\0" * 5000, "phone.mp4")
        self.assertEqual(self.media(start="2026-12-10T13:01:00Z", make="Phone")["origin"], "ground")
        self.assertEqual(self.run_round(), 0)
        self.assertEqual(self.con.execute("SELECT result FROM attachment_sound").fetchone()[0], "no-motor")
        self.assertEqual(motor_sound.waiting(self.con), [])

    def test_older_results_are_read_again_once(self):
        self.upload_file([self.flight], b"\0" * 5000, "pano.mp4")
        self.media()
        self.run_round()
        for column in ("tones", "method", "error_s"):
            self.change(f"ALTER TABLE attachment_sound DROP COLUMN {column}")
        self.change("ALTER TABLE attachment_media DROP COLUMN by_sound")
        with self.con:
            db.sound_columns(self.con)
        self.assertEqual(self.run_round(), 1)
        with self.con:
            db.sound_columns(self.con)
        self.assertEqual((motor_sound.waiting(self.con), self.run_round()), ([], 0))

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
            self.assertEqual(self.said(), ("none", result))


if __name__ == "__main__":
    unittest.main()
