"""Overlapping flights on the flight page's Path & charts: other flights in the air between takeoff and landing."""
from logbook import flights

from .test_historical import AppTests


class OverlappingFlightTests(AppTests):
    def test_overlap_in_time(self):
        def row(fid, start, end, **extra):
            return dict(flight_id=fid, aircraft=f"ac{fid}", takeoff_utc=start, landing_utc=end, date_ok=True, **extra)
        rows = [row(1, "2026-11-10T09:00:00Z", "2026-11-10T09:10:00Z"),
                row(2, "2026-11-10T09:05:00Z", "2026-11-10T09:20:00Z"),        # overlaps the end
                row(3, "2026-11-10T08:50:00Z", "2026-11-10T09:00:00Z"),        # lands at takeoff: no overlap
                row(4, "2026-11-10T09:02:00Z", None, duration_s=60),           # landing from the duration
                dict(row(5, "2026-11-10T09:03:00Z", "2026-11-10T09:04:00Z"), date_ok=False),  # clock not trusted
                dict(row(6, "2026-11-10T09:01:00Z", "2026-11-10T09:02:00Z"), flight_id=None, manual_id=1)]  # paper
        overlapping = flights.overlapping_flights
        self.assertEqual([r["flight_id"] for r in overlapping(rows, rows[0])], [4, 2])
        self.assertEqual([r["flight_id"] for r in overlapping(rows, rows[1])], [1])
        self.assertEqual(overlapping(rows, rows[4]), [])  # no trusted clock


if __name__ == "__main__":
    import unittest
    unittest.main()
