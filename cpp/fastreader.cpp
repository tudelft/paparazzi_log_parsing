/*
 * Fast Paparazzi .data log summary extractor.
 *
 * Memory maps the .data file, scans it line by line with memchr and only parses
 * the handful of messages that are needed. No XML/pprzlink/boost needed.
 */

#include "platform.h"  // first: Windows needs _USE_MATH_DEFINES before <cmath>
#include <algorithm>
#include <cctype>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <fstream>
#include <functional>
#include <iostream>
#include <limits>
#include <map>
#include <set>
#include <thread>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>


namespace
{

// Wind in use (the direction the wind blows to): AIR_DATA wind (north/east/down, NaN if unknown) in newer logs,
// WIND_INFO_RET (east/north/up, valid when bit 0 of the flags is set) in older ones
struct Wind {
  bool valid = false, has_up = false, has_temp = false;
  double east = 0, north = 0, up = 0, temp = 0;
};

// INS message: local NED position [m], velocity [m/s] and acceleration [m/s2]
struct InsState {
  bool valid = false;
  double pos[3] = {0, 0, 0}, vel[3] = {0, 0, 0}, acc[3] = {0, 0, 0};
  bool has_ll = false;  // geographic position of pos via the INS reference (NED origin)
  double lat = 0, lon = 0;
};

// Horizontal metres on the WGS84 sphere.
double earth_distance_m(double lat1, double lon1, double lat2, double lon2)
{
  const double r = M_PI / 180.0;
  const double p1 = lat1 * r, p2 = lat2 * r, dp = (lat2 - lat1) * r, dl = (lon2 - lon1) * r;
  const double a = std::sin(dp / 2) * std::sin(dp / 2) +
                   std::cos(p1) * std::cos(p2) * std::sin(dl / 2) * std::sin(dl / 2);
  return 2 * 6371000.0 * std::atan2(std::sqrt(a), std::sqrt(std::max(0.0, 1.0 - a)));
}

// WGS84 ECEF metres -> lat/lon degrees and height above the ellipsoid.
bool ecef_to_lla(double x, double y, double z, double &lat_deg, double &lon_deg, double &alt_m)
{
  const double a = 6378137.0, e2 = 6.69437999014e-3;
  double r = std::hypot(x, y);
  if (r < 1000 && std::fabs(z) < 1000) { return false; }
  lon_deg = std::atan2(y, x) * 180.0 / M_PI;
  double phi = std::atan2(z, r * (1 - e2));
  double alt = 0;
  for (int i = 0; i < 8; i++) {
    double s = std::sin(phi);
    double N = a / std::sqrt(1 - e2 * s * s);
    alt = r / std::cos(phi) - N;
    phi = std::atan2(z, r * (1 - e2 * N / (N + alt)));
  }
  lat_deg = phi * 180.0 / M_PI;
  alt_m = alt;
  return lat_deg >= -90.0 && lat_deg <= 90.0;
}

// WGS84 UTM metres (northern hemisphere) -> lat/lon degrees. Fixed-wing GCS logs use GPS, not GPS_INT.
bool utm_to_lla(double east_m, double north_m, int zone, double &lat_deg, double &lon_deg)
{
  if (zone < 1 || zone > 60) { return false; }
  constexpr double a = 6378137.0, e2 = 6.69437999014e-3, k0 = 0.9996;
  const double e1 = (1 - std::sqrt(1 - e2)) / (1 + std::sqrt(1 - e2));
  const double x = east_m - 500000.0, y = north_m;
  const double m = y / k0;
  const double mu = m / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256));
  const double phi1 = mu + (3 * e1 / 2 - 27 * e1 * e1 * e1 / 32) * std::sin(2 * mu)
      + (21 * e1 * e1 / 16 - 55 * e1 * e1 * e1 * e1 / 32) * std::sin(4 * mu)
      + (151 * e1 * e1 * e1 / 96) * std::sin(6 * mu);
  const double e2p = e2 / (1 - e2);
  const double sinp = std::sin(phi1), cosp = std::cos(phi1), tanp = std::tan(phi1);
  const double n = a / std::sqrt(1 - e2 * sinp * sinp);
  const double tt = tanp * tanp, c = e2p * cosp * cosp;
  const double r = a * (1 - e2) / std::pow(1 - e2 * sinp * sinp, 1.5);
  const double d = x / (n * k0);
  const double lat = phi1 - (n * tanp / r) * (d * d / 2 - (5 + 3 * tt + 10 * c - 4 * c * c - 9 * e2p) * d * d * d * d / 24
      + (61 + 90 * tt + 298 * c + 45 * tt * tt - 252 * e2p - 3 * c * c) * d * d * d * d * d * d / 720);
  const double lon0 = (zone - 1) * 6.0 - 180.0 + 3.0;
  lon_deg = lon0 + ((d - (1 + 2 * tt + c) * d * d * d / 6
      + (5 - 2 * c + 28 * tt - 3 * c * c + 8 * e2p + 24 * tt * tt) * d * d * d * d * d / 120) / cosp) * 180.0 / M_PI;
  lat_deg = lat * 180.0 / M_PI;
  return lat_deg >= -90.0 && lat_deg <= 90.0;
}

// Datalink quality at one moment: ground station LINK_REPORT (ping, gaps) and LINK_STATS of the nodes on the path
// (signal strength). NaN = not reported.
struct LinkSample {
  bool any = false;
  double ping_ms = NAN, max_gap_ms = NAN, lost_s = NAN, rssi_dbm = NAN, rssi_ac_dbm = NAN;
  double uplink_lost_s = NAN;  // DATALINK_REPORT of the aircraft: seconds since its last uplink frame
};

// What the autopilot asked for at one moment: the attitude setpoint and where the position target is, relative to the
// measured position in the same local frame (so no origin is needed). NaN = not logged or not recent.
struct Setpoint {
  bool raw_rad_or_deg = false;            // STAB_ATTITUDE: the message has no unit, decided per aircraft at output
  double roll = NAN, pitch = NAN, yaw = NAN;  // degrees (or raw STAB_ATTITUDE values, see above)
  double qi = NAN, qx = NAN, qy = NAN, qz = NAN;  // NED-to-body quaternion, when logged as one (AHRS_REF_QUAT)
  double east = NAN, north = NAN, up = NAN;   // target minus measured position [m]
};

// Battery current and what the aircraft counted as used (ENERGY, fixed-wing BAT); NAN when the log has none.
struct BatteryState {
  double current_a = NAN, charge_ah = NAN, energy_wh = NAN;
};

struct PathPoint {
  double t, lat, lon, alt;
  double distance_m;       // cumulative horizontal distance flown along the path [m]
  double from_takeoff_m;   // horizontal range from the takeoff location [m]
  bool has_baro;
  double pressure_pa, baro_alt_m;  // AIR_DATA static pressure and barometric altitude (AMSL)
  bool has_volt, has_as;
  double vsupply, airspeed, tas, diff_p;  // diff_p: AIR_DATA differential pressure [Pa]
  BatteryState bat;                       // current and what was used (ENERGY, BAT)
  bool has_euler, has_quat;
  double roll_deg, pitch_deg, yaw_deg;  // ROTORCRAFT_FP
  double qi, qx, qy, qz;                // body quaternion (AHRS_REF_QUAT)
  int ap_mode, h_mode, v_mode;          // ROTORCRAFT_STATUS mode ids, -1 unknown
  int block, stage;                     // ROTORCRAFT_NAV_STATUS, -1 unknown
  std::vector<int16_t> actuators;       // ACTUATORS
  Wind wind;
  InsState ins;
  bool has_gs = false;
  double gndspeed = 0;  // GPS 2D ground speed [m/s]
  bool navigation_position = false;
  LinkSample link{};
  Setpoint sp{};
};

struct Range {
  bool any = false;
  double min = 0, max = 0;
  void add(double v) {
    if (!any) { min = max = v; any = true; }
    else { min = std::min(min, v); max = std::max(max, v); }
  }
  double span() const { return any ? max - min : 0; }
};

// Streaming statistics of one flight (every INS/AIR_DATA/GPS_INT/ROTORCRAFT_FP message, not only the stored path
// points) used to judge whether the aircraft really flew.
struct FlightStats {
  Range ins_n, ins_e, ins_up, baro, gps_alt, gps_lat, gps_lon;
  double acc_count = 0, acc_mean[3] = {0, 0, 0}, acc_m2[3] = {0, 0, 0};  // Welford, INS acceleration
  double max_speed = 0, max_vspeed = 0, max_tilt_deg = 0;
  int status_msgs = 0, motors_on_msgs = 0;  // ROTORCRAFT_STATUS messages during the flight
  // LIDAR height above ground [m]: the lowest reading (resting on the ground) and the readings at least 0.5 m higher
  std::vector<float> lidar;
  bool lidar_airborne() const {
    if (lidar.size() < 10) { return false; }
    const float ground = *std::min_element(lidar.begin(), lidar.end());
    const size_t high = std::count_if(lidar.begin(), lidar.end(), [&](float d) { return d >= ground + 0.5f; });
    return high >= 5 && high * 10 >= lidar.size();  // at least 10% of the flight, so a single spike does not count
  }
  // Datalink during the flight: ground station reports (summarised up to the landing time, because at the end of a
  // log the ground station keeps reporting the growing silence) and the weakest signal of the nodes
  struct LinkRec { double t, ping_ms, gap_ms, msgs, err; };
  std::vector<LinkRec> link_log;
  // The aircraft's own DATALINK_REPORT (also in SD logs): uplink silence and uplink frame counters
  struct UplinkRec { double t, lost_s, msgs, err, ovrn; };
  std::vector<UplinkRec> uplink_log;
  double rssi_min = NAN, rssi_ac_min = NAN;
  Range energy_volt;                         // ENERGY voltage while current is reported [V]
  int energy_msgs = 0;
  double energy_current_sum = 0;             // sum of ENERGY current [A]
  double mean_current() const { return energy_msgs ? energy_current_sum / energy_msgs : 0; }
  double gps_lat_ref = 0;

  void add_ins(const InsState &n) {
    ins_n.add(n.pos[0]); ins_e.add(n.pos[1]); ins_up.add(-n.pos[2]);
    max_speed = std::max(max_speed, std::sqrt(n.vel[0] * n.vel[0] + n.vel[1] * n.vel[1] + n.vel[2] * n.vel[2]));
    max_vspeed = std::max(max_vspeed, std::fabs(n.vel[2]));
    acc_count += 1;
    for (int i = 0; i < 3; i++) {
      double d = n.acc[i] - acc_mean[i];
      acc_mean[i] += d / acc_count;
      acc_m2[i] += d * (n.acc[i] - acc_mean[i]);
    }
  }
  void add_gps(double lat, double lon, double alt) {
    gps_lat_ref = lat;
    gps_lat.add(lat); gps_lon.add(lon);
    if (std::isfinite(alt)) { gps_alt.add(alt); }
  }
  double acc_rms() const {  // standard deviation of the 3D INS acceleration [m/s2]
    if (acc_count < 2) { return 0; }
    return std::sqrt((acc_m2[0] + acc_m2[1] + acc_m2[2]) / acc_count);
  }
  double ins_horizontal_m() const { return std::hypot(ins_n.span(), ins_e.span()); }
  double gps_horizontal_m() const {
    return std::hypot(gps_lat.span() * 111320.0, gps_lon.span() * 111320.0 * std::cos(gps_lat_ref * M_PI / 180));
  }
};

// GPS quality rule, the same as webui/gps_quality.py: positions (takeoff/landing location, path, distances) are used
// only from a good fix. A field a message does not carry is not checked (older logs: the fix mode only).
constexpr int GPS_MIN_FIX = 3;                 // 3D fix
constexpr int GPS_MIN_SATELLITES = 6;
constexpr double GPS_MAX_DOP = 2.5;            // PDOP
constexpr double GPS_MAX_ACCURACY_M = 5.0;     // position accuracy (pacc), only when no PDOP is logged
constexpr double GPS_ENDPOINT_WINDOW_S = 30.0; // first good fix after takeoff / last good fix before landing

struct GpsQuality {
  bool known = false;               // from a GPS message
  double t = -1;
  int fix = -1, satellites = -1;    // -1: not logged
  double pdop = NAN, accuracy_m = NAN;
  bool has_pos = false;             // raw position of this fix (also a bad one)
  double lat = 0, lon = 0, alt = 0;
  bool external() const { return fix >= GPS_MIN_FIX && satellites == 0; }  // OptiTrack sent as GPS
  bool good() const {
    if (!known) { return true; }
    if (fix >= 0 && fix < GPS_MIN_FIX) { return false; }
    if (external()) { return true; }
    if (satellites >= 0 && satellites < GPS_MIN_SATELLITES) { return false; }
    if (std::isfinite(pdop)) { return pdop >= 0 && pdop <= GPS_MAX_DOP; }
    if (std::isfinite(accuracy_m)) { return accuracy_m >= 0 && accuracy_m <= GPS_MAX_ACCURACY_M; }
    return true;
  }
};

struct Flight {
  FlightStats stats;
  std::vector<PathPoint> path;  // GPS points at the configured rate while in flight
  double takeoff_time = 0, landing_time = 0;
  double lat = 0, lon = 0, alt = 0;  // deg, deg, m (WGS84)
  bool has_pos = false;
  bool has_optitrack = false;  // EXTERNAL_POSE / OptiTrack-as-GPS (3D fix, 0 satellites)
  bool has_takeoff_volt = false, has_land_volt = false;
  double takeoff_volt = 0, land_volt = 0;
  Wind takeoff_wind, land_wind;
  InsState takeoff_ins, land_ins;
  double land_lat = 0, land_lon = 0, land_alt = 0;
  bool has_land_pos = false;
  GpsQuality takeoff_gps, land_gps;           // quality of the endpoint fix, or the raw sample when none was good
  const char *takeoff_sel = "", *land_sel = "";  // first | later, last | earlier, raw
  bool complete = false;  // false if the log ended while in flight
  double distance_m = 0;            // horizontal path length flown; GPS when available, else INS
  double from_takeoff_m = 0;        // horizontal range from takeoff at the latest sample
  double max_from_takeoff_m = 0;    // farthest horizontal range from takeoff during the flight
  bool has_prev_gps = false, has_prev_ins = false, has_gps_origin = false, has_ins_origin = false;
  bool ins_discontinuous = false;
  double prev_lat = 0, prev_lon = 0;
  double prev_n = 0, prev_e = 0;
  double origin_lat = 0, origin_lon = 0;
  double origin_n = 0, origin_e = 0;

  double duration() const { return landing_time - takeoff_time; }

  void set_from_takeoff(double range) {
    from_takeoff_m = range;
    if (range > max_from_takeoff_m) { max_from_takeoff_m = range; }
  }

  static bool plausible_ll(double lat, double lon) {
    // near 0,0 (about 1 km, webui/logbook/gps_quality.py NULL_ISLAND_DEG): an unset origin, not a position
    return !(std::fabs(lat) < 0.01 && std::fabs(lon) < 0.01) && lat >= -90.0 && lat <= 90.0 && lon >= -180.0 && lon <= 180.0;
  }

  // GPS/GPS_INT with a 3D fix. Horizontal jumps over 500 m are ignored (glitches).
  void add_gps_step(double lat, double lon) {
    bool use = true;
    if (has_prev_gps) {
      const double d = earth_distance_m(prev_lat, prev_lon, lat, lon);
      if (d < 500) { distance_m += d; }
      else { use = false; }
    }
    if (use && plausible_ll(lat, lon)) {
      if (!has_gps_origin) {
        if (has_pos && plausible_ll(this->lat, this->lon)) {
          origin_lat = this->lat; origin_lon = this->lon;
        } else {
          origin_lat = lat; origin_lon = lon;
        }
        has_gps_origin = true;
        from_takeoff_m = 0;
        max_from_takeoff_m = 0;
      }
      set_from_takeoff(earth_distance_m(origin_lat, origin_lon, lat, lon));
    }
    has_prev_gps = true;
    prev_lat = lat; prev_lon = lon;
  }
  // INS NED steps only until the first GPS fix, so indoor flights still get a length and range.
  void add_ins_step(const InsState &n) {
    if (has_prev_gps) { return; }
    if (has_prev_ins) {
      distance_m += std::hypot(n.pos[0] - prev_n, n.pos[1] - prev_e);
    } else if (takeoff_ins.valid && !ins_discontinuous) {
      origin_n = takeoff_ins.pos[0]; origin_e = takeoff_ins.pos[1];
      has_ins_origin = true;
    } else {
      origin_n = n.pos[0]; origin_e = n.pos[1];
      has_ins_origin = true;
    }
    has_prev_ins = true;
    prev_n = n.pos[0]; prev_e = n.pos[1];
    if (has_ins_origin) {
      set_from_takeoff(std::hypot(n.pos[0] - origin_n, n.pos[1] - origin_e));
    }
  }
};

struct Assessment {
  const char *verdict;  // flight | uncertain | ground
  double score;
  std::string reasons;  // JSON array body
};

// Estimates whether the "in flight" flag of the autopilot corresponds to a real flight, from the duration, the
// altitude change (INS, else barometer, else GPS), horizontal movement, speed, attitude and the dynamic INS
// acceleration. Indoor/tethered flights have little horizontal movement, so no single criterion is decisive.
Assessment assess(const Flight &f) {
  const FlightStats &st = f.stats;
  double score = 0;
  std::string why;
  auto add = [&](double pts, const std::string &text) {
    score += pts;
    why += (why.empty() ? "\"" : ", \"") + text + "\"";
  };
  const double dur = f.duration();
  if (dur < 5) { add(-2, "shorter than 5 s"); }
  else if (dur < 10) { add(-1.5, "shorter than 10 s"); }
  else if (dur >= 30) { add(1, "longer than 30 s"); }

  // A constant barometric altitude means the message carries no usable value.
  // Skip the altitude penalty when there is no INS, GPS or changing baro — GPS-denied logs
  // would otherwise be hidden from the logbook as "uncertain" / "ground".
  const bool has_climb = st.ins_up.any || st.baro.span() > 0 || st.gps_alt.any;
  double climb = st.ins_up.any ? st.ins_up.span() : st.baro.span() > 0 ? st.baro.span() : st.gps_alt.span();
  if (has_climb) {
    if (climb >= 1.5) { add(2.5, "altitude changed by more than 1.5 m"); }
    else if (climb >= 0.5) { add(1, "altitude changed by more than 0.5 m"); }
    else { add(-1.5, "altitude hardly changed"); }
  } else {
    add(0, "no GPS or altitude to judge movement");
  }

  const bool has_horiz = st.ins_n.any || st.gps_lat.any;
  double horiz = st.ins_n.any ? st.ins_horizontal_m() : st.gps_horizontal_m();
  if (has_horiz) {
    if (horiz >= 3) { add(1.5, "moved more than 3 m horizontally"); }
    else if (horiz >= 1) { add(0.5, "moved more than 1 m horizontally"); }
  }

  // Taxi / ground test: motors on and rolling, but height hardly changes.
  // Known taxis climb < 0.5 m while rolling 16–66 m; real flights in the set climb ≥ 26 m.
  // Not with motion capture (OptiTrack): indoor flights stay low while moving a few metres, and nothing taxis
  // in a motion-capture arena.
  // Not when a height-above-ground sensor (LIDAR) shows the aircraft left the ground: a low hover, not a taxi
  // (hybrids can also roll, so the aircraft type alone does not decide it).
  bool ground_roll = !f.has_optitrack && !st.lidar_airborne() && has_climb && has_horiz && climb < 1.5 && horiz >= 3;
  if (ground_roll) { add(-4, "moved on the ground without climbing"); }

  if (st.max_speed >= 1) { add(1, "speed above 1 m/s"); }
  if (st.max_tilt_deg >= 10) { add(0.5, "tilted more than 10 degrees"); }

  double rms = st.acc_rms();
  if (st.acc_count >= 5) {
    if (rms >= 0.5) { add(1.5, "clear dynamic acceleration"); }
    else if (rms < 0.15) { add(-1, "almost no acceleration"); }
  }
  bool motors_off = false;  // decisive: a flight needs running motors
  if (st.status_msgs >= 1) {
    const double on = static_cast<double>(st.motors_on_msgs) / st.status_msgs;
    if (on < 0.5) { add(-3, "motors off for most of the flight"); motors_off = true; }
    else if (on < 0.9 && st.status_msgs >= 3) { add(-1, "motors off for part of the flight"); }
    else if (on >= 0.9) { add(0.5, "motors on throughout"); }
  }
  // A battery sags under load. A voltage that stays flat for minutes while current is drawn means an
  // external power supply (bench or tether test). Only lowers the score, so it can at most make a flight
  // "uncertain" (hidden by default), never "ground" on its own.
  if (st.energy_msgs >= 20 && dur >= 120 && st.mean_current() >= 1.0 && st.energy_volt.span() < 0.1) {
    add(-2, "battery voltage steady under load (external power?)");
  }
  // GPS-denied: duration + motors is the evidence we have. Without this, indoor / no-GPS
  // logs stay "uncertain" and the logbook hides them by default.
  if (!has_climb && !has_horiz && !motors_off && dur >= 30) {
    add(2, "in flight for over 30 s without GPS");
  }
  // Under 2 s the flag most likely flickered, whatever the movement
  const char *verdict = motors_off || ground_roll ? "ground"
      : score >= 2.5 && dur >= 2 ? "flight" : score <= 0 ? "ground" : "uncertain";
  return {verdict, score, why};
}

struct InfoMsg {
  double time;
  std::string text;
};

// One DL_VALUE report of a setting value
struct SettingSample {
  double t;
  int index;
  double value;
  bool in_flight;
};

// One report of a waypoint's position (WP_MOVED in UTM, WP_MOVED_ENU from the navigation origin, WP_MOVED_LLA), in log
// order. Aircraft also re-send unchanged waypoints periodically; waypoint_moves_json keeps only the moves.
struct WpReport {
  enum Form { UTM, ENU, LLA } form;
  double t;
  int id;
  double a, b, c;            // as logged, in metres/degrees: utm east/north/alt, east/north/up or lat/lon/alt
  double ref_east = NAN, ref_north = NAN;  // UTM: the navigation reference (NAVIGATION_REF) when known
  bool has_geo = false;      // lat/lon/alt resolved (ENU: from INS_REF; without it from the flight plan at output)
  double lat = NAN, lon = NAN, alt = NAN;  // degrees, metres above mean sea level
};

// One AUTOPILOT_VERSION seen in the log. raw is "version desc" as before; newer protocols add the full git
// hash, the build time and the MCU unique ID (empty / -1 when the log's protocol or the board has none).
struct FirmwareInfo {
  std::string raw, sha1, mcu_uid;
  long long build_time = -1;
  bool operator<(const FirmwareInfo &o) const
  {
    return std::tie(raw, sha1, mcu_uid, build_time) < std::tie(o.raw, o.sha1, o.mcu_uid, o.build_time);
  }
};

struct HopSignal { double t, rssi, rssi_ac; };

struct AircraftState {
  // Datalink: last ground station LINK_REPORT and the last LINK_STATS signal of each node (hop)
  double link_time = -1;
  double link_ping_ms = NAN, link_gap_ms = NAN, link_lost_s = NAN;
  double uplink_time = -1, uplink_lost_s = NAN;  // last DATALINK_REPORT (sent every few seconds)
  std::map<int, HopSignal> hops;
  LinkSample link_at(double t) const {  // reports older than 10 s are not current
    LinkSample l;
    if (link_time >= 0 && t - link_time <= 10) {
      l.any = true;
      l.ping_ms = link_ping_ms; l.max_gap_ms = link_gap_ms; l.lost_s = link_lost_s;
    }
    if (uplink_time >= 0 && t - uplink_time <= 12 && std::isfinite(uplink_lost_s)) {
      l.any = true;
      l.uplink_lost_s = uplink_lost_s;
    }
    for (const auto &h : hops) {
      if (t - h.second.t > 10) { continue; }
      if (std::isfinite(h.second.rssi)) {
        l.any = true;
        l.rssi_dbm = std::isfinite(l.rssi_dbm) ? std::min(l.rssi_dbm, h.second.rssi) : h.second.rssi;
      }
      if (std::isfinite(h.second.rssi_ac)) {
        l.any = true;
        l.rssi_ac_dbm = std::isfinite(l.rssi_ac_dbm) ? std::min(l.rssi_ac_dbm, h.second.rssi_ac) : h.second.rssi_ac;
      }
    }
    return l;
  }
  bool in_flight = false;
  bool seen_status = false;
  double first_time = -1, last_time = 0;
  long last_path_bucket = -1;
  std::set<FirmwareInfo> versions;
  std::set<std::string, std::less<>> simulation_messages;
  std::vector<InfoMsg> infos;
  bool has_gps = false;
  double position_time = -1, direct_gps_time = -1;
  GpsQuality raw_gps;   // latest GPS message (good or not)
  GpsQuality pos_gps;   // quality behind the latest used position
  double sol_time = -1, sol_pdop = NAN, sol_pacc_m = NAN;  // GPS_SOL (fixed wing: GPS carries no satellites)
  int sol_satellites = -1;
  bool local_frame_usable = true;
  bool has_optitrack = false;  // motion capture / OptiTrack on this aircraft in this log
  bool has_baro = false;
  double pressure = 0, baro_alt = 0;
  bool has_volt = false, has_as = false, has_gs = false;
  BatteryState bat;
  double vsupply = 0, airspeed = 0, tas = 0, diff_p = 0, gndspeed = 0;
  bool has_euler = false, has_quat = false;
  double roll = 0, pitch = 0, yaw = 0;
  double qi = 0, qx = 0, qy = 0, qz = 0;
  int ap_mode = -1, h_mode = -1, v_mode = -1, block = -1, stage = -1;
  std::string_view actuators_raw;  // latest ACTUATORS payload, parsed lazily when a path point is stored
  Setpoint att_sp, pos_sp;          // latest attitude and position setpoints, and when they were received
  double att_sp_time = -1, pos_sp_time = -1;
  double stab_att_max = 0;          // largest |roll|, |pitch| in STAB_ATTITUDE.att: above 3.5 the message is in degrees
  bool has_nav_pos = false;         // fixed wing NAVIGATION position (local, metres from the navigation reference)
  double nav_x = 0, nav_y = 0;
  double lat = 0, lon = 0, alt = 0;
  Wind wind;
  InsState ins;
  std::vector<Flight> flights;
  std::vector<SettingSample> setting_samples;  // DL_VALUE reports, in log order
  std::vector<WpReport> wp_reports;            // WP_MOVED / WP_MOVED_ENU / WP_MOVED_LLA, in log order
  struct NavOrigin { double t, lat, lon, alt; };
  std::vector<NavOrigin> nav_origins;          // INS_REF, only the changes; alt above mean sea level (hmsl0)
};

// Split off next space separated token
inline std::string_view next_token(const char *&p, const char *end)
{
  while (p < end && *p == ' ') { ++p; }
  const char *s = p;
  while (p < end && *p != ' ') { ++p; }
  return std::string_view(s, p - s);
}

template <typename T>
inline bool to_num(std::string_view sv, T &out)
{
  auto r = std::from_chars(sv.data(), sv.data() + sv.size(), out);
  return r.ec == std::errc() && std::isfinite(out);
}

// A float array field ("1.5,-0.2,nan"): up to n values, NaN where a value is not a number; returns how many
int parse_vector(std::string_view v, double *out, int n)
{
  int k = 0;
  const char *c = v.data(), *ce = c + v.size();
  while (c < ce && k < n) {
    const char *end = std::find(c, ce, ',');
    double val;
    auto rr = std::from_chars(c, end, val);
    out[k++] = rr.ec == std::errc() && rr.ptr == end && std::isfinite(val) ? val : NAN;
    c = end < ce ? end + 1 : ce;
  }
  return k;
}

std::vector<int16_t> parse_int_list(std::string_view v)
{
  std::vector<int16_t> out;
  const char *c = v.data(), *ce = c + v.size();
  while (c < ce) {
    int val;
    auto rr = std::from_chars(c, ce, val);
    if (rr.ec != std::errc()) { break; }
    out.push_back(static_cast<int16_t>(val));
    c = rr.ptr;
    if (c < ce && *c == ',') { ++c; }
  }
  return out;
}

std::string trim(std::string s)
{
  size_t b = s.find_first_not_of(" \t\r\n");
  if (b == std::string::npos) { return ""; }
  size_t e = s.find_last_not_of(" \t\r\n");
  return s.substr(b, e - b + 1);
}

// Names from the aircraft configuration in the .log file
struct AcConf {
  std::vector<std::string> blocks;        // flight plan block names (index = block id)
  std::vector<std::vector<std::string>> stages;  // per block: stage descriptions (index = stage id)
  std::vector<std::string> servos;        // actuator names in ACTUATORS order
  std::string airframe_xml, flight_plan_xml, settings_xml, radio_xml, telemetry_xml;  // raw XML as embedded in the .log
};

struct LogHeader {
  std::map<int, AcConf> confs;       // ac_id (-1 = airframe without ac_id) -> configuration
  std::map<std::string, std::vector<std::string>> mode_names;  // ROTORCRAFT_STATUS enum field -> values
  std::map<std::string, std::vector<std::string>> telemetry;   // telemetry message -> field names in order
  std::map<std::string, std::map<std::string, std::string>> units;
  std::map<int, std::string> names;  // ac_id -> name
  std::string default_name;          // airframe without ac_id
  double start_epoch = -1;  // unix time (UTC) of log time 0, -1 if unknown
  // sd2log without a GPS fix writes the time of the conversion as time_of_day and names the log *_no_GPS: that
  // time says nothing about when the log was recorded, so it is kept here and not used as start_epoch
  double conversion_epoch = -1;
  bool has_aircraft_tag = false;   // <aircraft ac_id=...> entries are written by the ground station only
  bool has_logged_with = false;    // "<!-- logged with ... -->" comment, also only written by the ground station
};

// The start of a name or text from the configuration that the output repeats for every report or path point: far longer
// than real ones, but a few very long ones cannot make the output huge
std::string bounded(std::string text, size_t max_size = 200)
{
  if (text.size() <= max_size) { return text; }
  // Not in the middle of a UTF-8 character
  while (max_size > 0 && (static_cast<unsigned char>(text[max_size]) & 0xC0) == 0x80) { --max_size; }
  text.resize(max_size);
  return text;
}

// Paparazzi XML mixes name= / NAME= and ac_id= / AC_ID=. Match the attribute name ignoring case.
std::string xml_attr(const std::string &line, size_t from, const char *key)
{
  const size_t klen = std::strlen(key);
  if (klen == 0 || from >= line.size()) { return ""; }
  for (size_t i = from; i + klen + 2 <= line.size(); i++) {
    if (line[i + klen] != '=' || line[i + klen + 1] != '"') { continue; }
    if (i > 0) {
      unsigned char prev = static_cast<unsigned char>(line[i - 1]);
      if (prev != ' ' && prev != '\t' && prev != '<') { continue; }
    }
    bool match = true;
    for (size_t j = 0; j < klen; j++) {
      if (std::tolower(static_cast<unsigned char>(line[i + j])) !=
          std::tolower(static_cast<unsigned char>(key[j]))) {
        match = false;
        break;
      }
    }
    if (!match) { continue; }
    size_t v = i + klen + 2;
    size_t e = line.find('"', v);
    return e == std::string::npos ? "" : line.substr(v, e - v);
  }
  return "";
}

// The configuration XML without its prose: comments and <description> elements are dropped, so a note such as
// "can be used with Optitrack" in an airframe description does not count as configuration.
std::string xml_without_prose(const std::string &xml)
{
  auto find_ci = [&](const char *needle, size_t from) {
    const size_t n = std::strlen(needle);
    for (size_t i = from; i + n <= xml.size(); i++) {
      size_t j = 0;
      while (j < n && std::tolower(static_cast<unsigned char>(xml[i + j])) == needle[j]) { j++; }
      if (j == n) { return i; }
    }
    return std::string::npos;
  };
  std::string out;
  out.reserve(xml.size());
  size_t i = 0;
  while (i < xml.size()) {
    const size_t comment = xml.find("<!--", i), description = find_ci("<description", i);
    const size_t next = std::min(comment, description);
    if (next == std::string::npos) { break; }
    out.append(xml, i, next - i);
    const size_t end = next == comment ? xml.find("-->", next + 4) : find_ci("</description>", next);
    if (end == std::string::npos) { return out; }  // unterminated: drop the rest
    i = end + (next == comment ? 3 : std::strlen("</description>"));
  }
  out.append(xml, i, std::string::npos);
  return out;
}

bool xml_contains_ci(const std::string &xml, const char *needle)
{
  if (!needle || !*needle || xml.empty()) { return false; }
  const size_t n = std::strlen(needle);
  for (size_t i = 0; i + n <= xml.size(); i++) {
    bool ok = true;
    for (size_t j = 0; j < n; j++) {
      if (std::tolower(static_cast<unsigned char>(xml[i + j])) !=
          std::tolower(static_cast<unsigned char>(needle[j]))) {
        ok = false;
        break;
      }
    }
    if (ok) { return true; }
  }
  return false;
}

bool nps_only_configuration(const std::string &xml)
{
  bool found = false;
  size_t pos = 0;
  while ((pos = xml.find('<', pos)) != std::string::npos) {
    if (xml.compare(pos, 4, "<!--") == 0) {
      const size_t end = xml.find("-->", pos + 4);
      if (end == std::string::npos) { return false; }
      pos = end + 3;
      continue;
    }
    size_t end = pos + 1;
    char quote = 0;
    for (; end < xml.size(); ++end) {
      const char ch = xml[end];
      if (quote) {
        if (ch == quote) { quote = 0; }
      } else if (ch == '"' || ch == '\'') {
        quote = ch;
      } else if (ch == '>') {
        break;
      }
    }
    if (end == xml.size()) { return false; }
    const std::string tag = xml.substr(pos, end - pos + 1);
    const size_t name_end = tag.find_first_of(" \t\r\n/>", 1);
    if (tag.substr(1, name_end - 1) == "target") {
      if (xml_attr(tag, 0, "name") != "nps" || xml_attr(tag, 0, "board") != "pc") { return false; }
      found = true;
    }
    pos = end + 1;
  }
  return found;
}

bool nps_message(std::string_view name)
{
  return name == "NPS_RATE_ATTITUDE" || name == "NPS_POS_LLH" || name == "NPS_SPEED_POS" ||
         name == "NPS_GYRO_BIAS" || name == "NPS_SENSORS_SCALED" || name == "NPS_WIND";
}

// Read aircraft names, configuration and start time from the .log file
// sd2log names a log *_no_GPS[.data] when it found no GPS date and used the time of the conversion instead
bool is_conversion_time_name(const std::string &name)
{
  const size_t slash = name.find_last_of("/\\");
  const std::string base = slash == std::string::npos ? name : name.substr(slash + 1);
  return base.find("_no_GPS") != std::string::npos;
}

LogHeader read_log_header(const std::string &log_file)
{
  LogHeader h;
  std::ifstream f(log_file);
  std::string line;
  int cur_conf = -1;
  bool in_blocks = false, in_protocol = false, in_telemetry_class = false, in_ground_class = false;
  std::vector<std::string> *cur_fields = nullptr;
  std::string cur_msg;
  size_t block_indent = 0, cap_indent = 0;
  std::string cap_tag, cap_buf;
  while (std::getline(f, line)) {
    size_t ind = line.find_first_not_of(' ');
    if (ind == std::string::npos) { continue; }
    if (h.start_epoch < 0 && h.conversion_epoch < 0) {
      const std::string timestamp = xml_attr(line, 0, "time_of_day");
      if (!timestamp.empty()) {
        const double epoch = atof(timestamp.c_str());
        if (std::isfinite(epoch)) {
          (is_conversion_time_name(xml_attr(line, 0, "data_file")) ? h.conversion_epoch : h.start_epoch) = epoch;
        }
      }
    }
    const char *l = line.c_str() + ind;
    if (strncmp(l, "<aircraft ", 10) == 0) { h.has_aircraft_tag = true; }
    if (strncmp(l, "<!-- logged with", 16) == 0) { h.has_logged_with = true; }

    // Capture the raw airframe / flight_plan / settings XML blocks
    if (!cap_tag.empty()) {
      cap_buf += line;
      cap_buf += '\n';
      if (ind == cap_indent && l[0] == '<' && l[1] == '/' && strncmp(l + 2, cap_tag.c_str(), cap_tag.size()) == 0) {
        AcConf &c = h.confs[cur_conf];
        if (cap_tag == "airframe") { c.airframe_xml = cap_buf; }
        else if (cap_tag == "flight_plan") { c.flight_plan_xml = cap_buf; }
        else if (cap_tag == "radio") { c.radio_xml = cap_buf; }
        else if (cap_tag == "telemetry") { c.telemetry_xml = cap_buf; }
        else {
          // Older logs dump one <settings> file per module; GCS logs also leave a trailing
          // <dl_settings> tree. Keep every block so DL_VALUE indices can be named.
          if (!c.settings_xml.empty()) { c.settings_xml += "\n<!-- SETTINGS_BLOCK -->\n"; }
          c.settings_xml += cap_buf;
        }
        cap_tag.clear();
      }
    } else if (l[0] == '<') {
      std::string tag(l + 1, strcspn(l + 1, " >/"));
      if (tag == "airframe" || tag == "flight_plan" || tag == "settings" || tag == "radio" ||
          tag == "telemetry" || tag == "dl_settings") {
        cap_tag = tag;
        cap_indent = ind;
        cap_buf = line + "\n";
        if (line.size() >= 2 && line.compare(line.size() - 2, 2, "/>") == 0) { cap_tag.clear(); }
      }
    }

    // Message definitions of the telemetry class: field order of each message
    if (strncmp(l, "<protocol>", 10) == 0) { in_protocol = true; continue; }
    if (in_protocol) {
      if (strncmp(l, "</protocol>", 11) == 0) {
        in_protocol = in_telemetry_class = in_ground_class = false;
        cur_fields = nullptr;
      } else if (strncmp(l, "<msg_class ", 11) == 0) {
        const std::string cls = xml_attr(line, 0, "name");
        in_telemetry_class = cls == "telemetry";
        in_ground_class = cls == "ground";
      } else if (strncmp(l, "</msg_class>", 12) == 0) {
        in_telemetry_class = in_ground_class = false;
        cur_fields = nullptr;
      } else if (in_telemetry_class && strncmp(l, "<message ", 9) == 0) {
        cur_msg = xml_attr(line, 0, "name");
        cur_fields = &h.telemetry[cur_msg];
      } else if (in_ground_class && strncmp(l, "<message ", 9) == 0 && xml_attr(line, 0, "name") == "LINK_REPORT") {
        cur_msg = "LINK_REPORT";  // link statistics of the ground station, logged as a ground message
        cur_fields = &h.telemetry[cur_msg];
      } else if (strncmp(l, "</message>", 10) == 0) {
        cur_fields = nullptr;
      } else if (cur_fields && strncmp(l, "<field ", 7) == 0) {
        std::string fname = xml_attr(line, 0, "name");
        cur_fields->push_back(fname);
        h.units[cur_msg][fname] = xml_attr(line, 0, "unit");
        // Enumerated values of ROTORCRAFT_STATUS fields (ap_mode, ap_h_mode, ap_v_mode)
        std::string vals = xml_attr(line, 0, "values");
        if (cur_msg == "ROTORCRAFT_STATUS" && !vals.empty()) {
          std::vector<std::string> v;
          std::stringstream ss(vals);
          std::string item;
          while (std::getline(ss, item, '|')) { v.push_back(bounded(item)); }
          h.mode_names[fname] = v;
        }
      }
      continue;
    }

    if (strncmp(l, "<aircraft ", 10) == 0 || strncmp(l, "<airframe ", 10) == 0) {
      std::string name = xml_attr(line, 0, "name");
      std::string id = xml_attr(line, 0, "ac_id");
      if (id.empty()) { id = xml_attr(line, 0, "AC_ID"); }
      bool is_aircraft = strncmp(l, "<aircraft ", 10) == 0;
      // an <airframe> inside an <aircraft> keeps the id of its parent
      if (is_aircraft || !id.empty()) { cur_conf = id.empty() ? -1 : atoi(id.c_str()); }
      if (name.empty()) { continue; }
      if (cur_conf < 0) {
        if (h.default_name.empty()) { h.default_name = name; }
      } else if (is_aircraft || !h.names.count(cur_conf)) {
        h.names[cur_conf] = name;
      }
    } else if (strncmp(l, "<servo ", 7) == 0) {
      h.confs[cur_conf].servos.push_back(bounded(xml_attr(line, 0, "name")));
    } else if (strncmp(l, "<blocks>", 8) == 0) {
      in_blocks = true;
    } else if (strncmp(l, "</blocks>", 9) == 0) {
      in_blocks = false;
    } else if (in_blocks) {
      AcConf &c = h.confs[cur_conf];
      if (strncmp(l, "<block ", 7) == 0) {
        c.blocks.push_back(bounded(xml_attr(line, 0, "name")));
        c.stages.emplace_back();
        block_indent = ind;
      } else if (!c.stages.empty() && ind == block_indent + 2 && l[0] == '<' && l[1] != '/' &&
                 strncmp(l, "<exception", 10) != 0) {
        // direct child of a block: one stage (exceptions are not stages)
        std::string tag(l + 1, strcspn(l + 1, " />"));
        std::string wp = xml_attr(line, 0, "wp");
        c.stages.back().push_back(bounded(wp.empty() ? tag : tag + " " + wp));
      }
    }
  }
  return h;
}

std::string json_escape(const std::string &s)
{
  std::string o;
  for (unsigned char c : s) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) { char b[8]; snprintf(b, sizeof(b), "\\u%04x", c); o += b; } else { o += static_cast<char>(c); }
    }
  }
  return "\"" + o + "\"";
}

std::string xml_decode(std::string_view v)
{
  const size_t max_entity = 32;  // longest text looked at after a &, so that many of them stay quick
  std::string o;
  for (size_t i = 0; i < v.size(); i++) {
    if (v[i] != '&') { o += v[i]; continue; }
    size_t e = v.substr(i, max_entity).find(';');
    if (e == std::string_view::npos) { o += v[i]; continue; }
    e += i;
    std::string_view ent = v.substr(i + 1, e - i - 1);
    if (ent == "lt") { o += '<'; }
    else if (ent == "gt") { o += '>'; }
    else if (ent == "amp") { o += '&'; }
    else if (ent == "quot") { o += '"'; }
    else if (ent == "apos") { o += '\''; }
    else if (!ent.empty() && ent[0] == '#') {
      unsigned long cp = ent.size() > 1 && (ent[1] == 'x' || ent[1] == 'X') ? strtoul(std::string(ent.substr(2)).c_str(), nullptr, 16)
                                                                               : strtoul(std::string(ent.substr(1)).c_str(), nullptr, 10);
      if (cp < 0x80) { o += static_cast<char>(cp); }
      else if (cp < 0x800) { o += static_cast<char>(0xC0 | (cp >> 6)); o += static_cast<char>(0x80 | (cp & 0x3F)); }
      else if (cp < 0x10000) { o += static_cast<char>(0xE0 | (cp >> 12)); o += static_cast<char>(0x80 | ((cp >> 6) & 0x3F)); o += static_cast<char>(0x80 | (cp & 0x3F)); }
      else { o += static_cast<char>(0xF0 | (cp >> 18)); o += static_cast<char>(0x80 | ((cp >> 12) & 0x3F)); o += static_cast<char>(0x80 | ((cp >> 6) & 0x3F)); o += static_cast<char>(0x80 | (cp & 0x3F)); }
    } else { o += v[i]; continue; }
    i = e;
  }
  return o;
}

using XmlAttrs = std::map<std::string, std::string>;

// Older Paparazzi XML uses VAR=/NAME=/SHORTNAME=; newer dumps use var=/name=/shortname=.
std::string attr_ci(const XmlAttrs &at, const char *key)
{
  const size_t n = std::strlen(key);
  for (const auto &kv : at) {
    if (kv.first.size() != n) { continue; }
    bool ok = true;
    for (size_t i = 0; i < n; i++) {
      if (std::tolower(static_cast<unsigned char>(kv.first[i])) !=
          std::tolower(static_cast<unsigned char>(key[i]))) {
        ok = false;
        break;
      }
    }
    if (ok) { return kv.second; }
  }
  return "";
}

bool has_attr_ci(const XmlAttrs &at, const char *key)
{
  const size_t n = std::strlen(key);
  for (const auto &kv : at) {
    if (kv.first.size() != n) { continue; }
    bool ok = true;
    for (size_t i = 0; i < n; i++) {
      if (std::tolower(static_cast<unsigned char>(kv.first[i])) !=
          std::tolower(static_cast<unsigned char>(key[i]))) {
        ok = false;
        break;
      }
    }
    if (ok) { return true; }
  }
  return false;
}

// Calls cb for element tags; optional text receives raw text and a CDATA flag.
template <typename F>
void for_each_tag(const std::string &x, F cb,
                 const std::function<void(std::string_view, bool)> &text = {})
{
  size_t p = 0;
  for (;;) {
    const size_t start = p;
    p = x.find('<', p);
    if (text) { text(std::string_view(x).substr(start, p == std::string::npos ? p : p - start), false); }
    if (p == std::string::npos) { break; }
    if (x.compare(p, 4, "<!--") == 0) { p = x.find("-->", p); if (p == std::string::npos) { break; } p += 3; continue; }
    if (x.compare(p, 9, "<![CDATA[") == 0) {
      const size_t end = x.find("]]>", p + 9);
      if (end == std::string::npos) { break; }
      if (text) { text(std::string_view(x).substr(p + 9, end - p - 9), true); }
      p = end + 3;
      continue;
    }
    if (x.compare(p, 2, "<?") == 0 || x.compare(p, 2, "<!") == 0) {
      p = x.find('>', p);
      if (p == std::string::npos) { break; }
      ++p;
      continue;
    }
    size_t e = p + 1;
    if (e < x.size() && x[e] == '/') {
      const size_t ns = ++e;
      while (e < x.size() && !isspace(static_cast<unsigned char>(x[e])) && x[e] != '>') { ++e; }
      cb(x.substr(ns, e - ns), XmlAttrs(), true, false);
      p = x.find('>', p);
      if (p == std::string::npos) { break; }
      ++p;
      continue;
    }
    size_t ns = e;
    while (e < x.size() && !isspace(static_cast<unsigned char>(x[e])) && x[e] != '>' && x[e] != '/') { ++e; }
    std::string tag = x.substr(ns, e - ns);
    XmlAttrs at;
    bool selfclose = false;
    for (;;) {
      while (e < x.size() && isspace(static_cast<unsigned char>(x[e]))) { ++e; }
      if (e >= x.size()) { break; }
      if (x[e] == '/') { selfclose = true; ++e; continue; }
      if (x[e] == '>') { ++e; break; }
      size_t as = e;
      while (e < x.size() && x[e] != '=' && !isspace(static_cast<unsigned char>(x[e])) && x[e] != '>') { ++e; }
      std::string an = x.substr(as, e - as);
      if (e >= x.size() || x[e] != '=' || e + 1 >= x.size()) { continue; }
      char qc = x[e + 1];
      size_t ve = x.find(qc, e + 2);
      if (ve == std::string::npos) { break; }
      at[an] = xml_decode(std::string_view(x).substr(e + 2, ve - e - 2));
      e = ve + 1;
    }
    p = e;
    cb(tag, at, false, selfclose);
  }
}

// Checklist items of the airframe by name: the item text (whitespace normalized), its optional help text and whether
// the item may be left empty (optional="true")
struct ChecklistItem {
  std::string label, help;
  bool optional = false;
};

std::map<std::string, ChecklistItem> checklist_entries(const std::string &xml)
{
  std::map<std::string, ChecklistItem> entries;
  size_t depth = 0, checklist_depth = 0, item_depth = 0;
  std::string name, label, help;
  bool optional = false;
  for_each_tag(xml, [&](const std::string &tag, const XmlAttrs &at, bool closing, bool selfclose) {
    if (closing) {
      if (item_depth && depth == item_depth) {
        std::string normalized;
        bool space = false;
        for (unsigned char c : label) {
          if (std::isspace(c)) { space = !normalized.empty(); }
          else {
            if (space) { normalized += ' '; }
            normalized += static_cast<char>(c);
            space = false;
          }
        }
        if (!name.empty() && !normalized.empty()) {
          entries[name] = ChecklistItem{bounded(normalized, 2000), bounded(help, 2000), optional};
        }
        item_depth = 0;
      }
      if (depth == checklist_depth) { checklist_depth = 0; }
      if (depth) { --depth; }
    } else if (!selfclose) {
      ++depth;
      if (tag == "checklist") { checklist_depth = depth; }
      if (tag == "item" && checklist_depth && !item_depth) {
        item_depth = depth;
        name = attr_ci(at, "name");
        help = attr_ci(at, "help");
        optional = attr_ci(at, "optional") == "true";
        label.clear();
      }
    }
  }, [&](std::string_view text, bool cdata) {
    if (item_depth) { label += cdata ? std::string(text) : xml_decode(text); }
  });
  return entries;
}

std::string attr_json(const XmlAttrs &at, const char *k)
{
  return has_attr_ci(at, k) ? json_escape(attr_ci(at, k)) : std::string("null");
}

struct SettingInfo {
  std::string var, shortname, unit, parent, min, values;  // values: names of min, min + 1, ... ("KILL|FAILSAFE|...")
  bool has_unit = false;
};

// Settings of the <settings> XML in DL_VALUE index order (depth first order of <dl_setting>), with the name of the
// nearest named parent <dl_settings> group.
std::vector<SettingInfo> settings_entries(const std::string &x)
{
  std::vector<std::string> stack;  // group name for dl_settings, "" for other open elements
  std::vector<SettingInfo> out;
  for_each_tag(x, [&](const std::string &tag, const XmlAttrs &at, bool closing, bool selfclose) {
    if (closing) {
      if (!stack.empty()) { stack.pop_back(); }
      return;
    }
    if (tag == "dl_setting") {
      SettingInfo si;
      for (auto it = stack.rbegin(); it != stack.rend(); ++it) {
        if (!it->empty()) { si.parent = *it; break; }
      }
      si.var = bounded(attr_ci(at, "var"));
      si.shortname = bounded(attr_ci(at, "shortname"));
      si.unit = bounded(attr_ci(at, "unit"));
      si.has_unit = has_attr_ci(at, "unit");
      si.min = attr_ci(at, "min");
      si.values = attr_ci(at, "values");
      out.push_back(std::move(si));
    }
    if (!selfclose) {
      std::string n = attr_ci(at, "name");
      stack.push_back(tag == "dl_settings" && !n.empty() ? bounded(n) : "");
    }
  });
  return out;
}

std::vector<SettingInfo> merge_settings_entries(const std::string &x);

// Flat list of the settings: index, var, shortname, unit, parent group name, and for settings with named values
// (values="KILL|FAILSAFE|..."): min and the names of min, min + 1, ... (parser 1.21.0).
std::string settings_list_json(const std::string &x)
{
  std::string out;
  int index = 0;
  for (const auto &si : merge_settings_entries(x)) {
    std::string named;
    char *end = nullptr;
    const double min = strtod(si.min.c_str(), &end);
    if (!si.values.empty() && end && end != si.min.c_str() && *end == '\0' && std::isfinite(min)) {
      std::string list;
      std::stringstream ss(si.values);
      std::string item;
      while (std::getline(ss, item, '|')) { list += std::string(list.empty() ? "" : ", ") + json_escape(item); }
      std::ostringstream m;
      m << min;
      named = ", \"min\": " + m.str() + ", \"values\": [" + list + "]";
    }
    out += std::string(out.empty() ? "" : ",") + "\n        {\"index\": " + std::to_string(index++) + ", \"var\": " +
           json_escape(si.var) + ", \"shortname\": " + json_escape(si.shortname) + ", \"unit\": " +
           (si.has_unit ? json_escape(si.unit) : "null") + ", \"parent\": " +
           (si.parent.empty() ? "null" : json_escape(si.parent)) + named + "}";
  }
  return out.empty() ? "[]" : "[" + out + "\n      ]";
}

// Several <settings> / <dl_settings> dumps of the same aircraft: keep one copy if a later
// block already contains an earlier one (GCS), otherwise concatenate (one XML file per module).
std::vector<SettingInfo> merge_settings_entries(const std::string &x)
{
  static const std::string mark = "<!-- SETTINGS_BLOCK -->";
  auto prefix_of = [](const std::vector<SettingInfo> &a, const std::vector<SettingInfo> &b) {
    if (a.size() > b.size()) { return false; }
    for (size_t i = 0; i < a.size(); i++) {
      if (a[i].var != b[i].var || a[i].shortname != b[i].shortname) { return false; }
    }
    return true;
  };
  std::vector<SettingInfo> info;
  size_t pos = 0;
  while (pos < x.size()) {
    size_t n = x.find(mark, pos);
    std::string piece = x.substr(pos, n == std::string::npos ? std::string::npos : n - pos);
    pos = n == std::string::npos ? x.size() : n + mark.size();
    std::vector<SettingInfo> p = settings_entries(piece);
    if (p.empty()) { continue; }
    if (info.empty()) { info = std::move(p); continue; }
    if (prefix_of(info, p)) { info = std::move(p); }
    else if (prefix_of(p, info)) { continue; }
    else { info.insert(info.end(), p.begin(), p.end()); }
  }
  return info;
}

std::string setting_var_json(const std::vector<SettingInfo> &info, int i)
{
  if (i < 0 || static_cast<size_t>(i) >= info.size()) { return "null"; }
  const SettingInfo &si = info[static_cast<size_t>(i)];
  if (!si.var.empty()) { return json_escape(si.var); }
  if (!si.shortname.empty()) { return json_escape(si.shortname); }
  return "null";
}

// Local east/north metres around lat0/lon0 to lat/lon: WGS84 local tangent plane approximation (accurate to cm over
// a few km)
void enu_to_geo(double lat0, double lon0, double east, double north, double &lat, double &lon)
{
  const double a = 6378137.0, e2 = 6.69437999014e-3;
  double phi = lat0 * M_PI / 180.0, s = sin(phi);
  double w = sqrt(1 - e2 * s * s);
  double rn = a / w, rm = a * (1 - e2) / (w * w * w);
  lat = lat0 + (north / rm) * 180.0 / M_PI;
  lon = lon0 + (east / (rn * cos(phi))) * 180.0 / M_PI;
}

// Waypoints of the flight plan as the moved-waypoint reports need them (index = position in the plan; the autopilot's
// waypoint id is one more: the generated code puts a "dummy" waypoint first).
struct PlanWp {
  std::string name;
  bool has_xy = false, has_geo = false;
  double x = 0, y = 0, lat = 0, lon = 0, alt = 0;  // alt above mean sea level
};
struct PlanInfo {
  bool has_ref = false;
  double lat0 = 0, lon0 = 0, ground_alt = 0;
  std::vector<PlanWp> wps;
};

// Flight plan reduced to its reference point, waypoints, sectors and indexed blocks.
// Waypoints given as local x (east) / y (north) in meters are converted to lat/lon around lat0/lon0; plan (optional)
// receives the waypoints.
std::string flight_plan_summary_json(const std::string &x, PlanInfo *plan = nullptr)
{
  double lat0 = 0, lon0 = 0, default_alt = 0, ground_alt = 0;
  bool has_ref = false;
  std::string name, wps, blocks, sectors, sector_name, sector_color, corners;
  int wp_index = 0, block_index = 0;
  bool in_wps = false, in_blocks = false, in_sectors = false, in_sector = false;
  int block_depth = 0;

  auto num_attr = [](const XmlAttrs &at, const char *k, double &out) {
    const std::string value = attr_ci(at, k);
    if (value.empty()) { return false; }
    char *endp;
    out = strtod(value.c_str(), &endp);
    return endp != value.c_str() && std::isfinite(out);
  };

  for_each_tag(x, [&](const std::string &tag, const XmlAttrs &at, bool closing, bool selfclose) {
    if (closing) {
      if (tag == "sector" && in_sector) {
        sectors += std::string(sectors.empty() ? "" : ",") + "\n          {\"name\": " + sector_name +
                   ", \"color\": " + sector_color + ", \"corners\": [" + corners + "]}";
        in_sector = false;
      }
      if (tag == "sectors") { in_sectors = false; }
      if (in_blocks && block_depth > 0) { block_depth--; if (block_depth == 0) { in_blocks = false; } }
      else if (tag == "waypoints") { in_wps = false; }
      return;
    }
    if (tag == "flight_plan") {
      has_ref = num_attr(at, "lat0", lat0) && num_attr(at, "lon0", lon0);
      num_attr(at, "alt", default_alt);
      num_attr(at, "ground_alt", ground_alt);
      name = attr_ci(at, "name");
    } else if (tag == "waypoints") {
      in_wps = !selfclose;
    } else if (tag == "blocks") {
      in_blocks = !selfclose;
      block_depth = in_blocks ? 1 : 0;
    } else if (tag == "sectors") {
      in_sectors = !selfclose;
    } else if (in_sectors && tag == "sector") {
      sector_name = attr_json(at, "name");
      sector_color = attr_json(at, "color");
      corners.clear();
      in_sector = !selfclose;
      if (selfclose) {
        sectors += std::string(sectors.empty() ? "" : ",") + "\n          {\"name\": " + sector_name +
                   ", \"color\": " + sector_color + ", \"corners\": []}";
      }
    } else if (in_sector && tag == "corner") {
      corners += std::string(corners.empty() ? "" : ", ") + attr_json(at, "name");
    } else if (in_wps && tag == "waypoint") {
      double wx, wy, wlat, wlon, walt = default_alt;
      bool has_xy = num_attr(at, "x", wx) && num_attr(at, "y", wy);
      bool has_geo = num_attr(at, "lat", wlat) && num_attr(at, "lon", wlon);
      if (!has_geo && has_xy && has_ref) { enu_to_geo(lat0, lon0, wx, wy, wlat, wlon); has_geo = true; }
      if (!has_geo) { wlat = wlon = 0; }
      double height;  // height: above the flight plan's ground_alt
      if (!num_attr(at, "alt", walt) && num_attr(at, "height", height)) { walt = ground_alt + height; }
      if (plan) {
        PlanWp w;
        w.name = bounded(attr_ci(at, "name"));
        w.has_xy = has_xy; w.has_geo = has_geo;
        w.x = has_xy ? wx : 0; w.y = has_xy ? wy : 0; w.lat = wlat; w.lon = wlon; w.alt = walt;
        plan->wps.push_back(w);
      }
      char buf[200];
      std::string pos;
      if (has_xy) {
        snprintf(buf, sizeof(buf), ", \"x\": %.3f, \"y\": %.3f", wx, wy);
        pos += buf;
      }
      if (has_geo) {
        snprintf(buf, sizeof(buf), ", \"lat\": %.7f, \"lon\": %.7f", wlat, wlon);
        pos += buf;
      } else {
        pos += ", \"lat\": null, \"lon\": null";
      }
      snprintf(buf, sizeof(buf), ", \"alt_m\": %.1f", walt);
      wps += std::string(wps.empty() ? "" : ",") + "\n          {\"index\": " + std::to_string(wp_index++) + ", \"name\": " +
             attr_json(at, "name") + pos + buf + "}";
    } else if (in_blocks && block_depth == 1 && tag == "block") {
      blocks += std::string(blocks.empty() ? "" : ",") + "\n          {\"index\": " + std::to_string(block_index++) +
                ", \"name\": " + attr_json(at, "name") + "}";
      if (!selfclose) { block_depth++; }
    } else if (in_blocks && !selfclose) {
      block_depth++;
    }
  });

  if (plan) { plan->has_ref = has_ref; plan->lat0 = lat0; plan->lon0 = lon0; plan->ground_alt = ground_alt; }
  char buf[160];
  snprintf(buf, sizeof(buf), "\"lat0\": %.7f, \"lon0\": %.7f, \"default_alt_m\": %.1f, \"ground_alt_m\": %.1f", lat0, lon0,
           default_alt, ground_alt);
  return "{\n        \"name\": " + json_escape(name) + ",\n        " + (has_ref ? std::string(buf) : "\"lat0\": null, \"lon0\": null") +
         ",\n        \"waypoints\": [" + wps + "\n        ],\n        \"sectors\": [" + sectors +
         "\n        ],\n        \"blocks\": [" + blocks + "\n        ]\n      }";
}

// JSON string with the UTC time (ISO 8601) or null when unknown
std::string utc_iso(double epoch)
{
  const double year_10000 = 253402300800.0;  // later only in a damaged log, and no longer ISO 8601
  if (!(epoch >= 0 && epoch < year_10000 - 1)) { return "null"; }
  time_t sec = static_cast<time_t>(epoch);
  int ms = static_cast<int>((epoch - sec) * 1000 + 0.5);
  if (ms == 1000) { sec++; ms = 0; }
  struct tm tm;
  utc_tm(sec, tm);
  char buf[128];
  snprintf(buf, sizeof(buf), "\"%04d-%02d-%02dT%02d:%02d:%02d.%03dZ\"", tm.tm_year + 1900, tm.tm_mon + 1,
           tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, ms);
  return buf;
}

std::string num(double v)
{
  if (!std::isfinite(v)) { return "null"; }
  char buf[32];
  snprintf(buf, sizeof(buf), "%.7g", v);
  return buf;
}

// Compares the DL_VALUE reports of every setting with the first value reported (the "default" of this log).
// A change is detected at the report that shows a different value than the previous report, so the real change
// happened between previous_report_s and time_s.
template <typename F>
std::string settings_changes_json(const AircraftState &s, const std::vector<SettingInfo> &info, F utc)
{
  struct Change { double prev_t, t, from, to; bool in_flight; int index; };
  struct Track { bool seen = false; double first = 0, last = 0, last_t = 0; std::vector<Change> changes; };
  std::map<int, Track> tracks;
  std::vector<Change> timeline;
  for (const auto &sm : s.setting_samples) {
    Track &tr = tracks[sm.index];
    if (!tr.seen) {
      tr.seen = true; tr.first = tr.last = sm.value; tr.last_t = sm.t;
      continue;
    }
    if (std::isfinite(sm.value) && std::isfinite(tr.last) &&
        fabs(sm.value - tr.last) > 1e-5 * std::max(1.0, fabs(tr.last))) {
      Change c{tr.last_t, sm.t, tr.last, sm.value, sm.in_flight, sm.index};
      tr.changes.push_back(c);
      timeline.push_back(c);
    }
    tr.last = sm.value; tr.last_t = sm.t;
  }
  auto name_of_idx = [&](int i) { return setting_var_json(info, i); };

  std::ostringstream o;
  size_t changed = 0;
  for (const auto &kv : tracks) { changed += !kv.second.changes.empty(); }
  o << "{\n        \"default_source\": \"first DL_VALUE reported for each setting in this log\""
    << ",\n        \"num_settings_reported\": " << tracks.size()
    << ",\n        \"num_settings_changed\": " << changed << ",\n        \"timeline\": [";
  bool f = true;
  for (const auto &c : timeline) {
    o << (f ? "" : ",") << "\n          {\"time_s\": " << num(c.t) << ", \"utc\": " << utc(c.t)
      << ", \"previous_report_s\": " << num(c.prev_t) << ", \"index\": " << c.index
      << ", \"var\": " << name_of_idx(c.index) << ", \"from\": " << num(c.from) << ", \"to\": " << num(c.to)
      << ", \"in_flight\": " << (c.in_flight ? "true" : "false") << "}";
    f = false;
  }
  o << (timeline.empty() ? "" : "\n        ") << "],\n        \"by_setting\": [";
  f = true;
  for (const auto &kv : tracks) {
    const Track &tr = kv.second;
    if (tr.changes.empty() && std::isfinite(tr.first) && std::isfinite(tr.last)) { continue; }
    const SettingInfo *si = kv.first >= 0 && (size_t)kv.first < info.size() ? &info[kv.first] : nullptr;
    o << (f ? "" : ",") << "\n          {\"index\": " << kv.first << ", \"var\": " << name_of_idx(kv.first)
      << ", \"shortname\": " << (si ? json_escape(si->shortname) : "null")
      << ", \"parent\": " << (si && !si->parent.empty() ? json_escape(si->parent) : "null")
      << ", \"unit\": " << (si && si->has_unit ? json_escape(si->unit) : "null")
      << ", \"default\": " << num(tr.first) << ", \"final\": " << num(tr.last)
      << ", \"num_changes\": " << tr.changes.size() << ", \"changes\": [";
    bool g = true;
    for (const auto &c : tr.changes) {
      o << (g ? "" : ", ") << "{\"time_s\": " << num(c.t) << ", \"utc\": " << utc(c.t)
        << ", \"from\": " << num(c.from) << ", \"to\": " << num(c.to)
        << ", \"in_flight\": " << (c.in_flight ? "true" : "false") << "}";
      g = false;
    }
    o << "]}";
    f = false;
  }
  o << "\n        ],\n        \"invalid_reports\": [";
  bool first_invalid = true;
  for (const auto &sm : s.setting_samples) {
    if (std::isfinite(sm.value)) { continue; }
    const char *value = std::isnan(sm.value) ? "NaN" : sm.value > 0 ? "+Infinity" : "-Infinity";
    o << (first_invalid ? "" : ", ") << "{\"time_s\": " << num(sm.t) << ", \"utc\": " << utc(sm.t)
      << ", \"index\": " << sm.index << ", \"var\": " << name_of_idx(sm.index)
      << ", \"value\": null, \"invalid_value\": " << json_escape(value) << "}";
    first_invalid = false;
  }
  o << "]\n      }";
  return o.str();
}

// Waypoints moved during the log, from the aircraft's own reports of their position. Aircraft re-send every waypoint
// periodically, so a report counts as a move only when it differs from that waypoint's previous report; the first
// report of a waypoint only when it differs from the flight plan (compared in the report's own frame where the plan
// gives x/y, which keeps a reset of the navigation origin from looking like a move). Waypoint id 0 is the generated
// "dummy" waypoint; id k is the plan's waypoint k - 1. Times and positions: [{time_s, utc, wp_id, name, lat, lon,
// alt_m (above mean sea level)}].
template <typename F>
std::string waypoint_moves_json(const AircraftState &s, const PlanInfo &plan, F utc)
{
  struct Last { double lat, lon, alt; };
  std::map<int, Last> last;
  std::ostringstream o;
  o << "[";
  bool first = true;
  for (const WpReport &r : s.wp_reports) {
    if (r.id <= 0) { continue; }
    const PlanWp *pw = (size_t)r.id <= plan.wps.size() ? &plan.wps[r.id - 1] : nullptr;
    double lat = r.lat, lon = r.lon, alt = r.alt;
    if (!r.has_geo) {  // WP_MOVED_ENU without INS_REF: from the flight plan's reference and ground altitude
      if (r.form != WpReport::ENU || !plan.has_ref) { continue; }
      enu_to_geo(plan.lat0, plan.lon0, r.a, r.b, lat, lon);
      alt = plan.ground_alt + r.c;
    }
    if (!std::isfinite(lat) || !std::isfinite(lon) || !Flight::plausible_ll(lat, lon)) { continue; }
    auto it = last.find(r.id);
    if (it == last.end()) {
      last[r.id] = {lat, lon, alt};
      bool same = true;  // without a way to compare, the first report is the starting position
      if (pw) {
        const bool alt_ok = !std::isfinite(alt) || std::fabs(alt - pw->alt) <= 1.0;
        // x/y of the plan are offsets in the UTM grid (fixed wing) or the local frame: allow its few % of rotation
        const double xy_tol = 1.0 + 0.04 * std::hypot(pw->x, pw->y);
        if (pw->has_xy && r.form == WpReport::ENU) {
          same = std::hypot(r.a - pw->x, r.b - pw->y) <= xy_tol && std::fabs(r.c - (pw->alt - plan.ground_alt)) <= 1.0;
        } else if (pw->has_xy && r.form == WpReport::UTM && std::isfinite(r.ref_east)) {
          same = std::hypot(r.a - r.ref_east - pw->x, r.b - r.ref_north - pw->y) <= xy_tol && alt_ok;
        } else if (pw->has_geo) {
          same = earth_distance_m(lat, lon, pw->lat, pw->lon) <= (pw->has_xy ? xy_tol : 1.5) && alt_ok;
        }
      }
      if (same) { continue; }
    } else {
      Last &l = it->second;
      const bool alt_same = std::isfinite(alt) == std::isfinite(l.alt) && (!std::isfinite(alt) || std::fabs(alt - l.alt) <= 0.1);
      if (earth_distance_m(lat, lon, l.lat, l.lon) <= 0.1 && alt_same) { continue; }
      l = {lat, lon, alt};
    }
    char buf[160];
    snprintf(buf, sizeof(buf), ", \"lat\": %.7f, \"lon\": %.7f, \"alt_m\": ", lat, lon);
    o << (first ? "" : ",") << "\n        {\"time_s\": " << num(r.t) << ", \"utc\": " << utc(r.t) << ", \"wp_id\": " << r.id
      << ", \"name\": " << (pw ? json_escape(pw->name) : "null") << buf
      << (std::isfinite(alt) ? num(round(alt * 100) / 100) : "null") << "}";
    first = false;
  }
  o << (first ? "" : "\n      ") << "]";
  return o.str();
}

// Navigation origins (INS_REF) the local positions and heights are measured from: [{time_s, lat, lon, alt_m (above mean
// sea level)}], one entry per change.
std::string nav_origins_json(const AircraftState &s)
{
  std::string out = "[";
  for (const auto &n : s.nav_origins) {
    char buf[120];
    snprintf(buf, sizeof(buf), ", \"lat\": %.7f, \"lon\": %.7f, \"alt_m\": %.3f}", n.lat, n.lon, n.alt);
    out += (out.size() > 1 ? ", " : "") + std::string("{\"time_s\": ") + num(n.t) + buf;
  }
  return out + "]";
}

// Wind vector plus derived speed and the compass direction the wind comes from; null when not valid
std::string wind_json(const Wind &w)
{
  if (!w.valid) { return "null"; }
  double speed = hypot(w.east, w.north);
  double from = fmod(atan2(-w.east, -w.north) * 180.0 / M_PI + 360.0, 360.0);
  return "{\"speed_ms\": " + num(round(speed * 100) / 100) + ", \"from_deg\": " + num(round(from * 10) / 10) +
         ", \"east_ms\": " + num(round(w.east * 100) / 100) + ", \"north_ms\": " + num(round(w.north * 100) / 100) +
         ", \"up_ms\": " + (w.has_up ? num(round(w.up * 100) / 100) : "null") +
         ", \"temperature_c\": " + (w.has_temp ? num(round(w.temp * 10) / 10) : "null") + "}";
}

std::string ins_json(const InsState &n)
{
  if (!n.valid) { return "null"; }
  char buf[400];
  double gs = hypot(n.vel[0], n.vel[1]);
  snprintf(buf, sizeof(buf),
           "{\"position_ned_m\": {\"north\": %.3f, \"east\": %.3f, \"down\": %.3f}, "
           "\"velocity_ned_ms\": {\"north\": %.3f, \"east\": %.3f, \"down\": %.3f}, \"groundspeed_ms\": %.3f, "
           "\"acceleration_ned_ms2\": {\"north\": %.3f, \"east\": %.3f, \"down\": %.3f}}",
           n.pos[0], n.pos[1], n.pos[2], n.vel[0], n.vel[1], n.vel[2], gs, n.acc[0], n.acc[1], n.acc[2]);
  std::string out = buf;
  if (n.has_ll) {  // the INS position on the map (indoors: OptiTrack instead of the GPS receiver)
    snprintf(buf, sizeof(buf), ", \"lat\": %.8f, \"lon\": %.8f}", n.lat, n.lon);
    out.replace(out.size() - 1, 1, buf);
  }
  return out;
}

// Bump when the content or meaning of the JSON output changes so stored results can be recognised as outdated
constexpr const char *PARSER_NAME = "fastreader";
constexpr const char *PARSER_VERSION = "1.25.0";

// UTC instants at which GPS-UTC increased, from July 1981 through January 2017.
constexpr double LEAPS[] = {362793600, 394329600, 425865600, 489024000, 567993600,
  631152000, 662688000, 709948800, 741484800, 773020800, 820454400, 867715200,
  915148800, 1136073600, 1230768000, 1341100800, 1435708800, 1483228800};
constexpr double GPS_EPOCH = 315964800.0, GPS_WEEK = 604800.0;

struct GpsClock {
  size_t count = 0;
  size_t samples = 0, missing_fields = 0, invalid_time = 0, poor_fix = 0, implausible_date = 0;
  std::map<int, size_t> weeks, fixes;
  double first = 0, last = 0, low = 0, high = 0, mean = 0;
  size_t tow_count = 0;
  double tow_first = 0, tow_last = 0, tow_low = 0, tow_high = 0, tow_mean = 0;

  void add(double t, int week, double itow, int fix) {
    ++samples;
    if (week >= 0) { ++weeks[week]; }
    if (fix >= 0) { ++fixes[fix]; }
    if (fix < 0 || week < 0 || !std::isfinite(itow)) { ++missing_fields; return; }
    if (fix < 3) { ++poor_fix; return; }
    if (itow < 0 || itow >= 604800000 || !std::isfinite(t)) { ++invalid_time; return; }
    if (week == 0) {
      double start = itow / 1000 - t;
      if (tow_count) { start += std::round((tow_mean - start) / 604800) * 604800; }
      if (!tow_count) { tow_first = tow_last = t; tow_low = tow_high = tow_mean = start; }
      tow_last = std::max(tow_last, t);
      tow_low = std::min(tow_low, start);
      tow_high = std::max(tow_high, start);
      tow_mean += (start - tow_mean) / ++tow_count;
    }
    const double gps = GPS_EPOCH + week * GPS_WEEK + itow / 1000;
    int offset = 0;
    for (double leap : LEAPS) {
      if (gps >= leap + offset + 1) { ++offset; }
    }
    const double utc = gps - offset;
    if (utc < 946684800 || utc > std::time(nullptr) + 86400.0) { ++implausible_date; return; }
    const double start = utc - t;
    if (!count) { first = last = t; low = high = mean = start; }
    low = std::min(low, start);
    high = std::max(high, start);
    last = std::max(last, t);
    mean += (start - mean) / ++count;
  }
};

struct ClockDecision {
  double start;
  const char *source;
  std::string warning;
  bool insufficient = false, aircraft_conflict = false;
};

ClockDecision choose_clock(double companion, const std::map<int, GpsClock> &clocks) {
  ClockDecision out{companion, companion < 0 ? "unknown" : "companion", "", false, false};
  double low = 0, high = 0, sum = 0;
  size_t aircraft = 0;
  for (const auto &entry : clocks) {
    const auto &c = entry.second;
    if (!c.count) { continue; }
    if (c.count < 3 || c.last - c.first < 30 || c.high - c.low > 5) {
      out.warning = "GPS clock evidence is insufficient or inconsistent; companion timing retained.";
      out.insufficient = true;
      return out;
    }
    low = aircraft ? std::min(low, c.low) : c.low;
    high = aircraft ? std::max(high, c.high) : c.high;
    sum += c.mean;
    ++aircraft;
  }
  if (!aircraft) { return out; }
  if (high - low > 5) {
    out.warning = "Aircraft GPS clocks conflict; companion timing retained.";
    out.aircraft_conflict = true;
    return out;
  }
  const double gps_start = sum / aircraft;
  const double delta = gps_start - companion;
  const double days = std::round(delta / 86400);
  if (companion < 0 || (std::fabs(days) >= 1 && std::fabs(delta - days * 86400) <= 60)) {
    out.start = gps_start;
    out.source = "gps_corrected";
    out.warning = "Timing corrected using consistent GPS week/time-of-week samples spanning at least 30 seconds.";
  } else if (std::fabs(delta) > 5) {
    out.warning = "GPS and companion clocks disagree by " + std::to_string(delta)
      + " seconds; not a clear whole-day error, so companion timing retained.";
  }
  return out;
}

// GPS time of week against log time of one aircraft, from every message with a 3D fix that has it (GPS_INT has no week)
struct TowClock {
  std::vector<double> starts;  // time of week [s] at log time 0
  double first = 0, last = 0;

  void add(double t, double tow_ms, int fix) {
    if (fix < 3 || !std::isfinite(t) || !(tow_ms >= 0 && tow_ms < GPS_WEEK * 1000)) { return; }
    if (starts.empty()) { first = last = t; }
    first = std::min(first, t);
    last = std::max(last, t);
    starts.push_back(tow_ms / 1000 - t);
  }
};

double median(std::vector<double> v)
{
  const size_t half = v.size() / 2;
  std::nth_element(v.begin(), v.begin() + half, v.end());
  if (v.size() % 2) { return v[half]; }
  return (v[half] + *std::max_element(v.begin(), v.begin() + half)) / 2;
}

struct ClockAlignment {
  const char *result = "gps_absent";  // "aligned", or why the start was kept
  size_t aircraft = 0, samples = 0;
  double correction = NAN;
};

// Put the log start exactly on GPS time when it is at most 5 s off. The time of week is compared in the week nearest
// to the start. The median ignores messages that arrived late over the telemetry link; a steady delay stays in, as the
// other messages of that log have it too.
ClockAlignment align_clock(ClockDecision &clock, const std::map<int, TowClock> &clocks, const std::map<int, GpsClock> &weeks)
{
  ClockAlignment out;
  if (clock.start < 0) { return out; }
  double start_tow = clock.start - GPS_EPOCH;
  for (double leap : LEAPS) { start_tow += clock.start >= leap; }
  std::vector<double> medians;
  bool weak = false;
  for (const auto &entry : clocks) {
    const TowClock &c = entry.second;
    if (c.starts.empty()) { continue; }
    std::vector<double> deltas;
    // Around one of the samples, so that they stay together at the edge of half a week
    const double base = std::remainder(c.starts[c.starts.size() / 2] - start_tow, GPS_WEEK);
    for (double v : c.starts) {
      deltas.push_back(base + std::remainder(v - start_tow - base, GPS_WEEK));
    }
    const double middle = median(deltas);
    const size_t agreeing = std::count_if(deltas.begin(), deltas.end(), [&](double d) { return std::fabs(d - middle) <= 1; });
    if (deltas.size() < 3 || c.last - c.first < 10 || agreeing < 0.7 * deltas.size()) { weak = true; continue; }
    medians.push_back(middle);
    out.samples += deltas.size();
  }
  out.aircraft = medians.size();
  if (medians.empty()) {
    if (weak) { out.result = "gps_insufficient_or_inconsistent"; }
    return out;
  }
  const auto range = std::minmax_element(medians.begin(), medians.end());
  if (clock.aircraft_conflict || *range.second - *range.first > 1) { out.result = "aircraft_conflict"; return out; }
  const double correction = median(medians);
  if (std::fabs(correction) > 5) { out.result = "more_than_5_s"; return out; }
  if (clock.insufficient && std::all_of(weeks.begin(), weeks.end(), [&](const auto &entry) {
        return !entry.second.count || std::fabs(entry.second.mean - clock.start) <= 5; })) {
    clock.warning.clear();  // too few samples to correct the date by, but all evidence confirms the header
  }
  if (!clock.warning.empty() && std::string(clock.source) == "companion") { out.result = "date_uncertain"; return out; }
  out.result = "aligned";
  out.correction = correction;
  clock.start += correction;
  if (std::string(clock.source) == "companion") { clock.source = "gps_aligned"; }
  return out;
}

std::string timing_evidence(const ClockDecision &clock, double companion, const std::map<int, GpsClock> &clocks,
                            const ClockAlignment &alignment, bool conversion_time = false)
{
  std::set<std::string> reasons;
  if (conversion_time) { reasons.insert("header_conversion_time"); }
  else if (companion < 0) { reasons.insert("header_missing"); }
  else if (companion < 631152000 || companion > std::time(nullptr) + 86400.0) {
    reasons.insert("header_implausible");
  }
  if (clocks.empty()) { reasons.insert("gps_timing_absent"); }
  std::ostringstream o;
  o << ", \"gps_evidence\": [";
  bool first = true;
  for (const auto &entry : clocks) {
    const auto &c = entry.second;
    if (c.weeks.count(0)) { reasons.insert("gps_week_zero"); }
    if (c.missing_fields) { reasons.insert("gps_fields_missing_or_invalid"); }
    if (c.poor_fix) { reasons.insert("gps_fix_insufficient"); }
    if (c.invalid_time) { reasons.insert("gps_time_invalid"); }
    if (c.implausible_date) { reasons.insert("gps_date_implausible"); }
    if (c.count < 3 || c.last - c.first < 30) { reasons.insert("gps_evidence_insufficient"); }
    if (c.count && c.high - c.low > 5) { reasons.insert("gps_offsets_inconsistent"); }
    o << (first ? "" : ", ") << "{\"ac_id\": " << entry.first << ", \"samples\": " << c.samples
      << ", \"accepted_samples\": " << c.count << ", \"missing_fields\": " << c.missing_fields
      << ", \"poor_fix\": " << c.poor_fix << ", \"invalid_time\": " << c.invalid_time
      << ", \"implausible_date\": " << c.implausible_date << ", \"weeks\": [";
    bool first_value = true;
    for (const auto &w : c.weeks) {
      o << (first_value ? "" : ", ") << "{\"value\": " << w.first << ", \"samples\": " << w.second << "}";
      first_value = false;
    }
    o << "], \"fixes\": [";
    first_value = true;
    for (const auto &f : c.fixes) {
      o << (first_value ? "" : ", ") << "{\"value\": " << f.first << ", \"samples\": " << f.second << "}";
      first_value = false;
    }
    o << "], \"accepted_span_s\": " << (c.count ? num(c.last - c.first) : "null")
      << ", \"offset_spread_s\": " << (c.count ? num(c.high - c.low) : "null")
      << ", \"week_zero_samples\": " << c.tow_count
      << ", \"week_zero_span_s\": " << (c.tow_count ? std::to_string(c.tow_last - c.tow_first) : "null")
      << ", \"week_zero_offset_spread_s\": " << (c.tow_count ? std::to_string(c.tow_high - c.tow_low) : "null")
      << ", \"week_zero_start_tow_s\": " << (c.tow_count ? std::to_string(c.tow_mean) : "null") << "}";
    first = false;
  }
  const bool corrected = std::string(clock.source) == "gps_corrected";
  if (corrected) { reasons.insert("gps_clock_correction"); }
  else if (!clock.warning.empty()) { reasons.insert("gps_clock_unresolved"); }
  const bool plausible = clock.start >= 631152000 && clock.start <= std::time(nullptr) + 86400.0;
  const char *status = !plausible ? "unknown" : corrected ? "corrected" :
    !clock.warning.empty() ? "conflicting" : "valid";
  if (std::string(alignment.result) == "aligned") { reasons.insert("gps_clock_alignment"); }
  o << "], \"gps_alignment\": {\"result\": " << json_escape(alignment.result)
    << ", \"correction_s\": " << (std::isfinite(alignment.correction) ? std::to_string(alignment.correction) : "null")
    << ", \"samples\": " << alignment.samples << ", \"aircraft\": " << alignment.aircraft << "}";
  o << ", \"status\": " << json_escape(status) << ", \"reasons\": [";
  first = true;
  for (const auto &reason : reasons) { o << (first ? "" : ", ") << json_escape(reason); first = false; }
  o << "]";
  return o.str();
}

// Lowercase hex of a comma-separated uint8 array ("18,52,255" -> "1234ff"); empty if it is not one.
std::string uint8_list_hex(std::string_view v)
{
  static const char *digits = "0123456789abcdef";
  std::string out;
  const char *c = v.data(), *ce = c + v.size();
  while (c < ce) {
    unsigned val = 0;
    auto r = std::from_chars(c, ce, val);
    if (r.ec != std::errc() || val > 255) { return ""; }
    out += digits[val >> 4];
    out += digits[val & 15];
    c = r.ptr;
    if (c < ce && *c != ',') { return ""; }
    if (c < ce) { ++c; }
  }
  return out;
}

// Read an AUTOPILOT_VERSION payload by the field names of the log's own protocol. desc is a char[] and can be
// quoted (with spaces), so the payload is split here instead of with next_token.
FirmwareInfo parse_autopilot_version(const std::vector<std::string> *fields, const char *q, const char *eol)
{
  FirmwareInfo info;
  info.raw = trim(std::string(q, eol));
  if (!fields || std::find(fields->begin(), fields->end(), "sha1") == fields->end()) { return info; }
  std::vector<std::pair<const char *, const char *>> tok;
  for (const char *c = q; c < eol && tok.size() < fields->size();) {
    while (c < eol && *c == ' ') { ++c; }
    if (c >= eol) { break; }
    const char *s = c;
    if (*c == '"') {
      ++c;
      while (c < eol && *c != '"') { ++c; }
      if (c < eol) { ++c; }
    }
    while (c < eol && *c != ' ') { ++c; }
    tok.emplace_back(s, c);
  }
  auto field = [&](const char *name) -> std::string_view {
    auto f = std::find(fields->begin(), fields->end(), name);
    size_t i = f - fields->begin();
    return f == fields->end() || i >= tok.size() ? std::string_view() :
      std::string_view(tok[i].first, tok[i].second - tok[i].first);
  };
  auto desc = std::find(fields->begin(), fields->end(), "desc");
  size_t last = desc == fields->end() ? 0 : static_cast<size_t>(desc - fields->begin());
  if (last < tok.size()) { info.raw = trim(std::string(q, tok[last].second)); }
  info.sha1 = uint8_list_hex(field("sha1"));
  if (info.sha1.size() != 40 || info.sha1.find_first_not_of('0') == std::string::npos) { info.sha1.clear(); }
  long long built = 0;
  if (to_num(field("build_time"), built) && built > 0) { info.build_time = built; }
  info.mcu_uid = uint8_list_hex(field("mcu_uid"));
  return info;
}

std::string firmware_identity(const FirmwareInfo &info)
{
  const std::string &raw = info.raw;
  std::string hash = info.sha1;
  const auto pos = hash.empty() ? raw.rfind("-g") : std::string::npos;
  if (pos != std::string::npos) {
    size_t end = pos + 2;
    while (end < raw.size() && std::isxdigit(static_cast<unsigned char>(raw[end]))) { ++end; }
    if (end - pos - 2 >= 7 && end - pos - 2 <= 40 &&
        (end == raw.size() || raw[end] == '-' || raw[end] == '"' || std::isspace(static_cast<unsigned char>(raw[end])))) {
      hash = raw.substr(pos + 2, end - pos - 2);
    }
  }
  return "\"raw\": " + json_escape(raw) + ", \"revision\": " + (hash.empty() ? "null" : json_escape(hash)) +
    ", \"dirty\": " + (raw.find("-dirty") != std::string::npos ? "true" : "false") +
    ", \"resolution\": " + json_escape(hash.empty() ? "revision_missing" : "not_resolved") +
    ", \"sha1\": " + (info.sha1.empty() ? "null" : json_escape(info.sha1)) +
    ", \"build_time_utc\": " + utc_iso(static_cast<double>(info.build_time)) +
    ", \"mcu_uid\": " + (info.mcu_uid.empty() ? "null" : json_escape(info.mcu_uid));
}

// Payload positions of the wanted fields of one telemetry message, looked up by name in the
// <protocol> of the .log once, so the per-line work stays a plain token split.
struct MsgFields {
  static constexpr int MAX_WANTED = 12, MAX_POS = 32;
  int pos[MAX_WANTED];  // position of wanted field i, -1 if this protocol does not have it
  int n = 0;
  int split = 0;        // tokens to split: highest wanted position + 1, 0 = message not usable
};

struct Picked {
  std::string_view v[MsgFields::MAX_WANTED];  // empty if the field is absent
  std::string_view operator[](int i) const { return v[i]; }
};

inline Picked pick(const MsgFields &m, const char *q, const char *eol)
{
  std::string_view tok[MsgFields::MAX_POS];
  for (int i = 0; i < m.split; i++) { tok[i] = next_token(q, eol); }
  Picked f;
  for (int i = 0; i < m.n; i++) {
    if (m.pos[i] >= 0) { f.v[i] = tok[m.pos[i]]; }
  }
  return f;
}

// Field names ending in '?' are optional. A missing required field disables the message.
MsgFields resolve_fields(const LogHeader &h, const char *msg, std::initializer_list<const char *> wanted)
{
  MsgFields m;
  auto it = h.telemetry.find(msg);
  if (it == h.telemetry.end()) {
    std::cerr << " - " << msg << " is not in the protocol of the LOG file, ignored\n";
    return m;
  }
  int split = 0;
  for (const char *w : wanted) {
    std::string name(w);
    const bool optional = !name.empty() && name.back() == '?';
    if (optional) { name.pop_back(); }
    auto f = std::find(it->second.begin(), it->second.end(), name);
    int p = f == it->second.end() ? -1 : static_cast<int>(f - it->second.begin());
    if (p >= MsgFields::MAX_POS) { p = -1; }
    if (p < 0 && !optional) {
      std::cerr << " - " << msg << " has no field " << name << " in the protocol of the LOG file, ignored\n";
      return MsgFields{};
    }
    m.pos[m.n++] = p;
    split = std::max(split, p + 1);
  }
  m.split = split;
  return m;
}

// Onboard logs often stamp each line with get_sys_time_usec()/1e6. That counter is
// uint32 microseconds, so the time column wraps every 2^32 us (~71.58 min). Long
// flights then look like 13 minutes with the graphs drawn on top of themselves.
constexpr double SYS_TIME_WRAP_S = 4294.967296;  // 2^32 * 1e-6

// Portable SHA-256 of a memory block (runs on its own thread next to the parser)
std::string sha256_hex(const unsigned char *p, size_t n)
{
  static const uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
  uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  auto rotr = [](uint32_t x, int k) { return (x >> k) | (x << (32 - k)); };
  auto block = [&](const unsigned char *b) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
      w[i] = (uint32_t)b[4 * i] << 24 | (uint32_t)b[4 * i + 1] << 16 | (uint32_t)b[4 * i + 2] << 8 | b[4 * i + 3];
    }
    for (int i = 16; i < 64; i++) {
      uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
      uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b_ = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; i++) {
      uint32_t t1 = hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      uint32_t t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b_) ^ (a & c) ^ (b_ & c));
      hh = g; g = f; f = e; e = d + t1; d = c; c = b_; b_ = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b_; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  };
  size_t full = n / 64;
  for (size_t i = 0; i < full; i++) { block(p + 64 * i); }
  unsigned char tail[128] = {0};
  size_t rem = n - full * 64;
  memcpy(tail, p + full * 64, rem);
  tail[rem] = 0x80;
  size_t tl = rem < 56 ? 64 : 128;
  uint64_t bits = (uint64_t)n * 8;
  for (int i = 0; i < 8; i++) { tail[tl - 1 - i] = (unsigned char)(bits >> (8 * i)); }
  for (size_t i = 0; i < tl; i += 64) { block(tail + i); }
  char out[65];
  for (int i = 0; i < 8; i++) { snprintf(out + 8 * i, 9, "%08x", h[i]); }
  return out;
}

}  // namespace

// Flight plan block/stage and actuator names from the .log, in the parser's own numbering, for the column
// export (export_columns.cpp). Lines: block<TAB>ac<TAB>block<TAB>name, stage<TAB>ac<TAB>block<TAB>stage<TAB>name,
// servo<TAB>ac<TAB>index<TAB>name; ac -1 is an airframe without ac_id. Not used by normal parsing.
void write_config_names(const std::string &log_file, std::ostream &out)
{
  const LogHeader h = read_log_header(log_file);
  for (const auto &[ac, c] : h.confs) {
    for (size_t b = 0; b < c.blocks.size(); ++b) {
      out << "block\t" << ac << "\t" << b << "\t" << c.blocks[b] << "\n";
      for (size_t st = 0; b < c.stages.size() && st < c.stages[b].size(); ++st) {
        out << "stage\t" << ac << "\t" << b << "\t" << st << "\t" << c.stages[b][st] << "\n";
      }
    }
    for (size_t k = 0; k < c.servos.size(); ++k) { out << "servo\t" << ac << "\t" << k << "\t" << c.servos[k] << "\n"; }
  }
}

int export_columns(int argc, char *argv[]);  // export_columns.cpp: column export for the Web UI's MATLAB download

int main(int argc, char *argv[])
{
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--export-columns") == 0) { return export_columns(argc, argv); }
  }
  // Number of flight path points per second (0 disables the path)
  double path_rate = 5.0;
  std::string data_file, known_sha256;  // known_sha256: precomputed by the caller, skips hashing here
  for (int i = 1; i < argc; i++) {
    std::string a = argv[i];
    if (a == "--sha256" && i + 1 < argc) {
      known_sha256 = argv[++i];
      continue;
    }
    if (a == "--version") {
      std::cout << PARSER_VERSION << "\n";
      return 0;
    }
    if ((a == "-r" || a == "--path-rate") && i + 1 < argc) {
      char *endp;
      path_rate = strtod(argv[++i], &endp);
      if (*endp != '\0' || path_rate < 0) {
        std::cerr << "Invalid path rate: " << argv[i] << "\n";
        return 1;
      }
    } else if (data_file.empty()) {
      data_file = a;
    } else {
      data_file.clear();
      break;
    }
  }
  if (data_file.empty()) {
    std::cerr << "Usage: " << argv[0] << " [-r|--path-rate <points per second, default 5, 0 = off>] [--sha256 <hex of file, skips hashing>] [--version] <file.data>\n";
    return 1;
  }

  std::string log_file = data_file;
  if (log_file.size() > 4) { log_file.replace(log_file.size() - 4, 4, "log"); }
  if (!readable(log_file)) {
    std::cerr << " - Cannot open LOG file " << log_file << "\n";
    return 1;
  }
  LogHeader hdr = read_log_header(log_file);
  if (hdr.start_epoch >= 0 && is_conversion_time_name(data_file)) {  // header without data_file, renamed .log
    hdr.conversion_epoch = hdr.start_epoch;
    hdr.start_epoch = -1;
  }
  enum { FP_PHI, FP_THETA, FP_PSI };
  const MsgFields fp_f = resolve_fields(hdr, "ROTORCRAFT_FP", {"phi", "theta", "psi"});
  enum { NAV_BLOCK, NAV_STAGE };
  const MsgFields nav_f = resolve_fields(hdr, "ROTORCRAFT_NAV_STATUS", {"cur_block", "cur_stage"});
  enum { ST_MODE, ST_IN_FLIGHT, ST_MOTORS, ST_H_MODE, ST_V_MODE, ST_VSUPPLY };
  const MsgFields st_f = resolve_fields(hdr, "ROTORCRAFT_STATUS", {"ap_mode", "ap_in_flight", "ap_motors_on?",
                                                                   "ap_h_mode?", "ap_v_mode?", "vsupply?"});
  enum { GPS_EX, GPS_EY, GPS_EZ, GPS_LAT, GPS_LON, GPS_ALT, GPS_NUMSV, GPS_FIX, GPS_PDOP, GPS_PACC, GPS_HMSL };
  const MsgFields gps_f = resolve_fields(hdr, "GPS_INT", {"ecef_x", "ecef_y", "ecef_z", "lat", "lon", "alt",
                                                          "numsv", "fix", "pdop?", "pacc?", "hmsl?"});
  enum { SOL_PACC, SOL_PDOP, SOL_NUMSV };
  const MsgFields gps_sol_f = hdr.telemetry.count("GPS_SOL")
      ? resolve_fields(hdr, "GPS_SOL", {"Pacc?", "PDOP?", "numSV?"}) : MsgFields{};
  enum { DL_INDEX, DL_VALUE_ };
  const MsgFields dl_f = resolve_fields(hdr, "DL_VALUE", {"index", "value"});
  // Moved waypoints, in the forms of the log's own protocol: WP_MOVED (UTM, fixed wing), WP_MOVED_ENU (from the
  // navigation origin, rotorcraft) and WP_MOVED_LLA (global waypoints); scaled by the units the protocol gives.
  enum { WP_ID, WP_A, WP_B, WP_C, WP_ZONE };
  const MsgFields wp_utm_f = hdr.telemetry.count("WP_MOVED")
      ? resolve_fields(hdr, "WP_MOVED", {"wp_id", "utm_east", "utm_north", "alt", "utm_zone"}) : MsgFields{};
  const MsgFields wp_enu_f = hdr.telemetry.count("WP_MOVED_ENU")
      ? resolve_fields(hdr, "WP_MOVED_ENU", {"wp_id", "east", "north", "up"}) : MsgFields{};
  const MsgFields wp_lla_f = hdr.telemetry.count("WP_MOVED_LLA")
      ? resolve_fields(hdr, "WP_MOVED_LLA", {"wp_id", "lat", "lon", "alt"}) : MsgFields{};
  auto unit_of = [&](const char *msg, const char *field) {
    const auto m = hdr.units.find(msg);
    return m == hdr.units.end() || !m->second.count(field) ? std::string() : m->second.at(field);
  };
  auto length_scale = [&](const std::string &u, double fallback) {
    if (u == "m") { return 1.0; }
    if (u == "cm") { return 0.01; }
    if (u == "mm") { return 0.001; }
    if (u == "2^8m" || u == "1/2^8m" || u == "m/256") { return 1 / 256.0; }
    return fallback;
  };
  const double wp_enu_scale = length_scale(unit_of("WP_MOVED_ENU", "east"), 1 / 256.0);  // int32 with 8 fraction bits
  const double wp_enu_up_scale = length_scale(unit_of("WP_MOVED_ENU", "up"), 1 / 256.0);
  const std::string wp_lla_unit = unit_of("WP_MOVED_LLA", "lat");
  const double wp_lla_scale = wp_lla_unit == "deg" ? 1.0 : wp_lla_unit == "rad" ? 180 / M_PI : 1e-7;
  const double wp_lla_alt_scale = length_scale(unit_of("WP_MOVED_LLA", "alt"), 0.001);
  enum { WI_FLAGS, WI_EAST, WI_NORTH, WI_UP, WI_TEMP };
  const MsgFields wind_f = resolve_fields(hdr, "WIND_INFO_RET", {"flags", "east", "north", "up?", "temp?"});
  const MsgFields ins_f = resolve_fields(hdr, "INS", {"ins_x", "ins_y", "ins_z", "ins_xd", "ins_yd", "ins_zd",
                                                      "ins_xdd", "ins_ydd", "ins_zdd"});
  enum { Q_I, Q_X, Q_Y, Q_Z };
  const MsgFields quat_f = resolve_fields(hdr, "AHRS_REF_QUAT", {"body_qi", "body_qx", "body_qy", "body_qz",
                                                                   "ref_qi?", "ref_qx?", "ref_qy?", "ref_qz?"});
  enum { AD_PRESS, AD_DIFF_P, AD_AMSL, AD_AIRSPEED, AD_TAS, AD_WIND, AD_TEMP };
  const MsgFields air_f = resolve_fields(hdr, "AIR_DATA", {"pressure", "diff_p?", "amsl_baro", "airspeed?", "tas?",
                                                           "wind?", "temp?"});
  enum { FW_NAV_BLOCK, FW_NAV_STAGE, FW_NAV_FT };
  const MsgFields fw_nav_f = resolve_fields(hdr, "NAVIGATION", {"cur_block", "cur_stage", "flight_time?"});
  const MsgFields fw_pos_f = resolve_fields(hdr, "NAVIGATION", {"pos_x", "pos_y"});
  const MsgFields fw_ref_f = resolve_fields(hdr, "NAVIGATION_REF", {"utm_east", "utm_north", "utm_zone"});
  enum { BAT_FT, BAT_VOLT, BAT_AMPS, BAT_ENERGY };
  const MsgFields bat_f = resolve_fields(hdr, "BAT", {"flight_time", "voltage?", "amps?", "energy?"});
  const auto av_def = hdr.telemetry.find("AUTOPILOT_VERSION");
  const std::vector<std::string> *av_fields = av_def == hdr.telemetry.end() ? nullptr : &av_def->second;
  const auto bat_units = hdr.units.find("BAT");
  const std::string bat_voltage_unit = bat_units != hdr.units.end() && bat_units->second.count("voltage")
      ? bat_units->second.at("voltage") : "";
  const double bat_voltage_scale = bat_voltage_unit == "1e-1V" || bat_voltage_unit == "decivolt" ? 0.1 : 1.0;
  // Scale of a logged value to SI by the unit in the log's own message definition (older protocols send
  // 1e-1 V, 1e-2 A and mAh as integers): 1 when the unit is already V, A, Ah or Wh.
  auto unit_scale = [&](const char *msg, const char *field) {
    const auto m = hdr.units.find(msg);
    if (m == hdr.units.end() || !m->second.count(field)) { return 1.0; }
    const std::string &u = m->second.at(field);
    if (u == "1e-1V" || u == "decivolt") { return 0.1; }
    if (u == "1e-2A" || u == "centiamp") { return 0.01; }
    if (u == "mAh" || u == "mA" || u == "mV") { return 0.001; }
    return 1.0;
  };
  const double bat_amps_scale = unit_scale("BAT", "amps");
  enum { PPRZ_AP };
  const MsgFields pprz_f = resolve_fields(hdr, "PPRZ_MODE", {"ap_mode"});
  enum { GPSU_MODE, GPSU_EAST, GPSU_NORTH, GPSU_ALT, GPSU_SPEED, GPSU_ZONE };
  const MsgFields gpsu_f = resolve_fields(hdr, "GPS", {"mode", "utm_east", "utm_north", "alt", "speed?", "utm_zone"});
  const MsgFields gps_clock_f = resolve_fields(hdr, "GPS", {"mode?", "week?", "itow?"});
  const MsgFields lla_clock_f = resolve_fields(hdr, "GPS_LLA", {"mode?", "week?", "itow?"});
  const MsgFields int_clock_f = resolve_fields(hdr, "GPS_INT", {"fix?", "tow?"});
  enum { AT_PHI, AT_THETA, AT_PSI };
  const MsgFields att_f = resolve_fields(hdr, "ATTITUDE", {"phi", "theta", "psi"});
  enum { AS_EAS };
  const MsgFields as_f = resolve_fields(hdr, "AIRSPEED", {"airspeed"});
  enum { LR_AC, LR_LOST, LR_MSGS, LR_ERR, LR_PING, LR_GAP };
  const MsgFields link_f = hdr.telemetry.count("LINK_REPORT")
      ? resolve_fields(hdr, "LINK_REPORT", {"ac_id", "rx_lost_time", "rx_msgs?", "rx_err?", "ping_time?", "rx_max_gap?"})
      : MsgFields{};
  enum { DR_LOST, DR_MSGS, DR_ERR, DR_OVRN };
  const MsgFields uplink_f = hdr.telemetry.count("DATALINK_REPORT")
      ? resolve_fields(hdr, "DATALINK_REPORT", {"uplink_lost_time", "uplink_nb_msgs?", "uplink_err?", "uplink_ovrn?"})
      : MsgFields{};
  enum { LS_HOP, LS_RSSI, LS_RSSI_AC };
  const MsgFields link_stats_f = hdr.telemetry.count("LINK_STATS")
      ? resolve_fields(hdr, "LINK_STATS", {"hop", "rssi?", "rssi_ac?"})
      : MsgFields{};
  // ENERGY: since 2018 voltage, current (A), charge (Ah) and energy (Wh) as floats; before, voltage (1e-1 V),
  // amps (1e-2 A) and energy (mAh) as integers, as the fixed-wing BAT.
  enum { EN_VOLT, EN_CURRENT, EN_AMPS, EN_CHARGE, EN_ENERGY };
  const MsgFields energy_f = resolve_fields(hdr, "ENERGY", {"voltage", "current?", "amps?", "charge?", "energy?"});
  const double en_volt_scale = unit_scale("ENERGY", "voltage"), en_amps_scale = unit_scale("ENERGY", "amps");
  const auto en_units = hdr.units.find("ENERGY");
  const bool en_energy_mah = en_units != hdr.units.end() && en_units->second.count("energy") &&
      en_units->second.at("energy") == "mAh";
  const MsgFields lidar_f = resolve_fields(hdr, "LIDAR", {"distance"});
  const MsgFields compact_f = resolve_fields(hdr, "ROTORCRAFT_FP_MIN", {"east", "north", "up", "gspeed?"});
  const MsgFields position_f = resolve_fields(hdr, "ROTORCRAFT_FP", {"east", "north", "up", "veast?", "vnorth?"});
  // Setpoints for the 3D ghost. Older and newer stabilisation messages; whichever the log has.
  const MsgFields carrot_f = resolve_fields(hdr, "ROTORCRAFT_FP", {"east", "north", "up", "carrot_east", "carrot_north",
                                                                   "carrot_up"});
  const MsgFields stab_f = hdr.telemetry.count("STAB_ATTITUDE")
      ? resolve_fields(hdr, "STAB_ATTITUDE", {"att", "att_des?", "att_ref?"}) : MsgFields{};
  const MsgFields stab_int_f = hdr.telemetry.count("STAB_ATTITUDE_INT")
      ? resolve_fields(hdr, "STAB_ATTITUDE_INT", {"sp_phi", "sp_theta", "sp_psi"}) : MsgFields{};
  const MsgFields stab_ref_int_f = hdr.telemetry.count("STAB_ATTITUDE_REF_INT")
      ? resolve_fields(hdr, "STAB_ATTITUDE_REF_INT", {"sp_phi", "sp_theta", "sp_psi"}) : MsgFields{};
  const MsgFields stab_float_f = hdr.telemetry.count("STAB_ATTITUDE_FLOAT")
      ? resolve_fields(hdr, "STAB_ATTITUDE_FLOAT", {"ref_phi", "ref_theta", "ref_psi"}) : MsgFields{};
  const MsgFields stab_ref_float_f = hdr.telemetry.count("STAB_ATTITUDE_REF_FLOAT")
      ? resolve_fields(hdr, "STAB_ATTITUDE_REF_FLOAT", {"sp_phi", "sp_theta", "sp_psi"}) : MsgFields{};
  const MsgFields desired_f = hdr.telemetry.count("DESIRED")
      ? resolve_fields(hdr, "DESIRED", {"roll", "pitch", "course?", "x?", "y?", "altitude?"}) : MsgFields{};
  const MsgFields origin_f = resolve_fields(hdr, "INS_REF", {"ecef_x0", "ecef_y0", "ecef_z0", "lat0", "lon0", "alt0", "hmsl0"});
  const auto status_units = hdr.units.find("ROTORCRAFT_STATUS");
  const double voltage_scale = status_units != hdr.units.end() && status_units->second.count("vsupply") &&
      status_units->second.at("vsupply") == "decivolt" ? 0.1 : 1.0;

  MappedFile mapped;
  std::string open_error;
  if (!mapped.open(data_file, open_error)) {
    std::cerr << " - " << open_error << "\n";
    return 1;
  }
  const size_t size = mapped.size();
  const char *base = mapped.data();
  const char *end = base + size;
  std::string sha256;
  std::thread hasher;
  if (known_sha256.empty()) {
    hasher = std::thread([&] { sha256 = sha256_hex(reinterpret_cast<const unsigned char *>(base), size); });
  } else {
    sha256 = known_sha256;
  }

  std::map<int, AircraftState> acs;
  std::map<int, GpsClock> gps_clocks;
  std::map<int, TowClock> tow_clocks;
  double first_time = -1, last_time = 0;
  double prev_raw_time = -1, time_offset = 0;

  auto touch = [&](int ac, double t) -> AircraftState & {
    AircraftState &s = acs[ac];
    if (s.first_time < 0) { s.first_time = t; }
    s.last_time = t;
    return s;
  };

  // Landing: the last good position in the window before landing; else the raw GPS sample there (selected "raw").
  auto set_landing_position = [](AircraftState &s, Flight &f, double t) {
    f.has_land_pos = s.has_gps && t - s.position_time <= (s.pos_gps.known ? GPS_ENDPOINT_WINDOW_S : 5.0);
    f.land_lat = s.lat; f.land_lon = s.lon; f.land_alt = s.alt;
    if (f.has_land_pos) {
      f.land_gps = s.pos_gps;
      f.land_sel = s.raw_gps.known && s.raw_gps.t > s.position_time && !s.raw_gps.good() ? "earlier" : "last";
    } else if (s.raw_gps.known && t - s.raw_gps.t <= GPS_ENDPOINT_WINDOW_S) {
      f.land_gps = s.raw_gps; f.land_sel = "raw";
    }
  };
  auto note_raw_gps = [](AircraftState &s, const GpsQuality &q) {
    s.raw_gps = q;
    if (s.in_flight && !s.flights.empty()) {
      Flight &f = s.flights.back();
      if (!f.has_pos && !f.takeoff_gps.known && q.t - f.takeoff_time <= GPS_ENDPOINT_WINDOW_S) {
        f.takeoff_gps = q; f.takeoff_sel = "raw";
      }
    }
  };

  auto apply_in_flight = [&](AircraftState &s, double t, bool now) {
    if (now && !s.in_flight) {
      Flight f;
      f.takeoff_time = t;
      f.has_takeoff_volt = s.has_volt;
      f.takeoff_volt = s.vsupply;
      f.takeoff_wind = s.wind;
      f.takeoff_ins = s.ins;
      f.has_pos = s.has_gps && t - s.position_time <= 5;
      if (f.has_pos) { f.takeoff_gps = s.pos_gps; f.takeoff_sel = "first"; }
      else if (s.raw_gps.known && t - s.raw_gps.t <= 5) { f.takeoff_gps = s.raw_gps; f.takeoff_sel = "raw"; }
      f.has_optitrack = s.has_optitrack;
      f.lat = s.lat; f.lon = s.lon; f.alt = s.alt;
      s.flights.push_back(f);
    } else if (!now && s.in_flight && !s.flights.empty()) {
      Flight &f = s.flights.back();
      f.landing_time = t;
      f.complete = true;
      f.has_land_volt = s.has_volt;
      f.land_volt = s.vsupply;
      f.land_wind = s.wind;
      f.land_ins = s.ins;
      set_landing_position(s, f, t);
    }
    s.in_flight = now;
    s.seen_status = true;
  };

  auto push_path_point = [&](AircraftState &s, double t, double lat, double lon, double alt, bool navigation) {
    s.last_path_bucket = static_cast<long>(t * path_rate);
    s.flights.back().path.push_back({t, lat, lon, alt, s.flights.back().distance_m,
                                        s.flights.back().from_takeoff_m, s.has_baro, s.pressure, s.baro_alt,
                                        s.has_volt, s.has_as, s.vsupply, s.airspeed, s.tas, s.diff_p, s.bat,
                                        s.has_euler, s.has_quat, s.roll, s.pitch, s.yaw, s.qi, s.qx,
                                        s.qy, s.qz, s.ap_mode, s.h_mode, s.v_mode, s.block, s.stage,
                                        parse_int_list(s.actuators_raw), s.wind, s.ins, s.has_gs, s.gndspeed,
                                        navigation});
    s.flights.back().path.back().link = s.link_at(t);
    Setpoint &sp = s.flights.back().path.back().sp;
    constexpr double SETPOINT_MAX_AGE_S = 2.0;
    if (s.att_sp_time >= 0 && t - s.att_sp_time <= SETPOINT_MAX_AGE_S) {
      sp.raw_rad_or_deg = s.att_sp.raw_rad_or_deg;
      sp.roll = s.att_sp.roll; sp.pitch = s.att_sp.pitch; sp.yaw = s.att_sp.yaw;
      sp.qi = s.att_sp.qi; sp.qx = s.att_sp.qx; sp.qy = s.att_sp.qy; sp.qz = s.att_sp.qz;
    }
    if (s.pos_sp_time >= 0 && t - s.pos_sp_time <= SETPOINT_MAX_AGE_S) {
      sp.east = s.pos_sp.east; sp.north = s.pos_sp.north; sp.up = s.pos_sp.up;
    }
  };
  // Without a recent position (no GPS fix, no motion capture), still store sensor samples at the path rate so the
  // flight page can chart barometer, attitude and battery. Such points have no latitude/longitude.
  auto sample_without_position = [&](int ac, double t) {
    if (path_rate <= 0) { return; }
    auto it = acs.find(ac);
    if (it == acs.end()) { return; }
    AircraftState &s = it->second;
    if (!s.in_flight || s.flights.empty() || (s.has_gps && t - s.position_time <= 2.0) ||
        static_cast<long>(t * path_rate) == s.last_path_bucket) { return; }
    push_path_point(s, t, NAN, NAN, NAN, false);
  };

  auto use_gps = [&](int ac, double t, double lat_d, double lon_d, double alt_d, bool navigation = false) {
    if (!Flight::plausible_ll(lat_d, lon_d)) { return; }
    AircraftState &s = touch(ac, t);
    // positions derived from GPS (INS local frame, NAVIGATION) take the quality of the latest GPS message
    if (!s.raw_gps.good()) { return; }
    s.has_gps = true;
    s.position_time = t;
    s.pos_gps = s.raw_gps;
    s.lat = lat_d; s.lon = lon_d; s.alt = alt_d;
    if (s.in_flight && !s.flights.empty()) {
      Flight &f = s.flights.back();
      if (!f.has_pos && s.raw_gps.known && t - f.takeoff_time <= GPS_ENDPOINT_WINDOW_S) {
        // first good fix after a takeoff without one: the takeoff location and the origin of the range
        f.has_pos = true;
        f.lat = lat_d; f.lon = lon_d; f.alt = alt_d;
        f.takeoff_gps = s.raw_gps; f.takeoff_sel = "later";
      }
      f.stats.add_gps(s.lat, s.lon, s.alt);
      f.add_gps_step(s.lat, s.lon);
    }
    // a position replaces a point of the same path slot without one (sensors only, e.g. the attitude of the same
    // ROTORCRAFT_FP message) and a GPS position replaces a NAVIGATION one
    if (path_rate > 0 && s.in_flight && !s.flights.empty() &&
        static_cast<long>(t * path_rate) == s.last_path_bucket && !s.flights.back().path.empty() &&
        (std::isnan(s.flights.back().path.back().lat) ||
         (!navigation && s.flights.back().path.back().navigation_position))) {
      s.flights.back().path.pop_back();
      s.last_path_bucket = -1;
    }
    if (path_rate > 0 && s.in_flight && !s.flights.empty() &&
        static_cast<long>(t * path_rate) != s.last_path_bucket) {
      push_path_point(s, t, s.lat, s.lon, s.alt, navigation);
    }
  };

  struct Origin {
    bool valid = false, searched = false, corroborated = false;
    double x = 0, y = 0, z = 0, lat = 0, lon = 0, alt = 0, hmsl = 0;
    double trusted_x = 0, trusted_y = 0, trusted_z = 0, trusted_lat = 0, trusted_lon = 0, trusted_datum = 0;
  };
  std::map<int, Origin> origins;
  std::map<int, std::vector<AircraftState::NavOrigin>> nav_origins;  // kept apart: INS_REF alone makes no aircraft
  std::map<int, size_t> rejected_local_positions;
  auto read_origin = [&](Origin &o, const char *q, const char *eol) {
    if (!origin_f.split) { return false; }
    const Picked f = pick(origin_f, q, eol);
    int32_t v[7];
    for (int i = 0; i < 7; ++i) { if (!to_num(f[i], v[i])) { return false; } }
    const double radius = std::hypot(std::hypot(v[0] * .01, v[1] * .01), v[2] * .01);
    if (!Flight::plausible_ll(v[3] * 1e-7, v[4] * 1e-7) ||
        radius < 6000000 || radius > 7000000) { return false; }
    if (o.corroborated &&
        (std::hypot(std::hypot(o.trusted_x - v[0] * .01, o.trusted_y - v[1] * .01),
                    o.trusted_z - v[2] * .01) > 100 ||
         earth_distance_m(o.trusted_lat, o.trusted_lon, v[3] * 1e-7, v[4] * 1e-7) > 100 ||
         std::fabs(o.trusted_datum - (v[6] - static_cast<double>(v[5])) * .001) > 100)) {
      o.corroborated = false;
    }
    o.valid = true;
    o.x = v[0] * .01; o.y = v[1] * .01; o.z = v[2] * .01;
    o.lat = v[3] * 1e-7 * M_PI / 180; o.lon = v[4] * 1e-7 * M_PI / 180;
    o.alt = v[5] * .001; o.hmsl = v[6] * .001;
    return true;
  };

  // alt: above the WGS84 ellipsoid (GPS_INT) or mean sea level (GPS), as logged; geoid: GPS_INT alt - hmsl [m]
  // (NAN without a usable hmsl: older protocols, unfilled or implausible).
  struct Fix { double t, lat, lon, alt, geoid; bool optitrack; };
  auto gps_int_geoid = [&](const Picked &f, int32_t alt, double unit) {
    int32_t hmsl;
    if (!to_num(f[GPS_HMSL], hmsl) || hmsl == 0) { return double(NAN); }
    const double sep = (alt - hmsl) * unit;
    return std::fabs(sep) < 150 ? sep : double(NAN);
  };
  auto read_fix = [&](const char *q, const char *eol, Fix &fix) {
    if (!gps_f.split) { return false; }
    const Picked f = pick(gps_f, q, eol);
    int32_t ex, ey, ez, lat, lon, alt;
    int quality = 0, satellites = 0;
    if (!to_num(f[GPS_EX], ex) || !to_num(f[GPS_EY], ey) || !to_num(f[GPS_EZ], ez) ||
        !to_num(f[GPS_LAT], lat) || !to_num(f[GPS_LON], lon) || !to_num(f[GPS_ALT], alt) ||
        !to_num(f[GPS_FIX], quality) || quality < 3) { return false; }
    to_num(f[GPS_NUMSV], satellites);
    fix.lat = lat * 1e-7; fix.lon = lon * 1e-7; fix.alt = alt * 1e-3;
    double unit = 1e-3;
    fix.optitrack = satellites == 0;
    double elat, elon, ealt;
    if (ecef_to_lla(ex / 100.0, ey / 100.0, ez / 100.0, elat, elon, ealt)) {
      const double radius = std::hypot(ex / 100.0, std::hypot(ey / 100.0, ez / 100.0));
      const bool dummy = std::fabs(radius - 6378137.0) < 50 && std::abs(ey) < 100 && std::abs(ez) < 100;
      if (!dummy && radius > 6.3e6 && radius < 6.5e6 &&
          earth_distance_m(fix.lat, fix.lon, elat, elon) > 500) {
        const double lat6 = lat * 1e-6, lon6 = lon * 1e-6;
        if (earth_distance_m(lat6, lon6, elat, elon) < 500) {
          fix.lat = lat6; fix.lon = lon6; fix.alt = alt * 1e-2; unit = 1e-2;
        } else {
          fix.lat = elat; fix.lon = elon; fix.alt = ealt;
        }
      }
    }
    fix.geoid = gps_int_geoid(f, alt, unit);
    return Flight::plausible_ll(fix.lat, fix.lon);
  };
  auto read_utm_fix = [&](const char *q, const char *eol, Fix &fix, int &speed) {
    if (!gpsu_f.split) { return false; }
    const Picked f = pick(gpsu_f, q, eol);
    int mode = 0, zone = 0;
    int32_t east, north, alt;
    if (!to_num(f[GPSU_MODE], mode) || mode < 3 || !to_num(f[GPSU_EAST], east) ||
        !to_num(f[GPSU_NORTH], north) || !to_num(f[GPSU_ALT], alt) ||
        !to_num(f[GPSU_ZONE], zone)) { return false; }
    to_num(f[GPSU_SPEED], speed);
    fix.alt = alt * .001;
    return utm_to_lla(east / 100.0, north / 100.0, zone, fix.lat, fix.lon);
  };
  // Quality of a GPS_INT message, also when its fix is not used (pdop is scaled by 100, pacc in cm).
  auto read_gps_int_quality = [&](const char *q, const char *eol, double t) {
    GpsQuality g;
    if (!gps_f.split) { return g; }
    const Picked f = pick(gps_f, q, eol);
    int fix, satellites, pdop;
    int32_t lat, lon, alt, pacc;
    if (!to_num(f[GPS_FIX], fix)) { return g; }
    g.known = true; g.t = t; g.fix = fix;
    if (to_num(f[GPS_NUMSV], satellites)) { g.satellites = satellites; }
    if (to_num(f[GPS_PDOP], pdop)) { g.pdop = pdop / 100.0; }
    if (to_num(f[GPS_PACC], pacc)) { g.accuracy_m = pacc / 100.0; }
    if (to_num(f[GPS_LAT], lat) && to_num(f[GPS_LON], lon) && Flight::plausible_ll(lat * 1e-7, lon * 1e-7)) {
      g.has_pos = true; g.lat = lat * 1e-7; g.lon = lon * 1e-7;
      g.alt = to_num(f[GPS_ALT], alt) ? alt * 1e-3 : NAN;
    }
    return g;
  };
  // Quality of a GPS (UTM) message: its mode, with satellites and PDOP from a GPS_SOL of the last 5 s.
  auto read_gps_utm_quality = [&](const char *q, const char *eol, double t, const AircraftState *s) {
    GpsQuality g;
    if (!gpsu_f.split) { return g; }
    const Picked f = pick(gpsu_f, q, eol);
    int mode;
    if (!to_num(f[GPSU_MODE], mode)) { return g; }
    g.known = true; g.t = t; g.fix = mode;
    if (s && s->sol_time >= 0 && t - s->sol_time <= 5) {
      g.satellites = s->sol_satellites; g.pdop = s->sol_pdop; g.accuracy_m = s->sol_pacc_m;
    }
    return g;
  };

  struct Reference { double t; const char *line; Origin origin; };
  std::map<int, std::vector<Reference>> references;
  std::map<int, std::vector<Fix>> fixes;
  std::set<int> gps_streams;
  struct NavReference {
    double east = 0, north = 0, checked = -1;
    int zone = 0;
  };
  std::map<int, NavReference> nav_references;
  std::map<int, size_t> rejected_navigation_positions;
  // Index once: a GCS can receive an updated reference after positions already use it.
  double index_prev = -1, index_offset = 0;
  const bool index_positions = (origin_f.split && (compact_f.split || position_f.split))
      || (fw_ref_f.split && fw_pos_f.split);
  // GPS_INT fixes are also indexed for their geoid separation (below).
  for (const char *scan = base; (index_positions || gps_f.split) && scan < end;) {
    const char *nl = static_cast<const char *>(memchr(scan, '\n', end - scan));
    if (!nl) { nl = end; }
    const char *line = scan, *q = scan;
    scan = nl == end ? end : nl + 1;
    double t;
    if (!to_num(next_token(q, nl), t) || !std::isfinite(t)) { continue; }
    if (index_prev >= 0 && t + 2000 < index_prev) { index_offset += SYS_TIME_WRAP_S; }
    index_prev = t;
    t += index_offset;
    int ac;
    if (!to_num(next_token(q, nl), ac)) { continue; }
    const auto name = next_token(q, nl);
    if (name == "INS_REF") {
      Origin o;
      read_origin(o, q, nl);
      auto &refs = references[ac];
      if (refs.empty() || o.valid != refs.back().origin.valid || o.x != refs.back().origin.x ||
          o.y != refs.back().origin.y || o.z != refs.back().origin.z ||
          o.lat != refs.back().origin.lat || o.lon != refs.back().origin.lon ||
          o.alt != refs.back().origin.alt || o.hmsl != refs.back().origin.hmsl) {
        refs.push_back({t, line, o});
      }
    } else if (name == "GPS_INT" || name == "GPS") {
      gps_streams.insert(ac);
      Fix fix{t, 0, 0, 0, NAN, false};
      int speed = 0;
      if (name == "GPS_INT" ? read_fix(q, nl, fix) : read_utm_fix(q, nl, fix, speed)) {
        fixes[ac].push_back(fix);
      }
    }
  }
  // GPS_INT alt is above the WGS84 ellipsoid; paths and endpoints use mean sea level like the GPS (UTM) message and
  // local positions. The geoid separation hardly changes within a log, so the median of the logged alt - hmsl per
  // aircraft is used: single fixes can carry a wrong hmsl. Without hmsl the ellipsoid height stays.
  std::map<int, double> geoid_sep;
  for (auto &entry : fixes) {
    std::stable_sort(entry.second.begin(), entry.second.end(),
                     [](const Fix &a, const Fix &b) { return a.t < b.t; });
    std::vector<double> seps;
    for (const Fix &fix : entry.second) {
      if (std::isfinite(fix.geoid)) { seps.push_back(fix.geoid); }
    }
    if (!seps.empty()) {
      std::nth_element(seps.begin(), seps.begin() + seps.size() / 2, seps.end());
      geoid_sep[entry.first] = seps[seps.size() / 2];
    }
  }
  auto msl = [&](int ac, double ellipsoid) {
    const auto it = geoid_sep.find(ac);
    return it == geoid_sep.end() ? ellipsoid : ellipsoid - it->second;
  };

  uint64_t ground_msgs = 0;
  const char *p = base;
  while (p < end) {
    const char *eol = static_cast<const char *>(memchr(p, '\n', end - p));
    if (!eol) { eol = end; }
    const char *line = p;
    p = eol + 1;

    // "<time> <ac_id> <NAME> <payload>"
    const char *q = line;
    double t;
    auto r = std::from_chars(q, eol, t);
    if (r.ec != std::errc() || !std::isfinite(t)) { continue; }
    q = r.ptr;
    if (prev_raw_time >= 0 && t + 2000.0 < prev_raw_time) { time_offset += SYS_TIME_WRAP_S; }
    prev_raw_time = t;
    t += time_offset;
    int ac;
    if (!to_num(next_token(q, eol), ac)) { continue; }
    std::string_view name = next_token(q, eol);
    if (name.empty()) { continue; }

    if (first_time < 0) { first_time = t; }
    last_time = t;

    // Messages that only exist on the ground (link statistics, setting requests)
    if ((name[0] == 'L' && name == "LINK_REPORT") || (name[0] == 'P' && name == "PONG") ||
        (name[0] == 'G' && name == "GET_SETTING")) {
      ++ground_msgs;
    }

    // Only look at messages of interest, dispatch on first char first
    switch (name[0]) {
      case 'B':
        if (name == "BAT") {
          if (!bat_f.split) { break; }
          const Picked f = pick(bat_f, q, eol);
          int flight_time;
          if (!to_num(f[BAT_FT], flight_time) || flight_time < 0) { break; }
          AircraftState &s = touch(ac, t);
          double voltage, amps, energy;
          if (to_num(f[BAT_VOLT], voltage)) {
            s.has_volt = true;
            s.vsupply = voltage * bat_voltage_scale;
          }
          if (to_num(f[BAT_AMPS], amps) && std::isfinite(amps)) { s.bat.current_a = amps * bat_amps_scale; }
          if (to_num(f[BAT_ENERGY], energy) && std::isfinite(energy)) { s.bat.charge_ah = energy / 1000.0; }  // mAh
          // Newer fixed-wing protocols carry the authoritative timer in NAVIGATION.
          if (!fw_nav_f.split || fw_nav_f.pos[FW_NAV_FT] < 0) {
            apply_in_flight(s, t, flight_time > 0);
          }
        }
        break;
      case 'R':
        if (name == "ROTORCRAFT_FP" || name == "ROTORCRAFT_FP_MIN") {
          const bool compact = name == "ROTORCRAFT_FP_MIN";
          if (!compact && carrot_f.split) {  // before the attitude, which can store a sample
            const Picked f = pick(carrot_f, q, eol);
            int32_t v[6];
            bool ok = true;
            for (int k = 0; k < 6 && ok; k++) { ok = to_num(f[k], v[k]); }
            if (ok) {
              AircraftState &s = touch(ac, t);
              s.pos_sp.east = (v[3] - v[0]) / 256.0;
              s.pos_sp.north = (v[4] - v[1]) / 256.0;
              s.pos_sp.up = (v[5] - v[2]) / 256.0;
              s.pos_sp_time = t;
            }
          }
          if (!compact && fp_f.split) {
            const Picked f = pick(fp_f, q, eol);
            int32_t phi, theta, psi;
            if (to_num(f[FP_PHI], phi) && to_num(f[FP_THETA], theta) && to_num(f[FP_PSI], psi)) {
              constexpr double k = 180.0 / M_PI / 4096.0;
              AircraftState &s = touch(ac, t);
              s.has_euler = true;
              s.roll = phi * k; s.pitch = theta * k; s.yaw = psi * k;
              if (s.in_flight && !s.flights.empty()) {
                FlightStats &fs = s.flights.back().stats;
                fs.max_tilt_deg = std::max(fs.max_tilt_deg, std::hypot(s.roll, s.pitch));
              }
              sample_without_position(ac, t);
            }
          }
          const MsgFields &position = compact ? compact_f : position_f;
          if (!position.split) { break; }
          Origin &o = origins[ac];
          const Picked f = pick(position, q, eol);
          int32_t east, north, up;
          if (!to_num(f[0], east) || !to_num(f[1], north) || !to_num(f[2], up)) { break; }
          const double e = east / 256.0, n = north / 256.0, u = up / 256.0;
          double lat, lon, alt;
          const auto &gps = fixes[ac];
          const Fix *nearby = nullptr;
          auto next = std::lower_bound(gps.begin(), gps.end(), t,
                                      [](const Fix &fix, double time) { return fix.t < time; });
          if (next != gps.end()) { nearby = &*next; }
          if (next != gps.begin() && (!nearby || t - (next - 1)->t < std::fabs(nearby->t - t))) {
            nearby = &*(next - 1);
          }
          if (nearby && std::fabs(nearby->t - t) > 60) { nearby = nullptr; }
          auto convert = [&](const Origin &candidate) {
            if (!candidate.valid) { return false; }
            const double sp = std::sin(candidate.lat), cp = std::cos(candidate.lat);
            const double sl = std::sin(candidate.lon), cl = std::cos(candidate.lon);
            if (!ecef_to_lla(candidate.x - sl * e - sp * cl * n + cp * cl * u,
                             candidate.y + cl * e - sp * sl * n + cp * sl * u,
                             candidate.z + cp * n + sp * u, lat, lon, alt)) { return false; }
            if (nearby) {
              if (earth_distance_m(lat, lon, nearby->lat, nearby->lon) > 500 ||
                  std::fabs(alt - nearby->alt) > 250) { return false; }
            } else if (gps_streams.count(ac) && !candidate.corroborated) {
              return false;
            }
            alt = candidate.hmsl + alt - candidate.alt;
            return true;
          };
          bool converted = convert(o);
          if (converted && nearby) {
            o.corroborated = true;
            o.trusted_x = o.x; o.trusted_y = o.y; o.trusted_z = o.z;
            o.trusted_lat = o.lat * 180 / M_PI; o.trusted_lon = o.lon * 180 / M_PI;
            o.trusted_datum = o.hmsl - o.alt;
          }
          if (!converted && nearby) { o.corroborated = false; }
          if (!converted && (o.valid || !o.searched)) {
            const auto &refs = references[ac];
            auto future = std::upper_bound(refs.begin(), refs.end(), line,
                [](const char *pos, const Reference &ref) { return pos < ref.line; });
            for (; future != refs.end() && future->t - t <= 60; ++future) {
              if (!future->origin.valid) { break; }
              // Replacing an existing reference retrospectively requires GPS corroboration.
              if (o.searched && !nearby) { break; }
              if (convert(future->origin)) { converted = true; break; }
            }
          }
          AircraftState &s = touch(ac, t);
          s.local_frame_usable = converted;
          if (!converted) {
            ++rejected_local_positions[ac];
            s.ins.has_ll = false;  // NED values stay for the charts; only their map position is untrusted
            if (s.position_time > s.direct_gps_time) { s.has_gps = false; }
            if (s.in_flight && !s.flights.empty()) {
              s.flights.back().has_prev_ins = false;
              s.flights.back().ins_discontinuous = true;
            }
            break;
          }
          if (s.direct_gps_time >= 0 && t - s.direct_gps_time <= 2) { break; }
          double speed;
          if (compact) {
            if (to_num(f[3], speed) && speed >= 0) { s.has_gs = true; s.gndspeed = speed / 100.0; }
          } else {
            int32_t ve, vn;
            if (to_num(f[3], ve) && to_num(f[4], vn)) {
              s.has_gs = true;
              s.gndspeed = std::hypot(ve / 524288.0, vn / 524288.0);
            }
          }
          use_gps(ac, t, lat, lon, alt);
          break;
        }
        if (name == "ROTORCRAFT_NAV_STATUS") {
          if (!nav_f.split) { break; }
          const Picked f = pick(nav_f, q, eol);
          int block, stage;
          if (!to_num(f[NAV_BLOCK], block) || !to_num(f[NAV_STAGE], stage)) { break; }
          AircraftState &s = touch(ac, t);
          s.block = block; s.stage = stage;
          break;
        }
        if (name == "ROTORCRAFT_STATUS") {
          if (!st_f.split) { break; }
          const Picked f = pick(st_f, q, eol);
          int ap_mode, in_flight, h_mode, v_mode;
          if (!to_num(f[ST_MODE], ap_mode) || !to_num(f[ST_IN_FLIGHT], in_flight)) { break; }
          int motors_on = -1;
          to_num(f[ST_MOTORS], motors_on);
          bool has_hv = to_num(f[ST_H_MODE], h_mode) && to_num(f[ST_V_MODE], v_mode);
          float vsupply;
          bool has_v = to_num(f[ST_VSUPPLY], vsupply);
          AircraftState &s = touch(ac, t);
          s.ap_mode = ap_mode;
          if (has_hv) { s.h_mode = h_mode; s.v_mode = v_mode; }
          if (has_v) { s.has_volt = true; s.vsupply = vsupply * voltage_scale; }
          bool now = in_flight != 0;
          if (now && motors_on >= 0 && !s.flights.empty() && s.in_flight) {
            FlightStats &fs = s.flights.back().stats;
            ++fs.status_msgs;
            fs.motors_on_msgs += motors_on != 0;
          }
          apply_in_flight(s, t, now);
        }
        break;
      case 'N':
        if (nps_message(name)) {
          auto &messages = touch(ac, t).simulation_messages;
          if (messages.find(name) == messages.end()) { messages.emplace(name); }
          break;
        }
        if (name == "NAVIGATION_REF" && fw_ref_f.split) {
          const Picked f = pick(fw_ref_f, q, eol);
          double east, north, lat, lon;
          int zone;
          NavReference &ref = nav_references[ac];
          if (!to_num(f[0], east) || !to_num(f[1], north) || !to_num(f[2], zone) ||
              !std::isfinite(east) || !std::isfinite(north) ||
              east < 100000 || east > 900000 || north < 0 || north > 10000000 ||
              !utm_to_lla(east, north, zone, lat, lon)) {
            ref = NavReference{};
          } else if (east != ref.east || north != ref.north || zone != ref.zone) {
            ref = {east, north, -1, zone};
          }
        } else if (name == "NAVIGATION") {
          if (!fw_nav_f.split) { break; }
          const Picked f = pick(fw_nav_f, q, eol);
          int block, stage, flight_time;
          if (!to_num(f[FW_NAV_BLOCK], block) || !to_num(f[FW_NAV_STAGE], stage)) { break; }
          AircraftState &s = touch(ac, t);
          s.block = block;
          s.stage = stage;
          if (to_num(f[FW_NAV_FT], flight_time) && flight_time >= 0) {
            apply_in_flight(s, t, flight_time > 0);
          }
          if (!fw_pos_f.split || !fw_ref_f.split) { break; }
          NavReference &ref = nav_references[ac];
          const Picked pos = pick(fw_pos_f, q, eol);
          double east, north, lat, lon;
          if (to_num(pos[0], east) && to_num(pos[1], north)) { s.has_nav_pos = true; s.nav_x = east; s.nav_y = north; }
          if (!ref.zone || !to_num(pos[0], east) || !to_num(pos[1], north) ||
              !std::isfinite(east) || !std::isfinite(north) ||
              std::hypot(east, north) > 100000 ||
              !utm_to_lla(ref.east + east, ref.north + north, ref.zone, lat, lon)) {
            ++rejected_navigation_positions[ac];
            ref.checked = -1;
            break;
          }
          const auto &gps = fixes[ac];
          auto next = std::lower_bound(gps.begin(), gps.end(), t,
                                      [](const Fix &fix, double time) { return fix.t < time; });
          const Fix *nearby = next != gps.end() ? &*next : nullptr;
          if (next != gps.begin() && (!nearby || t - (next - 1)->t < std::fabs(nearby->t - t))) {
            nearby = &*(next - 1);
          }
          // Tight time/position agreement validates this particular UTM reference, not just its location.
          if (nearby && std::fabs(nearby->t - t) <= .25) {
            ref.checked = earth_distance_m(lat, lon, nearby->lat, nearby->lon) <= 25 ? t : -1;
          }
          if (ref.checked < 0 || t - ref.checked > 120) {
            ++rejected_navigation_positions[ac];
            break;
          }
          if (s.direct_gps_time >= 0 && t - s.direct_gps_time <= 2) { break; }
          if (s.has_gps && t > s.position_time &&
              earth_distance_m(s.lat, s.lon, lat, lon) > 25 + 100 * (t - s.position_time)) {
            ++rejected_navigation_positions[ac];
            ref.checked = -1;
            break;
          }
          // NAVIGATION records horizontal position only; do not invent a GPS altitude.
          use_gps(ac, t, lat, lon, std::numeric_limits<double>::quiet_NaN(), true);
        }
        break;
      case 'L':
        if (name == "LIDAR") {
          if (!lidar_f.split) { break; }
          const Picked f = pick(lidar_f, q, eol);
          float d;
          if (!to_num(f[0], d) || !std::isfinite(d) || d <= 0 || d > 100) { break; }
          auto it = acs.find(ac);
          if (it != acs.end() && it->second.in_flight && !it->second.flights.empty()) {
            it->second.flights.back().stats.lidar.push_back(d);
          }
          break;
        }
        if (name == "LINK_REPORT") {
          if (!link_f.split) { break; }
          const Picked f = pick(link_f, q, eol);
          int target;
          if (!to_num(f[LR_AC], target)) { target = ac; }
          auto it = acs.find(target);
          if (it == acs.end()) { break; }  // a report alone does not create an aircraft
          AircraftState &s = it->second;
          double lost, ping, gap, msgs, err;
          s.link_time = t;
          s.link_lost_s = to_num(f[LR_LOST], lost) && lost >= 0 ? lost : NAN;
          s.link_ping_ms = to_num(f[LR_PING], ping) && ping >= 0 ? ping : NAN;
          s.link_gap_ms = to_num(f[LR_GAP], gap) && gap >= 0 ? gap : NAN;
          if (s.in_flight && !s.flights.empty()) {
            // longest time without a frame: rx_max_gap (ms) when the protocol has it, else rx_lost_time (s)
            const double g = std::isfinite(s.link_gap_ms) ? s.link_gap_ms
                : std::isfinite(s.link_lost_s) ? s.link_lost_s * 1000 : NAN;
            const bool counts = to_num(f[LR_MSGS], msgs) && to_num(f[LR_ERR], err);
            s.flights.back().stats.link_log.push_back({t, s.link_ping_ms, g, counts ? msgs : NAN, counts ? err : NAN});
          }
        } else if (name == "LINK_STATS") {
          if (!link_stats_f.split) { break; }
          const Picked f = pick(link_stats_f, q, eol);
          int hop, rssi, rssi_ac;
          if (!to_num(f[LS_HOP], hop)) { break; }
          AircraftState &s = touch(ac, t);
          HopSignal h{t, NAN, NAN};
          if (to_num(f[LS_RSSI], rssi) && rssi != 127) { h.rssi = rssi; }  // 127: not available
          if (to_num(f[LS_RSSI_AC], rssi_ac) && rssi_ac != 127) { h.rssi_ac = rssi_ac; }
          s.hops[hop] = h;
          if (s.in_flight && !s.flights.empty()) {
            FlightStats &st = s.flights.back().stats;
            if (std::isfinite(h.rssi)) { st.rssi_min = std::isfinite(st.rssi_min) ? std::min(st.rssi_min, h.rssi) : h.rssi; }
            if (std::isfinite(h.rssi_ac)) {
              st.rssi_ac_min = std::isfinite(st.rssi_ac_min) ? std::min(st.rssi_ac_min, h.rssi_ac) : h.rssi_ac;
            }
          }
        }
        break;
      case 'P':
        if (name == "PPRZ_MODE") {
          if (!pprz_f.split) { break; }
          const Picked f = pick(pprz_f, q, eol);
          int ap_mode;
          if (!to_num(f[PPRZ_AP], ap_mode)) { break; }
          touch(ac, t).ap_mode = ap_mode;
        }
        break;
      case 'G':
        if (name == "GPS" || name == "GPS_LLA") {
          const Picked clock = pick(name == "GPS" ? gps_clock_f : lla_clock_f, q, eol);
          int fix = -1, week = -1;
          double itow = std::numeric_limits<double>::quiet_NaN();
          if (!to_num(clock[0], fix)) { fix = -1; }
          if (!to_num(clock[1], week)) { week = -1; }
          if (!to_num(clock[2], itow)) { itow = std::numeric_limits<double>::quiet_NaN(); }
          gps_clocks[ac].add(t, week, itow, fix);
          tow_clocks[ac].add(t, itow, fix);
        } else if (name == "GPS_INT") {
          const Picked clock = pick(int_clock_f, q, eol);
          int fix;
          double tow;
          if (to_num(clock[0], fix) && to_num(clock[1], tow)) { tow_clocks[ac].add(t, tow, fix); }
        }
        if (name == "GPS_SOL") {
          auto it = acs.find(ac);
          if (!gps_sol_f.split || it == acs.end()) { break; }
          const Picked f = pick(gps_sol_f, q, eol);
          AircraftState &s = it->second;
          int satellites, pdop;
          int64_t pacc;
          s.sol_time = t;
          s.sol_satellites = to_num(f[SOL_NUMSV], satellites) ? satellites : -1;
          s.sol_pdop = to_num(f[SOL_PDOP], pdop) ? pdop / 100.0 : NAN;
          s.sol_pacc_m = to_num(f[SOL_PACC], pacc) ? pacc / 100.0 : NAN;
        } else if (name == "GPS_INT") {
          GpsQuality quality = read_gps_int_quality(q, eol, t);
          if (std::isfinite(quality.alt)) { quality.alt = msl(ac, quality.alt); }
          Fix fix{t, 0, 0, 0, NAN, false};
          if (!read_fix(q, eol, fix)) {
            auto it = acs.find(ac);
            if (quality.known && it != acs.end()) { note_raw_gps(it->second, quality); }
            break;
          }
          AircraftState &s = touch(ac, t);
          if (quality.known) { note_raw_gps(s, quality); }
          s.direct_gps_time = t;
          if (fix.optitrack) { s.has_optitrack = true; }
          use_gps(ac, t, fix.lat, fix.lon, msl(ac, fix.alt));
        } else if (name == "GPS") {
          Fix fix{t, 0, 0, 0, NAN, false};
          int speed_cm = 0;
          auto found = acs.find(ac);
          GpsQuality quality = read_gps_utm_quality(q, eol, t, found == acs.end() ? nullptr : &found->second);
          if (!read_utm_fix(q, eol, fix, speed_cm)) {
            if (quality.known && found != acs.end()) { note_raw_gps(found->second, quality); }
            break;
          }
          AircraftState &st = touch(ac, t);
          quality.has_pos = true; quality.lat = fix.lat; quality.lon = fix.lon; quality.alt = fix.alt;
          if (quality.known) { note_raw_gps(st, quality); }
          st.has_gs = true;
          st.direct_gps_time = t;
          st.gndspeed = speed_cm / 100.0;
          use_gps(ac, t, fix.lat, fix.lon, fix.alt);
        }
        break;
      case 'D':
        if (name == "DESIRED") {
          if (!desired_f.split) { break; }
          const Picked f = pick(desired_f, q, eol);
          double roll, pitch, course, x, y, altitude;
          if (!to_num(f[0], roll) || !to_num(f[1], pitch)) { break; }
          AircraftState &s = touch(ac, t);
          constexpr double d = 180.0 / M_PI;
          s.att_sp = Setpoint{};
          s.att_sp.roll = roll * d; s.att_sp.pitch = pitch * d;
          if (to_num(f[2], course)) { s.att_sp.yaw = course * d; }
          s.att_sp_time = t;
          if (s.has_nav_pos && to_num(f[3], x) && to_num(f[4], y)) {
            s.pos_sp = Setpoint{};
            s.pos_sp.east = x - s.nav_x; s.pos_sp.north = y - s.nav_y;
            if (to_num(f[5], altitude) && s.has_gps) { s.pos_sp.up = altitude - s.alt; }
            s.pos_sp_time = t;
          }
        } else if (name == "DATALINK_REPORT") {
          if (!uplink_f.split) { break; }
          const Picked f = pick(uplink_f, q, eol);
          double lost, msgs, err, ovrn;
          if (!to_num(f[DR_LOST], lost) || lost < 0) { break; }
          AircraftState &s = touch(ac, t);
          s.uplink_time = t;
          s.uplink_lost_s = lost;
          if (s.in_flight && !s.flights.empty()) {
            const bool counts = to_num(f[DR_MSGS], msgs) && to_num(f[DR_ERR], err);
            if (!to_num(f[DR_OVRN], ovrn)) { ovrn = 0; }
            s.flights.back().stats.uplink_log.push_back({t, lost, counts ? msgs : NAN, counts ? err : NAN,
                                                         counts ? ovrn : NAN});
          }
        } else if (name == "DL_VALUE") {
          if (!dl_f.split) { break; }
          const Picked f = pick(dl_f, q, eol);
          int idx;
          double val;
          const auto value = f[DL_VALUE_];
          const auto parsed = std::from_chars(value.data(), value.data() + value.size(), val);
          if (!to_num(f[DL_INDEX], idx) || parsed.ec != std::errc() ||
              parsed.ptr != value.data() + value.size()) { break; }
          AircraftState &s = touch(ac, t);
          s.setting_samples.push_back({t, idx, val, s.in_flight});
        }
        break;
      case 'S':
        if (name == "STAB_ATTITUDE") {
          if (!stab_f.split) { break; }
          const Picked f = pick(stab_f, q, eol);
          double att[3], sp[3];
          if (parse_vector(f[0], att, 3) >= 2) {
            AircraftState &s = touch(ac, t);
            for (int k = 0; k < 2; k++) {
              if (std::isfinite(att[k])) { s.stab_att_max = std::max(s.stab_att_max, std::fabs(att[k])); }
            }
          }
          // att_des is the requested attitude; older versions only have the reference model output att_ref
          if (parse_vector(f[1], sp, 3) < 2 && parse_vector(f[2], sp, 3) < 2) { break; }
          AircraftState &s = touch(ac, t);
          s.att_sp = Setpoint{};
          s.att_sp.raw_rad_or_deg = true;
          s.att_sp.roll = sp[0]; s.att_sp.pitch = sp[1];
          if (parse_vector(f[1], sp, 3) >= 3 || parse_vector(f[2], sp, 3) >= 3) { s.att_sp.yaw = sp[2]; }
          s.att_sp_time = t;
        } else if (name == "STAB_ATTITUDE_INT" || name == "STAB_ATTITUDE_REF_INT" ||
                   name == "STAB_ATTITUDE_FLOAT" || name == "STAB_ATTITUDE_REF_FLOAT") {
          const bool is_int = name.size() > 4 && name.substr(name.size() - 4) == "_INT";
          const MsgFields &m = name == "STAB_ATTITUDE_INT" ? stab_int_f : name == "STAB_ATTITUDE_REF_INT" ? stab_ref_int_f
              : name == "STAB_ATTITUDE_FLOAT" ? stab_float_f : stab_ref_float_f;
          if (!m.split) { break; }
          const Picked f = pick(m, q, eol);
          double v[3];
          if (!to_num(f[0], v[0]) || !to_num(f[1], v[1]) || !to_num(f[2], v[2])) { break; }
          const double k = 180.0 / M_PI / (is_int ? 4096.0 : 1.0);
          AircraftState &s = touch(ac, t);
          s.att_sp = Setpoint{};
          s.att_sp.roll = v[0] * k; s.att_sp.pitch = v[1] * k; s.att_sp.yaw = v[2] * k;
          s.att_sp_time = t;
        }
        break;
      case 'E':
        if (name == "EXTERNAL_POSE" || name == "EXTERNAL_POSE_SMALL" || name == "EXTERNAL_POSE_DOWN") {
          touch(ac, t).has_optitrack = true;
        } else if (name == "ENERGY") {
          if (!energy_f.split) { break; }
          const Picked f = pick(energy_f, q, eol);
          float vsupply, current, amps, charge, energy;
          if (to_num(f[EN_VOLT], vsupply)) {
            AircraftState &s = touch(ac, t);
            s.has_volt = true;
            vsupply *= static_cast<float>(en_volt_scale);
            s.vsupply = vsupply;
            if (to_num(f[EN_AMPS], amps) && std::isfinite(amps)) { current = amps * static_cast<float>(en_amps_scale); }
            else if (!to_num(f[EN_CURRENT], current)) { current = NAN; }
            if (std::isfinite(current)) { s.bat.current_a = current; }
            if (to_num(f[EN_CHARGE], charge) && std::isfinite(charge)) { s.bat.charge_ah = charge; }
            if (to_num(f[EN_ENERGY], energy) && std::isfinite(energy)) {
              (en_energy_mah ? s.bat.charge_ah : s.bat.energy_wh) = en_energy_mah ? energy / 1000.0 : energy;
            }
            if (s.in_flight && !s.flights.empty() && std::isfinite(current)) {
              FlightStats &st = s.flights.back().stats;
              st.energy_volt.add(vsupply);
              st.energy_current_sum += current;
              ++st.energy_msgs;
            }
            sample_without_position(ac, t);
          }
        }
        break;
      case 'W':
        if (name == "WP_MOVED" || name == "WP_MOVED_ENU" || name == "WP_MOVED_LLA") {
          const bool utm = name == "WP_MOVED", enu = name == "WP_MOVED_ENU";
          const MsgFields &mf = utm ? wp_utm_f : enu ? wp_enu_f : wp_lla_f;
          if (!mf.split) { break; }
          const Picked f = pick(mf, q, eol);
          int id;
          double a, b, c;
          if (!to_num(f[WP_ID], id) || !to_num(f[WP_A], a) || !to_num(f[WP_B], b) || !to_num(f[WP_C], c)) { break; }
          WpReport r{utm ? WpReport::UTM : enu ? WpReport::ENU : WpReport::LLA, t, id, a, b, c};
          if (utm) {
            int zone;
            if (!to_num(f[WP_ZONE], zone) || !utm_to_lla(a, b, zone, r.lat, r.lon)) { break; }
            r.has_geo = true;
            r.alt = c;
            if (const NavReference &ref = nav_references[ac]; ref.zone == zone) { r.ref_east = ref.east; r.ref_north = ref.north; }
          } else if (enu) {
            r.a = a * wp_enu_scale; r.b = b * wp_enu_scale; r.c = c * wp_enu_up_scale;
            // From the navigation origin (INS_REF): the current one, else the first one logged after this report
            const Origin *o = origins[ac].valid ? &origins[ac] : nullptr;
            if (!o) {
              for (const Reference &ref : references[ac]) {
                if (ref.origin.valid) { o = &ref.origin; if (ref.t >= t) { break; } }
              }
            }
            if (o) {
              const double sp = std::sin(o->lat), cp = std::cos(o->lat), sl = std::sin(o->lon), cl = std::cos(o->lon);
              const double e = r.a, no = r.b, u = r.c;
              double h;
              r.has_geo = ecef_to_lla(o->x - sl * e - sp * cl * no + cp * cl * u, o->y + cl * e - sp * sl * no + cp * sl * u,
                                      o->z + cp * no + sp * u, r.lat, r.lon, h);
              r.alt = o->hmsl + u;
            }
          } else {
            r.lat = a * wp_lla_scale; r.lon = b * wp_lla_scale; r.alt = c * wp_lla_alt_scale;
            r.a = r.lat; r.b = r.lon; r.c = r.alt;
            r.has_geo = true;
          }
          touch(ac, t).wp_reports.push_back(r);
        } else if (name == "WIND_INFO_RET") {
          if (!wind_f.split) { break; }
          const Picked f = pick(wind_f, q, eol);
          int flags;
          double e, n, u = 0, tmp = 0;
          if (!to_num(f[WI_FLAGS], flags) || !to_num(f[WI_EAST], e) || !to_num(f[WI_NORTH], n)) { break; }
          const bool has_u = to_num(f[WI_UP], u), has_tmp = to_num(f[WI_TEMP], tmp);
          Wind &w = touch(ac, t).wind;
          w.valid = flags & 1;
          w.east = e; w.north = n;
          w.has_up = (flags & 2) && has_u; w.up = u;
          w.has_temp = (flags & 8) && has_tmp; w.temp = tmp;
        }
        break;
      case 'I':
        if (name == "INS_REF") {
          Origin &o = origins[ac];
          o.searched = true;
          o.valid = false;
          if (!read_origin(o, q, eol)) { o.corroborated = false; break; }
          auto &list = nav_origins[ac];
          const AircraftState::NavOrigin n{t, o.lat * 180 / M_PI, o.lon * 180 / M_PI, o.hmsl};
          if (list.empty() || n.lat != list.back().lat || n.lon != list.back().lon || n.alt != list.back().alt) {
            list.push_back(n);
          }
          break;
        }
        if (name == "INS") {
          if (!ins_f.split) { break; }
          // In a rejected local frame the NED values still give height, speed and acceleration for the charts,
          // but no map position and no distance or flight-assessment evidence.
          const bool frame_usable = touch(ac, t).local_frame_usable;
          // x y z (north, east, down; 8 fractional bits), xd yd zd (19 bits), xdd ydd zdd (10 bits)
          const Picked f = pick(ins_f, q, eol);
          int32_t v[9];
          bool ok = true;
          for (int i = 0; i < 9 && ok; i++) { ok = to_num(f[i], v[i]); }
          if (!ok) { break; }
          InsState &n = touch(ac, t).ins;
          n.valid = true;
          for (int i = 0; i < 3; i++) {
            n.pos[i] = v[i] / 256.0;
            n.vel[i] = v[3 + i] / 524288.0;
            n.acc[i] = v[6 + i] / 1024.0;
          }
          n.has_ll = false;
          if (!frame_usable) { break; }
          if (const Origin &o = origins[ac]; o.valid) {
            const double sp = std::sin(o.lat), cp = std::cos(o.lat), sl = std::sin(o.lon), cl = std::cos(o.lon);
            const double e = n.pos[1], no = n.pos[0], u = -n.pos[2];
            double alt;
            n.has_ll = ecef_to_lla(o.x - sl * e - sp * cl * no + cp * cl * u, o.y + cl * e - sp * sl * no + cp * sl * u,
                                   o.z + cp * no + sp * u, n.lat, n.lon, alt);
          }
          {
            AircraftState &s = touch(ac, t);
            if (s.in_flight && !s.flights.empty()) {
              Flight &f = s.flights.back();
              f.stats.add_ins(n);
              f.add_ins_step(n);
            }
          }
          break;
        }
        // INFO_MSG from the aircraft, or INFO_MSG_UP: a message the server sent up and logged, such as the
        // GCS checklist ([PFC]) in a ground log; its text follows its ac_id and fd fields
        if (name == "INFO_MSG" || name == "INFO_MSG_UP") {
          if (name == "INFO_MSG_UP") {
            if (!to_num(next_token(q, eol), ac)) { break; }
            next_token(q, eol);
          }
          std::string text(q, eol);
          text = trim(text);
          if (text.size() >= 2 && text.front() == '"' && text.back() == '"') {
            text = text.substr(1, text.size() - 2);
          }
          auto &infos = touch(ac, t).infos;
          // A checklist answer logged again (sent again by the GCS, or both sent up and logged on board): once.
          // Only against the latest answer of the same item, so an answer changed back is kept
          if (text.rfind("[PFC]", 0) == 0) {
            const std::string key = text.substr(0, text.find(": "));
            const auto last = std::find_if(infos.rbegin(), infos.rend(), [&](const InfoMsg &m) {
              return m.text.compare(0, m.text.find(": "), key) == 0;
            });
            if (last != infos.rend() && last->text == text) { break; }
          }
          infos.push_back({t, std::move(text)});
        }
        break;
      case 'A':
        if (name == "ACTUATORS") {
          AircraftState &s = touch(ac, t);
          s.actuators_raw = next_token(q, eol);
        } else if (name == "AHRS_REF_QUAT") {
          if (!quat_f.split) { break; }
          // body quaternion: int32 with 15 fractional bits
          const Picked f = pick(quat_f, q, eol);
          int32_t b[4];
          // reference (requested) quaternion: the attitude setpoint for the 3D ghost
          if (to_num(f[Q_I + 4], b[0]) && to_num(f[Q_X + 4], b[1]) && to_num(f[Q_Y + 4], b[2]) && to_num(f[Q_Z + 4], b[3])) {
            double qi = b[0] / 32768.0, qx = b[1] / 32768.0, qy = b[2] / 32768.0, qz = b[3] / 32768.0;
            const double norm = std::sqrt(qi * qi + qx * qx + qy * qy + qz * qz);
            if (norm > 0.5 && norm < 1.5) {
              qi /= norm; qx /= norm; qy /= norm; qz /= norm;
              constexpr double d = 180.0 / M_PI;
              AircraftState &s = touch(ac, t);
              s.att_sp = Setpoint{};
              s.att_sp.roll = std::atan2(2 * (qi * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy)) * d;
              s.att_sp.pitch = std::asin(std::clamp(2 * (qi * qy - qz * qx), -1.0, 1.0)) * d;
              s.att_sp.yaw = std::atan2(2 * (qi * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz)) * d;
              s.att_sp.qi = qi; s.att_sp.qx = qx; s.att_sp.qy = qy; s.att_sp.qz = qz;
              s.att_sp_time = t;
            }
          }
          if (!to_num(f[Q_I], b[0]) || !to_num(f[Q_X], b[1]) || !to_num(f[Q_Y], b[2]) || !to_num(f[Q_Z], b[3])) {
            break;
          }
          AircraftState &s = touch(ac, t);
          s.has_quat = true;
          s.qi = b[0] / 32768.0; s.qx = b[1] / 32768.0; s.qy = b[2] / 32768.0; s.qz = b[3] / 32768.0;
        } else if (name == "ATTITUDE") {
          if (!att_f.split) { break; }
          const Picked f = pick(att_f, q, eol);
          float phi, theta, psi;
          if (!to_num(f[AT_PHI], phi) || !to_num(f[AT_THETA], theta) || !to_num(f[AT_PSI], psi)) { break; }
          AircraftState &s = touch(ac, t);
          s.has_euler = true;
          s.roll = phi * 180.0 / M_PI;
          s.pitch = theta * 180.0 / M_PI;
          s.yaw = psi * 180.0 / M_PI;
          sample_without_position(ac, t);
        } else if (name == "AIRSPEED") {
          if (!as_f.split) { break; }
          const Picked f = pick(as_f, q, eol);
          float eas;
          if (!to_num(f[AS_EAS], eas)) { break; }
          AircraftState &s = touch(ac, t);
          s.has_as = true;
          s.airspeed = eas;
        } else if (name == "AIR_DATA") {
          if (!air_f.split) { break; }
          // pressure [Pa], amsl_baro [m]
          const Picked f = pick(air_f, q, eol);
          float press, baro_alt, diff_p = 0;
          if (!to_num(f[AD_PRESS], press)) { break; }
          to_num(f[AD_DIFF_P], diff_p);
          if (!to_num(f[AD_AMSL], baro_alt)) { break; }
          float airspeed = 0, tas = 0;
          bool has_as = to_num(f[AD_AIRSPEED], airspeed);
          has_as = has_as && to_num(f[AD_TAS], tas) && airspeed >= 0;  // -1: no airspeed sensor
          AircraftState &s = touch(ac, t);
          if (has_as) { s.has_as = true; s.airspeed = airspeed; s.tas = tas; s.diff_p = diff_p; }
          s.has_baro = true;
          s.pressure = press;
          s.baro_alt = baro_alt;
          if (s.in_flight && !s.flights.empty()) { s.flights.back().stats.baro.add(baro_alt); }
          if (!f[AD_WIND].empty()) {  // newer AIR_DATA: the wind in use replaces WIND_INFO_RET
            double ned[3];
            const int k = parse_vector(f[AD_WIND], ned, 3);
            float temp;
            Wind &w = s.wind;
            w.valid = k == 3 && std::isfinite(ned[0]) && std::isfinite(ned[1]);
            w.north = w.valid ? ned[0] : 0; w.east = w.valid ? ned[1] : 0;
            w.has_up = w.valid && std::isfinite(ned[2]); w.up = w.has_up ? -ned[2] : 0;
            w.has_temp = w.valid && to_num(f[AD_TEMP], temp) && temp > -900.f; w.temp = w.has_temp ? temp : 0;  // -1000: none
          }
          sample_without_position(ac, t);
        } else if (name == "AUTOPILOT_VERSION") {
          touch(ac, t).versions.insert(parse_autopilot_version(av_fields, q, eol));
        }
        break;
      default:
        break;
    }
  }
  if (hasher.joinable()) { hasher.join(); }
  mapped.close();

  for (auto &kv : acs) { kv.second.nav_origins = std::move(nav_origins[kv.first]); }

  // Close flights still ongoing at end of log
  for (auto &kv : acs) {
    AircraftState &s = kv.second;
    if (s.in_flight && !s.flights.empty() && !s.flights.back().complete) {
      Flight &f = s.flights.back();
      f.landing_time = s.last_time;
      f.has_land_volt = s.has_volt;
      f.land_volt = s.vsupply;
      f.land_wind = s.wind;
      f.land_ins = s.ins;
      set_landing_position(s, f, s.last_time);
    }
  }

  // Report (JSON)
  for (const auto &entry : rejected_local_positions) {
    std::cerr << " - aircraft " << entry.first << ": ignored " << entry.second
              << " local positions without a compatible reference/GPS frame; their INS samples are kept for charts only (no map position or distance)\n";
  }
  for (const auto &entry : rejected_navigation_positions) {
    std::cerr << " - aircraft " << entry.first << ": ignored " << entry.second
              << " navigation positions without a recent GPS-validated UTM reference or plausible movement\n";
  }
  ClockDecision clock = choose_clock(hdr.start_epoch, gps_clocks);
  const ClockAlignment alignment = align_clock(clock, tow_clocks, gps_clocks);
  if (hdr.conversion_epoch >= 0 && clock.start < 0) {
    clock.warning = "Converted by sd2log without a GPS date (*_no_GPS): the time in the .log header is when the log "
                    "was converted, not when it was recorded, so the date is unknown.";
  }
  auto utc = [&](double t) { return utc_iso(clock.start < 0 ? -1 : clock.start + t); };
  const double t0 = first_time < 0 ? 0 : first_time;

  // Aircraft without a name entry fall back to the single unnamed airframe of the log
  std::vector<int> report_ids;
  for (const auto &kv : acs) {
    if (kv.second.seen_status) { report_ids.push_back(kv.first); }
  }
  auto name_of = [&](int id) {
    auto it = hdr.names.find(id);
    if (it != hdr.names.end()) { return it->second; }
    if (report_ids.size() == 1 && hdr.names.size() == 1) { return hdr.names.begin()->second; }
    if (!hdr.default_name.empty() && report_ids.size() == 1) { return hdr.default_name; }
    return std::string("unknown");
  };
  auto conf_of = [&](int id) -> const AcConf * {
    auto it = hdr.confs.find(id);
    if (it == hdr.confs.end()) { it = hdr.confs.find(-1); }
    return it == hdr.confs.end() ? nullptr : &it->second;
  };
  for (int id : report_ids) {
    AircraftState &s = acs[id];
    const AcConf *cf = conf_of(id);
    if (cf && (xml_contains_ci(xml_without_prose(cf->airframe_xml), "optitrack") ||
               xml_contains_ci(xml_without_prose(cf->flight_plan_xml), "optitrack"))) {
      s.has_optitrack = true;
    }
    if (s.has_optitrack) {
      for (auto &fl : s.flights) { fl.has_optitrack = true; }
    }
  };
  auto mode_name = [&](const char *field, int v) {
    if (v < 0) { return std::string("null"); }
    auto it = hdr.mode_names.find(field);
    if (it != hdr.mode_names.end() && static_cast<size_t>(v) < it->second.size()) { return json_escape(it->second[v]); }
    return json_escape(std::to_string(v));
  };
  auto block_name = [&](int id, int b) {
    const AcConf *c = conf_of(id);
    if (!c || b < 0 || static_cast<size_t>(b) >= c->blocks.size()) { return std::string("null"); }
    return json_escape(c->blocks[b]);
  };
  auto stage_name = [&](int id, int b, int st) {
    const AcConf *c = conf_of(id);
    if (!c || b < 0 || st < 0 || static_cast<size_t>(b) >= c->stages.size() ||
        static_cast<size_t>(st) >= c->stages[b].size()) { return std::string("null"); }
    return json_escape(c->stages[b][st]);
  };
  auto loc = [&](bool has, double lat, double lon, double alt) {
    if (!has) { return std::string("null"); }
    char buf[96];
    snprintf(buf, sizeof(buf), "{\"lat\": %.7f, \"lon\": %.7f, \"alt_m\": ", lat, lon);
    std::string out(buf);
    if (std::isfinite(alt)) {
      snprintf(buf, sizeof(buf), "%.1f", alt);
      out += buf;
    } else { out += "null"; }
    return out + "}";
  };

  // Onboard SD logs are named *_SD.data; ground station (GCS) logs have <aircraft> entries and link messages
  const char *log_type = "unknown", *type_basis = "none";
  {
    const std::string &f = data_file;
    if (f.size() >= 8 && f.compare(f.size() - 8, 8, "_SD.data") == 0) {
      log_type = "onboard_sd"; type_basis = "file name";
    } else if (hdr.has_aircraft_tag || hdr.has_logged_with) {
      log_type = "gcs"; type_basis = ".log header";
    } else if (ground_msgs > 0) {
      log_type = "gcs"; type_basis = "ground-only messages";
    } else if (hdr.start_epoch >= 0 || hdr.conversion_epoch >= 0 || !hdr.default_name.empty()) {
      log_type = "onboard_sd"; type_basis = ".log header";
    }
  }

  double log_flight_dist = 0;
  for (int id : report_ids) {
    for (const auto &f : acs[id].flights) { log_flight_dist += f.distance_m; }
  }

  std::ostringstream o;
  o << "{\n  \"parser\": {\"name\": \"" << PARSER_NAME << "\", \"version\": \"" << PARSER_VERSION
    << "\", \"path_rate_hz\": " << num(path_rate) << "},\n  \"log\": {\n    \"file\": " << json_escape(data_file)
    << ",\n    \"type\": \"" << log_type << "\",\n    \"type_basis\": \"" << type_basis
    << "\",\n    \"sha256\": \"" << sha256 << "\",\n    \"size_bytes\": " << size << ",\n    \"start_utc\": " << utc(0)
    << ",\n    \"timing\": {\"source\": " << json_escape(clock.source)
    << ", \"original_start_utc\": " << utc_iso(hdr.start_epoch)
    << ", \"effective_start_utc\": " << utc(0)
    << ", \"correction_s\": " << (hdr.start_epoch < 0 || clock.start < 0 ? "null" : num(clock.start - hdr.start_epoch))
    << ", \"warning\": " << json_escape(clock.warning)
    << timing_evidence(clock, hdr.start_epoch, gps_clocks, alignment, hdr.conversion_epoch >= 0)
    << ", \"firmware\": [";
  bool first_firmware = true;
  for (const auto &entry : acs) {
    for (const auto &v : entry.second.versions) {
      o << (first_firmware ? "" : ", ") << "{\"ac_id\": " << entry.first << ", " << firmware_identity(v) << "}";
      first_firmware = false;
    }
  }
  o << "]}"
    << ",\n    \"first_data_time_s\": " << std::to_string(t0) << ",\n    \"end_time_s\": " << std::to_string(last_time)
    << ",\n    \"first_data_utc\": " << utc(t0) << ",\n    \"end_utc\": " << utc(last_time)
    << ",\n    \"duration_s\": " << num(last_time - t0)
    << ",\n    \"total_flight_distance_m\": " << num(log_flight_dist) << "\n  },\n  \"aircraft\": [";

  // {"time_s", "utc", "location", "voltage_v"} describing a takeoff or landing
  // GPS quality stored with an endpoint (webui/gps_quality.py decides whether to use it)
  auto gps_json = [&](const GpsQuality &g, const char *selected) {
    if (!g.known) { return std::string(); }
    std::string out = ", \"gps\": {\"fix_type\": " + std::to_string(g.fix);
    if (g.satellites >= 0) { out += ", \"satellites\": " + std::to_string(g.satellites); }
    if (std::isfinite(g.pdop)) { out += ", \"pdop\": " + num(g.pdop); }
    if (std::isfinite(g.accuracy_m)) { out += ", \"pacc_m\": " + num(g.accuracy_m); }
    out += std::string(", \"good\": ") + (g.good() ? "true" : "false");
    if (g.external()) { out += ", \"external\": \"OptiTrack\""; }
    out += ", \"selected\": \"" + std::string(selected) + "\"";
    if (std::string(selected) == "raw" && g.has_pos) {
      out += ", \"lat\": " + num(g.lat) + ", \"lon\": " + num(g.lon) +
             ", \"alt_m\": " + (std::isfinite(g.alt) ? num(g.alt) : std::string("null"));
    }
    return out + "}";
  };
  auto event = [&](double t, bool has_pos, double lat, double lon, double alt, bool has_v, double v, const Wind &w,
                   const InsState &ins, const GpsQuality &gps, const char *selected) {
    return "{\"time_s\": " + num(t) + ", \"utc\": " + utc(t) + ", \"location\": " + loc(has_pos, lat, lon, alt) +
           ", \"voltage_v\": " + (has_v ? num(v) : "null") + ", \"wind\": " + wind_json(w) + ", \"ins\": " + ins_json(ins) +
           gps_json(gps, selected) + "}";
  };

  auto rng = [&](const Range &r) { return r.any ? num(r.span()) : std::string("null"); };
  auto opt = [&](double v) { return std::isfinite(v) ? num(v) : std::string("null"); };
  auto link_json = [&](const LinkSample &l) {
    if (!l.any) { return std::string("null"); }
    return "{\"ping_ms\": " + opt(l.ping_ms) + ", \"max_gap_ms\": " + opt(l.max_gap_ms) + ", \"lost_s\": " + opt(l.lost_s) +
           ", \"rssi_dbm\": " + opt(l.rssi_dbm) + ", \"rssi_ac_dbm\": " + opt(l.rssi_ac_dbm) +
           ", \"uplink_lost_s\": " + opt(l.uplink_lost_s) + "}";
  };
  auto link_summary_json = [&](const Flight &f) {
    const FlightStats &st = f.stats;
    int reports = 0, pings = 0;
    double ping_sum = 0, ping_max = NAN, gap_max = NAN, msgs0 = NAN, err0 = NAN, msgs1 = NAN, err1 = NAN;
    for (const auto &r : st.link_log) {
      if (r.t > f.landing_time) { break; }
      ++reports;
      if (std::isfinite(r.ping_ms)) { ping_sum += r.ping_ms; ++pings; ping_max = std::isfinite(ping_max) ? std::max(ping_max, r.ping_ms) : r.ping_ms; }
      if (std::isfinite(r.gap_ms)) { gap_max = std::isfinite(gap_max) ? std::max(gap_max, r.gap_ms) : r.gap_ms; }
      if (std::isfinite(r.msgs) && std::isfinite(r.err)) {
        if (!std::isfinite(msgs0)) { msgs0 = r.msgs; err0 = r.err; }
        msgs1 = r.msgs; err1 = r.err;
      }
    }
    // Uplink seen by the aircraft (DATALINK_REPORT). A gap counts once it ended (the silence counter dropped
    // again): a flight without any ground station link never resets it and is not a link problem.
    int uplinks = 0;
    double up_gap = NAN, run_peak = 0, up_msgs = 0, up_bad = 0;
    bool up_counts = false;
    const FlightStats::UplinkRec *prev = nullptr;
    for (const auto &r : st.uplink_log) {
      if (r.t > f.landing_time) { break; }
      ++uplinks;
      if (prev && r.lost_s < prev->lost_s) {
        up_gap = std::isfinite(up_gap) ? std::max(up_gap, run_peak) : run_peak;
        run_peak = 0;
      }
      run_peak = std::max(run_peak, r.lost_s);
      if (prev && std::isfinite(r.msgs) && std::isfinite(prev->msgs)) {  // counters wrap: uint16 / uint8
        up_msgs += std::fmod(r.msgs - prev->msgs + 65536, 65536);
        up_bad += std::fmod(r.err - prev->err + 256, 256) + std::fmod(r.ovrn - prev->ovrn + 256, 256);
        up_counts = true;
      }
      prev = &r;
    }
    const double up_err_pct = up_counts && up_msgs + up_bad > 0 ? 100.0 * up_bad / (up_msgs + up_bad) : NAN;
    if (!reports && !uplinks && !std::isfinite(st.rssi_min) && !std::isfinite(st.rssi_ac_min)) {
      return std::string("null");
    }
    const double d_msgs = msgs1 - msgs0, d_err = err1 - err0;  // NaN without counters
    const double err_pct = d_msgs >= 0 && d_err >= 0 && d_msgs + d_err > 0 ? 100.0 * d_err / (d_msgs + d_err) : NAN;
    return "{\"reports\": " + std::to_string(reports) + ", \"mean_ping_ms\": " + opt(pings ? ping_sum / pings : NAN) +
           ", \"max_ping_ms\": " + opt(ping_max) +
           ", \"longest_gap_s\": " + opt(std::isfinite(gap_max) ? gap_max / 1000 : NAN) +
           ", \"error_pct\": " + opt(err_pct) + ", \"min_rssi_dbm\": " + opt(st.rssi_min) +
           ", \"min_rssi_ac_dbm\": " + opt(st.rssi_ac_min) +
           ", \"uplink_reports\": " + std::to_string(uplinks) +
           ", \"longest_uplink_gap_s\": " + opt(up_gap) + ", \"uplink_error_pct\": " + opt(up_err_pct) + "}";
  };
  auto assessment_json = [&](const Flight &f) {
    const Assessment a = assess(f);
    const FlightStats &st = f.stats;
    std::string m = "{\"verdict\": \"" + std::string(a.verdict) + "\", \"score\": " + num(a.score) +
                    ", \"reasons\": [" + a.reasons + "], \"metrics\": {\"ins_up_range_m\": " + rng(st.ins_up) +
                    ", \"baro_range_m\": " + rng(st.baro) + ", \"gps_alt_range_m\": " + rng(st.gps_alt) +
                    ", \"ins_horizontal_m\": " + (st.ins_n.any ? num(st.ins_horizontal_m()) : "null") +
                    ", \"gps_horizontal_m\": " + (st.gps_lat.any ? num(st.gps_horizontal_m()) : "null") +
                    ", \"max_speed_ms\": " + num(st.max_speed) + ", \"max_vertical_speed_ms\": " + num(st.max_vspeed) +
                    ", \"motors_on_fraction\": " + (st.status_msgs ? num(static_cast<double>(st.motors_on_msgs) / st.status_msgs) : "null") +
                    ", \"max_tilt_deg\": " + num(st.max_tilt_deg) + ", \"acc_rms_ms2\": " + num(st.acc_rms()) +
                    ", \"voltage_range_v\": " + rng(st.energy_volt) +
                    ", \"mean_current_a\": " + (st.energy_msgs ? num(st.mean_current()) : "null") +
                    ", \"lidar_rise_m\": " + (st.lidar.empty() ? std::string("null")
                        : num(*std::max_element(st.lidar.begin(), st.lidar.end()) -
                              *std::min_element(st.lidar.begin(), st.lidar.end()))) +
                    "}, \"optitrack\": " + std::string(f.has_optitrack ? "true" : "false") + "}";
    return m;
  };

  bool first_ac = true;
  for (int id : report_ids) {
    const AircraftState &s = acs[id];
    const AcConf *cf = conf_of(id);

    // Split INFO_MSGs of this aircraft
    std::string pic, pac, gcs, goal;
    std::vector<const InfoMsg *> pfc, other;
    for (const auto &m : s.infos) {
      if (m.text.rfind("[PFC]", 0) == 0) {
        std::string body = trim(m.text.substr(5));
        auto starts = [&](const char *k, std::string &dst) {
          size_t n = strlen(k);
          if (body.compare(0, n, k) == 0) { dst = trim(body.substr(n)); return true; }
          return false;
        };
        starts("pic:", pic);
        starts("pac:", pac);
        starts("gcs:", gcs);
        starts("goal:", goal);
        pfc.push_back(&m);
      } else {
        other.push_back(&m);
      }
    }

    double total = 0, total_dist = 0;
    for (const auto &f : s.flights) { total += f.duration(); total_dist += f.distance_m; }

    // Identification, crew and summary
    o << (first_ac ? "" : ",") << "\n    {\n      \"ac_id\": " << id << ",\n      \"name\": "
      << json_escape(name_of(id));
    const bool simulation_config = cf && nps_only_configuration(cf->airframe_xml);
    o << ",\n      \"simulation\": {\"detected\": "
      << (simulation_config || !s.simulation_messages.empty() ? "true" : "false") << ", \"evidence\": [";
    bool first_evidence = true;
    for (const auto &message : s.simulation_messages) {
      o << (first_evidence ? "" : ", ") << json_escape("telemetry:" + message);
      first_evidence = false;
    }
    if (simulation_config) {
      o << (first_evidence ? "" : ", ") << json_escape("configuration:nps-only-pc");
    }
    o << "]},\n      \"autopilot_versions\": [";
    first_ac = false;
    bool fv = true;
    std::set<std::string> raws;
    for (const auto &v : s.versions) { raws.insert(v.raw); }
    for (const auto &v : raws) { o << (fv ? "" : ", ") << json_escape(v); fv = false; }
    o << "],\n      \"data_span\": {\"first_time_s\": " << std::to_string(s.first_time) << ", \"last_time_s\": " << std::to_string(s.last_time)
      << ", \"first_utc\": " << utc(s.first_time) << ", \"last_utc\": " << utc(s.last_time)
      << "},\n      \"mission\": {\"pic\": " << json_escape(pic) << ", \"pac\": " << json_escape(pac)
      << ", \"gcs\": " << json_escape(gcs) << ", \"goal\": " << json_escape(goal)
      << "},\n      \"summary\": {\"num_flights\": " << s.flights.size() << ", \"total_flight_time_s\": " << num(total)
      << ", \"total_flight_distance_m\": " << num(total_dist)
      << "},\n      \"flights\": [";

    int i = 1;
    for (const auto &f : s.flights) {
      o << (i == 1 ? "" : ",") << "\n        {\n          \"flight\": " << i++ << ",\n          \"duration_s\": "
        << num(f.duration()) << ",\n          \"distance_m\": " << num(f.distance_m)
        << ",\n          \"from_takeoff_m\": " << num(f.from_takeoff_m)
        << ",\n          \"max_from_takeoff_m\": " << num(f.max_from_takeoff_m)
        << ",\n          \"landed\": " << (f.complete ? "true" : "false")
        << ",\n          \"assessment\": " << assessment_json(f)
        << ",\n          \"takeoff\": " << event(f.takeoff_time, f.has_pos, f.lat, f.lon, f.alt, f.has_takeoff_volt, f.takeoff_volt, f.takeoff_wind, f.takeoff_ins,
                 f.takeoff_gps, f.takeoff_sel)
        << ",\n          \"landing\": "
        << event(f.landing_time, f.has_land_pos, f.land_lat, f.land_lon, f.land_alt, f.has_land_volt, f.land_volt, f.land_wind,
              f.land_ins, f.land_gps, f.land_sel)
        << ",\n          \"link\": " << link_summary_json(f)
        << ",\n          \"path\": [";
      bool fp = true;
      for (const auto &pt : f.path) {
        char buf[192];
        // time, position (GPS + barometric)
        o << (fp ? "" : ",") << "\n            {\"time_s\": " << num(pt.t) << ", \"utc\": " << utc(pt.t)
          << ", \"distance_m\": " << num(pt.distance_m)
          << ", \"from_takeoff_m\": " << num(pt.from_takeoff_m);
        if (std::isfinite(pt.lat) && std::isfinite(pt.lon)) {
          snprintf(buf, sizeof(buf), ", \"position\": {\"lat\": %.7f, \"lon\": %.7f, \"gps_alt_m\": ", pt.lat, pt.lon);
          o << buf;
        } else {  // sensor sample without a position (no GPS fix or motion capture)
          o << ", \"position\": {\"lat\": null, \"lon\": null, \"gps_alt_m\": ";
        }
        if (std::isfinite(pt.alt)) {
          snprintf(buf, sizeof(buf), "%.1f", pt.alt);
          o << buf;
        } else { o << "null"; }
        if (pt.navigation_position) { o << ", \"source\": \"navigation\""; }
        if (pt.has_baro) {
          snprintf(buf, sizeof(buf), ", \"baro_alt_m\": %.2f, \"pressure_pa\": %.0f}", pt.baro_alt_m, pt.pressure_pa);
          o << buf;
        } else {
          o << ", \"baro_alt_m\": null, \"pressure_pa\": null}";
        }
        // attitude
        o << ",\n             \"ins\": " << ins_json(pt.ins);
        if (pt.has_gs) {
          snprintf(buf, sizeof(buf), ", \"groundspeed_ms\": %.2f", pt.gndspeed);
          o << buf;
        }
        o << ",\n             \"attitude\": {\"euler_deg\": ";
        if (pt.has_euler) {
          snprintf(buf, sizeof(buf), "{\"roll\": %.2f, \"pitch\": %.2f, \"yaw\": %.2f}", pt.roll_deg, pt.pitch_deg,
                   pt.yaw_deg);
          o << buf;
        } else {
          o << "null";
        }
        o << ", \"quaternion\": ";
        if (pt.has_quat) {
          snprintf(buf, sizeof(buf), "{\"qi\": %.5f, \"qx\": %.5f, \"qy\": %.5f, \"qz\": %.5f}", pt.qi, pt.qx, pt.qy,
                   pt.qz);
          o << buf;
        } else {
          o << "null";
        }
        o << "}";
        // setpoints: requested attitude and position target relative to the measured position
        {
          const Setpoint &sp = pt.sp;
          const double k = sp.raw_rad_or_deg && s.stab_att_max <= 3.5 ? 180.0 / M_PI : 1.0;
          auto val = [&](double v, double scale, const char *fmt) {
            if (!std::isfinite(v)) { return std::string("null"); }
            snprintf(buf, sizeof(buf), fmt, v * scale);
            return std::string(buf);
          };
          const bool att = std::isfinite(sp.roll) || std::isfinite(sp.pitch);
          const bool pos = std::isfinite(sp.east) && std::isfinite(sp.north);
          if (att || pos) {
            o << ",\n             \"setpoint\": {\"euler_deg\": ";
            if (att) {
              o << "{\"roll\": " << val(sp.roll, k, "%.2f") << ", \"pitch\": " << val(sp.pitch, k, "%.2f")
                << ", \"yaw\": " << val(sp.yaw, k, "%.2f") << "}";
            } else { o << "null"; }
            if (std::isfinite(sp.qi)) {  // only when logged as a quaternion (parser 1.20.0)
              snprintf(buf, sizeof(buf), ", \"quaternion\": {\"qi\": %.5f, \"qx\": %.5f, \"qy\": %.5f, \"qz\": %.5f}",
                       sp.qi, sp.qx, sp.qy, sp.qz);
              o << buf;
            }
            o << ", \"offset_m\": ";
            if (pos) {
              o << "{\"east\": " << val(sp.east, 1, "%.2f") << ", \"north\": " << val(sp.north, 1, "%.2f")
                << ", \"up\": " << val(sp.up, 1, "%.2f") << "}";
            } else { o << "null"; }
            o << "}";
          }
        }
        // air data and battery
        o << ",\n             \"airspeed\": ";
        if (pt.has_as) {
          snprintf(buf, sizeof(buf), "{\"eas_ms\": %.2f, \"tas_ms\": %.2f, \"diff_pressure_pa\": %.2f}", pt.airspeed, pt.tas, pt.diff_p);
          o << buf;
        } else {
          o << "null";
        }
        if (pt.has_volt) {
          snprintf(buf, sizeof(buf), ", \"battery_voltage_v\": %.2f", pt.vsupply);
          o << buf;
        } else {
          o << ", \"battery_voltage_v\": null";
        }
        // only where the log has them (parser 1.19.0)
        if (std::isfinite(pt.bat.current_a)) {
          snprintf(buf, sizeof(buf), ", \"battery_current_a\": %.2f", pt.bat.current_a);
          o << buf;
        }
        if (std::isfinite(pt.bat.charge_ah)) {
          snprintf(buf, sizeof(buf), ", \"battery_charge_ah\": %.4f", pt.bat.charge_ah);
          o << buf;
        }
        if (std::isfinite(pt.bat.energy_wh)) {
          snprintf(buf, sizeof(buf), ", \"battery_energy_wh\": %.3f", pt.bat.energy_wh);
          o << buf;
        }
        // autopilot state
        o << ",\n             \"wind\": " << wind_json(pt.wind);
        o << ",\n             \"flight_mode\": {\"ap_mode\": " << mode_name("ap_mode", pt.ap_mode)
          << ", \"h_mode\": " << mode_name("ap_h_mode", pt.h_mode)
          << ", \"v_mode\": " << mode_name("ap_v_mode", pt.v_mode) << "}"
          << ",\n             \"nav\": {\"block_id\": " << pt.block << ", \"block\": " << block_name(id, pt.block)
          << ", \"stage_id\": " << pt.stage << ", \"stage\": " << stage_name(id, pt.block, pt.stage) << "}";
        o << ",\n             \"link\": " << link_json(pt.link);
        o << ",\n             \"actuators\": ";
        if (pt.actuators.empty()) {
          o << "null";
        } else {
          o << "{";
          for (size_t k = 0; k < pt.actuators.size(); k++) {
            std::string an = cf && cf->servos.size() == pt.actuators.size() ? cf->servos[k] : "ACT_" + std::to_string(k);
            o << (k ? ", " : "") << json_escape(an) << ": " << pt.actuators[k];
          }
          o << "}";
        }
        o << "}";
        fp = false;
      }
      o << (f.path.empty() ? "" : "\n          ") << "]\n        }";
    }
    o << "\n      ]";

    // Messages
    const auto checklist = cf ? checklist_entries(cf->airframe_xml) : std::map<std::string, ChecklistItem>();
    auto emit = [&](const std::vector<const InfoMsg *> &v, size_t skip) {
      bool f1 = true;
      for (const auto *m : v) {
        o << (f1 ? "" : ",") << "\n        {\"time_s\": " << num(m->time) << ", \"utc\": " << utc(m->time)
          << ", \"text\": " << json_escape(trim(m->text.substr(skip)));
        if (skip) {
          const std::string body = trim(m->text.substr(skip));
          const std::pair<const std::string, ChecklistItem> *match = nullptr;
          for (const auto &entry : checklist) {
            const auto &key = entry.first;
            if (body.compare(0, key.size(), key) == 0 &&
                (body.size() == key.size() || body[key.size()] == ':') &&
                (!match || key.size() > match->first.size())) { match = &entry; }
          }
          if (match) {
            o << ", \"checklist_label\": " << json_escape(match->second.label)
              << ", \"checklist_value\": " << json_escape(body.size() == match->first.size() ? "" :
                                                          trim(body.substr(match->first.size() + 1)));
            if (!match->second.help.empty()) { o << ", \"checklist_help\": " << json_escape(match->second.help); }
            if (match->second.optional) { o << ", \"checklist_optional\": true"; }
          }
        }
        o << "}";
        f1 = false;
      }
      o << (v.empty() ? "" : "\n      ") << "]";
    };
    o << ",\n      \"preflight_checks\": [";
    emit(pfc, 5);
    o << ",\n      \"info_messages\": [";
    emit(other, 0);

    // Configuration: parsed summaries, then the raw XML as embedded in the log
    auto xml_or_null = [&](const std::string &x) { return x.empty() ? std::string("null") : json_escape(x); };
    PlanInfo plan;
    o << ",\n      \"flight_plan\": "
      << (cf && !cf->flight_plan_xml.empty() ? flight_plan_summary_json(cf->flight_plan_xml, &plan) : "null")
      << ",\n      \"settings\": " << (cf && !cf->settings_xml.empty() ? settings_list_json(cf->settings_xml) : "null")
      << ",\n      \"settings_changes\": " << settings_changes_json(s, cf ? merge_settings_entries(cf->settings_xml) : std::vector<SettingInfo>(), utc)
      << ",\n      \"waypoint_moves\": " << waypoint_moves_json(s, plan, utc)
      << ",\n      \"nav_origins\": " << nav_origins_json(s)
      << ",\n      \"xml\": {\n        \"airframe\": " << (cf ? xml_or_null(cf->airframe_xml) : "null")
      << ",\n        \"flight_plan\": " << (cf ? xml_or_null(cf->flight_plan_xml) : "null")
      << ",\n        \"settings\": " << (cf ? xml_or_null(cf->settings_xml) : "null")
      << ",\n        \"radio\": " << (cf ? xml_or_null(cf->radio_xml) : "null")
      << ",\n        \"telemetry\": " << (cf ? xml_or_null(cf->telemetry_xml) : "null") << "\n      }\n    }";
  }
  o << "\n  ]\n}\n";
  std::cout << o.str();
  return 0;
}
