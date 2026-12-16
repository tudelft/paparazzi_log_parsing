function out = plot_yaw_control(f)
%PLOT_YAW_CONTROL What the INDI stabilisation asked in yaw and what the control allocation gave it.
%   The WLS allocation of the stabilisation loop solves G1·u = v for the actuator commands u, with the asked
%   angular accelerations v (WLS_V) weighted by Wv: when the actuators cannot give everything, the axis with the
%   lowest weight (yaw, on most airframes) is given up first, and a low weight is also traded against the actuator
%   effort (Wu), so it can fall short without any actuator at a limit. Given = G1 (EFF_MAT_STAB, as scheduled in flight)
%   × u (WLS_U), per axis and split into motors and surfaces (ACT_IS_SERVO). An axis falls short where
%   |asked − given| is over 0.5 rad/s² and over 30 % of the asked value (10 Hz means).
%   Panels: yaw rate and its reference; asked and given yaw acceleration; the yaw given by the motors and by the
%   surfaces; the time each axis falls short per mean wing tilt (tilt wings, 10° bins) or mode; asked against given.
%   plot_yaw_control(f)         f from pprz_flight (or a data struct)
%   out = plot_yaw_control(f)   also returns t, asked, given ([roll pitch yaw], rad/s²), short and flying
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    if ~pprz.has(d, 'WLS_V.v') || ~pprz.has(d, 'WLS_U.u') || ~pprz.has(d, 'EFF_MAT_STAB.G1_yaw')
        error('plot_yaw_control:data', 'Needs WLS_V, WLS_U and EFF_MAT_STAB.');
    end
    [tu, u] = stab_rows(d.WLS_U, 'u');
    [tv, v, wv] = stab_rows(d.WLS_V, 'v');
    v = interp1(tv, v(:, 1:3), tu, 'previous', 'extrap');
    e = d.EFF_MAT_STAB;
    [te, first] = unique(double(e.t(:)));
    k = discretize(tu, [te; inf]);
    k(isnan(k)) = 1;
    axes_ = {'G1_roll', 'G1_pitch', 'G1_yaw'};
    given = zeros(numel(tu), 3);
    for a = 1:3
        g = double(e.(axes_{a})(first, :));
        given(:, a) = sum(g(k, :) .* u, 2);
    end
    servo = s.u_servo;
    if numel(servo) ~= size(u, 2)
        servo = min(double(d.WLS_U.u_min), [], 1) < 0;
    end
    gy = double(e.G1_yaw(first, :));
    yaw_motors = sum(gy(k, ~servo) .* u(:, ~servo), 2);
    yaw_surfaces = sum(gy(k, servo) .* u(:, servo), 2);

    % To the 10 Hz time base of the flight state
    w = max(1, round(1 / median(diff(tu)) / s.rate));
    to_s = @(x) interp1(tu, movmean(x, w, 1, 'omitnan'), s.t, 'linear', NaN);
    asked = to_s(v);
    given = to_s(given);
    yaw_motors = to_s(yaw_motors);
    yaw_surfaces = to_s(yaw_surfaces);
    gap = abs(asked - given);
    short = gap > 0.5 & gap > 0.3 * abs(asked);
    flying = s.airborne & ~strcmp(s.mode_name, 'KILL') & all(isfinite(asked), 2);

    weights = '';
    if ~isempty(wv)
        wm = median(wv, 1, 'omitnan');
        weights = sprintf(', allocation weights roll %g, pitch %g, yaw %g', wm(1), wm(2), wm(3));
    end
    axs = pprz.tiles([4 2], sprintf('Yaw control: asked yaw not given %.0f %% of the flight time%s', ...
        100 * nnz(short(:, 3) & flying) / max(1, nnz(flying)), weights), [1 2; 1 2; 1 2; 1 1; 1 1]);
    blue = [0 0.45 0.74];
    orange = [0.85 0.33 0.10];
    green = [0.47 0.67 0.19];
    dark = [0.15 0.15 0.15];

    ax = axs(1);
    if s.has.rate_ref
        plot(ax, s.t, s.r_ref, '--', 'Color', dark, 'DisplayName', 'Reference');
    end
    plot(ax, s.t, s.r, '-', 'Color', blue, 'DisplayName', 'Yaw rate');
    ylabel(ax, 'Yaw rate [deg/s]');
    xlabel(ax, 'Time [s]', 'Visible', false);

    ax = axs(2);
    plot(ax, s.t, asked(:, 3), '-', 'Color', dark, 'DisplayName', 'Asked (WLS_V)');
    plot(ax, s.t, given(:, 3), '-', 'Color', blue, 'DisplayName', 'Given (G1·u)');
    y = given(:, 3);
    y(~short(:, 3) | ~flying) = NaN;
    plot(ax, s.t, y, '-', 'Color', orange, 'LineWidth', 3, 'DisplayName', 'Not given');
    ylabel(ax, 'Yaw accel. [rad/s²]');
    xlabel(ax, 'Time [s]', 'Visible', false);

    ax = axs(3);
    plot(ax, s.t, yaw_motors, '-', 'Color', blue, 'DisplayName', 'From the motors');
    plot(ax, s.t, yaw_surfaces, '-', 'Color', green, 'DisplayName', 'From the surfaces');
    ylabel(ax, 'Yaw accel. [rad/s²]');
    xlabel(ax, 'Time [s]');
    for a = 1:3
        legend(axs(a), 'Location', 'eastoutside', 'Interpreter', 'none');
    end
    set(axs(1:3), 'XLim', s.t([1 end]));

    % Time each axis falls short, per tilt bin or mode
    if s.has.tilt
        edges = 0:10:90;
        groups = arrayfun(@(e) s.tilt >= e & s.tilt < e + 10, edges(1:end - 1), 'UniformOutput', false);
        labels = arrayfun(@(e) sprintf('%d–%d', e, e + 10), edges(1:end - 1), 'UniformOutput', false);
        what = 'Mean tilt [deg]';
    else
        labels = unique(s.mode_name(flying & ~cellfun(@isempty, s.mode_name)), 'stable')';
        groups = cellfun(@(m) strcmp(s.mode_name, m), labels, 'UniformOutput', false);
        what = 'Mode';
    end
    values = nan(numel(groups), 3);
    for g = 1:numel(groups)
        in = flying & groups{g};
        if nnz(in) >= 50
            values(g, :) = 100 * sum(short(in, :), 1) / nnz(in);
        end
    end
    keep = any(isfinite(values), 2);
    values = values(keep, :);
    labels = labels(keep);
    ax = axs(4);
    if ~isempty(values)
        if size(values, 1) == 1
            h = bar(ax, [1; 2], [values; nan(1, 3)]);
            set(ax, 'XLim', [0.5 1.5]);
        else
            h = bar(ax, (1:size(values, 1))', values);
        end
        colors = [blue; orange; green];
        for a = 1:min(numel(h), 3)
            try
                h(a).FaceColor = colors(a, :);
            catch  % the test stand-in
            end
        end
        legend(ax, {'Roll', 'Pitch', 'Yaw'}, 'Location', 'northwest');
    end
    set(ax, 'XTick', 1:numel(labels), 'XTickLabel', labels, 'TickLabelInterpreter', 'none');
    ylabel(ax, 'Not given [% of the time]');
    xlabel(ax, what);

    % Asked against given yaw
    ax = axs(5);
    in = find(flying);
    if s.has.tilt
        c = s.tilt(in);
        cname = 'Mean tilt [deg]';
    else
        c = s.vair(in);
        cname = 'Airspeed [m/s]';
    end
    scatter(ax, asked(in, 3), given(in, 3), 6, c, 'filled', 'DisplayName', 'In flight (10 Hz)');
    lim = max(1, max(abs([asked(in, 3); given(in, 3)])));
    plot(ax, [-lim lim], [-lim lim], '--', 'Color', dark, 'DisplayName', 'All given');
    colormap(ax, parula(256));
    cb = colorbar(ax);
    try
        cb.Label.String = cname;
    catch  % the test stand-in
    end
    set(ax, 'XLim', [-lim lim], 'YLim', [-lim lim]);
    legend(ax, 'Location', 'northwest');
    xlabel(ax, 'Asked yaw accel. [rad/s²]');
    ylabel(ax, 'Given yaw accel. [rad/s²]');
    if nargout > 0
        out = struct('t', s.t, 'asked', asked, 'given', given, 'short', short, 'flying', flying);
    end
end

function [t, x, wv] = stab_rows(m, field)
    % The rows of the stabilisation loop (all rows when the message has no loop name), sorted by time
    rows = true(size(m.t));
    if isfield(m, 'loop')
        loops = strtrim(cellstr(m.loop));
        if any(strcmp(loops, 'stab'))
            rows = strcmp(loops, 'stab');
        end
    end
    [t, order] = unique(double(m.t(rows)));
    x = double(m.(field)(rows, :));
    x = x(order, :);
    wv = [];
    if isfield(m, 'Wv')
        wv = double(m.Wv(rows, :));
        wv = wv(order, :);
    end
end
