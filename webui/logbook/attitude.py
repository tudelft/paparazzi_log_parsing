"""Angles from the quaternions of AHRS_REF_QUAT, as extra fields of that message for the charts of the flight page.

roll, pitch and yaw are measured (body), target_... what the autopilot asks for (ref). error_... is the rotation from
the measured to the target attitude, about the aircraft's own axes: unlike the difference of the angles it has no jump at a
yaw of 180° and stays right when the nose points up.
"""
MESSAGE = "AHRS_REF_QUAT"
PARTS = ("i", "x", "y", "z")
INTEGER_ONE = 32768  # the messages have whole numbers with 15 bits behind the point
AXES = ("roll", "pitch", "yaw")
MEASURED = AXES
TARGET = tuple(f"target_{axis}" for axis in AXES)
ERROR = tuple(f"error_{axis}" for axis in AXES)
FIELDS = MEASURED + TARGET + ERROR
UNIT = "deg"


def has_quaternions(name, fields):
    """fields: the names of the fields of the message."""
    return name == MESSAGE and all(f"{which}_q{part}" in fields for which in ("body", "ref") for part in PARTS)


def is_angle(name, fields):
    """Whether these are angles that go from 180 to -180 degrees."""
    return name == MESSAGE and len(fields) == 1 and fields[0] in MEASURED + TARGET


def add_to(columns):
    """Adds FIELDS to the columns of the message ({field: rows × 1}). Not a number where a quaternion is empty."""
    import numpy as np
    body, target = (unit_quaternions(columns, which) for which in ("body", "ref"))
    measured = angles(body)
    wanted = angles(target)
    wanted -= 360 * np.round((wanted - measured) / 360) * [1, 0, 1]  # beside the measured one, not a turn away
    values = np.concatenate([measured, wanted, rotation(body, target)], axis=1)
    columns.update({name: values[:, [i]] for i, name in enumerate(FIELDS)})


def unit_quaternions(columns, which):
    """rows × 4, of length 1."""
    import numpy as np
    q = np.concatenate([columns[f"{which}_q{part}"] for part in PARTS], axis=1).astype(float)
    length = np.linalg.norm(q, axis=1, keepdims=True)
    size = np.where(length > INTEGER_ONE / 2, length / INTEGER_ONE, length)
    return np.where(np.abs(size - 1) < 0.5, q / np.where(length, length, 1), np.nan)


def angles(q):
    """Roll, pitch and yaw in degrees, rows × 3; in the same order of rotations as the flight path."""
    import numpy as np
    i, x, y, z = q.T
    return np.degrees(np.stack([
        np.arctan2(2 * (i * x + y * z), 1 - 2 * (x * x + y * y)),
        np.arcsin(np.clip(2 * (i * y - z * x), -1, 1)),
        np.arctan2(2 * (i * z + x * y), 1 - 2 * (y * y + z * z))], axis=1))


def rotation(start, end):
    """The shortest rotation from start to end, in degrees about each axis of start."""
    import numpy as np
    i, vector = start[:, [0]], -start[:, 1:]
    end_i, end_vector = end[:, [0]], end[:, 1:]
    turn_i = i * end_i - np.sum(vector * end_vector, axis=1, keepdims=True)
    turn = i * end_vector + end_i * vector + np.cross(vector, end_vector)
    turn = np.where(turn_i < 0, -turn, turn)  # q and -q are the same attitude
    length = np.linalg.norm(turn, axis=1, keepdims=True)
    angle = 2 * np.arctan2(length, np.abs(turn_i))
    return np.degrees(turn * np.where(length > 1e-12, angle / np.where(length > 1e-12, length, 1), 2))
