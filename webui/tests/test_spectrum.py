import unittest

try:
    import numpy as np
except ImportError:  # numpy is an optional server dependency
    np = None
from logbook import spectrum


@unittest.skipUnless(np is not None, "needs numpy")
class SpectrumTests(unittest.TestCase):
    RATE = 200

    def setUp(self):
        noise = np.random.default_rng(1)
        self.times = np.arange(0, 60, 1 / self.RATE) + noise.uniform(-2e-4, 2e-4, 60 * self.RATE)
        self.values = 7 + 3 * np.sin(2 * np.pi * 25 * self.times)

    def peak(self, found):
        i = int(np.argmax(found["values"]))
        return i * found["step"], found["values"][i]

    def check_peak(self, found, frequency=25, amplitude=3):
        at, height = self.peak(found)
        self.assertAlmostEqual(at, frequency, delta=found["step"])
        self.assertTrue(.8 * amplitude < height < 1.05 * amplitude, height)

    def test_peak_has_the_frequency_and_amplitude_of_a_sine(self):
        found = spectrum.amplitudes(self.times, self.values)
        self.check_peak(found)
        self.assertEqual(found["values"][0], 0)  # not the mean of 7
        self.assertAlmostEqual((len(found["values"]) - 1) * found["step"], self.RATE / 2, delta=.1)

    def test_pauses_and_missing_values_do_not_show(self):
        self.values[100:110] = np.nan
        keep = (self.times < 20) | (self.times > 33.3)
        self.check_peak(spectrum.amplitudes(self.times[keep], self.values[keep]))

    def test_short_parts_have_fewer_frequencies_and_too_few_values_none(self):
        found = spectrum.amplitudes(self.times[:200], self.values[:200])
        self.assertEqual(len(found["values"]), 17)
        self.check_peak(found)
        self.assertIsNone(spectrum.amplitudes(self.times[:20], self.values[:20]))
        self.assertIsNone(spectrum.amplitudes(np.zeros(100), np.ones(100)))  # all at the same time
        self.assertIsNone(spectrum.amplitudes(self.times, np.full(len(self.times), np.nan)))

    def test_group_has_a_line_per_element_of_the_product(self):
        one = dict(t=self.times, fields=dict(a=np.stack([self.values, 0 * self.values], axis=1),
                                             b=np.full((len(self.times), 1), 2)))
        found = spectrum.of_group(one, ["a", "b"])
        self.assertAlmostEqual(max(found["elements"][0]), 6, delta=1.2)
        self.assertEqual(max(found["elements"][1]), 0)
        self.assertIsNone(spectrum.of_group(one, ["a", "c"]))


if __name__ == "__main__":
    unittest.main()
