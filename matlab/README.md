# MATLAB tools

Tools to load, plot and analyse Paparazzi flights exported by the flight logbook (MATLAB format 5).

## Get a .mat file

- **Straight into MATLAB from the logbook server**, by flight number (the number in `/flight/<number>`):

  ```matlab
  pprz_connect('logs.example.org')           % once per session; or pprz_connect('logs.example.org', key)
  T = pprz_logbook();                        % table of the flights you may see (flight, date, aircraft, …;
                                             % date is NaT when the log's clock was not set)
  logs = pprz_fetch([1234 1240]);            % or pprz_view([1234 1240]), or From logbook… in pprz_view
  logs = pprz_fetch([1234 1240], 'scope', 'log');   % the whole logs instead
  logs = pprz_fetch('log', 4824);            % a whole log by its log number (Logs page), also without flights;
                                             % pprz_view('log', 4824) opens it (e.g. calibration data)
  f = pprz_flight(logs, 'number', 1240);     % one flight by its logbook number
  r = pprz_upload({'a.data', 'LOG00030.BFL'}, 'wait', true);   % upload; r(1).flight_ids for pprz_fetch
  r = pprz_upload(files, 'tags', "sim-study-3");                % and tag their flights
  T = pprz_logbook('tags', "sim-study-3");                      % only flights with this tag
  ```

  `pprz_connect(server, key)` connects; the server is required (`https://`; `http://` only for `localhost`, so keys
  never travel unencrypted). The key defaults to `LOGDB_API_KEY` (a key from
  **My account**; not used when `LOGDB_SERVER` names another server), else the last browser login. Values from the environment are announced. Without a key it opens the browser: sign in, check that the
  page shows the code printed in MATLAB and press **Allow**; that key acts as you for a week.
  `pprz_revoke_all` revokes your browser-login keys on all computers; keys made on **My account** are revoked there.
  The login and the cache are shared with the Python package
  [mavlab-logbook-client](../python/mavlab-logbook-client/README.md), whose `fetch` follows `pprz_fetch` and whose
  `fetch_raw` downloads the original log files.

  `pprz_fetch` makes **one file per log**: numbers from the same log end up in one export with those flights
  (`logs(i).aircraft(a).flights(k)`). `'scope'` chooses what to download: `'selected'` (default) the given
  flights, `'all'` every flight of those logs, `'log'` the whole log of each (also between flights), `'flight'`
  one file per number. Copy numbers in the logbook's Select mode gives the list to paste.
  A cached export is reused until it would change (new log version, parser or logbook corrections such as the
  crew); without a connection or when the server fails (HTTP 5xx) the cached copies are used, with a warning.
  The cache folder is shown and set with `pprz_cache_dir`; see the package's
  [README](../python/mavlab-logbook-client/README.md#where-files-are-kept) for the default places and environment variables.
  These functions need MATLAB R2021a or newer (not Octave).
- **From the logbook:** **MATLAB ▾** on a flight page or an expanded Logbook row (this flight, all flights or
  the whole log), or tick flights and use **MATLAB ▾** next to "N selected" for a `.zip` with one `.mat` per log.
- **Offline, from a local `.data` with its `.log` next to it** (plain or `.gz`), also in the field without
  internet. Prepare the computer once, with internet (Windows, Linux and macOS on Apple silicon):

  ```matlab
  pprz_setup('install', true)   % finds Python 3 (installs h5py/numpy with pip) and downloads the released parser
  s = pprz_load('24_10_30__16_27_37_SD.data');   % or its .log, a .data.gz, or a folder of logs; pprz_view too
  ```

  The whole log is converted to `24_10_30__16_27_37_SD_whole_log.mat` next to the `.data` (in the cache folder of
  `pprz_setup` when that folder is read-only, e.g. an SD card) and reused while it is newer than the `.data`
  and the parser. `pprz_flights` lists the detected flights in it. Python 3 must be installed first
  (python.org; on Windows tick "Add to PATH"); `pprz_setup('python', path)` picks another one.
  A self-built parser (`cmake -S cpp -B cpp/build -DCMAKE_BUILD_TYPE=Release && cmake --build cpp/build
  --config Release`; on Windows with `-DBUILD_BLACKBOX=OFF` and Visual Studio's C++ tools) is used before a
  downloaded one; `pprz_setup('parser', path)` sets one explicitly. The converter also runs without MATLAB:

  ```sh
  python3 webui/logbook/matlab_export.py 24_10_30__16_27_37_SD.data              # whole log -> ..._whole_log.mat
  python3 webui/logbook/matlab_export.py 24_10_30__16_27_37_SD.data --flights    # detected flights -> ..._flights.mat
  python3 webui/logbook/matlab_export.py logs/*.data --flights -o out/           # many logs
  ```

  A local conversion has the crew, checklist, settings and configuration from the log itself, not the
  corrections made later in the logbook.

## Quick start

`pprz_example.m` is a section-by-section example session (load, pick a flight, ready-made and own plots,
helpers, analysis); run it one section at a time.

```matlab
addpath(genpath('matlab'))                      % from the repository root; +pprz is found automatically
pprz_view                                       % pick files, a flight and plots in a window
logs = pprz_load('selection.zip');              % a .mat, a folder or a bulk .zip
pprz_flights(logs)                              % table of the flights; flight 0 is the whole log
f = pprz_flight(logs);                          % first flight with data; whole log if no flights
% f = pprz_flight(logs, 'whole');               % the whole recording, even when flights were detected
% f = pprz_flight(logs, 3);                     % or row 3 of that table
pprz_plot(f, 'overview', 'euler', 'actuators', 'modes', 'ap')
pprz_plot()                                     % list every plot
plot(f.data.ROTORCRAFT_FP.t, f.data.ROTORCRAFT_FP.up)
```

Whole-log selection requires a whole-log export (local conversions already include it; for server downloads
use `pprz_fetch(..., 'scope', 'log')` or `pprz_fetch('log', log_number)`). It keeps every message at its original
log time, so it also works on ground tests and calibration logs with no flights. With several logs or aircraft,
`pprz_flight(logs, 'whole')` picks the first whole log available; `pprz_flight(logs, l, a, 0)` picks log `l`,
aircraft `a` explicitly.

| Function | Use |
|---|---|
| `pprz_load` | Load `.mat` files, folders or bulk `.zip` files into a struct array of exports; `.data`/`.log` files are converted first (offline, after `pprz_setup`). |
| `pprz_setup` | Prepare offline conversion once: Python with h5py/numpy and the parser (self-built or downloaded from the latest `parser-v*` release). |
| `pprz_connect` | Connect to the logbook server for the functions below (API key, or sign in through the browser). |
| `pprz_revoke_all` | Revoke your browser-login keys on all computers. |
| `pprz_cache_dir` | Show or set the folder where downloads are cached. |
| `pprz_fetch(ids)` | Load flights from the logbook server by flight number, one file per log, cached locally; `'scope'` `selected`/`all`/`log`/`flight`; `'force', true` downloads again. |
| `pprz_upload(files)` | Upload logs (a `.data` with its `.log`); `'wait', true` returns the parsed log's `flight_ids` for `pprz_fetch`; `'tags', ["a", "b"]` tags their flights. |
| `pprz_logbook` | Table of the logbook flights the key may see, to pick numbers for `pprz_fetch` (`'all', true` adds uncertain and ground records; `'tags', "a"` only flights with that tag; column `tags`). |
| `pprz_flights` | Table of all flights (row numbers for `pprz_flight`), with the logbook `number`; flight 0 is a whole-log export. |
| `pprz_flight` | One flight ready to plot (row of `pprz_flights`, or `'number', n`), or `'whole'` for the full recording: `f.data`, `f.time`, `f.summary`, `f.logbook`, `f.aircraft`, `f.messages`, `f.title`. A flight in a whole-log export is cut from the log. |
| `pprz_plot` | Make plots by name, or every plot whose messages were logged; options `modes` (`ap`/`rc`), `range` [t0 t1], `docked`, `events` (markers: `true` or kinds such as `{'mode', 'message'}`). |
| `pprz_view` | One window: pick a flight, the time window (a range slider applied live to every plot), shading and event markers (modes, settings, checklist, messages; a text *Filter* such as `kill, ekf2` keeps only the matching ones), then tick plots (search; only the logged ones unless *Logged only* is off, then the others greyed out): a tick opens the plot as a tab, unticking closes it, so the ticks show what is open for the selected flight; *Same plots* opens for another flight the plots of the previous one. Tabs: Undock, Save PNG, Save PDF (every plot ticked for the selected flight in one PDF, one plot per page), Close. Click or drag in any time plot to move a linked cursor on all of them; below the plots are the values at the cursor and the events near it (click one to jump there). Analysis buttons: 3-D replay (follows the cursor), System ID and Effectiveness; *Compare flights…* overlays the ticked plots of several flights. |
| `pprz_compare(flights, names...)` | Overlay the same plots (by name) or signals (`'MSG.field'`) of several flights, one colour per flight. Align at takeoff (default), `'align', {'setting', name}` (first change), `{'mode', 'NAV'}` (first switch) or given times; `'range'` [t0 t1]. Also *Compare…* in `pprz_view`. |
| `pprz_replay(f, model)` | Replay a flight in 3-D with the airframe model (`3d_animation/3d_models`: Nederdrone5, RotatingWingV3, Cyclone2, picked from the aircraft name or airframe file, else a generic quadrotor): attitude, control surfaces and motor throttle from `ACTUATORS`, the track from above and height, airspeed, battery and mode. Play/pause, slider and arrow keys; also the *3-D replay* button in `pprz_view`. No toolboxes needed. |
| `pprz_sysid(f)` | Find identification experiments and measure them: `DOUBLET`/`CHIRP` runs of the sys_id module (input delay and effectiveness on the body rate; chirps also gain, phase and coherence), setting changes in flight (step metrics of `'signal', 'MSG.field'`) and RC stick steps (delay, rise time, overshoot and settling of the roll/pitch angle or yaw rate). Prints a table and plots each experiment. No toolboxes needed. |
| `pprz_effectiveness(f)` | Control effectiveness of every actuator: least squares Δω̇ = G·Δu on low-passed body rates and ESC rpm (or `ACTUATORS`); options `range`, `cutoff`, `delay`, `input`. Plots the fit per axis and G. |
| `pprz_plot(f, 'vibration')` | Accelerometer and gyro spectrograms over time with the 1× and 2× rotor frequency (mean rpm of the running ESCs), and the spectrum against rotor speed (Campbell diagram); without ESC rpm against the mean actuator command. Uses the `_SCALED` IMU messages when only those were logged. Also in `pprz_view` (IMU). |
| `pprz.Cursor(figs)` | The linked cursor for your own figures: `c.move(t)`, `c.values()`, `c.listen(@(t) ...)`; arrow keys step it. |
| `pprz.crop(d, t0, t1)` | Rows of every message between t0 and t1. |
| `pprz.actuators(d)` | `ACTUATORS` as an N×k matrix with names, whether exported by name or as `values`. |
| `pprz.esc(d)` | ESC telemetry as one row per sample per motor, the same for `ESC_TELEMETRY` (newer logs) and `ESC` (older): rpm, current, voltages, temperatures, output; stale values (age 255) NaN. |
| `pprz.wind(d)` | Wind in use, the same for `AIR_DATA` wind (newer logs, north/east/down) and `WIND_INFO_RET` (older, east/north/up with validity flags): north, east, up (the direction it blows to; NaN when not valid), speed, from (deg), source id. |
| `pprz.servo(d)` | Servo telemetry (`SERVO_TELEMETRY`) the same way: position, speed, load, current, voltage, temperature. |
| `pprz.battery(f, ...)` | Battery analysis, the same for `ENERGY` (old and new), `BAT` and `ROTORCRAFT_STATUS` vsupply: cell voltage under load and at rest, current, power, energy used and left, and per flight the energy left at landing, lowest cell, fitted internal resistance and flight time on a full battery. Cells, chemistry, capacity and alarm levels come from the airframe (`BAT_NB_CELLS`, `BAT_TYPE`, `BAT_CAPACITY`, `LOW_BAT_LEVEL`, ...) or are guessed; options `'cells'`, `'chemistry'`, `'capacity'` (mAh), `'resistance'` (mOhm), `'low'`, `'critic'`, `'catastrophic'` (V) and `'reserve'` override them. |
| `pprz.counter_steps(c, wrap)` | Increase per sample of a wrapping counter (e.g. errors in `DATALINK_REPORT`, `LINK_STATS`). |
| `pprz.enum(f, msg, field, v)` | Names of enum values, e.g. autopilot modes. |
| `pprz.modes(f, fig, 'ap')` | Shade autopilot (`ap`) or RC (`rc`) mode regions in a figure. |
| `pprz.events(f)` | What happened in a flight: mode changes, setting changes, checklist items and `INFO_MSG`, with times from takeoff. |
| `pprz.markers(f, figs)` | Draw those events as labelled lines on every time plot; click a line for its full text. Labels are laid out again after zooming; `pprz.markers(f, figs, {})` removes them. |
| `pprz.rates(d)` | Body rates p, q, r in rad/s from `IMU_GYRO`, `IMU_GYRO_SCALED` or `BODY_RATES_ACCEL`. |
| `pprz.lowpass(x, fc, fs)`, `pprz.step_info(t, y, t0, t1)`, `pprz.freq_response(u, y, fs, n)` | Zero-phase Butterworth low-pass, step response metrics and Welch frequency response, as used by `pprz_sysid`. |
| `pprz.spectrogram(t, x, n)` | Power spectral density over time (Hann windows, no toolbox). |
| `pprz.has(d, msg, ...)` | True when the messages were logged; `'AIR_DATA.wind'` also needs that field with a finite value, `'A+B'` needs both. |
| `pprz.track(f, by)` | The flown path (lat/lon and local east/north) with a value per point to colour by, and the flight plan waypoints. |
| `pprz.flight_state(f)` | The flight on one uniform time base (10 Hz, `pprz.flight_state(f, rate)` for another), for analysis that combines messages: mode and NAV block names, attitude and rates with references (deg), position and speeds, pitot and differential pressure, wing tilt and NAV schedule, battery, the stab allocation (WLS_U as % of range, at a limit, names and servo/motor from the airframe) and the wind with the pitot scale fitted on steady wing-borne flight (else the logged wind), giving the airspeed as ground velocity − wind. |
| `pprz.tilt_changes(s)` | The wing tilt changes of a tilt-wing flight (from `pprz.flight_state`) and the lag of each wing behind its setpoint (at 50 % and 90 % of the change). |
| `pprz.tilt_bins(tilt)` | Masks and labels per 10° of wing tilt; the first and last bin are open (below 0°, 90° and more). |
| `pprz.ink(ax, color)` | A line colour that stands out in MATLAB's light and dark theme: near black or white, or a stronger shade of `color` for a setpoint. Use it instead of fixed black or dark colours. |
| `pprz.round_empty_lines(fig)` | Round corners for lines without a finite point: with the chamfered corners `pprz_plot` uses, a long all-NaN line blanks the whole figure (R2025b). `pprz_plot`, `pprz_compare` and undocking in `pprz_view` call it. |
| `pprz.airframe(f, name, prefix)` | A define of the airframe in the export as numbers, a list of names or text, e.g. `pprz.airframe(f, 'ACT_FREQ', 'STABILIZATION_INDI')`. |

## Plots

Plots live in `plotters/` as `plot_xxx(f.data)` and are listed in `pprz_plots.m` (name, group, title and the
messages they need); add a plot by writing the function and one line there. `pprz.tiles(n, title)` makes the
stacked, linked time axes (`pprz.tiles([rows cols], title, spans)` a grid; give every axes in it an x label, as
axes without one count as time axes) and `pprz.series(ax, t, Y, names)` plots named columns, so every line has a name in
the cursor table. `pprz_plot()` prints the list: overview, maps coloured by height, ground speed, autopilot mode or battery (satellite background with the
flight plan waypoints, navigation circles/segments and moved waypoints; `plot_map(f, by, basemap)` for other
backgrounds), status, setting changes, navigation (flight plan block and stage), attitude, guidance and its
reference, wind, navigation sensors and GPS satellites, IMU and AHRS bias, actuators, commands, control
allocation (WLS), ESC and servo telemetry, barometers, power, battery and its discharge curve, effectiveness, rotating wing, RC, bus errors,
datalink and link statistics per node.
Group *Tilt wing*: wing tilt (front and back, setpoint, NAV schedule, actuator), a one-page tilt-wing overview
(`tiltwing_overview`), the trim at steady points against tilt with the airframe's NAV schedule (`trim_map`), tilt
actuator performance (`tilt_actuator`: tracking error, not moving while off, lag behind the setpoint, power against
airspeed), the flight envelope: airspeed against tilt for all of the flight with the time spent, pitch, actuators at a
limit and attitude error (`flight_envelope`), and the NAV pitch trim loop: schedule, offset and its steps, filtered
pitch against the band, loop state and why it froze (`pitch_trim`, CARGODRONE_PITCH_TRIM).
Group *Analysis* (combines messages through `pprz.flight_state`): a summary table per mode and NAV block
(`summary`), power and energy per km against airspeed (`power_curve`), battery internal resistance over the flight
(`battery_health`), control saturation per actuator, tilt or mode (`saturation`), the yaw acceleration the INDI
asked against what the allocation gave (G1·u), from the motors and the surfaces, and each axis falling short per tilt
or mode (`yaw_control`, WLS_V), attitude and rate tracking per mode
and tilt or airspeed (`tracking`), roll and pitch oscillations by frequency band (`oscillation`), the onboard INDI
effectiveness against the measured angular acceleration (`model_check`), pitot against ground velocity − wind with
dropouts and the angle to the flow (`airspeed_check`), NAV path, cross-track and needed airspeed (`nav_tracking`) and
turn coordination with the height lost per turn (`turns`).
Module specific messages get a plot each (group *Modules*, `module_<message>`, e.g. `pprz_plot(f, 'module_wind_estimator')`):
`plot_module` draws every numeric field with its unit from the log's own protocol, as these fields differ per firmware.
The battery plots (`plot_battery(f)`, `plot_battery_discharge(f)`) use the same analysis as the web flight page, with
the settings from the airframe; override them for one call, e.g. `plot_battery(f, 'cells', 4, 'capacity', 5000)`.

**Old and new logs.** Every plot and helper must work on logs from every pprzlink version, because old logs are
analysed next to new ones. A message or field can be missing, renamed or replaced in either direction (e.g. `ESC`
became `ESC_TELEMETRY`, `INS_EKF2_EXT` swapped its vibration metrics for EKF status, `BARO_RAW` became one message
per sensor, `WIND_INFO_RET` became the wind in `AIR_DATA` plus `WIND_RAW` per source). So: check fields with `isfield` before use and leave out panels without data; read a replaced message
through one helper that gives the same fields for both versions (`pprz.esc`, `pprz.wind`); register a plot with every message
name that can feed it (`needs` in `pprz_plots.m`; `'MESSAGE.field'` for a field that only newer logs have, `'A+B'` when it needs both). `tests/check_message_versions.m` runs the plotters on synthetic
old- and new-format messages without drawing (stand-ins in a temporary folder for the run only, the path is
restored; MATLAB: `check_message_versions` in `tests/`; Octave:
`octave-cli --eval check_message_versions` there); extend it when a message changes.

Analysis scripts in `tools/` (altitude tuning, airspeed sensor scale, takeoff distance, servo model,
rotating-wing flight envelope) work on `ac_data = f.data`. The C2C and Dronetag tools read their own file
formats. `3d_animation/` holds the airframe models of `pprz_replay`.

`tools/chirp_effectiveness(f)` estimates the INDI effectiveness of the actuators driven by `sys_id_chirp`, one
fit per chirp window (from `CHIRP`, or `'windows'`), with the airframe of the log: the chirp axes, the command
order, the command → servo mapping and the onboard actuator model. It prints a table per window (wing tilt,
values, onboard `EFF_MAT_STAB`, R²), says per command and axis whether the value is identified, and gives the
`G1_*` lines for the airframe; see its help for the rules.

## File format (format 5)

Load a file directly with `s = load('x.mat').s`. Times are log time unless noted:

```
s
├─ info                exporter_version, created_utc, scope (flight/flights/log), margin_s
├─ log                 name, sha256, type, time0_utc, time0_posix, warnings, unparsed (t, lines)
├─ messages.<MSG>      name, class, id, fields, types, units, raw_units, coef, enums.<field>
└─ aircraft(i)         only aircraft with an exported flight in a flight export
   ├─ id, name         AC_ID and the name in the log
   ├─ version          number, desc, sha1, build_time_utc, mcu_uid ('' when not sent)
   ├─ crew             pic, pac, gcs, goal (as written in the log, no account details)
   ├─ simulation       assessed, detected, evidence
   ├─ settings
   │  ├─ list          table: index, var, shortname, unit, parent
   │  ├─ values.<name> t, value       (every DL_VALUE report over the whole log)
   │  └─ changes       table: t, index, name, from, to, in_flight
   ├─ checklist
   │  ├─ items         table: t, item, answer, message
   │  └─ answers.<key> last answer per logged key
   ├─ config
   │  ├─ xml           airframe, flight_plan, settings, radio, telemetry
   │  ├─ flight_plan   name, lat0, lon0, blocks (cur_block + 1), stages (table: block, stage, name),
   │  │                waypoints.<NAME> (index, name, lat, lon, alt)
   │  └─ actuators     servo names of the airframe
   ├─ data, unparsed   whole-log export only
   └─ flights(k)
      ├─ index         the parser's flight number of that aircraft
      ├─ time          takeoff_utc, landing_utc, takeoff_posix, offset_s (log time of takeoff), window_s
      │                (from takeoff), start_s / end_s (log time, to slice a whole-log export)
      ├─ summary       duration, distance, range, positions, battery, landed, verdict, reasons
      ├─ logbook       the flight as the logbook shows it (empty fields when exported without the logbook):
      │                number (flight number, pprz_fetch), comment, goal, pic, pac, gcs (linked people),
      │                project, operator, category, authorisation, takeoff_place, landing_place, indoor,
      │                recordings (flight_id, log_id, log_type, log_name, this: e.g. the GCS log of an SD flight),
      │                other_setting_changes (t, index, name, from, to, log) and other_messages (t, text, log):
      │                those of the other recordings, not already in this log, on this log's time (s); in a
      │                flight export only from 10 s before takeoff to 10 s after landing, in a whole log all
      └─ data, unparsed  flight exports only; t = 0 at takeoff
```

`data.<MSG>` holds the time `t` [s] and one column per field. A field with `alt_unit_coef` is stored converted
(e.g. deg, double) under its own name; the logged value is `value / s.messages.<MSG>.coef(k)` in `raw_units`.
Other types: `uint*` uint32, `int*` int32, float double, arrays N×k double padded with NaN (empty when never
reported), text cellstr. Enum
fields stay numeric (`s.messages.<MSG>.enums.<field>{v + 1}` names value v). `ACTUATORS` stores each actuator as its
own column (`ACTUATORS.FRONT_MOT`) when the airframe lists as many servos, else `values` (N×k). MATLAB keywords
get a trailing `_`. Rows that do not match the protocol are in `unparsed` and counted in `s.log.warnings`.
Module specific messages (`MODULE_SPECIFIC`, `MODULE_SPECIFIC_UP`) are also decoded with the module's message in
the log's own protocol (classes `module_telemetry` / `module_datalink`, message id = `module_id`) into
`data.<MODULE>` and `data.<MODULE>_UP`; the carrier rows stay as they are, undecodable ones are counted in the warnings.

Example: `s = load('x.mat').s; a = s.aircraft(1); f = a.flights(3); act = f.data.ACTUATORS;`
`plot(act.t, act.FRONT_MOT); a.settings.values.guidance_h_gains_p.value; a.config.flight_plan.waypoints.HOME.lat`.
