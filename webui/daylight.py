"""The Dutch Uniform Daylight Period (UDP, uniforme daglichtperiode): from 15 minutes before sunrise until 15 minutes
after sunset, one time for the whole country, calculated for a point near Utrecht (De Bilt). Outdoor operations
check a slot against it (operations.checks). Sunrise and sunset follow the NOAA approximation (zenith 90.833°,
within about a minute), so no extra dependency is needed.
"""
import datetime
import math

LAT, LON = 52.10, 5.18  # De Bilt, the reference point of the UDP
MARGIN = datetime.timedelta(minutes=15)


def _sun_utc(day, rising):
    """Sunrise (rising) or sunset on `day` (a date) at LAT/LON, as an aware UTC datetime."""
    n = day.timetuple().tm_yday
    lng_hour = LON / 15
    t = n + ((6 if rising else 18) - lng_hour) / 24
    m = 0.9856 * t - 3.289
    sun_lon = (m + 1.916 * math.sin(math.radians(m)) + 0.020 * math.sin(math.radians(2 * m)) + 282.634) % 360
    ra = math.degrees(math.atan(0.91764 * math.tan(math.radians(sun_lon)))) % 360
    ra = (ra + (sun_lon // 90) * 90 - (ra // 90) * 90) / 15
    sin_dec = 0.39782 * math.sin(math.radians(sun_lon))
    cos_dec = math.cos(math.asin(sin_dec))
    cos_h = ((math.cos(math.radians(90.833)) - sin_dec * math.sin(math.radians(LAT)))
             / (cos_dec * math.cos(math.radians(LAT))))
    h = (360 - math.degrees(math.acos(cos_h)) if rising else math.degrees(math.acos(cos_h))) / 15
    ut = (h + ra - 0.06571 * t - 6.622 - lng_hour) % 24
    return datetime.datetime.combine(day, datetime.time(), datetime.timezone.utc) + datetime.timedelta(hours=ut)


def udp(day, tz):
    """(start, end) of the UDP on `day` as naive local datetimes in the time zone `tz`, rounded inwards to the minute."""
    local = lambda t: t.astimezone(tz).replace(tzinfo=None, second=0, microsecond=0)  # noqa: E731
    first = _sun_utc(day, True) - MARGIN + datetime.timedelta(seconds=59)
    return local(first), local(_sun_utc(day, False) + MARGIN)


def check(start, end, tz):
    """A Plan flight check row {who, what, ok, detail} for a slot of local datetimes `start`..`end`."""
    first, last = udp(start.date(), tz)
    span = f"UDP {first:%H:%M}–{last:%H:%M}"
    if start < first:
        ok, detail = False, span + " · starts before it"
    elif end > last:
        ok, detail = False, span + " · ends after it"
    else:
        ok, detail = True, span
    return dict(who="Time", what="daylight (UDP)", ok=ok, detail=detail)
