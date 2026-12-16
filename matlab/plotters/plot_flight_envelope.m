function out = plot_flight_envelope(f)
%PLOT_FLIGHT_ENVELOPE Where a tilt-wing aircraft flew: airspeed against the mean wing tilt for all of the flight
%   (0.5 s means while airborne), where plot_trim_map only keeps the steady points. Four views of the same plane:
%   the time spent per 5° × 1 m/s cell, the pitch, the share of the time with an actuator of the stabilisation
%   allocation at a limit (WLS_U, within 1 % of its range) and the attitude error (√(roll² + pitch²) of reference
%   − measured, RMS over the 0.5 s). The airframe's NAV tilt schedule is drawn on each.
%   Airspeed is |ground velocity − wind| (pprz.flight_state).
%   plot_flight_envelope(f)         f from pprz_flight (or a data struct)
%   out = plot_flight_envelope(f)   also returns the 0.5 s means (tilt, vair, pitch, sat, err) and time_s per cell
    s = pprz.flight_state(f);
    n = max(1, round(0.5 * s.rate));
    g = ceil((1:numel(s.t))' / n);
    blk = @(x) accumarray(g, double(x), [], @mean);
    fly = accumarray(g, double(s.airborne & isfinite(s.tilt) & isfinite(s.vair)), [], @min) > 0;
    tilt = blk(s.tilt);
    vair = blk(s.vair);
    pitch = blk(s.theta);
    sat = nan(size(tilt));
    if ~isempty(s.u_sat)
        sat = 100 * blk(any(s.u_sat, 2));
    end
    err = nan(size(tilt));
    if s.has.att_ref
        err = sqrt(blk((s.phi_ref - s.phi) .^ 2 + (s.theta_ref - s.theta) .^ 2));
    end
    tilt = tilt(fly);
    vair = vair(fly);
    pitch = pitch(fly);
    sat = sat(fly);
    err = err(fly);
    vmax = max([1; vair]) + 1;

    axs = pprz.tiles([2 2], sprintf('Flight envelope: %.0f s in flight (airspeed: wind %s)', numel(tilt) * n / s.rate, ...
        s.wind.source));

    % Time spent per cell
    ax = axs(1);
    xe = -2.5:5:92.5;
    ye = 0:1:ceil(vmax);
    counts = histcounts2(tilt, vair, xe, ye) * n / s.rate;
    h = imagesc(ax, xe(1:end - 1) + 2.5, ye(1:end - 1) + 0.5, counts');
    try
        set(h, 'AlphaData', counts' > 0);
    catch  % the test stand-in
    end
    set(ax, 'YDir', 'normal');
    colormap(ax, flipud(gray(256)) * 0.8 + 0.2 * [0 0.45 0.74]);
    bar_label(ax, 'Time [s]');
    schedule(ax, s);
    ylabel(ax, 'Airspeed [m/s]');
    xlabel(ax, 'Mean tilt [deg]');

    % Pitch (blue nose down, red nose up)
    ax = axs(2);
    order = 1:numel(pitch);
    scatter(ax, tilt(order), vair(order), 10, pitch(order), 'filled', 'DisplayName', 'In flight (0.5 s)');
    c = max(5, quantile_(abs(pitch), 0.98));
    colormap(ax, diverging());
    set(ax, 'CLim', [-c c]);
    bar_label(ax, 'Pitch [deg]');
    schedule(ax, s);

    % Actuators at a limit
    ax = axs(3);
    if any(isfinite(sat))
        [~, order] = sort(sat);  % the saturated points on top
        scatter(ax, tilt(order), vair(order), 10, sat(order), 'filled', 'DisplayName', 'In flight (0.5 s)');
        colormap(ax, [linspace(0.85, 0.85, 256)', linspace(0.85, 0.15, 256)', linspace(0.85, 0.1, 256)']);
        set(ax, 'CLim', [0 100]);
        bar_label(ax, 'Time with an actuator at a limit [%]');
    else
        text(ax, 45, vmax / 2, 'No control allocation (WLS_U) logged', 'HorizontalAlignment', 'center', 'Interpreter', 'none');
    end
    schedule(ax, s);

    % Attitude error
    ax = axs(4);
    if any(isfinite(err))
        [~, order] = sort(err);
        scatter(ax, tilt(order), vair(order), 10, err(order), 'filled', 'DisplayName', 'In flight (0.5 s)');
        colormap(ax, parula(256));
        set(ax, 'CLim', [0 max(2, quantile_(err, 0.98))]);
        bar_label(ax, 'Attitude error [deg]');
    else
        text(ax, 45, vmax / 2, 'No attitude reference (STAB_ATTITUDE) logged', 'HorizontalAlignment', 'center', ...
            'Interpreter', 'none');
    end
    schedule(ax, s);

    for a = 1:4
        ylabel(axs(a), 'Airspeed [m/s]');
        xlabel(axs(a), 'Mean tilt [deg]');
        set(axs(a), 'XLim', [-3 93], 'YLim', [0 vmax]);
        if a > 1 || ~isempty(s.schedule.speed)  % the time cells have no legend entry
            legend(axs(a), 'Location', 'northeast');
        end
    end
    if nargout > 0
        out = struct('tilt', tilt, 'vair', vair, 'pitch', pitch, 'sat', sat, 'err', err, 'time_s', counts);
    end
end

function schedule(ax, s)
    if ~isempty(s.schedule.speed)
        plot(ax, s.schedule.deg, s.schedule.speed, '-.', 'Color', [0.1 0.1 0.1], 'LineWidth', 1.5, ...
            'DisplayName', 'NAV schedule (airframe)');
    end
end

function bar_label(ax, name)
    cb = colorbar(ax);
    try
        cb.Label.String = name;
    catch  % the test stand-in
    end
end

function map = diverging()
    x = linspace(-1, 1, 256)';
    map = interp1([-1; 0; 1], [0 0.35 0.75; 0.78 0.78 0.78; 0.8 0.2 0.1], x);
end

function v = quantile_(x, p)
    x = sort(x(isfinite(x)));
    if isempty(x)
        v = 0;
    else
        v = x(max(1, min(numel(x), round(p * numel(x)))));
    end
end
