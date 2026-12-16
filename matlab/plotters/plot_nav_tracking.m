function plot_nav_tracking(f)
%PLOT_NAV_TRACKING How the aircraft follows the flight plan in NAV: the path on a map with the route segments
%   (SEGMENT) and circles (CIRCLE) it was given and the carrot (ROTORCRAFT_FP); the cross-track error to the
%   active segment (left of the track positive) or circle (outside positive), the one whose message came last
%   within 3 s; the guidance speed setpoint (GUIDANCE_INDI_HYBRID speed_sp, north/east) against ground speed, and
%   the airspeed it needs (setpoint − wind) against airspeed; and the height below the carrot. Wind and airspeed
%   from pprz.flight_state.
%   plot_nav_tracking(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    nav = strcmp(s.mode_name, 'NAV');
    if ~any(nav)
        nav = s.airborne;  % no mode names: all of the flight
    end
    seg = primitives(d, 'SEGMENT', {'segment_east_1', 'segment_north_1', 'segment_east_2', 'segment_north_2'});
    circ = primitives(d, 'CIRCLE', {'center_east', 'center_north', 'radius'});
    xtrack = cross_track(s, seg, circ);
    xtrack(~nav) = NaN;

    axs = pprz.tiles([3 2], sprintf('NAV tracking (%.0f s in NAV)', nnz(nav) / s.rate), [3 1; 1 1; 1 1; 1 1]);
    ax = axs(1);
    plot(ax, s.east, s.north, '-', 'Color', [0.75 0.75 0.75], 'DisplayName', 'Path');
    path = [s.east, s.north];
    path(~nav, :) = NaN;
    plot(ax, path(:, 1), path(:, 2), '-', 'Color', [0 0.45 0.74], 'LineWidth', 1.3, 'DisplayName', 'Path in NAV');
    if pprz.has(d, 'ROTORCRAFT_FP.carrot_east')
        fp = d.ROTORCRAFT_FP;
        ce = interp1(unique_t(fp.t), double(fp.carrot_east(unique_k(fp.t))), s.t, 'previous', NaN);
        cn = interp1(unique_t(fp.t), double(fp.carrot_north(unique_k(fp.t))), s.t, 'previous', NaN);
        every = false(size(s.t));
        every(1:s.rate:end) = true;  % one per second
        k = nav & every;
        plot(ax, ce(k), cn(k), '.', 'Color', [0.85 0.33 0.10], 'DisplayName', 'Carrot (1 s)');
    end
    rows = unique(seg.v, 'rows');
    for r = 1:size(rows, 1)
        plot(ax, rows(r, [1 3]), rows(r, [2 4]), '-', 'Color', pprz.ink(ax), 'LineWidth', 2, 'DisplayName', 'Segment', ...
            'HandleVisibility', on_off(r == 1));
    end
    rows = unique(circ.v, 'rows');
    a = linspace(0, 2 * pi, 181)';
    for r = 1:size(rows, 1)
        plot(ax, rows(r, 1) + abs(rows(r, 3)) * cos(a), rows(r, 2) + abs(rows(r, 3)) * sin(a), '--', 'Color', pprz.ink(ax), ...
            'LineWidth', 1.2, 'DisplayName', 'Circle', 'HandleVisibility', on_off(r == 1));
    end
    axis(ax, 'equal');
    xlabel(ax, 'East [m]');
    ylabel(ax, 'North [m]');
    legend(ax, 'Location', 'best');

    ax = axs(2);
    plot(ax, s.t, xtrack, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Cross-track');
    ylabel(ax, 'Cross-track [m]');
    xlabel(ax, 'Time [s]');

    ax = axs(3);
    if pprz.has(d, 'GUIDANCE_INDI_HYBRID.speed_sp_x')
        g = d.GUIDANCE_INDI_HYBRID;
        [tg, k] = unique(double(g.t));
        sp = [double(g.speed_sp_x(k)), double(g.speed_sp_y(k))];
        w = round(1 / median(diff(tg)) / s.rate);
        if w > 1
            sp = movmean(sp, w, 1);
        end
        sp = interp1(tg, sp, s.t, 'linear', NaN);
        sp(~nav, :) = NaN;
        need = hypot(sp(:, 1) - s.wind.north, sp(:, 2) - s.wind.east);
        gs = s.gs;
        va = s.vair;
        gs(~nav) = NaN;
        va(~nav) = NaN;
        plot(ax, s.t, hypot(sp(:, 1), sp(:, 2)), '--', 'Color', pprz.ink(ax, [0.85 0.33 0.10]), 'LineWidth', 1.3, ...
            'DisplayName', 'Speed setpoint');
        plot(ax, s.t, gs, '-', 'Color', [0.85 0.33 0.10], 'DisplayName', 'Ground speed');
        plot(ax, s.t, need, '--', 'Color', pprz.ink(ax, [0 0.45 0.74]), 'LineWidth', 1.3, 'DisplayName', 'Needed airspeed');
        plot(ax, s.t, va, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Airspeed');
        legend(ax, 'Location', 'eastoutside');
    end
    ylabel(ax, 'Speed [m/s]');
    xlabel(ax, 'Time [s]');

    ax = axs(4);
    if pprz.has(d, 'ROTORCRAFT_FP.carrot_up')
        fp = d.ROTORCRAFT_FP;
        cu = interp1(unique_t(fp.t), double(fp.carrot_up(unique_k(fp.t))), s.t, 'previous', NaN);
        below = cu - s.up;
        below(~nav) = NaN;
        plot(ax, s.t, below, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Carrot − height');
    end
    ylabel(ax, 'Below the carrot [m]');
    xlabel(ax, 'Time [s]');
    for k = 2:4
        if k ~= 3
            legend(axs(k), 'Location', 'eastoutside');  % the time panels keep the same width
        end
    end
    set(axs(2:4), 'XLim', s.t([1 end]));
end

function p = primitives(d, msg, fields)
    % The rows of a route message (t and values), empty when not logged
    p = struct('t', zeros(0, 1), 'v', zeros(0, numel(fields)));
    if ~pprz.has(d, msg) || ~all(isfield(d.(msg), fields))
        return
    end
    m = d.(msg);
    p.t = double(m.t(:));
    p.v = zeros(numel(p.t), numel(fields));
    for k = 1:numel(fields)
        p.v(:, k) = double(m.(fields{k})(:));
    end
end

function e = cross_track(s, seg, circ)
    % The distance to the active segment or circle (the one whose message came last within 3 s)
    e = nan(size(s.t));
    ts = last_at(seg.t, s.t);
    tc = last_at(circ.t, s.t);
    at_seg = msg_time(seg.t, ts);
    at_circ = msg_time(circ.t, tc);
    use_seg = s.t - at_seg <= 3 & at_seg >= at_circ;
    use_circ = s.t - at_circ <= 3 & ~use_seg;
    for k = reshape(find(use_seg), 1, [])
        v = seg.v(ts(k), :);
        dir = [v(3) - v(1), v(4) - v(2)];
        len = hypot(dir(1), dir(2));
        if len > 0
            r = [s.east(k) - v(1), s.north(k) - v(2)];
            e(k) = (dir(1) * r(2) - dir(2) * r(1)) / len;  % > 0: left of the track
        end
    end
    for k = reshape(find(use_circ), 1, [])
        v = circ.v(tc(k), :);
        e(k) = hypot(s.east(k) - v(1), s.north(k) - v(2)) - abs(v(3));  % > 0: outside
    end
end

function idx = last_at(tm, t)
    % Index of the last message at or before each time (NaN before the first)
    idx = nan(size(t));
    if isempty(tm)
        return
    end
    [tu, k] = unique(tm, 'last');
    if numel(tu) == 1
        idx(t >= tu) = k;
        return
    end
    i = interp1(tu, (1:numel(tu))', t, 'previous', NaN);
    i(t > tu(end)) = numel(tu);
    ok = isfinite(i);
    idx(ok) = k(i(ok));
end

function t = msg_time(tm, idx)
    % The time of each message index (−Inf for none)
    t = -Inf(size(idx));
    ok = isfinite(idx);
    t(ok) = tm(idx(ok));
end

function t = unique_t(t)
    t = unique(double(t));
end

function k = unique_k(t)
    [~, k] = unique(double(t));
end

function v = on_off(b)
    v = 'off';
    if b
        v = 'on';
    end
end
