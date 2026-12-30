import unittest

try:
    import numpy as np
except ImportError:  # an optional server dependency
    np = None
from logbook import attitude, value_filters


def group_of(times, values):
    return dict(id=1, t=times, fields=dict(v=np.asarray(values, float).reshape(len(times), -1)))


@unittest.skipUnless(np is not None, "needs numpy")
class ValueFilterTests(unittest.TestCase):
    def filtered(self, times, values, text, **options):
        one, rate = value_filters.of_group(group_of(times, values), ["v"], *value_filters.parse(text), **options)
        return one["t"], one["fields"]["value"][:, 0], rate

    def test_only_known_filters_within_their_limits(self):
        self.assertEqual(value_filters.parse("low20"), ("low", 20))
        self.assertEqual(value_filters.parse("median0.05"), ("median", .05))
        for text in (None, "", "low", "low0", "median90", "high20", "low20-only", "low1e9", "low-5"):
            self.assertIsNone(value_filters.parse(text), text)

    def test_low_pass_keeps_slow_and_removes_fast_without_a_shift(self):
        t = np.arange(0, 10, .002)
        slow = 5 + 3 * np.sin(2 * np.pi * t)
        _, found, rate = self.filtered(t, slow + 20 * np.sin(2 * np.pi * 120 * t), "low15")
        self.assertAlmostEqual(rate, 500, places=3)
        self.assertLess(np.max(np.abs(found - slow)[250:-250]), .05)
        _, half, _ = self.filtered(t, np.sin(2 * np.pi * 15 * t), "low15")
        self.assertAlmostEqual(np.max(half[1000:-1000]), 2 ** -.5, places=2)

    def test_a_ramp_stays_as_it_is_to_its_ends_and_its_slope_is_right(self):
        t = np.arange(0, 4, .01)
        self.assertTrue(np.allclose(self.filtered(t, 7 * t, "low5")[1], 7 * t))
        self.assertTrue(np.allclose(self.filtered(t, 7 * t, "slope5")[1], 7))

    def test_median_removes_a_spike_and_keeps_a_step(self):
        t = np.arange(0, 3, .05)
        values = np.where(t < 1.5, 100, 200)
        spiked = values.copy()
        spiked[10] = 900
        self.assertEqual(self.filtered(t, spiked, "median0.2")[1].tolist(), values.tolist())

    def test_values_logged_several_times_at_once_count_as_one(self):
        t = np.arange(0, 3, .05)
        times = np.sort(np.concatenate([t, t + .00005, t + .0001]))
        values = np.repeat(np.where(np.arange(len(t)) == 20, 900, 100), 3)
        found_times, found, rate = self.filtered(times, values, "median0.2")
        self.assertEqual(len(found_times), len(t))
        self.assertAlmostEqual(rate, 20, places=1)
        self.assertEqual(set(found), {100})

    def test_nothing_goes_across_a_pause_and_missing_values_stay_out(self):
        t = np.concatenate([np.arange(0, 2, .01), np.arange(60, 62, .01)])
        values = np.where(t < 30, 0., 100.)
        values[5] = np.nan
        times, found, _ = self.filtered(t, values, "low1")
        self.assertEqual(len(times), len(t) - 1)
        self.assertTrue(np.allclose(found[times < 30], 0) and np.allclose(found[times > 30], 100))

    def test_too_few_values(self):
        self.assertEqual(self.filtered(np.array([1.]), [4], "low5")[1].tolist(), [4])
        self.assertTrue(np.isnan(self.filtered(np.array([1.]), [4], "slope5")[1][0]))
        self.assertIsNone(value_filters.of_group(group_of(np.array([1.]), [np.nan]), ["v"], "low", 5))

    def test_elements_of_an_array_keep_their_own_times(self):
        t = np.arange(0, 1, .1)
        values = np.column_stack([t, t * 2])
        values[3, 1] = np.nan
        one, _ = value_filters.of_group(group_of(t, values), ["v"], "low", 2)
        self.assertEqual(np.flatnonzero(np.isnan(one["fields"]["value"][:, 1])).tolist(), [3])

    def test_angles_do_not_pass_through_zero_at_180(self):
        t = np.arange(0, 4, .01)
        yaw = (170 + 10 * t + 180) % 360 - 180
        self.assertTrue(np.allclose(self.filtered(t, yaw, "low5", is_angle=True)[1], yaw))
        self.assertTrue(np.allclose(self.filtered(t, yaw, "slope5", is_angle=True)[1], 10))


@unittest.skipUnless(np is not None, "needs numpy")
class AttitudeTests(unittest.TestCase):
    @staticmethod
    def quaternion(roll, pitch, yaw):
        (cr, sr), (cp, sp), (cy, sy) = ((np.cos(a), np.sin(a)) for a in np.radians([roll, pitch, yaw]) / 2)
        return np.array([cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy,
                         cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy])

    def angles(self, body, target, scale=32768):
        columns = {f"{which}_q{part}": np.array([[q[i] * scale]]) for which, q in (("body", body), ("ref", target))
                   for i, part in enumerate("ixyz")}
        self.assertTrue(attitude.has_quaternions("AHRS_REF_QUAT", columns))
        attitude.add_to(columns)
        return [[round(columns[name][0, 0], 3) for name in names]
                for names in (attitude.MEASURED, attitude.TARGET, attitude.ERROR)]

    def test_angles_and_error(self):
        for scale in (1, 32768, -32768):  # q and -q are the same attitude
            measured, target, error = self.angles(
                self.quaternion(10, 20, 30), self.quaternion(10, 25, 30), scale)
            self.assertEqual((measured, target), ([10, 20, 30], [10, 25, 30]))
            self.assertAlmostEqual(np.linalg.norm(error), 5, places=2)
        self.assertEqual(self.angles(self.quaternion(0, 0, 40), -self.quaternion(6, 0, 40))[2], [6, 0, 0])

    def test_target_beside_the_measured_yaw_at_180(self):
        measured, target, error = self.angles(self.quaternion(0, 0, 179), self.quaternion(0, 0, -178))
        self.assertEqual((measured[2], target[2], error[2]), (179, 182, 3))

    def test_error_with_the_nose_up(self):
        error = self.angles(self.quaternion(0, 90, 0), self.quaternion(0, 80, 0))[2]
        self.assertTrue(np.allclose(error, [0, -10, 0], atol=.01))

    def test_no_angles_without_a_target(self):
        measured, target, error = self.angles(self.quaternion(1, 2, 3), np.zeros(4))
        self.assertEqual(measured, [1, 2, 3])
        self.assertTrue(np.isnan(target + error).all())
