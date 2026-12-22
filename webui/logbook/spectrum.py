"""Amplitude by frequency of logged values, for the spectrum charts of the flight page.

Welch's method: the values are cut into overlapping pieces, and the power of their Fourier transforms is averaged. The
result is the amplitude: a sine of 3 deg/s shows as a peak of 3 deg/s (a bit lower between two frequencies).
"""
MAX_PIECE = 2048  # values in a piece: at most half as many frequencies
MIN_PIECE = 32  # with fewer values in a row there is no spectrum
PIECES = 4  # at least so many pieces' lengths in the longest part, when there are values enough
GAP_INTERVALS = 5  # a pause this many times the usual interval: the values before and after it are taken apart
BATCH = 256  # pieces transformed at once


def of_group(one, fields):
    """{step (Hz), elements: [[amplitudes]]} of the product of these fields of a group (message_series.group), or None
    with too few values."""
    values = 1
    for name in fields:
        if name not in one["fields"]:
            return None
        values = values * one["fields"][name].astype(float)
    found = [amplitudes(one["t"], element) for element in values.T]
    known = [f for f in found if f]
    if not known:
        return None
    step, count = known[0]["step"], len(known[0]["values"])
    same = [f["values"] if f and len(f["values"]) == count else [] for f in found]
    return dict(step=step, elements=same)


def amplitudes(times, values):
    """{step, values} of one line, or None with too few values."""
    import numpy as np
    known = np.isfinite(values)
    parts = without_pauses(times[known], values[known])
    if not parts:
        return None
    t, _ = max(parts, key=lambda part: len(part[0]))
    if len(t) < MIN_PIECE:
        return None
    rate = (len(t) - 1) / (t[-1] - t[0])
    size = piece_size(len(t))
    window = np.hanning(size + 1)[:-1]
    power, count = np.zeros(size // 2 + 1), 0
    for part_times, part_values in parts:
        for pieces in pieces_of(part_times, part_values, rate, size):
            transformed = np.fft.rfft((pieces - pieces.mean(axis=1, keepdims=True)) * window)
            power += np.sum(np.abs(transformed) ** 2, axis=0)
            count += len(pieces)
    if not count:
        return None
    found = 2 * np.sqrt(power / count) / window.sum()
    found[0] = 0  # the mean is taken off
    return dict(step=rate / size, values=[float(f"{v:.4g}") for v in found])


def without_pauses(times, values):
    """[(times, values)]: the parts between pauses, each with rising times."""
    import numpy as np
    if len(times) < MIN_PIECE:
        return []
    rising = np.append(True, np.diff(times) > 0)
    times, values = times[rising], values[rising]
    intervals = np.diff(times)
    if not len(intervals):
        return []
    cuts = np.flatnonzero(intervals > GAP_INTERVALS * np.median(intervals)) + 1
    return [part for part in zip(np.split(times, cuts), np.split(values, cuts)) if len(part[0]) > 1]


def piece_size(count):
    """The power of 2 for a piece: long ones tell frequencies apart better, more of them give less noise."""
    size = MAX_PIECE
    while size > max(count / PIECES, MIN_PIECE):
        size //= 2
    return size


def pieces_of(times, values, rate, size):
    """Batches of half overlapping pieces (rows), at even times: logged times are never exactly even."""
    import numpy as np
    count = int(round((times[-1] - times[0]) * rate)) + 1
    if count < size:
        return
    even = np.interp(times[0] + np.arange(count) / rate, times, values)
    pieces = np.lib.stride_tricks.sliding_window_view(even, size)[::size // 2]
    for i in range(0, len(pieces), BATCH):
        yield pieces[i:i + BATCH]
