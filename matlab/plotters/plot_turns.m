function plot_turns(f)
%PLOT_TURNS Turn coordination in wing-borne flight (airspeed above 6 m/s): the turn rate (heading change, 1 s
%   mean) against the coordinated turn rate g·tan(roll)/airspeed; the lateral body acceleration (IMU, 1 Hz
%   low-pass), which stays near 0 in a coordinated turn; the measured against the coordinated rate; and per turn
%   (turn rate above 5°/s for at least 3 s and 30° of heading) the height lost against the largest roll.
%   Airspeed is |ground velocity − wind| (pprz.flight_state).
%   plot_turns(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    dt = 1 / s.rate;
    rate = movmean([NaN; diff(s.psi_cont) / dt], s.rate, 'omitnan');
    wing = s.airborne & s.vair > 6;
    coordinated = rad2deg(9.81 * tand(s.phi) ./ s.vair);
    coordinated(~wing) = NaN;
    measured = rate;
    measured(~wing) = NaN;
    turns = find_turns(s, rate, wing);
    if s.has.tilt
        colour = s.tilt;
        colour_label = 'Mean tilt [deg]';
    else
        colour = s.vair;
        colour_label = 'Airspeed [m/s]';
    end
    axs = pprz.tiles([3 2], sprintf('Turns (%d turns of 30° or more above 6 m/s)', numel(turns)), [1 2; 1 2; 1 1; 1 1]);

    ax = axs(1);
    plot(ax, s.t, measured, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Turn rate');
    plot(ax, s.t, coordinated, '--', 'Color', [0.85 0.33 0.10], 'LineWidth', 1.2, 'DisplayName', 'g·tan(roll)/airspeed');
    ylabel(ax, 'Turn rate [deg/s]');
    xlabel(ax, 'Time [s]');
    legend(ax, 'Location', 'eastoutside');

    ax = axs(2);
    [ta, ay] = lateral(d, f);
    if ~isempty(ta)
        y = interp1(ta, ay, s.t, 'linear', NaN);
        y(~s.airborne) = NaN;
        plot(ax, s.t, y, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Lateral (1 Hz)');
        legend(ax, 'Location', 'eastoutside');
    end
    ylabel(ax, 'Lateral accel. [m/s²]');
    xlabel(ax, 'Time [s]');
    set(axs(1:2), 'XLim', s.t([1 end]));

    ax = axs(3);
    ok = isfinite(measured) & isfinite(coordinated);
    scatter(ax, coordinated(ok), measured(ok), 6, colour(ok), 'filled', 'DisplayName', 'In flight above 6 m/s');
    lim = max([abs(coordinated(ok)); abs(measured(ok)); 10]);
    lim = min(lim, 90);
    plot(ax, [-lim lim], [-lim lim], '--', 'Color', pprz.ink(ax), 'DisplayName', 'Coordinated');
    set(ax, 'XLim', [-lim lim], 'YLim', [-lim lim]);
    colormap(ax, parula(256));
    ylabel(ax, 'Turn rate [deg/s]');
    xlabel(ax, 'g·tan(roll)/airspeed [deg/s]');
    legend(ax, 'Location', 'northwest');

    ax = axs(4);
    lims = [min(colour(ok)), max(colour(ok))];
    if isempty(lims) || ~all(isfinite(lims)) || lims(2) <= lims(1)
        lims = [0 1];
    end
    set(axs(3:4), 'CLim', lims);  % one colour bar (right) for both
    if ~isempty(turns)
        scatter(ax, [turns.roll]', [turns.lost]', 40, [turns.colour]', 'filled', 'DisplayName', 'Turns');
        for k = 1:numel(turns)
            text(ax, turns(k).roll, turns(k).lost, sprintf('  %.0f s', turns(k).t0), 'FontSize', 8);
        end
    end
    colormap(ax, parula(256));
    cb = colorbar(ax);
    try
        cb.Label.String = colour_label;
    catch  % the test stand-in
    end
    ylabel(ax, 'Height lost in the turn [m]');
    xlabel(ax, 'Largest |roll| in the turn [deg]');
end

function turns = find_turns(s, rate, wing)
    turns = struct('t0', {}, 't1', {}, 'roll', {}, 'lost', {}, 'colour', {});
    on = wing & abs(rate) > 5;
    edges = diff([0; on; 0]);
    starts = find(edges == 1);
    stops = find(edges == -1) - 1;
    for k = 1:numel(starts)
        i = starts(k):stops(k);
        if numel(i) < 3 * s.rate || abs(s.psi_cont(i(end)) - s.psi_cont(i(1))) < 30
            continue
        end
        c = s.vair(i);
        if any(isfinite(s.tilt(i)))
            c = s.tilt(i);
        end
        turns(end + 1) = struct('t0', s.t(i(1)), 't1', s.t(i(end)), 'roll', max(abs(s.phi(i))), ...
            'lost', s.up(i(1)) - min(s.up(i)), 'colour', mean(c, 'omitnan')); %#ok<AGROW>
    end
end

function [t, ay] = lateral(d, f)
    % Body y acceleration of the first accelerometer, low-passed at 1 Hz
    t = [];
    ay = [];
    for msg = {'IMU_ACCEL', 'IMU_ACCEL_SCALED'}
        if pprz.has(d, msg{1}) && isfield(d.(msg{1}), 'ay')
            m = d.(msg{1});
            rows = true(size(m.t));
            if isfield(m, 'id')
                ids = unique(m.id);
                rows = m.id == ids(1);
            end
            [t, k] = unique(double(m.t(rows)));
            y = double(m.ay(rows));
            y = y(k);
            if numel(t) < 10
                t = [];
                return
            end
            if any(strcmp(pprz.unit(f, msg{1}, 'ay'), {'g'}))
                y = 9.81 * y;
            end
            fs = 1 / median(diff(t));
            tu = (t(1):1 / fs:t(end))';
            ay = pprz.lowpass(interp1(t, y, tu), 1, fs);
            t = tu;
            return
        end
    end
end
