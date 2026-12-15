function plot_battery(f, varargin)
%PLOT_BATTERY Battery over the flight, as the logbook's flight page: cell voltage under load and at rest with the
%   airframe's alarm levels (the time below LOW_BAT_LEVEL shaded), current, power and the energy left.
%   plot_battery(f)                         f from pprz_flight
%   plot_battery(f, 'capacity', 6000)       settings the airframe lacks or that you want to try (see pprz.battery)
    b = pprz.battery(f, varargin{:});
    if isempty(b.t)
        return
    end
    has_current = any(~isnan(b.current));
    n = 2 + 2 * has_current;
    axs = pprz.tiles(n, ['Battery: ' summary(b)]);
    ax = axs(1);
    shade_below(ax, b);
    plot(ax, b.t, b.cell, 'DisplayName', 'Cell under load');
    plot(ax, b.t, b.rest, 'DisplayName', 'Cell at rest');
    battery_levels(ax, b, b.t([1 end]));
    ylabel(ax, 'Cell [V]');
    legend(ax, 'Location', 'best');
    k = 2;
    if has_current
        plot(axs(k), b.t, b.current, 'DisplayName', 'Current');
        ylabel(axs(k), 'Current [A]');
        plot(axs(k + 1), b.t, b.power, 'DisplayName', 'Power');
        ylabel(axs(k + 1), 'Power [W]');
        k = k + 2;
    end
    plot(axs(k), b.t, 100 * b.left, 'DisplayName', 'Energy left');
    plot(axs(k), b.t([1 end]), 100 * b.reserve * [1 1], '--', 'Color', [0.81 0.13 0.18], 'DisplayName', 'Reserve');
    ylabel(axs(k), 'Energy left [%]');
end

function txt = summary(b)
    txt = b.label;
    if ~isempty(b.left_at_landing)
        txt = sprintf('%s · %.0f %% left at landing', txt, 100 * b.left_at_landing);
    end
    if ~isempty(b.full_battery_min)
        txt = sprintf('%s · %.1f min on a full pack', txt, b.full_battery_min);
    end
end

function shade_below(ax, b)
    % one band per stretch below LOW_BAT_LEVEL
    if isempty(b.settings.low_v)
        return
    end
    below = b.voltage < b.settings.low_v;
    edges = diff([0; below(:); 0]);
    from = find(edges == 1);
    to = find(edges == -1) - 1;
    lo = min([b.cell; b.settings.catastrophic_v / b.settings.cells]) - 0.05;
    hi = max(b.rest) + 0.05;
    for k = 1:numel(from)
        x = b.t([from(k) min(to(k) + 1, numel(b.t))]);
        patch(ax, x([1 2 2 1]), [lo lo hi hi], [0.74 0.30 0], 'FaceAlpha', 0.13, 'EdgeColor', 'none', ...
            'HandleVisibility', 'off');
    end
end
