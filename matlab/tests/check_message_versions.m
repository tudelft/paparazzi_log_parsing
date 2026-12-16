function failures = check_message_versions()
%CHECK_MESSAGE_VERSIONS Run the plotters and helpers on synthetic messages in their old and new pprzlink form.
%   failures = check_message_versions()   in MATLAB or Octave (octave-cli --eval check_message_versions)
%   Logs from every pprzlink version are analysed side by side, so a plot must work whether a message is in its
%   old form, its new form or missing. Drawing functions are replaced by stand-ins (tests/stubs) that check what
%   is passed and draw nothing, so this runs without a display. The stand-ins are written to a temporary folder for
%   the run only and the path is restored afterwards. Add the old and new form here when a message changes.
    here = fileparts(mfilename('fullpath'));
    root = fileparts(here);
    saved = path;
    stubs = write_stubs();  % in a temporary folder: never on the path outside this test (genpath('matlab'))
    cleanup = onCleanup(@() restore(saved, stubs));
    addpath(root, fullfile(root, 'plotters'));
    addpath(stubs);  % first on the path, before MATLAB's own plot, figure, ...
    global PPRZ_TEST_LINES %#ok<GVMIS>
    failures = 0;
    n = 50;
    t = (0:n - 1)' * 0.1;

    % ESC: one message per motor (ESC) and one message with arrays per actuator (ESC_TELEMETRY)
    old.ESC = struct('t', repelem(t, 2), 'motor_id', repmat([0; 1], n, 1), 'rpm', 3000 + rand(2 * n, 1), ...
        'amps', rand(2 * n, 1), 'bat_volts', 16 * ones(2 * n, 1), 'motor_volts', 15 * ones(2 * n, 1), ...
        'temperature', 40 * ones(2 * n, 1), 'temperature_dev', 35 * ones(2 * n, 1), 'power', 10 * ones(2 * n, 1), ...
        'energy', zeros(2 * n, 1), 'node_id', zeros(2 * n, 1));
    new.ESC_TELEMETRY = struct('t', t, 'idx', repmat([0 1 2], n, 1), 'age', [zeros(n, 2), 2.55 * ones(n, 1)], ...
        'rpm', 4000 + rand(n, 3), 'current', rand(n, 3), 'voltage', 16 * ones(n, 3), 'temperature', 40 * ones(n, 3), ...
        'motor_temperature', 60 * ones(n, 3), 'output', 50 * ones(n, 3), 'errors', zeros(n, 3));
    failures = failures + check('pprz.esc', @() esc_fields(old, new, n));
    failures = failures + check('plot_esc ESC', @() plot_esc(old), 14);
    failures = failures + check('plot_esc ESC_TELEMETRY', @() plot_esc(new), 12);  % motor 2 stale: left out
    gyro = struct('t', t, 'gp', randn(n, 1), 'gq', randn(n, 1), 'gr', randn(n, 1));
    d = old; d.IMU_GYRO = gyro;
    failures = failures + check('pprz_effectiveness ESC', @() pprz_effectiveness(struct('data', d, 'title', 'x'), ...
        'input', 'rpm', 'plot', false));
    d = new; d.IMU_GYRO = gyro;
    failures = failures + check('pprz_effectiveness ESC_TELEMETRY', @() pprz_effectiveness(struct('data', d, ...
        'title', 'x'), 'input', 'rpm', 'plot', false));
    m = 2000;
    imu = struct('t', (0:m - 1)' / 500, 'ax', randn(m, 1), 'ay', randn(m, 1), 'az', randn(m, 1));
    for src = {old, new}
        d = src{1};
        d.IMU_ACCEL = imu;
        names = fieldnames(src{1});
        failures = failures + check(['plot_vibration ' names{1}], @() plot_vibration(struct('data', d, 'title', 'x')), ...
            [], '1× rotor');
    end

    % SERVO_TELEMETRY (newer logs only)
    sv.SERVO_TELEMETRY = struct('t', t, 'idx', repmat([4 5], n, 1), 'age', zeros(n, 2), 'position', 0.1 * ones(n, 2), ...
        'speed', zeros(n, 2), 'force', ones(n, 2), 'current', ones(n, 2), 'voltage', 7.4 * ones(n, 2), ...
        'temperature', 30 * ones(n, 2), 'errors', zeros(n, 2));
    failures = failures + check('plot_servo', @() plot_servo(sv), 10);

    % EFF_SCHEDULING_CARGODRONE (tilt wing): older logs have actuator force and speed, newer ones the actuator
    % command and status instead (plus the NAV tilt schedule in CARGODRONE_PITCH_TRIM)
    tilt = struct('t', t, 'front_deg', 80 * ones(n, 1), 'front_sp', 80 * ones(n, 1), 'front_mm', 30 * ones(n, 1), ...
        'front_power', zeros(n, 1), 'back_deg', 85 * ones(n, 1), 'back_sp', 85 * ones(n, 1), 'back_mm', 32 * ones(n, 1), ...
        'back_power', zeros(n, 1));
    wt_old.EFF_SCHEDULING_CARGODRONE = tilt;
    for w = {'front', 'back'}
        wt_old.EFF_SCHEDULING_CARGODRONE.([w{1} '_force']) = zeros(n, 1);
        wt_old.EFF_SCHEDULING_CARGODRONE.([w{1} '_speed']) = zeros(n, 1);
    end
    wt_new.EFF_SCHEDULING_CARGODRONE = tilt;
    for w = {'front', 'back'}
        wt_new.EFF_SCHEDULING_CARGODRONE.([w{1} '_cmd_mm']) = 30 * ones(n, 1);
        wt_new.EFF_SCHEDULING_CARGODRONE.([w{1} '_status']) = repmat(uint32(4), n, 1);
    end
    wt_new.CARGODRONE_PITCH_TRIM = struct('t', t, 'tilt_sched', 40 * ones(n, 1));
    failures = failures + check('plot_wing_tilt older', @() plot_wing_tilt(wt_old), [], 'Front force');
    failures = failures + check('plot_wing_tilt newer', @() plot_wing_tilt(wt_new), [], 'NAV schedule');

    % Unreported measurements are exported as 0-by-0 arrays, even with valid idx and position samples.
    sv_empty = sv;
    for fld = {'age', 'speed', 'force', 'current', 'voltage', 'temperature', 'errors'}
        sv_empty.SERVO_TELEMETRY.(fld{1}) = [];
    end
    new_empty = new;
    new_empty.ESC_TELEMETRY.current = [];
    failures = failures + check('empty telemetry arrays', @() empty_telemetry_fields(sv_empty, new_empty, n));
    failures = failures + check('plot_servo empty arrays', @() plot_servo(sv_empty), 2);
    failures = failures + check('plot_servo single sample', @() plot_servo(pprz.crop(sv_empty, 0, 0)), 2);
    failures = failures + check('plot_esc empty arrays', @() plot_esc(new_empty), 10);

    % INS_EKF2_EXT: vibration metrics (older) or EKF2 status (newer)
    ek.INS_EKF2 = struct('t', t, 'innov_mag', rand(n, 1), 'innov_vel', rand(n, 1));
    ekold = ek;
    ekold.INS_EKF2_EXT = struct('t', t, 'gps_drift_h', rand(n, 1), 'gps_drift_v', rand(n, 1), ...
        'gps_drift_h_filt', rand(n, 1), 'gps_drift_blocked', zeros(n, 1), 'gyro_vibe_coning', rand(n, 1), ...
        'gyro_vibe_hf', rand(n, 1), 'accel_vibe_hf', rand(n, 1));
    eknew = ek;
    eknew.INS_EKF2_EXT = struct('t', t, 'gps_drift_h', rand(n, 1), 'gps_drift_v', rand(n, 1), ...
        'gps_drift_h_filt', rand(n, 1), 'gps_drift_blocked', zeros(n, 1), 'control_mode_upper', zeros(n, 1), ...
        'pos_acc_h', rand(n, 1), 'pos_acc_v', rand(n, 1), 'vel_acc_h', rand(n, 1), 'vel_acc_v', rand(n, 1), ...
        'hagl', NaN(n, 1), 'baro_bias', rand(n, 1), 'gnss_hgt_bias', rand(n, 1), 'yaw_gsf', rand(n, 1), ...
        'yaw_gsf_std', 0.1 * ones(n, 1), 'mag_inclination', 67 * ones(n, 1), 'mag_inclination_ref', 67.2 * ones(n, 1), ...
        'mag_strength', 0.49 * ones(n, 1), 'mag_strength_ref', 0.5 * ones(n, 1));
    failures = failures + check('plot_ekf2 without INS_EKF2_EXT', @() plot_ekf2(ek), 2);
    failures = failures + check('plot_ekf2 older INS_EKF2_EXT', @() plot_ekf2(ekold), 8);
    failures = failures + check('plot_ekf2 newer INS_EKF2_EXT', @() plot_ekf2(eknew), 18);

    % DATALINK_REPORT without and with uplink errors; LINK_STATS (newer logs only)
    dl.DATALINK_REPORT = struct('t', t, 'uplink_lost_time', zeros(n, 1), 'uplink_nb_msgs', (1:n)', ...
        'downlink_nb_msgs', (1:n)', 'downlink_rate', 1000 * ones(n, 1), 'uplink_rate', 5 * ones(n, 1), ...
        'downlink_ovrn', zeros(n, 1));
    dlnew = dl;
    dlnew.DATALINK_REPORT.uplink_err = mod((0:n - 1)' * 7, 256);
    dlnew.DATALINK_REPORT.uplink_ovrn = zeros(n, 1);
    failures = failures + check('plot_datalink older', @() plot_datalink(dl), 3);
    failures = failures + check('plot_datalink newer', @() plot_datalink(dlnew), 5);
    failures = failures + check('pprz.counter_steps', @() assert(isequal(pprz.counter_steps([250 254 3 3 10], 256)', ...
        [0 4 5 0 7])));
    ls.LINK_STATS = struct('t', [t; t], 'hop', [zeros(n, 1); ones(n, 1)], 'uptime', [t; t], ...
        'down_rx_err', [zeros(n, 1); (1:n)'], 'up_rx_err', zeros(2 * n, 1), 'down_tx_err', zeros(2 * n, 1), ...
        'up_tx_err', zeros(2 * n, 1), 'down_max_gap', 100 * ones(2 * n, 1), 'up_max_gap', 200 * ones(2 * n, 1), ...
        'rssi', [127 * ones(n, 1); -70 * ones(n, 1)], 'rssi_ac', -75 * ones(2 * n, 1), ...
        'battery', [255 * ones(n, 1); 80 * ones(n, 1)], 'temperature', 127 * ones(2 * n, 1));
    failures = failures + check('plot_link_stats', @() plot_link_stats(ls));

    % AIR_DATA without and with sensor ids; BARO_RAW as abs/diff (older) or per sensor (newer)
    ba.AIR_DATA = struct('t', t, 'pressure', 101325 * ones(n, 1), 'diff_p', zeros(n, 1), 'temp', 20 * ones(n, 1), ...
        'qnh', 1013 * ones(n, 1), 'amsl_baro', 10 * ones(n, 1), 'airspeed', zeros(n, 1), 'tas', zeros(n, 1));
    baold = ba;
    baold.BARO_RAW = struct('t', t, 'abs', 101300 * ones(n, 1), 'diff', zeros(n, 1));
    banew = ba;
    banew.AIR_DATA.baro_id = ones(n, 1);
    banew.AIR_DATA.airspeed_id = zeros(n, 1);
    banew.BARO_RAW = struct('t', [t; t], 'sensor_id', [ones(n, 1); 2 * ones(n, 1)], 'raw', 101300 * ones(2 * n, 1), ...
        'pressure', 101320 * ones(2 * n, 1), 'offset', 20 * ones(2 * n, 1), 'temperature', [25 * ones(n, 1); NaN(n, 1)]);
    failures = failures + check('plot_baro AIR_DATA only', @() plot_baro(ba), 2);
    failures = failures + check('plot_baro older BARO_RAW', @() plot_baro(baold), 3);
    failures = failures + check('plot_baro newer BARO_RAW', @() plot_baro(banew), 10);
    failures = failures + check('plot_airspeed', @() plot_airspeed(banew), 1);

    % Wind: WIND_INFO_RET (east/north/up with flags) in older logs; AIR_DATA wind (north/east/down, NaN if unknown,
    % wind_id) and WIND_RAW per source (when logged) in newer ones
    wold = ba;
    wold.WIND_INFO_RET = struct('t', t, 'flags', 7 * ones(n, 1), 'east', -4 * ones(n, 1), 'north', 3 * ones(n, 1), ...
        'up', 0.5 * ones(n, 1), 'airspeed', 12 * ones(n, 1), 'temp', 15 * ones(n, 1));
    wnew = banew;
    wnew.AIR_DATA.wind = [repmat([3 -4 -0.5], n - 5, 1); nan(5, 3)];
    wnew.AIR_DATA.wind_id = [3 * ones(n - 5, 1); zeros(5, 1)];
    wraw = wnew;
    wraw.WIND_RAW = struct('t', [t; t], 'sensor_id', [3 * ones(n, 1); 4 * ones(n, 1)], 'wind', repmat([3 -4 -0.5], 2 * n, 1));
    wnan = banew;
    wnan.AIR_DATA.wind = nan(n, 3);
    failures = failures + check('pprz.has AIR_DATA.wind', @() assert(pprz.has(wnew, 'AIR_DATA.wind') ...
        && ~pprz.has(ba, 'AIR_DATA.wind') && ~pprz.has(wnan, 'AIR_DATA.wind') && pprz.has(wnan, 'AIR_DATA')));
    failures = failures + check('pprz.wind', @() wind_forms(wold, wnew));
    failures = failures + check('plot_wind WIND_INFO_RET', @() plot_wind(wold), 7);
    failures = failures + check('plot_wind AIR_DATA', @() plot_wind(wnew), 7, 'Wind source in use');
    failures = failures + check('plot_wind AIR_DATA and WIND_RAW', @() plot_wind(wraw), 9, 'Source 4 (WIND_RAW)');

    % Battery: ENERGY with current (since 2018) or amps (before; the export already converted its units), the
    % fixed-wing BAT, or only ROTORCRAFT_STATUS vsupply; settings from the airframe, else guessed
    [bnew, bold, bstatus] = battery_forms();
    af = ['<airframe><section name="BAT"><define name="BAT_NB_CELLS" value="4"/>' ...
        '<define name="BAT_CAPACITY" value="5.5" unit="Ah"/><define name="LOW_BAT_LEVEL" value="14.4"/></section></airframe>'];
    fb = struct('data', bnew, 'title', 'x', 'summary', struct('duration_s', 550), ...
        'aircraft', struct('config', struct('xml', struct('airframe', af))));
    failures = failures + check('pprz.battery', @() battery_fields(fb, bold, bstatus));
    failures = failures + check('plot_battery ENERGY current', @() plot_battery(fb), 9, 'Cell at rest');
    failures = failures + check('plot_battery ENERGY amps', @() plot_battery(struct('data', bold, 'title', 'x')), 9);
    failures = failures + check('plot_battery vsupply only', @() plot_battery(struct('data', bstatus, 'title', 'x')), 7);
    failures = failures + check('plot_battery_discharge', @() plot_battery_discharge(fb), 6, 'Discharge curve (at rest)');
    failures = failures + check('plot_battery_discharge without current', ...
        @() plot_battery_discharge(struct('data', bstatus, 'title', 'x')), 0);
    failures = failures + check('plot_battery without battery', @() plot_battery(struct('data', ek, 'title', 'x')), 0);

    list = pprz_plots();
    failures = failures + check('pprz_plots', @() assert(all(ismember({'esc', 'servo', 'baro', 'link_stats', 'ekf2'}, ...
        {list.name}))));

    % Module specific messages (newer logs only): fields from the log's own protocol, one plot per module
    md.FOO = struct('t', t, 'position', (1:n)', 'cg', rand(n, 3), 'state', {repmat({'A'}, n, 1)}, 'mode', ones(n, 1));
    md.FOO_UP = struct('t', t(1:3), 'mass', [1; 2; 3]);
    fm = struct('data', md, 'title', 'x', 'messages', struct( ...
        'FOO', struct('class', 'module_telemetry', 'fields', {{'position', 'cg', 'state', 'mode'}}, ...
            'units', {{'', 'm', '', ''}}, 'enums', struct('mode', {{'OFF', 'ON'}})), ...
        'FOO_UP', struct('class', 'module_datalink', 'fields', {{'mass'}}, 'units', {{'kg'}}), ...
        'ATTITUDE', struct('class', 'telemetry', 'fields', {{'phi'}}, 'units', {{'rad'}})));
    failures = failures + check('plot_module', @() plot_module(md, fm, 'FOO'), 5, 'cg(3)');
    failures = failures + check('plot_module uplink', @() plot_module(md, fm, 'FOO_UP'), 1, 'mass');
    mlist = pprz_plots(fm);
    failures = failures + check('pprz_plots modules', @() assert(isequal(setdiff({mlist.name}, {list.name}), ...
        {'module_foo', 'module_foo_up'})));
    fprintf('%d failure(s)\n', failures);
end

function wind_forms(old, new)
    % both forms give the same wind: 5 m/s from 126.9 deg, 0.5 m/s up
    for w = [pprz.wind(old), pprz.wind(new)]
        assert(abs(w.speed(1) - 5) < 1e-9 && abs(w.from(1) - 126.87) < 0.01 && abs(w.up(1) - 0.5) < 1e-9);
    end
    w = pprz.wind(new);
    assert(strcmp(w.source, 'AIR_DATA') && isnan(w.speed(end)) && w.id(1) == 3 && all(isnan(w.airspeed)));
    w = pprz.wind(old);
    assert(strcmp(w.source, 'WIND_INFO_RET') && w.airspeed(1) == 12 && all(isnan(w.id)));
end

function failed = check(name, fn, lines, expect)
    % fn must run; with lines, draw that many lines; with expect, draw a line of that name
    global PPRZ_TEST_LINES %#ok<GVMIS>
    PPRZ_TEST_LINES = {};
    failed = 1;
    try
        fn();
        if nargin > 2 && ~isempty(lines) && numel(PPRZ_TEST_LINES) ~= lines
            error('drew %d lines, expected %d', numel(PPRZ_TEST_LINES), lines);
        end
        if nargin > 3 && ~any(strcmp(PPRZ_TEST_LINES, expect))
            error('no line named %s', expect);
        end
        fprintf('ok   %s\n', name);
        failed = 0;
    catch err
        fprintf('FAIL %s: %s\n', name, err.message);
    end
end

function [new, old, status] = battery_forms()
    % a 4S LiPo, 0.008 Ohm per cell, 10 min at 20-35 A
    t = (0:0.5:599.5)';
    curve = [3.27 3.61 3.69 3.71 3.73 3.75 3.77 3.79 3.80 3.82 3.84 3.85 3.87 3.91 3.95 3.98 4.02 4.08 4.11 4.15 4.20]';
    amps = 20 + 15 * (mod(t, 40) < 10);
    amps(t < 20 | t > 580) = 0.5;
    used = [0; cumsum(amps(1:end - 1) * 0.5 / 3600)];
    volts = 4 * (interp1((0:20)' / 20, curve, 1 - used / 5.5) - 0.008 * amps);
    new.ENERGY = struct('t', t, 'throttle', 50 * ones(size(t)), 'voltage', volts, 'current', amps, ...
        'power', volts .* amps, 'avg_power', volts .* amps, 'charge', used, 'energy', used * 15);
    old.ENERGY = struct('t', t, 'throttle', 5000 * ones(size(t)), 'voltage', volts, 'amps', amps, ...
        'flight_time', round(t), 'kill_auto_throttle', zeros(size(t)), 'block_time', round(t), ...
        'stage_time', round(t), 'energy', round(used * 1000));
    status.ROTORCRAFT_STATUS = struct('t', t, 'ap_mode', 13 * ones(size(t)), 'vsupply', volts);
end

function battery_fields(f, old, status)
    b = pprz.battery(f);
    s = b.settings;
    assert(s.cells == 4 && strcmp(s.chemistry, 'lipo') && s.capacity_mah == 5500 && s.low_v == 14.4);
    assert(~s.guessed.cells && s.guessed.chemistry && ~s.guessed.low_v && s.guessed.critic_v && s.critic_v == 13);
    assert(b.resistance_fitted && abs(b.resistance_mohm - 8) < 0.5, 'R fitted: %g mOhm', b.resistance_mohm);
    assert(abs(b.used_mah - 1000 * sum(f.data.ENERGY.current(f.data.ENERGY.t <= 550)) * 0.5 / 3600) < 30);
    assert(b.left_at_landing > 0.3 && b.left_at_landing < 0.75 && ~isempty(b.full_battery_min));
    assert(strcmp(b.label, '4S LiPo, 5500 mAh'));
    b = pprz.battery(f, 'capacity', 6000, 'cells', 4);
    assert(b.settings.capacity_mah == 6000);
    o = pprz.battery(struct('data', old));   % no airframe: guessed
    assert(o.settings.cells == 4 && o.settings.guessed.cells && isempty(o.settings.capacity_mah));
    assert(abs(o.used_wh - b.used_wh) / b.used_wh < 0.1 && ~isempty(o.curve_wh) && isempty(o.full_battery_min));
    v = pprz.battery(status);
    assert(numel(v.t) == numel(status.ROTORCRAFT_STATUS.t) && all(isnan(v.current)) && isempty(v.used_wh));
    e = pprz.battery(struct());
    assert(isempty(e.t));
end

function esc_fields(old, new, n)
    e = pprz.esc(old);
    assert(strcmp(e.source, 'ESC') && numel(e.t) == 2 * n && all(e.voltage == 15) && all(e.supply_voltage == 16));
    e = pprz.esc(new);
    assert(strcmp(e.source, 'ESC_TELEMETRY') && numel(e.t) == 3 * n && issorted(e.t));
    assert(all(isnan(e.rpm(e.id == 2))), 'a value with age 255 must be NaN');
    assert(all(isnan(e.supply_voltage)));
    e = pprz.esc(struct());
    assert(isempty(e.t));
    one.ESC_TELEMETRY = struct('t', (0:n - 1) * 0.1, 'idx', zeros(1, n), 'rpm', 1000 * ones(1, n), 'current', ones(1, n));
    e = pprz.esc(one);  % a single actuator can come out as rows
    assert(numel(e.t) == n && all(e.rpm == 1000));
    s = pprz.servo(old);
    assert(isempty(s.t));
end

function empty_telemetry_fields(sv, esc, n)
    s = pprz.servo(sv);
    assert(numel(s.t) == 2 * n && all(s.position == 0.1));
    assert(isequal(s.t, repelem(sv.SERVO_TELEMETRY.t, 2)));
    assert(isequal(s.id, repmat([4; 5], n, 1)));
    for fld = {'speed', 'force', 'current', 'voltage', 'temperature', 'errors'}
        assert(all(isnan(s.(fld{1}))), 'unreported values must be NaN');
    end
    s = pprz.servo(pprz.crop(sv, 0, 0));
    assert(isequal(s.id, [4; 5]) && isequal(s.t, [0; 0]));
    assert(isequal(s.position, [0.1; 0.1]));
    assert(isequaln(s.current, [NaN; NaN]));
    e = pprz.esc(esc);
    assert(numel(e.t) == 3 * n && all(isnan(e.current)));
    assert(isequal(e.rpm(e.id == 0), esc.ESC_TELEMETRY.rpm(:, 1)));
    assert(all(isnan(e.rpm(e.id == 2))), 'stale values must still be NaN');
    e = pprz.esc(pprz.crop(esc, 0, 0));
    assert(isequal(e.id, [0; 1; 2]) && isnan(e.rpm(3)));
end

function folder = write_stubs()
    % Drawing stand-ins: check what a plotter passes (record_line), draw nothing.
    files.axis = {
        'function varargout = axis(varargin)'
        '%AXIS Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.caxis = {
        'function varargout = caxis(varargin)'
        '%CAXIS Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.clim = {
        'function varargout = clim(varargin)'
        '%CLIM Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.close = {
        'function varargout = close(varargin)'
        '%CLOSE Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.colorbar = {
        'function varargout = colorbar(varargin)'
        '%COLORBAR Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.colormap = {
        'function varargout = colormap(varargin)'
        '%COLORMAP Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.figure = {
        'function varargout = figure(varargin)'
        '%FIGURE Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.gobjects = {
        'function g = gobjects(varargin)'
        '%GOBJECTS Test stand-in (Octave has none).'
        '    g = zeros(varargin{:});'
        'end'
        };
    files.grid = {
        'function varargout = grid(varargin)'
        '%GRID Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.hold = {
        'function varargout = hold(varargin)'
        '%HOLD Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.imagesc = {
        'function varargout = imagesc(varargin)'
        '%IMAGESC Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.legend = {
        'function varargout = legend(varargin)'
        '%LEGEND Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.linkaxes = {
        'function varargout = linkaxes(varargin)'
        '%LINKAXES Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.parula = {
        'function c = parula(n)'
        '%PARULA Test stand-in (Octave has none).'
        '    if nargin < 1'
        '        n = 64;'
        '    end'
        '    c = zeros(n, 3);'
        'end'
        };
    files.patch = {
        'function h = patch(varargin)'
        '%PATCH Test stand-in (tests/check_message_versions): draws nothing.'
        '    h = 1;'
        'end'
        };
    files.text = {
        'function h = text(varargin)'
        '%TEXT Test stand-in (tests/check_message_versions): draws nothing.'
        '    h = 1;'
        'end'
        };
    files.plot = {
        'function h = plot(varargin)'
        '%PLOT Test stand-in (tests/check_message_versions): checks the series a plotter passes, draws nothing.'
        '    h = record_line(''plot'', varargin{:});'
        'end'
        };
    files.record_line = {
        'function h = record_line(fn, ax, x, y, varargin)'
        '%RECORD_LINE Test stand-in helper: check one line (fn(ax, t, values, ...)) and remember its name.'
        '    global PPRZ_TEST_LINES'
        '    if nargin < 4 || ischar(y)'
        '        error(''%s: expected %s(ax, t, values, ...)'', fn, fn);'
        '    end'
        '    if ~(isnumeric(y) || islogical(y))'
        '        error(''%s: values are %s'', fn, class(y));'
        '    end'
        '    if numel(x) ~= size(y, 1) && numel(x) ~= numel(y)'
        '        error(''%s: %d times but %d values'', fn, numel(x), numel(y));'
        '    end'
        '    name = ''-'';'
        '    k = find(strcmp(varargin, ''DisplayName''), 1);'
        '    if ~isempty(k)'
        '        name = varargin{k + 1};'
        '    end'
        '    PPRZ_TEST_LINES{end + 1} = name;'
        '    h = 1;'
        'end'
        };
    files.semilogy = {
        'function h = semilogy(varargin)'
        '%SEMILOGY Test stand-in (tests/check_message_versions): checks the series a plotter passes, draws nothing.'
        '    h = record_line(''semilogy'', varargin{:});'
        'end'
        };
    files.set = {
        'function varargout = set(varargin)'
        '%SET Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.stairs = {
        'function h = stairs(varargin)'
        '%STAIRS Test stand-in (tests/check_message_versions): checks the series a plotter passes, draws nothing.'
        '    h = record_line(''stairs'', varargin{:});'
        'end'
        };
    files.subplot = {
        'function ax = subplot(varargin)'
        '%SUBPLOT Test stand-in: an axes number, draws nothing.'
        '    ax = varargin{end}(1);'
        'end'
        };
    files.tiledlayout = {
        'function varargout = tiledlayout(varargin) %#ok<STOUT>'
        '%TILEDLAYOUT Test stand-in: fail, so pprz.tiles uses subplot.'
        '    error(''no tiledlayout in the tests'');'
        'end'
        };
    files.title = {
        'function varargout = title(varargin)'
        '%TITLE Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.xlabel = {
        'function varargout = xlabel(varargin)'
        '%XLABEL Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.xlim = {
        'function varargout = xlim(varargin)'
        '%XLIM Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.ylabel = {
        'function varargout = ylabel(varargin)'
        '%YLABEL Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.yyaxis = {
        'function varargout = yyaxis(varargin)'
        '%YYAXIS Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    files.ylim = {
        'function varargout = ylim(varargin)'
        '%YLIM Test stand-in (tests/check_message_versions): draws nothing.'
        '    varargout = repmat({1}, 1, nargout);'
        'end'
        };
    folder = tempname;
    mkdir(folder);
    for name = fieldnames(files)'
        fid = fopen(fullfile(folder, [name{1} '.m']), 'w');
        fprintf(fid, '%s\n', files.(name{1}){:});
        fclose(fid);
    end
end

function restore(saved, stubs)
    path(saved);
    rmdir(stubs, 's');
end
