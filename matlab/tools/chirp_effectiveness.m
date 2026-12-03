function r = chirp_effectiveness(f, varargin)
%CHIRP_EFFECTIVENESS INDI control effectiveness of the chirped actuators, compared with the airframe.
%   r = chirp_effectiveness(f)              chirp windows from CHIRP (sys_id_chirp module), plots and tables
%   r = chirp_effectiveness(f, 'windows', [17.5 54.1; 145.4 182.0; 261.0 297.6; 337.9 374.5; 435.4 472.0])
%   r = chirp_effectiveness(f, 'delay', 'auto', 'plot', false)
%
%   For every chirp window the change in angular acceleration is fitted against the changes of all INDI
%   commands (Δω̇ = G·Δu, least squares, as pprz_effectiveness), in the order of STABILIZATION_INDI_COMMANDS
%   and through the onboard actuator model (ACT_FREQ, ACT_RATE_LIMIT). Only the column of the command that
%   was chirped is used: the other commands move only through feedback. Everything is read from the airframe
%   in the log (f.aircraft.config.xml.airframe): which command each chirp axis drives (SYS_ID_CHIRP_AXES),
%   which ACTUATORS servo carries each command (command_laws), the actuator model and the current G1 rows.
%   Values are in airframe units: rad/s² per command unit × INDI_G_SCALING (default 1000).
%
%   A chirped command and axis gets a value for the airframe when the fit explains enough (R² ≥ min_r2),
%   both halves of each window agree (low and high frequencies) and the windows agree with each other
%   (whatever the wing tilt or other schedule, see 'schedule'). When the onboard EFF_MAT_STAB value differs
%   from the airframe define, another module (effectiveness scheduling) sets it: the value is reported but
%   not put in the define. The LEFT/RIGHT partner of an identified command that was not chirped gets the
%   mirrored value (same size, the sign pattern of the current define), marked as not measured.
%
%   Options:
%     'windows'   N×2 [t0 t1] s log time, as the message t (default: where CHIRP.active is set)
%     'chirped'   command per window (cellstr, e.g. {'FRONT_LEFT_FLAP', ...}); default from CHIRP.axis
%     'delay'     input delay [s] (default 0.010), or 'auto' (best R² over 0 ... 0.08 s)
%     'cutoff'    low-pass of rates and inputs [Hz] (default 8)
%     'schedule'  'MSG.field' signals averaged per window, e.g. wing tilt (default: the cargodrone wing
%                 tilt, rotating wing skew and airspeed when logged)
%     'min_r2'    minimum R² per axis (default 0.3); 'agree' relative difference allowed between halves
%                 and between windows (default 0.35); 'mirror' (default true)
%     'airframe'  airframe XML text or file, when the export has none
%     'plot'      true (default): a figure per window and a summary
%   r has windows (table per window), estimates (one row per window and axis), recommend (per command and
%   axis: status, value, reason), defines (the G1 lines for the airframe), G (3×n×W), commands, delay.

    opts = struct('windows', [], 'chirped', {{}}, 'delay', 0.010, 'cutoff', 8, 'schedule', {{}}, ...
        'min_r2', 0.3, 'agree', 0.35, 'mirror', true, 'airframe', '', 'plot', true);
    for k = 1:2:numel(varargin)
        opts.(lower(varargin{k})) = varargin{k + 1};
    end
    d = f.data;
    af = airframe(f, opts.airframe);

    % INDI commands, their servos in ACTUATORS, the actuator model and the current effectiveness
    commands = names_of(define(af, 'COMMANDS', 'STABILIZATION_INDI_'));
    if isempty(commands)
        error('chirp_effectiveness:airframe', 'No STABILIZATION_INDI_COMMANDS in the airframe.');
    end
    n = numel(commands);
    scaling = numbers_of(define(af, 'G_SCALING', 'STABILIZATION_INDI_'));
    if isempty(scaling) || isnan(scaling(1))
        scaling = 1000;
    end
    scaling = scaling(1);
    rows = {'G1_ROLL', 'G1_PITCH', 'G1_YAW'};
    axname = {'roll', 'pitch', 'yaw'};
    G_af = nan(3, n);
    G_af_text = cell(1, 3);
    for a = 1:3
        G_af_text{a} = define(af, rows{a}, 'STABILIZATION_INDI_');
        v = numbers_of(G_af_text{a});
        if numel(v) == n
            G_af(a, :) = v;
        end
    end
    [ta, U] = command_inputs(d, af, commands);
    A = actuator_model(ta, U, af, n);

    % chirp windows and the command each one drives
    [win, chirped] = chirp_windows(d, af, commands, opts);
    W = size(win, 1);
    col = cellfun(@(c) find(strcmp(commands, c), 1), chirped, 'UniformOutput', false);
    bad = cellfun(@isempty, col);
    if any(bad)
        warning('chirp_effectiveness:axis', ['Chirped %s is not an INDI command (%s); those windows are ' ...
            'left out.'], strjoin(unique(chirped(bad)), ', '), strjoin(commands, ', '));
        win = win(~bad, :);
        chirped = chirped(~bad);
        col = col(~bad);
        W = size(win, 1);
    end
    if W == 0
        error('chirp_effectiveness:windows', 'No chirp windows on an INDI command.');
    end
    col = [col{:}];

    [tr, pqr, source] = pprz.rates(d);
    if numel(tr) < 20
        error('chirp_effectiveness:rates', 'No body rates logged (IMU_GYRO, IMU_GYRO_SCALED or BODY_RATES_ACCEL).');
    end
    [tr, keep] = unique(tr);   % interp1 needs distinct times
    pqr = pqr(keep, :);
    % windows only where both the rates and the actuators were logged
    span = [max(tr(1), ta(1)), min(tr(end), ta(end))];
    clipped = [max(win(:, 1), span(1)), min(win(:, 2), span(2))];
    short = clipped(:, 2) - clipped(:, 1) < 2;
    if any(any(clipped ~= win))
        warning('chirp_effectiveness:windows', 'Window(s) %s cut to the logged rates and actuators (%.1f-%.1f s).', ...
            mat2str(find(any(clipped ~= win, 2))'), span);
    end
    win = clipped(~short, :);
    chirped = chirped(~short);
    col = col(~short);
    W = size(win, 1);
    if W == 0
        error('chirp_effectiveness:windows', 'No chirp window lies within the logged rates and actuators.');
    end
    if startsWith(source, 'IMU_')
        mount = cellfun(@(k) numbers_of(define(af, ['BODY_TO_IMU_' k], 'IMU_')), {'PHI', 'THETA', 'PSI'}, ...
            'UniformOutput', false);
        if any(cellfun(@(v) ~isempty(v) && (isnan(v(1)) || v(1) ~= 0), mount))
            warning('chirp_effectiveness:frame', ['The IMU is mounted rotated (BODY_TO_IMU_*): %s is in the ' ...
                'IMU frame, so roll/pitch/yaw may be mixed.'], source);
        end
    end
    fs = 1 / median(diff(tr));
    delay = opts.delay;
    if ischar(delay) || isstring(delay)
        delay = best_delay(tr, pqr, fs, ta, A, win, opts.cutoff);
    end

    % fit every window, and both halves of it
    G = nan(3, n, W);
    R2 = nan(W, 3);
    half = nan(3, W, 2);
    fits = cell(1, W);
    for w = 1:W
        [G(:, :, w), R2(w, :), fits{w}] = fit(tr, pqr, fs, ta, A, win(w, :), delay, opts.cutoff);
        mid = mean(win(w, :));
        Gh = fit(tr, pqr, fs, ta, A, [win(w, 1) mid], delay, opts.cutoff);
        half(:, w, 1) = Gh(:, col(w));
        Gh = fit(tr, pqr, fs, ta, A, [mid win(w, 2)], delay, opts.cutoff);
        half(:, w, 2) = Gh(:, col(w));
    end

    % schedule signals (wing tilt ...) and the onboard effectiveness, per window
    sched = schedule_signals(d, opts.schedule);
    S = nan(W, numel(sched));
    for w = 1:W
        for k = 1:numel(sched)
            m = d.(sched(k).msg);
            in = m.t >= win(w, 1) & m.t <= win(w, 2);
            x = double(m.(sched(k).field));
            S(w, k) = mean(x(in, 1), 'omitnan');
        end
    end
    onboard = onboard_effectiveness(d, win, n) * scaling;   % 3×n×W, airframe units

    % tables
    est = G * scaling;
    winT = table((1:W)', win(:, 1), win(:, 2), chirped(:), 'VariableNames', {'window', 't0', 't1', 'chirped'});
    for k = 1:numel(sched)
        winT.(sched(k).label) = round(S(:, k), 1);
    end
    for a = 1:3
        winT.(axname{a}) = round(arrayfun(@(w) est(a, col(w), w), (1:W)'), 4);
        winT.(['onboard_' axname{a}]) = round(arrayfun(@(w) onboard(a, col(w), w), (1:W)'), 4);
        winT.(['R2_' axname{a}]) = round(R2(:, a), 2);
    end

    rowsE = cell(0, 9);
    for w = 1:W
        for a = 1:3
            h = squeeze(half(a, w, :)) * scaling;
            rowsE(end + 1, :) = {w, chirped{w}, axname{a}, round(est(a, col(w), w), 4), ...
                round(onboard(a, col(w), w), 4), round(R2(w, a), 2), round(h(1), 4), round(h(2), 4), ...
                agrees(h(1), h(2), opts.agree)}; %#ok<AGROW>
        end
    end
    estT = cell2table(rowsE, 'VariableNames', {'window', 'chirped', 'axis', 'value', 'onboard', 'R2', ...
        'first_half', 'second_half', 'halves_agree'});

    % recommendation per chirped command and axis
    rec = recommend(commands, col, est, R2, half * scaling, onboard, G_af, opts);
    defines = define_lines(rec, commands, G_af_text, rows, axname, n, f, win);

    r = struct('windows', winT, 'estimates', estT, 'recommend', rec, 'defines', {defines}, 'G', est, ...
        'commands', {commands}, 'delay', delay, 'cutoff', opts.cutoff, 'scaling', scaling, 'min_r2', opts.min_r2, 'fits', {fits});

    fprintf('\nChirp effectiveness: %d window(s), delay %.3f s, low-pass %g Hz, values ×%g (airframe units)\n', ...
        W, delay, opts.cutoff, scaling);
    disp(winT);
    disp(rec);
    if isempty(defines)
        fprintf('No value can go into the airframe from these windows (see the reasons above).\n');
    else
        fprintf('For the STABILIZATION_INDI_ section of the airframe:\n');
        fprintf('%s\n', defines{:});
    end
    if opts.plot
        draw(r, win, chirped, col, R2, sched, S, est, onboard, f);
    end
end

% ---------------------------------------------------------------- airframe

function xml = airframe(f, given)
    xml = '';
    if ~isempty(given)
        xml = char(given);
        if isfile(xml)
            xml = fileread(xml);
        end
    elseif isfield(f, 'aircraft') && isfield(f.aircraft, 'config') && isfield(f.aircraft.config, 'xml') ...
            && isfield(f.aircraft.config.xml, 'airframe')
        xml = char(f.aircraft.config.xml.airframe);
    end
    if isempty(xml)
        error('chirp_effectiveness:airframe', ['The export holds no airframe; give it with ' ...
            '''airframe'', ''path/to/airframe.xml''.']);
    end
end

function v = define(xml, name, prefix)
    % Value of <define name="NAME"> in the section with this prefix, else of a define PREFIX+NAME anywhere.
    v = '';
    sec = regexp(xml, ['<section[^>]*prefix="' prefix '"[^>]*>(.*?)</section>'], 'tokens', 'once');
    if ~isempty(sec)
        v = find_define(sec{1}, name);
    end
    if isempty(v)
        v = find_define(xml, [prefix name]);
    end
    if isempty(v)
        v = find_define(xml, name);
    end
end

function v = find_define(xml, name)
    v = '';
    tags = regexp(xml, '<define\s[^>]*>', 'match');
    for k = 1:numel(tags)
        if strcmp(attribute(tags{k}, 'name'), name)
            v = attribute(tags{k}, 'value');
            return
        end
    end
end

function v = attribute(tag, key)
    m = regexp(tag, ['\s' key '\s*=\s*"([^"]*)"'], 'tokens', 'once');
    v = '';
    if ~isempty(m)
        v = m{1};
    end
end

function v = configure(xml, name)
    v = '';
    tags = regexp(xml, '<configure\s[^>]*>', 'match');
    for k = 1:numel(tags)
        if strcmp(attribute(tags{k}, 'name'), name)
            v = attribute(tags{k}, 'value');
            return
        end
    end
end

function v = numbers_of(text)
    v = str2double(regexp(regexprep(text, '[{}]', ''), '[^,\s]+', 'match'));
end

function c = names_of(text)
    c = regexprep(regexp(text, '[A-Za-z_]\w*', 'match'), '^COMMAND_', '');
end

function [t, U] = command_inputs(d, af, commands)
    % Each INDI command from the ACTUATORS servo the command_laws set from @COMMAND (a law that is only
    % ±@COMMAND first), turned back into command units (±9600) through that servo's min/neutral/max: ACTUATORS
    % holds the servo values after the law, e.g. PWM µs.
    if ~pprz.has(d, 'ACTUATORS')
        error('chirp_effectiveness:input', 'ACTUATORS was not logged.');
    end
    [values, names, t] = pprz.actuators(d);
    sets = regexp(af, '<set\s[^>]*>', 'match');
    U = nan(numel(t), numel(commands));
    raw = {};
    for c = 1:numel(commands)
        mentions = @(v) ~isempty(regexp(v, ['@' commands{c} '(?!\w)'], 'once'));
        plain = @(v) ~isempty(regexp(strtrim(v), ['^-?\s*@' commands{c} '$'], 'once'));
        for pass = {plain, mentions}
            for s = 1:numel(sets)
                law = attribute(sets{s}, 'value');
                servo = attribute(sets{s}, 'servo');
                k = find(strcmp(names, servo), 1);
                if isempty(k) || ~pass{1}(law)
                    continue
                end
                [U(:, c), ok] = servo_to_command(values(:, k), af, servo, law, plain(law));
                if ~ok
                    raw{end + 1} = sprintf('%s (%s = %s)', commands{c}, servo, law); %#ok<AGROW>
                end
                break
            end
            if ~all(isnan(U(:, c)))
                break
            end
        end
    end
    missing = all(isnan(U), 1);
    if any(missing)
        error('chirp_effectiveness:input', 'No ACTUATORS servo found for command(s) %s in the command_laws.', ...
            strjoin(commands(missing), ', '));
    end
    if ~isempty(raw)
        warning('chirp_effectiveness:input', ['Not in command units, as logged: %s (the law is not only ' ...
            '±@COMMAND, or the servo has no min/neutral/max). Their values are then not in airframe units.'], ...
            strjoin(raw, '; '));
    end
    [t, keep] = unique(t);
    U = fill_gaps(U(keep, :));
end

function [v, ok] = servo_to_command(x, af, servo, law, plain)
    % Inverse of the servo law of the generated airframe: servo = neutral + command × travel, with travel
    % (max - neutral) / 9600 for a positive command and (neutral - min) / 9600 for a negative one.
    v = double(x);
    ok = false;
    tag = '';
    tags = regexp(af, '<servo\s[^>]*>', 'match');
    for k = 1:numel(tags)
        if strcmp(attribute(tags{k}, 'name'), servo) && ~isempty(attribute(tags{k}, 'neutral'))
            tag = tags{k};
            break
        end
    end
    lim = str2double({attribute(tag, 'min'), attribute(tag, 'neutral'), attribute(tag, 'max')});
    if ~plain || isempty(tag) || any(isnan(lim)) || lim(3) == lim(2) || lim(2) == lim(1)
        return
    end
    up = (lim(3) - lim(2)) / 9600;
    down = (lim(2) - lim(1)) / 9600;
    dx = v - lim(2);
    positive = dx * sign(up) >= 0;
    v(positive) = dx(positive) / up;
    v(~positive) = dx(~positive) / down;
    if startsWith(strtrim(law), '-')
        v = -v;
    end
    ok = true;
end

function U = fill_gaps(U)
    % Missing samples hold the previous value (the first ones the next), so one NaN does not stop the
    % actuator model, which is recursive.
    for c = 1:size(U, 2)
        x = U(:, c);
        good = find(~isnan(x));
        if isempty(good) || numel(good) == numel(x)
            continue
        end
        idx = cumsum(~isnan(x));
        idx(idx == 0) = 1;
        x = x(good(idx));
        U(:, c) = x;
    end
end

function A = actuator_model(t, U, af, n)
    % The onboard first-order actuator model with rate limit (STABILIZATION_INDI_ACT_FREQ [rad/s],
    % ACT_RATE_LIMIT [per control step]); without ACT_FREQ the commands are used as they are.
    freq = numbers_of(define(af, 'ACT_FREQ', 'STABILIZATION_INDI_'));
    rate = numbers_of(define(af, 'ACT_RATE_LIMIT', 'STABILIZATION_INDI_'));
    A = U;
    if numel(freq) ~= n || any(isnan(freq))
        warning('chirp_effectiveness:model', 'No STABILIZATION_INDI_ACT_FREQ for %d commands: no actuator model.', n);
        return
    end
    if numel(rate) ~= n || any(isnan(rate))
        rate = inf(1, n);
    end
    fs = 1 / median(diff(t));
    alpha = 1 - exp(-freq(:)' / fs);
    control = numbers_of(configure(af, 'PERIODIC_FREQUENCY'));
    if isscalar(control) && control > 0
        rate = rate * control / fs;   % ACT_RATE_LIMIT is per control step; ACTUATORS may be logged slower
    end
    rate = rate(:)';
    for k = 2:size(U, 1)
        A(k, :) = A(k - 1, :) + max(-rate, min(rate, alpha .* (U(k, :) - A(k - 1, :))));
    end
end

% ---------------------------------------------------------------- windows and fit

function [win, chirped] = chirp_windows(d, af, commands, opts)
    axes_ = names_of(define(af, 'SYS_ID_CHIRP_AXES', ''));
    if isempty(axes_)
        axes_ = {'ROLL', 'PITCH', 'YAW', 'THRUST'};  % the module's default
    end
    has_chirp = pprz.has(d, 'CHIRP') && isfield(d.CHIRP, 'active') && isfield(d.CHIRP, 'axis');
    win = opts.windows;
    if isempty(win)
        if ~has_chirp
            error('chirp_effectiveness:windows', 'No CHIRP message with active/axis; give ''windows''.');
        end
        on = double(d.CHIRP.active(:)) > 0;
        tc = d.CHIRP.t(:);
        s = find(diff([0; on]) == 1);
        e = find(diff([on; 0]) == -1);
        win = [tc(s), tc(e)];
        win = win(win(:, 2) - win(:, 1) > 2, :);   % drop blips
    end
    chirped = cellstr(opts.chirped);
    if isempty(opts.chirped)
        if ~has_chirp
            error('chirp_effectiveness:windows', 'No CHIRP message; give ''chirped'' per window.');
        end
        chirped = cell(1, size(win, 1));
        for w = 1:size(win, 1)
            in = d.CHIRP.t(:) >= win(w, 1) & d.CHIRP.t(:) <= win(w, 2) & double(d.CHIRP.active(:)) > 0;
            axis_ = double(d.CHIRP.axis(:));
            ax = mode(axis_(in));
            if isnan(ax) || ax + 1 > numel(axes_)
                chirped{w} = sprintf('axis %d', ax);
            else
                chirped{w} = axes_{ax + 1};
            end
        end
    end
    if numel(chirped) ~= size(win, 1)
        error('chirp_effectiveness:windows', '''chirped'' needs one command per window.');
    end
    chirped = reshape(chirped, 1, []);
end

function [G, R2, out] = fit(tr, pqr, fs, ta, A, win, delay, fc)
    t = (win(1):1 / fs:win(2))';
    w = pprz.lowpass(interp1(tr, pqr, t), fc, fs);
    u = pprz.lowpass(interp1(ta, A, t - delay, 'linear', 'extrap'), fc, fs);
    dw = diff(diff(w) * fs);
    du = diff(u(2:end, :));
    used = max(abs(du), [], 1) > 0;
    G = zeros(3, size(A, 2));
    G(:, used) = (pinv(du(:, used)) * dw)';
    pred = du * G';
    R2 = 1 - sum((dw - pred) .^ 2) ./ sum((dw - mean(dw)) .^ 2);
    out = struct('t', t(3:end), 'measured', dw, 'predicted', pred, 'u', u(3:end, :));
end

function delay = best_delay(tr, pqr, fs, ta, A, win, fc)
    delays = 0:0.005:0.08;
    score = zeros(size(delays));
    for k = 1:numel(delays)
        for w = 1:size(win, 1)
            [~, R2] = fit(tr, pqr, fs, ta, A, win(w, :), delays(k), fc);
            score(k) = score(k) + sum(max(R2, 0));
        end
    end
    [~, best] = max(score);
    delay = delays(best);
end

function sched = schedule_signals(d, given)
    if isempty(given)
        given = {'EFF_SCHEDULING_CARGODRONE.front_deg', 'EFF_SCHEDULING_CARGODRONE.back_deg', ...
            'ROTATING_WING_STATE.meas_skew_angle', 'AIR_DATA.airspeed'};
    end
    sched = struct('msg', {}, 'field', {}, 'label', {});
    for k = 1:numel(given)
        p = strsplit(given{k}, '.');
        if numel(p) == 2 && pprz.has(d, p{1}) && isfield(d.(p{1}), p{2}) && ~isempty(d.(p{1}).(p{2}))
            label = p{2};
            if any(strcmp({sched.label}, label))
                label = [p{1} '_' p{2}];   % the same field of another message
            end
            sched(end + 1) = struct('msg', p{1}, 'field', p{2}, 'label', label); %#ok<AGROW>
        end
    end
end

function G = onboard_effectiveness(d, win, n)
    % EFF_MAT_STAB rows averaged over each window (rad/s² per unit); NaN when not logged.
    W = size(win, 1);
    G = nan(3, n, W);
    if ~pprz.has(d, 'EFF_MAT_STAB')
        return
    end
    m = d.EFF_MAT_STAB;
    fields = {'G1_roll', 'G1_pitch', 'G1_yaw'};
    for a = 1:3
        if ~isfield(m, fields{a}) || size(m.(fields{a}), 2) ~= n
            continue
        end
        for w = 1:W
            in = m.t >= win(w, 1) & m.t <= win(w, 2);
            G(a, :, w) = mean(double(m.(fields{a})(in, :)), 1, 'omitnan');
        end
    end
end

% ---------------------------------------------------------------- recommendation

function ok = agrees(x, y, tol)
    ok = max(abs([x y])) > 0 && sign(x) == sign(y) && abs(x - y) <= tol * max(abs([x y]));  % not two zeros
end

function rec = recommend(commands, col, est, R2, half, onboard, G_af, opts)
    axname = {'roll', 'pitch', 'yaw'};
    out = {};
    measured = unique(col);
    for c = measured
        ws = find(col == c);
        for a = 1:3
            v = squeeze(est(a, c, ws));
            good = R2(ws, a) >= opts.min_r2;
            halves = arrayfun(@(k) agrees(half(a, ws(k), 1), half(a, ws(k), 2), opts.agree), 1:numel(ws))';
            ok = good & halves;
            ob = mean(squeeze(onboard(a, c, ws)), 'omitnan');
            now_ = G_af(a, c);
            values = sprintf('%.3f ', v);
            if ~any(ok)
                status = 'not identified';
                why = sprintf('R² %s; halves agree %d of %d', sprintf('%.2f ', R2(ws, a)), sum(halves), numel(ws));
                value = NaN;
            elseif max(v(ok)) - min(v(ok)) > opts.agree * mean(abs(v(ok))) || numel(unique(sign(v(ok)))) > 1
                status = 'varies';
                why = sprintf('windows give %s: depends on the schedule (tilt ...), not one constant', strtrim(values));
                value = NaN;
            else
                value = mean(v(ok));
                status = 'measured';
                why = sprintf('mean of %d window(s): %s', sum(ok), strtrim(sprintf('%.3f ', v(ok))));
                if sum(ok) == 1
                    why = [why ' (one window only)']; %#ok<AGROW>
                end
                if ~isnan(ob) && ~isnan(now_) && abs(ob - now_) > max(0.2 * abs(now_), 0.002)
                    status = 'scheduled elsewhere';
                    why = sprintf(['onboard %.3f differs from the define %.3f: another module sets it; ' ...
                        'change it there'], ob, now_);
                end
            end
            out(end + 1, :) = {commands{c}, axname{a}, status, round(value, 4), round(ob, 4), now_, why}; %#ok<AGROW>
        end
    end
    % LEFT/RIGHT partners that were not chirped: mirrored from a measured value
    if opts.mirror
        for k = 1:size(out, 1)
            if ~strcmp(out{k, 3}, 'measured')
                continue
            end
            c = find(strcmp(commands, out{k, 1}));
            p = partner(commands, c);
            if isempty(p) || any(col == p)
                continue
            end
            a = find(strcmp(axname, out{k, 2}));
            if isnan(G_af(a, c)) || isnan(G_af(a, p)) || G_af(a, c) == 0 || G_af(a, p) == 0
                continue   % no sign pattern to follow
            end
            s = sign(G_af(a, p)) * sign(G_af(a, c));
            out(end + 1, :) = {commands{p}, out{k, 2}, 'mirrored', round(s * out{k, 4}, 4), NaN, G_af(a, p), ...
                sprintf('not chirped: %s with the sign pattern of the define (not measured)', out{k, 1})}; %#ok<AGROW>
        end
    end
    rec = cell2table(out, 'VariableNames', {'command', 'axis', 'status', 'value', 'onboard', 'define_now', 'reason'});
end

function p = partner(commands, c)
    name = commands{c};
    other = regexprep(regexprep(regexprep(name, 'LEFT', '#'), 'RIGHT', 'LEFT'), '#', 'RIGHT');
    p = find(strcmp(commands, other), 1);
    if strcmp(other, name)
        p = [];
    end
end

function lines = define_lines(rec, commands, texts, rows, axname, n, f, win)
    lines = {};
    for a = 1:3
        take = strcmp(rec.axis, axname{a}) & ismember(rec.status, {'measured', 'mirrored'});
        if ~any(take) || isempty(texts{a})
            continue
        end
        tokens = regexp(regexprep(texts{a}, '[{}]', ''), '[^,]+', 'match');
        if numel(tokens) ~= n
            continue
        end
        tokens = strtrim(tokens);
        measured = {};
        mirrored = {};
        for k = find(take)'
            c = find(strcmp(commands, rec.command{k}));
            tokens{c} = sprintf('%.4g', rec.value(k));
            if strcmp(rec.status{k}, 'measured')
                measured{end + 1} = rec.command{k}; %#ok<AGROW>
            else
                mirrored{end + 1} = rec.command{k}; %#ok<AGROW>
            end
        end
        note = sprintf('chirp_effectiveness, %s, %d window(s) %.0f-%.0f s: measured %s', title_of(f), ...
            size(win, 1), win(1, 1), win(end, 2), strjoin(measured, ', '));
        if ~isempty(mirrored)
            note = sprintf('%s; mirrored, not measured: %s', note, strjoin(mirrored, ', '));
        end
        lines{end + 1} = sprintf('<!-- %s -->', note); %#ok<AGROW>
        lines{end + 1} = sprintf('<define name="%s" value="{%s}"/>', rows{a}, strjoin(tokens, ', ')); %#ok<AGROW>
    end
end

function s = title_of(f)
    s = 'this log';
    if isfield(f, 'title') && ~isempty(f.title)
        s = char(f.title);
    end
end

% ---------------------------------------------------------------- plots

function draw(r, win, chirped, col, R2, sched, S, est, onboard, f)
    axname = {'roll', 'pitch', 'yaw'};
    rate_names = 'pqr';
    W = size(win, 1);
    for w = 1:W
        figure('Name', sprintf('Chirp %d: %s (%.1f-%.1f s)', w, chirped{w}, win(w, :)), 'NumberTitle', 'off');
        axs = pprz.tiles(4, sprintf('Window %d · %s chirped · %s', w, strrep(chirped{w}, '_', ' '), ...
            schedule_text(sched, S(w, :))));
        fw = r.fits{w};
        for a = 1:3
            pprz.series(axs(a), fw.t, [fw.measured(:, a), fw.predicted(:, a)], {'measured', 'G·Δu'});
            ylabel(axs(a), sprintf('Δ d%s/dt [rad/s²]', rate_names(a)));
            title(axs(a), sprintf('%s · R² %.2f · %s %.3f (onboard %.3f)', axname{a}, R2(w, a), ...
                strrep(chirped{w}, '_', ' '), est(a, col(w), w), onboard(a, col(w), w)), 'FontWeight', 'normal');
        end
        plot(axs(4), fw.t, fw.u(:, col(w)), 'DisplayName', 'actuator model');
        ylabel(axs(4), 'Chirped command');
        linkaxes(axs, 'x');
    end

    % summary: value per window against the schedule, per chirped command and axis
    cmds = unique(col, 'stable');
    figure('Name', sprintf('Chirp effectiveness summary - %s', title_of(f)), 'NumberTitle', 'off');
    layout = tiledlayout(3, numel(cmds), 'Padding', 'compact', 'TileSpacing', 'compact');
    heading = sprintf('Effectiveness of the chirped commands (×%g, airframe units)', r.scaling);
    if ~isempty(sched)
        heading = {heading, sprintf('x labels: window number, then %s', strjoin({sched.label}, ' / '))};
    end
    title(layout, heading, 'Interpreter', 'none');
    blue = [0 0.45 0.74];
    grey = [0.6 0.6 0.6];
    orange = [0.85 0.33 0.1];
    first = gobjects(1);
    for a = 1:3
        for j = 1:numel(cmds)
            c = cmds(j);
            ax = nexttile(layout);
            hold(ax, 'on');
            grid(ax, 'on');
            if a == 1 && j == 1
                first = ax;
            end
            ws = find(col == c);
            v = squeeze(est(a, c, ws));
            ok = R2(ws, a) >= r.min_r2;
            plot(ax, 1:numel(ws), v, '-', 'Color', grey);
            plot(ax, find(ok), v(ok), 'o', 'MarkerFaceColor', blue, 'Color', blue);
            plot(ax, find(~ok), v(~ok), 'o', 'Color', grey);
            plot(ax, 1:numel(ws), squeeze(onboard(a, c, ws)), 'x', 'Color', orange, 'MarkerSize', 9, 'LineWidth', 1.5);
            k = find(strcmp(r.recommend.command, r.commands{c}) & strcmp(r.recommend.axis, axname{a}), 1);
            if ~isempty(k) && ismember(r.recommend.status{k}, {'measured', 'scheduled elsewhere'}) ...
                    && ~isnan(r.recommend.value(k))
                yline(ax, r.recommend.value(k), 'k--');
            end
            labels = arrayfun(@(w) sprintf('#%d %s', w, schedule_text(sched, S(w, :), true)), ws, ...
                'UniformOutput', false);
            set(ax, 'XTick', 1:numel(ws), 'XTickLabel', labels, 'XLim', [0.5, numel(ws) + 0.5]);
            title(ax, sprintf('%s · %s', strrep(r.commands{c}, '_', ' '), axname{a}), 'FontWeight', 'normal');
        end
    end
    % one legend with every marker, whatever the first tile holds (NaN points draw nothing)
    h = [plot(first, NaN, NaN, 'o', 'MarkerFaceColor', blue, 'Color', blue), ...
        plot(first, NaN, NaN, 'o', 'Color', grey), ...
        plot(first, NaN, NaN, 'x', 'Color', orange, 'MarkerSize', 9, 'LineWidth', 1.5), ...
        plot(first, NaN, NaN, 'k--')];
    legend(first, h, {sprintf('measured, R² ≥ %g', r.min_r2), sprintf('measured, R² < %g (not used)', r.min_r2), ...
        'onboard (EFF_MAT_STAB)', 'value found'}, 'Location', 'best', 'Interpreter', 'none');
end

function s = schedule_text(sched, values, short)
    if nargin < 3
        short = false;
    end
    parts = cell(1, numel(sched));
    for k = 1:numel(sched)
        if short
            parts{k} = sprintf('%.0f', values(k));
        else
            parts{k} = sprintf('%s %.1f', strrep(sched(k).label, '_', ' '), values(k));
        end
    end
    if short
        s = strjoin(parts, '/');
    else
        s = strjoin(parts, ', ');
    end
end
