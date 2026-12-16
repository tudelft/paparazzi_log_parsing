function out = plot_pitch_trim(f)
%PLOT_PITCH_TRIM The NAV pitch trim loop of the CargoUAS tilt wing (CARGODRONE_PITCH_TRIM): in NAV with tilt mode
%   PITCH, the mean wing tilt is the airspeed schedule plus an offset that the loop steps (wings up when the
%   filtered pitch stays above the band, down when below) until the pitch settles inside the band.
%   Panels: the scheduled, commanded (schedule + offset) and measured mean tilt with the steps; the offset; the
%   pitch and its filtered value against the target and band; the loop state; and why it was frozen.
%   The target and band are the logged settings (cargodrone_pitch_trim_params), else the firmware defaults 0 and
%   ±5°. Schedule, offset and filtered pitch are only shown while the loop runs (state not Inactive). The offset
%   also moves without a step where its bounds pull it in (to keep the mean tilt within its limits and above the
%   hover floor when slow); only the loop's own steps are marked.
%   plot_pitch_trim(f)         f from pprz_flight (or a data struct)
%   out = plot_pitch_trim(f)   also returns the times of the steps (up, down) and the running and frozen time [s]
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    m = d.CARGODRONE_PITCH_TRIM;
    t = double(m.t(:));
    status = double(m.status(:));
    running = status > 0;
    shown = @(x) mask(double(x(:)), running);
    [target, target_src] = setting(f, 'cargodrone_pitch_trim_params.target_deg', 0, t);
    [band, band_src] = setting(f, 'cargodrone_pitch_trim_params.band_deg', 5, t);

    % Steps: the step counter goes up (it restarts at 0 when the loop starts again)
    steps = double(m.steps(:));
    offset = double(m.offset(:));
    k = find(diff(steps) > 0) + 1;
    dir = sign(offset(k) - offset(k - 1));
    up = k(dir > 0);
    down = k(dir < 0);
    other = k(dir == 0);  % the offset bound took the step back in the same sample

    in_band = running & status >= 2 & abs(double(m.theta_filt(:)) - target) <= band;
    deciding = running & status >= 2;
    dt = median(diff(t), 'omitnan');
    title_ = sprintf('Pitch trim loop: ran %.0f s (frozen %.0f s), %d steps (%d wings up, %d down), pitch in band %.0f %% of the time it decided', ...
        nnz(running) * dt, nnz(status == 1) * dt, numel(k), numel(up), numel(down), 100 * nnz(in_band) / max(1, nnz(deciding)));
    if ~any(running)
        title_ = 'Pitch trim loop: did not run in this flight (NAV tilt mode not PITCH, or no NAV)';
    end
    axs = pprz.tiles(5, title_);
    blue = [0 0.45 0.74];
    orange = [0.85 0.33 0.10];
    dark = pprz.ink(axs(1));

    ax = axs(1);
    stairs(ax, t, shown(m.tilt_sched), '-.', 'Color', dark, 'LineWidth', 1.2, 'DisplayName', 'Airspeed schedule');
    stairs(ax, t, double(m.tilt_sp(:)), '--', 'Color', blue, 'LineWidth', 1.5, 'DisplayName', 'Commanded (schedule + offset)');
    plot(ax, s.t, s.tilt, '-', 'Color', orange, 'DisplayName', 'Measured (mean of both wings)');
    tsp = double(m.tilt_sp(:));
    plot(ax, t(up), tsp(up), '^', 'Color', blue, 'MarkerFaceColor', blue, 'MarkerSize', 7, 'DisplayName', 'Step: wings up');
    plot(ax, t(down), tsp(down), 'v', 'Color', orange, 'MarkerFaceColor', orange, 'MarkerSize', 7, 'DisplayName', 'Step: wings down');
    if ~isempty(other)
        plot(ax, t(other), tsp(other), 'o', 'Color', dark, 'DisplayName', 'Step held by the bounds');
    end
    ylabel(ax, 'Mean tilt [deg]');

    ax = axs(2);
    if any(running)
        stairs(ax, t, shown(offset), '-', 'Color', blue, 'LineWidth', 1.5, 'DisplayName', 'Offset');
        plot(ax, t(up), offset(up), '^', 'Color', blue, 'MarkerFaceColor', blue, 'DisplayName', 'Wings up');
        plot(ax, t(down), offset(down), 'v', 'Color', orange, 'MarkerFaceColor', orange, 'DisplayName', 'Wings down');
    else  % nothing to show: say so
        plot(ax, s.t([1 end]), [0 0], ':', 'Color', dark, 'DisplayName', 'No offset');
        set(ax, 'YLim', [-1 1]);
        text(ax, mean(s.t([1 end])), 0.5, 'The loop did not run', 'HorizontalAlignment', 'center');
    end
    ylabel(ax, 'Tilt offset [deg]');

    ax = axs(3);
    plot(ax, t, double(m.theta(:)), '-', 'Color', [0.65 0.65 0.65], 'DisplayName', 'Pitch');
    plot(ax, t, shown(m.theta_filt), '-', 'Color', blue, 'LineWidth', 1.5, 'DisplayName', 'Filtered pitch (loop input)');
    plot(ax, t, target, '-', 'Color', dark, 'DisplayName', label('Target ', target, target_src));
    plot(ax, t, target + band, '--', 'Color', dark, 'DisplayName', label('Band ±', band, band_src));
    plot(ax, t, target - band, '--', 'Color', dark, 'HandleVisibility', 'off');
    theta = double(m.theta(running));
    if ~isempty(theta)  % the pitch is ±90° and more on the ground with the wings up: scale to the flight
        lim = [min([theta; target - band]) max([theta; target + band])];
        set(ax, 'YLim', lim + [-2 2]);
    end
    ylabel(ax, 'Pitch [deg]');

    ax = axs(4);
    states = {'Inactive', 'Frozen', 'Settling', 'In band', 'Counting', 'At limit'};
    stairs(ax, t, status, '-', 'Color', blue, 'LineWidth', 1.5, 'DisplayName', 'Loop state');
    set(ax, 'YTick', 0:5, 'YTickLabel', states, 'YLim', [-0.5 5.5]);
    ylabel(ax, 'Loop state');

    ax = axs(5);
    freeze = double(m.freeze(:));
    reasons = {'Low height', 'Flare', 'No tilt feedback', 'Wing trouble'};
    colors = [blue; orange; 0.47 0.67 0.19; 0.49 0.18 0.56];
    for b = 1:4
        y = b * ones(size(t));
        y(~bitand(uint8(freeze), uint8(2 ^ (b - 1)))) = NaN;
        plot(ax, t, y, '-', 'Color', colors(b, :), 'LineWidth', 6, 'DisplayName', reasons{b});
    end
    set(ax, 'YTick', 1:4, 'YTickLabel', reasons, 'YLim', [0.5 4.5]);
    ylabel(ax, 'Frozen by');

    for a = 1:5
        legend(axs(a), 'Location', 'eastoutside');
    end
    set(axs, 'XLim', s.t([1 end]));
    if nargout > 0
        out = struct('up', t(up), 'down', t(down), 'running_s', nnz(running) * dt, 'frozen_s', nnz(status == 1) * dt);
    end
end

function name = label(what, v, src)
    if all(v == v(1))
        name = sprintf('%s%g° (%s)', what, v(1), src);
    else
        name = sprintf('%s(%s)', what, src);
    end
end

function x = mask(x, keep)
    x(~keep) = NaN;
end

function [v, src] = setting(f, var, default, t)
    % A setting over time (logged values, held), else its default
    v = default * ones(size(t));
    src = 'firmware default';
    try
        x = f.aircraft.settings.values.(strrep(var, '.', '_'));
        ts = double(x.t(:)) - f.time.offset_s;
        xs = double(x.value(:));
        if isempty(xs)
            return
        end
        [ts, order] = sort(ts);
        xs = xs(order);
        v = interp1([-1e9; ts], [xs(1); xs], t, 'previous', xs(end));
        src = 'logged setting';
    catch  % no settings in the export
    end
end
