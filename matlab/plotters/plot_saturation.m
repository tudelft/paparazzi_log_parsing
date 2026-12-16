function plot_saturation(f)
%PLOT_SATURATION Where the control allocation runs out of authority (WLS_U of the stabilisation loop, at its
%   logged rate): which actuator is at its upper or lower limit over time (within 1 % of the range), how many
%   motors and surfaces are at a limit, the time in flight each actuator spends at each limit, and the time with
%   at least one surface (else any actuator) at a limit per mean wing tilt (tilt wings) or per mode.
%   plot_saturation(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    m = d.WLS_U;
    rows = true(size(m.t));
    if isfield(m, 'loop') && any(strcmp(strtrim(cellstr(m.loop)), 'stab'))
        rows = strcmp(strtrim(cellstr(m.loop)), 'stab');
    end
    t = double(m.t(rows));
    u = double(m.u(rows, :));
    hi = double(m.u_max(rows, :));
    lo = double(m.u_min(rows, :));
    span = hi - lo;
    upper = span > 0 & u >= hi - 0.01 * span;
    lower = span > 0 & u <= lo + 0.01 * span;
    k = size(u, 2);
    names = s.u_names;
    servo = s.u_servo;
    flying = interp1(s.t, double(s.airborne), t, 'previous', 0) > 0.5;

    axs = pprz.tiles([3 2], sprintf('Control saturation (stabilisation allocation, %d actuators)', k), ...
        [1 2; 1 2; 1 1; 1 1]);
    ax = axs(1);
    state = double(upper) - double(lower);  % +1 at the upper limit, −1 at the lower
    imagesc(ax, t, 1:k, state');
    colormap(ax, [0.85 0.33 0.10; 1 1 1; 0 0.45 0.74]);
    set(ax, 'CLim', [-1 1], 'YDir', 'reverse', 'YTick', 1:k, 'YTickLabel', names, 'TickLabelInterpreter', 'none', ...
        'XLim', s.t([1 end]), 'YLim', [0.5 k + 0.5]);
    ylabel(ax, 'At a limit (blue upper, orange lower)');
    xlabel(ax, 'Time [s]');

    ax = axs(2);
    if any(~servo)
        stairs(ax, t, sum(upper(:, ~servo) | lower(:, ~servo), 2), '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Motors');
    end
    if any(servo)
        stairs(ax, t, sum(upper(:, servo) | lower(:, servo), 2), '-', 'Color', [0.85 0.33 0.10], 'DisplayName', 'Surfaces');
    end
    set(ax, 'XLim', s.t([1 end]), 'YLim', [-0.2 max(nnz(servo), nnz(~servo)) + 0.2]);
    ylabel(ax, 'Number at a limit');
    xlabel(ax, 'Time [s]');
    legend(ax, 'Location', 'eastoutside');

    ax = axs(3);
    share = 100 * [mean(upper(flying, :), 1); mean(lower(flying, :), 1)]';
    if ~any(flying)
        share = zeros(k, 2);
    end
    bar(ax, (1:k)', share, 'stacked');
    set(ax, 'XTick', 1:k, 'XTickLabel', names, 'TickLabelInterpreter', 'none', 'XTickLabelRotation', 30);
    ylabel(ax, 'Time in flight at a limit [%]');
    xlabel(ax, 'Actuator');
    legend(ax, {'Upper', 'Lower'}, 'Location', 'best');

    ax = axs(4);
    which = servo;
    what = 'a surface';
    if ~any(which)
        which = true(1, k);
        what = 'an actuator';
    end
    any_sat = any(upper(:, which) | lower(:, which), 2);
    if s.has.tilt
        tilt = interp1(s.t, s.tilt, t, 'linear', NaN);
        edges = 0:10:90;
        labels = arrayfun(@(e) sprintf('%d–%d', e, e + 10), edges(1:end - 1), 'UniformOutput', false);
        groups = arrayfun(@(e) tilt >= e & tilt < e + 10, edges(1:end - 1), 'UniformOutput', false);
        groups{end} = groups{end} | tilt >= 90;
        xname = 'Mean tilt [deg]';
    else
        mode = interp1(s.t, s.mode, t, 'previous', NaN);
        values = unique(mode(flying & isfinite(mode)));
        labels = cell(1, numel(values));
        for v = 1:numel(values)
            labels(v) = s.mode_name(find(s.mode == values(v), 1));
        end
        groups = arrayfun(@(v) mode == v, values, 'UniformOutput', false);
        xname = 'Mode';
    end
    share = nan(numel(groups), 1);
    seconds = zeros(numel(groups), 1);
    dt = median(diff(t));
    for g = 1:numel(groups)
        in = flying & groups{g};
        seconds(g) = nnz(in) * dt;
        if seconds(g) >= 2
            share(g) = 100 * mean(any_sat(in));
        end
    end
    if ~isempty(share)
        bar(ax, (1:numel(share))', share, 'FaceColor', [0.85 0.33 0.10], 'DisplayName', 'At a limit');
    end
    set(ax, 'XTick', 1:numel(labels), 'XTickLabel', labels, 'TickLabelInterpreter', 'none');
    for g = 1:numel(groups)
        if seconds(g) > 0
            text(ax, g, 0, sprintf('%.0f s', seconds(g)), 'HorizontalAlignment', 'center', ...
                'VerticalAlignment', 'bottom', 'FontSize', 8);
        end
    end
    ylabel(ax, sprintf('Time with %s at a limit [%%]', what));
    xlabel(ax, xname);
end
