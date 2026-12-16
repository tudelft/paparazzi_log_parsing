function plot_tilt_actuator(f)
%PLOT_TILT_ACTUATOR How the wing tilt actuators follow their setpoints: tracking error (with the stretches
%   where a wing is more than 3° off but not moving, slower than 1°/s for at least 1 s), tilt rate, the lag of
%   each wing behind its setpoint in every tilt change of 5° or more (pprz.tilt_changes: from the setpoint
%   passing 50 % of the change until the wing does) and the actuator power while moving against airspeed
%   (aerodynamic load). EFF_SCHEDULING_CARGODRONE; airspeed from pprz.flight_state.
%   plot_tilt_actuator(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    wings = {'front', 'Front', [0 0.45 0.74]; 'back', 'Back', [0.85 0.33 0.10]};
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    m = d.EFF_SCHEDULING_CARGODRONE;
    has_power = isfield(m, 'front_power') && ~isempty(m.front_power);
    dt = 1 / s.rate;
    rate = struct();
    stuck = struct();
    total = 0;
    count = 0;
    for w = 1:2
        x = s.(['tilt_' wings{w, 1}]);
        rate.(wings{w, 1}) = movmean([NaN; diff(x) / dt], round(0.5 / dt), 'omitnan');
        err = x - s.(['tilt_' wings{w, 1} '_sp']);
        still = abs(err) > 3 & abs(rate.(wings{w, 1})) < 1;
        [still, n] = at_least(still, round(1 / dt));
        stuck.(wings{w, 1}) = still;
        total = total + nnz(still) * dt;
        count = count + n;
    end
    ev = pprz.tilt_changes(s, 5);
    axs = pprz.tiles(3 + has_power, sprintf('Tilt actuators: %d stretches not moving while off (%.0f s), %d tilt changes', ...
        count, total, numel(ev)));

    ax = axs(1);
    for w = 1:2
        err = s.(['tilt_' wings{w, 1}]) - s.(['tilt_' wings{w, 1} '_sp']);
        plot(ax, s.t, err, '-', 'Color', wings{w, 3}, 'DisplayName', [wings{w, 2} ' (measured − setpoint)']);
        bad = err;
        bad(~stuck.(wings{w, 1})) = NaN;
        plot(ax, s.t, bad, '-', 'Color', pprz.ink(ax, wings{w, 3}), 'LineWidth', 3, 'DisplayName', [wings{w, 2} ' not moving']);
    end
    ylabel(ax, 'Tilt error [deg]');

    ax = axs(2);
    for w = 1:2
        plot(ax, s.t, rate.(wings{w, 1}), '-', 'Color', wings{w, 3}, 'DisplayName', wings{w, 2});
    end
    ylabel(ax, 'Tilt rate [deg/s]');

    ax = axs(3);
    t0 = [ev.t0]';
    if isempty(t0)
        t0 = zeros(0, 1);
    end
    for w = 1:2
        delay = reshape([ev.([wings{w, 1} '_delay50'])], [], 1);
        plot(ax, t0, delay, 'o', 'Color', wings{w, 3}, 'MarkerFaceColor', wings{w, 3}, ...
            'DisplayName', [wings{w, 2} ' lag at 50 %']);
    end
    lag = reshape([ev.back_delay50] - [ev.front_delay50], [], 1);
    plot(ax, t0, lag, 'd', 'Color', pprz.ink(ax), 'DisplayName', 'Back − front');
    ylabel(ax, 'Lag behind setpoint [s]');
    xlabel(ax, 'Time [s]');

    if has_power
        ax = axs(4);
        markers = {'o', '^'};
        for w = 1:2
            moving = abs(rate.(wings{w, 1})) > 2 & s.airborne;
            power = held(m.t, m.([wings{w, 1} '_power']), s.t);
            scatter(ax, s.vair(moving), power(moving), 12, s.(['tilt_' wings{w, 1}])(moving), 'filled', ...
                'Marker', markers{w}, ...
                'DisplayName', [wings{w, 2} ' (colour: tilt)']);
        end
        colormap(ax, parula(256));
        colorbar(ax);
        ylabel(ax, 'Power while moving [%]');
        xlabel(ax, 'Airspeed [m/s]');
    end
    for k = 1:numel(axs)
        legend(axs(k), 'Location', 'eastoutside', 'Interpreter', 'none');  % the panels keep the same width
    end
    set(axs(1:3), 'XLim', s.t([1 end]));
end

function [mask, n] = at_least(mask, len)
    % Only runs of at least len samples, and how many runs
    mask = mask(:);
    edges = diff([0; mask; 0]);
    starts = find(edges == 1);
    stops = find(edges == -1) - 1;
    keep = stops - starts + 1 >= len;
    mask(:) = false;
    for k = reshape(find(keep), 1, [])
        mask(starts(k):stops(k)) = true;
    end
    n = nnz(keep);
end

function y = held(tm, x, t)
    [tm, k] = unique(double(tm(:)));
    x = double(x(k));
    y = nan(size(t));
    if numel(tm) > 1
        y = interp1(tm, x, t, 'previous', NaN);
    end
end
