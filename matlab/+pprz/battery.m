function b = battery(f, varargin)
%BATTERY The battery of a flight, after the flight, as the logbook's flight page shows it (webui/static/battery.js).
%   b = pprz.battery(f)                     f from pprz_flight (or a data struct, then without airframe)
%   b = pprz.battery(f, 'capacity', 6000)   override what the airframe says (or does not), for this call only
%   Options: 'cells', 'chemistry' ('lipo', 'lihv', 'liion', 'life'), 'capacity' (mAh), 'resistance' (mOhm per
%   cell), 'low', 'critic', 'catastrophic' (alarm levels, V of the pack), 'reserve' (0..1, default 0.2).
%
%   The settings come from the airframe in the export (f.aircraft.config.xml.airframe): BAT_NB_CELLS, BAT_TYPE,
%   BAT_CAPACITY (mAh, or unit="Ah"), BAT_CELL_RESISTANCE (mOhm, or unit="Ohm") and LOW_BAT_LEVEL,
%   CRITIC_BAT_LEVEL, CATASTROPHIC_BAT_LEVEL. What the airframe does not set is guessed: the cells from the
%   highest voltage, LiPo, the levels 3.5, 3.25 and 3.0 V per cell (b.settings.guessed says which).
%   Voltage and current: ENERGY (voltage or bat, current or amps), else the fixed-wing BAT (voltage, amps), else
%   ROTORCRAFT_STATUS vsupply (no current).
%
%   b.t, voltage, current (NaN: not logged), cell (V per cell under load), rest (at rest: + I*R), power (W),
%   wh, ah (used since the start of the data), left (energy left, 0..1 of a full pack); b.settings;
%   b.label ('4S LiPo · 5500 mAh'); and for the flight (takeoff to landing, else all the data): used_wh,
%   used_mah, left_at_landing, lowest_cell, below_low_s, mean_power, max_current, resistance_mohm (fitted over the
%   whole log from the voltage change over 2 s for current changes of at least 1 A, else the airframe's),
%   resistance_fitted, full_battery_min (flight time of a full pack at the mean power), start_left, full_wh,
%   curve_wh (full_wh, else estimated from the flight), reserve. Empty b.t when the log has no battery voltage.
%   pprz.battery([], 'curve', chemistry) gives the discharge curve: b.soc and b.ocv (cell at rest, V).
    if isempty(f) && numel(varargin) == 2 && strcmp(varargin{1}, 'curve')
        b = struct('soc', (0:0.05:1)', 'ocv', curve(varargin{2}));
        return
    end
    opts = struct('cells', [], 'chemistry', '', 'capacity', [], 'resistance', [], 'low', [], 'critic', [], ...
        'catastrophic', [], 'reserve', 0.2);
    for k = 1:2:numel(varargin)
        opts.(lower(varargin{k})) = varargin{k + 1};
    end
    d = f;
    if isstruct(f) && isfield(f, 'data')
        d = f.data;
    end
    [t, v, cur] = sources(f, d);
    s = settings(f, opts, v);
    b = struct('t', t, 'voltage', v, 'current', cur, 'settings', s, 'label', label(s), 'reserve', opts.reserve);
    if isempty(t) || isempty(s.cells)
        b.t = zeros(0, 1);
        return
    end
    ocv = curve(s.chemistry);
    has_current = any(~isnan(cur));
    vc = v / s.cells;
    fitted = [];
    if has_current
        fitted = fit_resistance(t, vc, cur);
    end
    r = 0;
    if ~isempty(fitted)
        r = fitted;
    elseif ~isempty(s.resistance_mohm)
        r = s.resistance_mohm / 1000;
    end
    i0 = cur;
    i0(isnan(i0)) = 0;
    rest = vc + i0 * r;
    % charge and energy used, from the current (trapezoids, gaps over 5 s counted as 5 s)
    dt = min(diff(t), 5) / 3600;
    im = (cur(1:end - 1) + cur(2:end)) / 2;
    vm = (v(1:end - 1) + v(2:end)) / 2;
    step_ah = im .* dt;
    step_wh = im .* vm .* dt;
    step_ah(isnan(step_ah)) = 0;
    step_wh(isnan(step_wh)) = 0;
    ah = [0; cumsum(step_ah)];
    wh = [0; cumsum(step_wh)];
    % energy left: the state at the start from the voltage at rest, then the energy used over the capacity; without
    % capacity or current from the voltage at rest alone (low-passed)
    first = find(i0 > 3 | t > t(1) + 5, 1);
    if isempty(first) || first < 2
        first = 2;
    end
    e0 = energy_of_soc(ocv, soc_of_ocv(ocv, max(rest(1:first - 1))));
    full_wh = [];
    if ~isempty(s.capacity_mah)
        full_wh = s.capacity_mah / 1000 * s.cells * mean_ocv(ocv);
    end
    if ~isempty(full_wh) && has_current
        left = max(e0 - wh / full_wh, 0);
    else
        smooth = rest;
        for k = 2:numel(rest)
            smooth(k) = smooth(k - 1) + 0.05 * (rest(k) - smooth(k - 1));
        end
        left = arrayfun(@(x) energy_of_soc(ocv, soc_of_ocv(ocv, x)), smooth);
    end
    b.cell = vc;
    b.rest = rest;
    b.power = v .* cur;
    b.wh = wh;
    b.ah = ah;
    b.left = left;
    if ~has_current
        b.wh(:) = NaN;
        b.ah(:) = NaN;
    end
    % the flight
    t1 = Inf;
    if isfield(f, 'summary') && isfield(f.summary, 'duration_s') && ~isempty(f.summary.duration_s)
        t1 = f.summary.duration_s;
    end
    in = t >= 0 & t <= t1;
    if ~isfield(f, 'summary') || ~any(in)
        in = true(size(t));
    end
    k = find(in);
    seg = k(1:end - 1);
    gap = min(t(seg + 1) - t(seg), 5);
    b.below_low_s = [];
    if ~isempty(s.low_v)
        b.below_low_s = sum(gap(v(seg) < s.low_v));
    end
    loaded = cur(seg) > 0.5 & ~isnan(b.power(seg));
    b.mean_power = [];
    if sum(gap(loaded)) > 10
        b.mean_power = sum(b.power(seg(loaded)) .* gap(loaded)) / sum(gap(loaded));
    end
    b.used_wh = [];
    b.used_mah = [];
    b.max_current = [];
    if has_current
        b.used_wh = wh(k(end)) - wh(k(1));
        b.used_mah = (ah(k(end)) - ah(k(1))) * 1000;
        b.max_current = max(i0(k));
    end
    b.left_at_landing = left(k(end));
    b.lowest_cell = min(vc(k));
    b.resistance_mohm = [];
    if r > 0
        b.resistance_mohm = r * 1000;
    end
    b.resistance_fitted = ~isempty(fitted);
    b.start_left = e0;
    b.full_wh = full_wh;
    b.curve_wh = full_wh;
    drop = e0 - left(end);
    if isempty(full_wh) && has_current && drop > 0.15
        b.curve_wh = wh(end) / drop;
    end
    b.full_battery_min = [];
    if ~isempty(full_wh) && ~isempty(b.mean_power)
        b.full_battery_min = full_wh / b.mean_power * 60;
    end
end

function [t, v, cur] = sources(f, d)
    % The pack voltage and current of the log, whichever message version it has (units as the export stores them).
    t = zeros(0, 1);
    v = t;
    cur = t;
    list = {'ENERGY', {'voltage', 'bat'}, {'current', 'amps'}; 'BAT', {'voltage'}, {'amps'}; ...
        'ROTORCRAFT_STATUS', {'vsupply'}, {}};
    for k = 1:size(list, 1)
        name = list{k, 1};
        if ~pprz.has(d, name)
            continue
        end
        m = d.(name);
        vf = list{k, 2}(cellfun(@(x) isfield(m, x) && ~isempty(m.(x)), list{k, 2}));
        if isempty(vf)
            continue
        end
        t = double(m.t(:));
        v = double(m.(vf{1})(:)) * volt_scale(f, name, vf{1});
        cur = NaN(size(t));
        cf = list{k, 3}(cellfun(@(x) isfield(m, x) && ~isempty(m.(x)), list{k, 3}));
        if ~isempty(cf)
            cur = double(m.(cf{1})(:)) * amp_scale(f, name, cf{1});
        end
        ok = v > 0 & isfinite(v);
        [t, order] = sort(t(ok));
        v = v(ok);
        v = v(order);
        cur = cur(ok);
        cur = cur(order);
        return
    end
end

function s = volt_scale(f, msg, field)
    % 0.1 where the export kept a voltage in decivolt (no alt_unit in that protocol)
    u = '';
    if isstruct(f) && isfield(f, 'messages')
        u = pprz.unit(f, msg, field);
    end
    s = 1;
    if any(strcmpi(u, {'decivolt', '1e-1V'}))
        s = 0.1;
    end
end

function s = amp_scale(f, msg, field)
    u = '';
    if isstruct(f) && isfield(f, 'messages')
        u = pprz.unit(f, msg, field);
    end
    s = 1;
    if any(strcmpi(u, {'centiamp', '1e-2A'}))
        s = 0.01;
    elseif strcmpi(u, 'mA')
        s = 0.001;
    end
end

function s = settings(f, opts, v)
    af = '';
    if isstruct(f) && isfield(f, 'aircraft') && isfield(f.aircraft, 'config') && isfield(f.aircraft.config, 'xml') ...
            && isfield(f.aircraft.config.xml, 'airframe')
        af = char(f.aircraft.config.xml.airframe);
    end
    [cells, ~] = define(af, 'BAT_NB_CELLS');
    [capacity, cap_unit] = define(af, 'BAT_CAPACITY');
    if strcmpi(cap_unit, 'Ah')
        capacity = capacity * 1000;
    end
    [res, res_unit] = define(af, 'BAT_CELL_RESISTANCE');
    if strcmpi(res_unit, 'Ohm')
        res = res * 1000;
    end
    chem = '';
    tag = regexp(af, '<define\s[^>]*name\s*=\s*"BAT_TYPE"[^>]*>', 'match', 'once');
    if ~isempty(tag)
        raw = upper(regexprep(attribute(tag, 'value'), '[_\- "]', ''));
        names = {'LIPO', 'lipo'; 'LIHV', 'lihv'; 'LIPOHV', 'lihv'; 'LIION', 'liion'; 'LIFE', 'life'; 'LIFEPO4', 'life'};
        k = find(strcmp(names(:, 1), raw), 1);
        if ~isempty(k)
            chem = names{k, 2};
        end
    end
    s = struct();
    s.guessed = struct();
    s.chemistry = pick(opts.chemistry, chem);
    s.guessed.chemistry = isempty(s.chemistry);
    if s.guessed.chemistry
        s.chemistry = 'lipo';
    end
    s.chemistry = lower(char(s.chemistry));
    s.cells = pick(opts.cells, cells);
    s.guessed.cells = isempty(s.cells);
    if s.guessed.cells && ~isempty(v)
        full = curve(s.chemistry);
        margin = 0.05 + 0.1 * strcmp(s.chemistry, 'life');
        s.cells = max(1, ceil(max(v) / (full(end) + margin)));
    end
    s.capacity_mah = pick(opts.capacity, capacity);
    s.resistance_mohm = pick(opts.resistance, res);
    levels = {'low', 'LOW_BAT_LEVEL', 3.5; 'critic', 'CRITIC_BAT_LEVEL', 3.25; 'catastrophic', 'CATASTROPHIC_BAT_LEVEL', 3.0};
    for k = 1:size(levels, 1)
        key = [levels{k, 1} '_v'];
        s.(key) = pick(opts.(levels{k, 1}), define(af, levels{k, 2}));
        s.guessed.(key) = isempty(s.(key));
        if s.guessed.(key) && ~isempty(s.cells)
            s.(key) = levels{k, 3} * s.cells;
        end
    end
end

function v = pick(given, airframe)
    v = given;
    if isempty(v)
        v = airframe;
    end
end

function [value, unit] = define(xml, name)
    % A positive number from <define name="NAME" value=".." unit=".."> (with the prefix of its section), else [].
    value = [];
    unit = '';
    if isempty(xml)
        return
    end
    sections = regexp(xml, '<section\s([^>]*)>(.*?)</section>', 'tokens');
    for k = 1:numel(sections)
        prefix = attribute(['<s ' sections{k}{1} '>'], 'prefix');
        tags = regexp(sections{k}{2}, '<define\s[^>]*>', 'match');
        for j = 1:numel(tags)
            if strcmp([prefix attribute(tags{j}, 'name')], name)
                x = str2double(strrep(attribute(tags{j}, 'value'), '"', ''));
                if isfinite(x) && x > 0
                    value = x;
                    unit = attribute(tags{j}, 'unit');
                end
                return
            end
        end
    end
end

function v = attribute(tag, name)
    v = regexp(tag, ['\s' name '\s*=\s*"([^"]*)"'], 'tokens', 'once');
    if isempty(v)
        v = '';
    else
        v = strtrim(v{1});
    end
end

function r = fit_resistance(t, vc, cur)
    % R per cell: least squares of dV = -R dI over 2 s, for current changes of at least 1 A; [] if too few.
    ok = ~isnan(cur);
    t = t(ok);
    vc = vc(ok);
    cur = cur(ok);
    r = [];
    sxy = 0;
    sxx = 0;
    n = 0;
    j = 1;
    for i = 1:numel(t)
        while j <= numel(t) && t(j) < t(i) + 2
            j = j + 1;
        end
        if j > numel(t)
            break
        end
        di = cur(j) - cur(i);
        if t(j) - t(i) > 4 || abs(di) < 1
            continue
        end
        sxy = sxy + (vc(j) - vc(i)) * di;
        sxx = sxx + di ^ 2;
        n = n + 1;
    end
    if n >= 10
        r = -sxy / sxx;
    end
    if ~(r > 0 && r < 1)
        r = [];
    end
end

function o = curve(chemistry)
    % Cell voltage at rest every 5 % of charge, empty to full (the PprzGCS energy panel's curves)
    switch lower(char(chemistry))
        case 'lihv'
            o = [3.30 3.62 3.71 3.74 3.77 3.79 3.81 3.83 3.85 3.87 3.90 3.93 3.96 4.00 4.05 4.09 4.14 4.19 4.24 4.29 4.35];
        case 'liion'
            o = [3.00 3.30 3.42 3.48 3.53 3.57 3.60 3.63 3.66 3.70 3.73 3.76 3.80 3.83 3.87 3.91 3.96 4.01 4.06 4.13 4.20];
        case 'life'
            o = [2.48 3.09 3.21 3.23 3.25 3.27 3.28 3.29 3.30 3.305 3.306 3.307 3.309 3.312 3.32 3.34 3.345 3.347 3.35 3.36 3.51];
        otherwise
            o = [3.27 3.61 3.69 3.71 3.73 3.75 3.77 3.79 3.80 3.82 3.84 3.85 3.87 3.91 3.95 3.98 4.02 4.08 4.11 4.15 4.20];
    end
    o = o(:);
end

function s = soc_of_ocv(o, v)
    s = interp1(o, (0:20)' / 20, min(max(v, o(1)), o(end)));
end

function e = energy_of_soc(o, s)
    % energy left over the energy of a full cell (the last percents hold less energy, at a lower voltage)
    cum = [0; cumsum((o(1:end - 1) + o(2:end)) / 2 / 20)];
    e = interp1((0:20)' / 20, cum, min(max(s, 0), 1)) / cum(end);
end

function m = mean_ocv(o)
    m = sum((o(1:end - 1) + o(2:end)) / 2 / 20);
end

function txt = label(s)
    names = struct('lipo', 'LiPo', 'lihv', 'LiHV', 'liion', 'Li-ion', 'life', 'LiFe');
    txt = names.(s.chemistry);
    if ~isempty(s.cells)
        txt = sprintf('%dS %s', s.cells, txt);
    end
    if ~isempty(s.capacity_mah)
        txt = sprintf('%s, %.0f mAh', txt, s.capacity_mah);
    end
end
