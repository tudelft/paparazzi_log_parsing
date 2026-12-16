function s = flight_state(f, rate)
%FLIGHT_STATE The state of a flight on one uniform time base, for analysis plots that combine messages.
%   s = pprz.flight_state(f)        f from pprz_flight (or a data struct, then without names); 10 Hz
%   s = pprz.flight_state(f, 25)    another rate [Hz]
%   Faster messages are averaged over one sample before they are resampled. Signals that were not logged are
%   NaN (has.<name> says which were). Angles in deg, rates in deg/s, speeds in m/s:
%     t, rate, airborne (ROTORCRAFT_STATUS.ap_in_flight, else from takeoff to landing, else all)
%     mode (autopilot mode), mode_name (its name per sample), block (NAV block), block_name (flight plan name)
%     phi, theta, psi and phi_ref, theta_ref, psi_ref (STAB_ATTITUDE att / att_ref, else ROTORCRAFT_FP without
%       references); psi_cont (heading without the ±180 jumps); p, q, r and p_ref, q_ref, r_ref (STAB_ATTITUDE)
%     north, east, up, vnorth, veast, vup, gs (ground speed) (ROTORCRAFT_FP)
%     pitot (AIR_DATA.airspeed, else AIRSPEED_RAW.airspeed), diff_p [Pa] (AIRSPEED_RAW.diffPress, else AIR_DATA)
%     wind: north, east (the direction it blows to), speed, from [deg], k_pitot, source and fit_s. The wind and
%       the pitot scale are fitted on steady wing-borne flight (|roll| < 6°, |pitch| < 10°, pitot > 9 m/s and, for
%       a tilt wing, mean tilt < 45°) from ground velocity = k_pitot·pitot·(heading) + wind, when that flight is
%       at least 20 s long and covers more than one heading. Else the logged wind (pprz.wind) with k_pitot 1,
%       else no wind (source 'none').
%     vair: horizontal airspeed |ground velocity − wind| (with no sideslip assumed in the fit)
%     tilt_front, tilt_back, tilt (mean of both), tilt_front_sp, tilt_back_sp, tilt_sp, tilt_sched
%       (EFF_SCHEDULING_CARGODRONE, CARGODRONE_PITCH_TRIM.tilt_sched)
%     voltage, current, power (pprz.battery: ENERGY, BAT or ROTORCRAFT_STATUS)
%     u (WLS_U of the stab loop, % of the range: motors 0..100, servos −100..100), u_sat (at a limit),
%       u_names and u_servo (from the airframe: STABILIZATION_INDI COMMANDS and ACT_IS_SERVO, else u1.. and
%       servos where the lower limit is negative)
%     schedule: speed and deg of the airframe's tilt schedule (SCHED_SPEED, SCHED_DEG), empty when not set
    if nargin < 2
        rate = 10;
    end
    if isfield(f, 'data')
        d = f.data;
    else
        d = f;
        f = struct('data', d);
    end
    s = struct('rate', rate);
    s.has = struct();
    span = time_span(d);
    s.t = (ceil(span(1) * rate) / rate:1 / rate:span(2))';
    t = s.t;
    n = numel(t);
    nan_ = nan(n, 1);

    % Mode, NAV block and when the aircraft flies
    s.mode = nan_;
    s.mode_name = repmat({''}, n, 1);
    s.has.mode = pprz.has(d, 'ROTORCRAFT_STATUS.ap_mode');
    if s.has.mode
        m = d.ROTORCRAFT_STATUS;
        s.mode = held(m.t, m.ap_mode, t);
        values = unique(s.mode(isfinite(s.mode)));
        names = enum_names(f, 'ROTORCRAFT_STATUS', 'ap_mode', values);
        for k = 1:numel(values)
            s.mode_name(s.mode == values(k)) = names(k);
        end
    end
    s.block = nan_;
    s.block_name = repmat({''}, n, 1);
    if pprz.has(d, 'ROTORCRAFT_NAV_STATUS.cur_block')
        m = d.ROTORCRAFT_NAV_STATUS;
        s.block = held(m.t, m.cur_block, t);
        names = block_names(f);
        for b = reshape(unique(s.block(isfinite(s.block))), 1, [])
            name = sprintf('block %d', b);
            if b + 1 <= numel(names)
                name = names{b + 1};
            end
            s.block_name(s.block == b) = {name};
        end
    end
    s.airborne = true(n, 1);
    if pprz.has(d, 'ROTORCRAFT_STATUS.ap_in_flight')
        s.airborne = held(d.ROTORCRAFT_STATUS.t, d.ROTORCRAFT_STATUS.ap_in_flight, t) > 0;
    elseif isfield(f, 'summary') && isfield(f.summary, 'duration_s') && isfinite(f.summary.duration_s)
        s.airborne = t >= 0 & t <= f.summary.duration_s;
    end

    % Attitude and rates
    att = {'phi', 'theta', 'psi'};
    rates = {'p', 'q', 'r'};
    for k = 1:3
        s.(att{k}) = nan_;
        s.([att{k} '_ref']) = nan_;
        s.(rates{k}) = nan_;
        s.([rates{k} '_ref']) = nan_;
    end
    s.has.att_ref = false;
    s.has.rate_ref = false;
    if pprz.has(d, 'STAB_ATTITUDE.att')
        m = d.STAB_ATTITUDE;
        a = to_deg(f, 'STAB_ATTITUDE', 'att', double(m.att));
        a(:, 3) = unwrap_deg(a(:, 3));
        a = smooth_to(m.t, a, t);
        for k = 1:3
            s.(att{k}) = a(:, k);
        end
        if isfield(m, 'att_ref') && size(m.att_ref, 2) >= 3
            a = to_deg(f, 'STAB_ATTITUDE', 'att_ref', double(m.att_ref));
            a(:, 3) = unwrap_deg(a(:, 3));
            a = smooth_to(m.t, a, t);
            for k = 1:3
                s.([att{k} '_ref']) = a(:, k);
            end
            s.has.att_ref = true;
        end
        if isfield(m, 'angular_rate') && size(m.angular_rate, 2) >= 3
            w = smooth_to(m.t, to_deg(f, 'STAB_ATTITUDE', 'angular_rate', double(m.angular_rate)), t);
            for k = 1:3
                s.(rates{k}) = w(:, k);
            end
        end
        if isfield(m, 'angular_rate_ref') && size(m.angular_rate_ref, 2) >= 3
            w = smooth_to(m.t, to_deg(f, 'STAB_ATTITUDE', 'angular_rate_ref', double(m.angular_rate_ref)), t);
            for k = 1:3
                s.([rates{k} '_ref']) = w(:, k);
            end
            s.has.rate_ref = true;
        end
    elseif pprz.has(d, 'ROTORCRAFT_FP')
        m = d.ROTORCRAFT_FP;
        s.phi = smooth_to(m.t, to_deg(f, 'ROTORCRAFT_FP', 'phi', double(m.phi)), t);
        s.theta = smooth_to(m.t, to_deg(f, 'ROTORCRAFT_FP', 'theta', double(m.theta)), t);
        s.psi = smooth_to(m.t, unwrap_deg(to_deg(f, 'ROTORCRAFT_FP', 'psi', double(m.psi))), t);
    end
    s.psi_cont = s.psi;
    s.psi = wrap180(s.psi);
    s.psi_ref = wrap180(s.psi_ref);

    % Position and speed
    pos = {'north', 'east', 'up', 'vnorth', 'veast', 'vup'};
    for k = 1:numel(pos)
        s.(pos{k}) = nan_;
    end
    s.has.position = pprz.has(d, 'ROTORCRAFT_FP');
    if s.has.position
        m = d.ROTORCRAFT_FP;
        for k = 1:numel(pos)
            if isfield(m, pos{k})
                s.(pos{k}) = smooth_to(m.t, double(m.(pos{k})), t);
            end
        end
    end
    s.gs = hypot(s.vnorth, s.veast);

    % Air data
    s.pitot = nan_;
    s.diff_p = nan_;
    if pprz.has(d, 'AIR_DATA.airspeed')
        s.pitot = smooth_to(d.AIR_DATA.t, double(d.AIR_DATA.airspeed), t);
    elseif pprz.has(d, 'AIRSPEED_RAW.airspeed')
        s.pitot = smooth_to(d.AIRSPEED_RAW.t, double(d.AIRSPEED_RAW.airspeed), t);
    end
    if pprz.has(d, 'AIRSPEED_RAW.diffPress')
        s.diff_p = smooth_to(d.AIRSPEED_RAW.t, double(d.AIRSPEED_RAW.diffPress), t);
    elseif pprz.has(d, 'AIR_DATA.diff_p')
        s.diff_p = smooth_to(d.AIR_DATA.t, double(d.AIR_DATA.diff_p), t);
    end
    s.has.pitot = any(isfinite(s.pitot));

    % Wing tilt
    tilt = {'tilt_front', 'front_deg'; 'tilt_back', 'back_deg'; 'tilt_front_sp', 'front_sp'; 'tilt_back_sp', 'back_sp'};
    for k = 1:size(tilt, 1)
        s.(tilt{k, 1}) = nan_;
    end
    s.tilt_sched = nan_;
    s.has.tilt = pprz.has(d, 'EFF_SCHEDULING_CARGODRONE.front_deg') && pprz.has(d, 'EFF_SCHEDULING_CARGODRONE.back_deg');
    if pprz.has(d, 'EFF_SCHEDULING_CARGODRONE')
        m = d.EFF_SCHEDULING_CARGODRONE;
        for k = 1:size(tilt, 1)
            if isfield(m, tilt{k, 2}) && ~isempty(m.(tilt{k, 2}))
                if k <= 2
                    s.(tilt{k, 1}) = smooth_to(m.t, double(m.(tilt{k, 2})), t);
                else
                    s.(tilt{k, 1}) = held(m.t, m.(tilt{k, 2}), t);
                end
            end
        end
    end
    s.tilt = (s.tilt_front + s.tilt_back) / 2;
    s.tilt_sp = (s.tilt_front_sp + s.tilt_back_sp) / 2;
    if pprz.has(d, 'CARGODRONE_PITCH_TRIM.tilt_sched')
        s.tilt_sched = held(d.CARGODRONE_PITCH_TRIM.t, d.CARGODRONE_PITCH_TRIM.tilt_sched, t);
    end
    speed = pprz.airframe(f, 'SCHED_SPEED');
    deg = pprz.airframe(f, 'SCHED_DEG');
    s.schedule = struct('speed', [], 'deg', []);
    if isnumeric(speed) && isnumeric(deg) && numel(speed) == numel(deg) && numel(speed) >= 2
        s.schedule.speed = speed(:);
        s.schedule.deg = deg(:);
    end

    % Wind and airspeed
    s.wind = fit_wind(s, d);
    s.vair = hypot(s.vnorth - s.wind.north, s.veast - s.wind.east);

    % Battery
    s.voltage = nan_;
    s.current = nan_;
    s.power = nan_;
    s.has.battery = false;
    try
        b = pprz.battery(f);
        if ~isempty(b.t)
            s.voltage = smooth_to(b.t, b.voltage, t);
            s.current = smooth_to(b.t, b.current, t);
            s.power = smooth_to(b.t, b.power, t);
            s.has.battery = true;
        end
    catch
    end

    % Control allocation
    s.u = zeros(n, 0);
    s.u_sat = false(n, 0);
    s.u_names = {};
    s.u_servo = false(1, 0);
    s.has.wls = pprz.has(d, 'WLS_U.u');
    if s.has.wls
        [tu, u, lo, hi] = wls_stab(d.WLS_U);
        [s.u, s.u_sat] = wls_use(u, lo, hi);
        s.u = smooth_to(tu, s.u, t);
        s.u_sat = held(tu, double(s.u_sat), t) > 0.5;
        [s.u_names, s.u_servo] = wls_channels(f, size(u, 2), median(lo, 1, 'omitnan'));
    end
end

function span = time_span(d)
    % The time covered by the main state message
    for msg = {'ROTORCRAFT_FP', 'STAB_ATTITUDE', 'INS', 'GPS_INT'}
        if pprz.has(d, msg{1}) && numel(d.(msg{1}).t) > 1
            span = double([d.(msg{1}).t(1), d.(msg{1}).t(end)]);
            return
        end
    end
    error('pprz:flight_state', 'No state messages (ROTORCRAFT_FP, STAB_ATTITUDE, INS, GPS_INT) in this flight.');
end

function y = held(tm, x, t)
    % The last value at each time (a step signal), NaN before the first sample
    [tm, k] = unique(double(tm(:)));
    x = double(x(k, :));
    y = nan(numel(t), size(x, 2));
    if numel(tm) == 1
        y(t >= tm, :) = repmat(x, nnz(t >= tm), 1);
    elseif numel(tm) > 1
        y = interp1(tm, x, t, 'previous', NaN);
        y(t > tm(end), :) = repmat(x(end, :), nnz(t > tm(end)), 1);
    end
end

function y = smooth_to(tm, x, t)
    % Linear interpolation, after a moving mean over one output sample when the source is faster (no aliasing)
    [tm, k] = unique(double(tm(:)));
    x = double(x(k, :));
    y = nan(numel(t), size(x, 2));
    if numel(tm) < 2
        return
    end
    fs = 1 / median(diff(tm));
    rate = 1 / median(diff(t));
    w = round(fs / rate);
    if w > 1
        x = movmean(x, w, 1, 'omitnan');
    end
    y = interp1(tm, x, t, 'linear', NaN);
end

function x = to_deg(f, msg, field, x)
    % Degrees, also when the export kept radians
    if any(strcmp(pprz.unit(f, msg, field), {'rad', 'rad/s', 'rad/s2', 'rad/s^2'}))
        x = rad2deg(x);
    end
end

function a = unwrap_deg(a)
    ok = isfinite(a);
    a(ok) = rad2deg(unwrap(deg2rad(a(ok))));
end

function a = wrap180(a)
    a = mod(a + 180, 360) - 180;
end

function names = enum_names(f, msg, field, values)
    names = arrayfun(@(v) sprintf('%g', v), values, 'UniformOutput', false);
    try
        named = cellstr(pprz.enum(f, msg, field, values));
        if numel(named) == numel(values)
            names = named;
        end
    catch
    end
end

function names = block_names(f)
    % The block names of the flight plan, in their order (block 0 first)
    names = {};
    try
        xml = char(f.aircraft.config.xml.flight_plan);
        tokens = regexp(xml, '<block\s[^>]*?name\s*=\s*"([^"]*)"', 'tokens');
        names = cellfun(@(c) c{1}, tokens, 'UniformOutput', false);
    catch
    end
end

function [t, u, lo, hi] = wls_stab(m)
    % The rows of the stabilisation loop (all rows when the message has no loop name)
    rows = true(size(m.t));
    if isfield(m, 'loop')
        loops = strtrim(cellstr(m.loop));
        if any(strcmp(loops, 'stab'))
            rows = strcmp(loops, 'stab');
        end
    end
    t = double(m.t(rows));
    u = double(m.u(rows, :));
    hi = double(m.u_max(rows, :));
    lo = double(m.u_min(rows, :));
end

function [use, sat] = wls_use(u, lo, hi)
    % Percent of the range on each side of zero, and at a limit (within 1 % of the range)
    use = nan(size(u));
    up = u >= 0 & hi > 0;
    down = u < 0 & lo < 0;
    use(up) = 100 * u(up) ./ hi(up);
    use(down) = -100 * u(down) ./ lo(down);
    range = hi - lo;
    sat = range > 0 & (u >= hi - 0.01 * range | u <= lo + 0.01 * range);
end

function [names, servo] = wls_channels(f, k, lo)
    names = arrayfun(@(j) sprintf('u%d', j), 1:k, 'UniformOutput', false);
    servo = lo < 0;
    commands = pprz.airframe(f, 'COMMANDS', 'STABILIZATION_INDI');
    if iscell(commands) && numel(commands) == k
        names = regexprep(commands, '^COMMAND_', '');
    end
    is_servo = pprz.airframe(f, 'ACT_IS_SERVO', 'STABILIZATION_INDI');
    if isnumeric(is_servo) && numel(is_servo) == k
        servo = is_servo > 0;
    end
    servo = reshape(logical(servo), 1, []);
end

function w = fit_wind(s, d)
    w = struct('north', 0, 'east', 0, 'speed', 0, 'from', NaN, 'k_pitot', 1, 'source', 'none', 'fit_s', 0);
    psi = deg2rad(s.psi);
    ok = s.airborne & abs(s.phi) < 6 & abs(s.theta) < 10 & s.pitot > 9 & isfinite(s.vnorth) & isfinite(psi);
    if any(isfinite(s.tilt))
        ok = ok & s.tilt < 45;
    end
    spread = abs(mean(exp(1i * psi(ok))));  % 1 when every sample has the same heading
    if nnz(ok) / s.rate >= 20 && spread < 0.9
        A = [s.pitot(ok) .* cos(psi(ok)), ones(nnz(ok), 1), zeros(nnz(ok), 1);
             s.pitot(ok) .* sin(psi(ok)), zeros(nnz(ok), 1), ones(nnz(ok), 1)];
        x = A \ [s.vnorth(ok); s.veast(ok)];
        if x(1) > 0.5 && x(1) < 2
            w.k_pitot = x(1);
            w.north = x(2);
            w.east = x(3);
            w.source = 'fit';
            w.fit_s = nnz(ok) / s.rate;
        end
    end
    if strcmp(w.source, 'none')
        logged = pprz.wind(d);
        if ~isempty(logged.t) && any(isfinite(logged.north))
            w.north = mean(logged.north, 'omitnan');
            w.east = mean(logged.east, 'omitnan');
            w.source = logged.source;
        end
    end
    w.speed = hypot(w.north, w.east);
    if w.speed > 0
        w.from = mod(rad2deg(atan2(-w.east, -w.north)), 360);
    end
end
