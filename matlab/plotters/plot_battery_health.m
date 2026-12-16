function plot_battery_health(f)
%PLOT_BATTERY_HEALTH How the battery holds its voltage under load (pprz.battery): cell voltage against current in
%   flight with the internal resistance fitted on the first and last third of the flight; the resistance per
%   cell over the flight (30 s windows every 10 s, cell voltage = a + b·time + current·(−R), in windows where the
%   current varies by at least 2 A standard deviation), with the whole-log value of pprz.battery; and the cell
%   voltage under load and at rest (+ current × R) against the low level. A resistance that rises from flight to
%   flight, or within a flight more than the cells warm up, points to an ageing pack or a poor connection.
%   plot_battery_health(f)   f from pprz_flight (or a data struct)
    b = pprz.battery(f);
    if isempty(b.t) || ~any(isfinite(b.current))
        error('plot_battery_health:data', 'No battery voltage and current in this flight.');
    end
    t = b.t(:);
    cell_v = b.cell(:);
    cur = b.current(:);
    flying = true(size(t));
    if isfield(f, 'summary') && isfield(f.summary, 'duration_s') && isfinite(f.summary.duration_s)
        flying = t >= 0 & t <= f.summary.duration_s;
    end
    ok = flying & isfinite(cell_v) & isfinite(cur);
    [tw, rw] = windowed(t(ok), cell_v(ok), cur(ok), 30, 10);
    axs = pprz.tiles(3, sprintf('Battery health: %s', b.label));

    ax = axs(1);
    scatter(ax, cur(ok), cell_v(ok), 8, t(ok), 'filled', 'DisplayName', 'In flight');
    colormap(ax, parula(256));
    cb = colorbar(ax);
    try
        cb.Label.String = 'Time [s]';
    catch  % the test stand-in
    end
    k = find(ok);
    thirds = {k(1:floor(end / 3)), 'First third', [0 0.45 0.74]; k(ceil(2 * end / 3):end), 'Last third', [0.85 0.33 0.10]};
    for p = 1:2
        seg = thirds{p, 1};
        [r, a] = fit(t(seg), cell_v(seg), cur(seg));
        if isfinite(r)
            x = [min(cur(seg)); max(cur(seg))];
            plot(ax, x, a - r * x, '-', 'Color', thirds{p, 3}, 'LineWidth', 2, ...
                'DisplayName', sprintf('%s: R = %.1f mΩ per cell', thirds{p, 2}, 1000 * r));
        end
    end
    ylabel(ax, 'Cell voltage [V]');
    xlabel(ax, 'Current [A]');
    legend(ax, 'Location', 'eastoutside');

    ax = axs(2);
    plot(ax, tw, 1000 * rw, 'o-', 'Color', [0 0.45 0.74], 'MarkerFaceColor', [0 0.45 0.74], 'DisplayName', '30 s windows');
    if ~isempty(b.resistance_mohm)
        name = 'Airframe';
        if b.resistance_fitted
            name = 'Whole log (pprz.battery)';
        end
        plot(ax, t([1 end]), b.resistance_mohm * [1 1], '--', 'Color', [0.15 0.15 0.15], 'DisplayName', name);
    end
    ylabel(ax, 'R per cell [mΩ]');
    xlabel(ax, 'Time [s]');
    legend(ax, 'Location', 'eastoutside');

    ax = axs(3);
    plot(ax, t, cell_v, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Under load');
    plot(ax, t, b.rest(:), '-', 'Color', [0.47 0.67 0.19], 'DisplayName', 'At rest (+ I·R)');
    if ~isempty(b.settings.low_v) && ~isempty(b.settings.cells)
        plot(ax, t([1 end]), b.settings.low_v / b.settings.cells * [1 1], '--', 'Color', [0.85 0.33 0.10], ...
            'DisplayName', 'Low level');
    end
    ylabel(ax, 'Cell voltage [V]');
    legend(ax, 'Location', 'eastoutside');
    set(axs(2:3), 'XLim', t([1 end]));
end

function [tw, rw] = windowed(t, v, cur, len, step)
    tw = zeros(0, 1);
    rw = zeros(0, 1);
    if isempty(t)
        return
    end
    for t0 = t(1):step:t(end) - len
        k = t >= t0 & t < t0 + len;
        if nnz(k) < 20 || std(cur(k)) < 2
            continue
        end
        r = fit(t(k), v(k), cur(k));
        if isfinite(r)
            tw(end + 1, 1) = t0 + len / 2; %#ok<AGROW>
            rw(end + 1, 1) = r; %#ok<AGROW>
        end
    end
end

function [r, a] = fit(t, v, cur)
    % v = a + b·(t − mean t) − r·current; NaN when the fit is not plausible (r outside 0..0.2 Ω per cell)
    r = NaN;
    a = NaN;
    if numel(t) < 20
        return
    end
    x = [ones(size(t)), t - mean(t), cur] \ v;
    if x(3) < 0 && -x(3) < 0.2
        r = -x(3);
        a = x(1);
    end
end
