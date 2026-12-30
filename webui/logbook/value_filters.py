"""Filters for the charts of the flight page: low-pass, median and derivative of logged values.

They work on every logged value, before a chart gets fewer. None of them shifts the line in time. Parts of the log
with a pause between them are filtered apart, and a value that is logged several times at once counts as one.
A filter in an address, link or saved plot: low20 (Hz), median0.2 (seconds) or slope10 (derivative per second, of the
values through a low-pass of 10 Hz).
"""
import re

FILTER = re.compile(r"(low|median|slope)(\d{1,4}(?:\.\d{1,4})?)")
LIMITS = {"low": (0.01, 5000), "median": (0.001, 60), "slope": (0.01, 5000)}
SAME_MOMENT = 0.1  # values closer together than this part of the usual interval are one value, logged again
SAME_MOMENT_S = 0.005  # and never values further apart than this
USUAL = 90  # percentile of the intervals that is the usual one: with each value logged three times, most are about 0
GAP_INTERVALS = 5  # a pause this many times the interval: the values before and after it are taken apart
TWICE = 1.2465  # a low-pass of second order used twice passes half the power at its frequency / this
SETTLE = 3  # periods of the low-pass frequency after which values no longer count
MAX_WINDOW = 101  # values in the window of a median; a longer window takes values evenly spread over it
BATCH = 200_000  # medians at once


def parse(text):
    """(kind, amount) of low20, median0.2 or slope10; None when it is not a filter."""
    found = FILTER.fullmatch(text or "")
    if not found:
        return None
    kind, amount = found[1], float(found[2])
    lowest, highest = LIMITS[kind]
    return (kind, amount) if lowest <= amount <= highest else None


def margin_of(kind, amount):
    """The seconds of values that are needed before and after a part of the flight, to filter it as the whole."""
    return amount if kind == "median" else SETTLE / amount


def of_group(one, fields, kind, amount, is_angle=False):
    """(group, values a second) of the product of these fields of a group (message_series.group), filtered: the group
    has one field, value. None without values. is_angle: in degrees, where 180 and -180 are the same."""
    import numpy as np
    values = 1
    for name in fields:
        if name not in one["fields"]:
            return None
        values = values * one["fields"][name].astype(float)
    lines = [once(one["t"], element) for element in values.T]
    longest = max(lines, key=lambda line: len(line[0]), default=None)
    if longest is None or not len(longest[0]):
        return None
    times = longest[0]
    filtered = np.full((len(times), len(lines)), np.nan)
    for i, (t, line) in enumerate(lines):
        if len(t):
            found = apply(t, line, kind, amount, is_angle)
            filtered[:, i] = found if len(t) == len(times) else at_times(times, t, found)
    interval = interval_of(times)
    return dict(id=one["id"], t=times, fields=dict(value=filtered)), 1 / interval if interval else None


def at_times(times, own_times, values):
    """The values of a line with fewer times than the others in its group; not a number where it has none."""
    import numpy as np
    out = np.full(len(times), np.nan)
    places = np.minimum(np.searchsorted(times, own_times), len(times) - 1)
    out[places] = values
    return out


def once(times, values):
    """(times, values) with one value for each moment: the mean of those logged at once. Without what is no number."""
    import numpy as np
    known = np.isfinite(values)
    times, values = times[known], values[known]
    if len(times) < 2:
        return times, values
    intervals = np.diff(times)
    is_new = np.append(True, intervals > min(SAME_MOMENT * np.percentile(intervals, USUAL), SAME_MOMENT_S))
    if is_new.all():
        return times, values
    starts = np.flatnonzero(is_new)
    counts = np.diff(np.append(starts, len(times)))
    return times[starts], np.add.reduceat(values, starts) / counts


def interval_of(times):
    import numpy as np
    return float(np.median(np.diff(times))) if len(times) > 1 else None


def apply(times, values, kind, amount, is_angle=False):
    """The values of one line, filtered; the times rise."""
    import numpy as np
    interval = interval_of(times)
    if not interval:
        return np.full(len(values), np.nan) if kind == "slope" else values
    cuts = np.flatnonzero(np.diff(times) > GAP_INTERVALS * interval) + 1
    parts = zip(np.split(times, cuts), np.split(values, cuts))
    return np.concatenate([of_part(t, part, kind, amount, interval, is_angle) for t, part in parts])


def of_part(times, values, kind, amount, interval, is_angle):
    """The filtered values of a part without pauses."""
    import numpy as np
    if len(values) < 2:
        return np.full(len(values), np.nan) if kind == "slope" else values
    line = np.unwrap(values, period=360) if is_angle else values
    if kind == "median":
        found = median(line, amount / interval)
    else:
        found = low_pass_at(times, line, amount, interval, kind == "slope")
    if is_angle and kind != "slope":
        found = found - 360 * np.round((found - values) / 360)
    return found


def median(values, window):
    """The median of the values around each one: window values, at least three."""
    import numpy as np
    half = max(round(window) // 2, 1)
    half = min(half, len(values) - 1)
    step = -(-(2 * half + 1) // MAX_WINDOW)
    offsets = np.arange(-(half // step), half // step + 1) * step
    padded = np.pad(values, half, mode="reflect")
    out = np.empty(len(values))
    for i in range(0, len(values), BATCH):
        middles = np.arange(i, min(i + BATCH, len(values))) + half
        out[i:i + BATCH] = np.median(padded[middles[:, None] + offsets], axis=1)
    return out


def low_pass_at(times, values, hz, interval, is_slope):
    """The values, or how fast they change per second, without what is faster than hz."""
    import numpy as np
    count = max(int(round((times[-1] - times[0]) / interval)), 1) + 1
    even, step = np.linspace(times[0], times[-1], count, retstep=True)
    smooth = low_pass(np.interp(even, times, values), hz, step)
    return np.interp(times, even, np.gradient(smooth, step) if is_slope else smooth)


def low_pass(values, hz, step):
    """A Butterworth filter of second order, forwards and backwards, of values step seconds apart. Made with a Fourier
    transform: the values are extended at both ends, and the line through the ends is taken off meanwhile."""
    import numpy as np
    beside = min(int(np.ceil(SETTLE / hz / step)), len(values) - 1)
    wide = np.pad(values, beside, mode="reflect", reflect_type="odd")
    line = np.linspace(wide[0], wide[-1], len(wide))
    size = len(wide) - 1  # the last one is the first one again
    passed = 1 / (1 + (np.fft.rfftfreq(size, step) / (hz * TWICE)) ** 4)
    smooth = np.fft.irfft(np.fft.rfft((wide - line)[:-1]) * passed, size)
    return (np.append(smooth, smooth[0]) + line)[beside:beside + len(values)]
