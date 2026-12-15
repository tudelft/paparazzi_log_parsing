function plot_battery_discharge(f, varargin)
%PLOT_BATTERY_DISCHARGE Cell voltage against the energy used from a full pack, on the chemistry's discharge curve
%   (at rest), with the alarm levels, the reserve and the flight's figures, as the logbook's flight page.
%   plot_battery_discharge(f)                    f from pprz_flight
%   plot_battery_discharge(f, 'capacity', 6000)  settings the airframe lacks or that you want to try (pprz.battery)
%   Without the capacity the energy of a full pack is estimated from the flight (when the voltage dropped enough).
    b = pprz.battery(f, varargin{:});
    if isempty(b.t) || all(isnan(b.wh))
        return  % needs the current
    end
    ax = pprz.tiles(1, ['Battery discharge: ' b.label]);
    full = b.curve_wh;
    offset = 0;
    if ~isempty(full)
        offset = (1 - b.start_left) * full;
        c = pprz.battery([], 'curve', b.settings.chemistry);
        cum = [0; cumsum((c.ocv(1:end - 1) + c.ocv(2:end)) / 2 / 20)];
        used = (1 - cum / cum(end)) * full;   % energy used from full at each point of the curve
        r = (1 - b.reserve) * full;
        lo = min([b.cell; b.settings.critic_v / b.settings.cells]) - 0.05;
        patch(ax, [r full full r], [lo lo 4.5 4.5], [0.81 0.13 0.18], 'FaceAlpha', 0.08, 'EdgeColor', 'none', ...
            'DisplayName', sprintf('Reserve %.0f %%', 100 * b.reserve));
        plot(ax, used, c.ocv, 'k', 'LineWidth', 1.5, 'DisplayName', 'Discharge curve (at rest)');
        xmax = full;
    else
        xmax = 1.1 * max(b.wh);
    end
    plot(ax, offset + b.wh, b.cell, 'DisplayName', 'Cell under load');
    plot(ax, offset + b.wh, b.rest, 'DisplayName', 'Cell at rest');
    battery_levels(ax, b, [0 xmax]);
    xlabel(ax, 'Energy used from full [Wh]');
    ylabel(ax, 'Cell [V]');
    legend(ax, 'Location', 'southwest');
    text(ax, 0.99, 0.98, figures(b), 'Units', 'normalized', 'HorizontalAlignment', 'right', ...
        'VerticalAlignment', 'top', 'FontSize', 9, 'BackgroundColor', 'w', 'EdgeColor', [0.8 0.8 0.8]);
end

function lines = figures(b)
    % the flight's figures, only those the log gives
    below = [];
    if ~isempty(b.below_low_s) && b.below_low_s > 0
        below = b.below_low_s;
    end
    rows = {'Energy used', b.used_wh, '%.1f Wh'; 'Charge used', b.used_mah, '%.0f mAh'; ...
        'Left at landing', 100 * b.left_at_landing, '%.0f %%'; 'Lowest cell', b.lowest_cell, '%.2f V'; ...
        'Below LOW\_BAT', below / 60, '%.1f min'; 'Mean power', b.mean_power, '%.0f W'; ...
        'Max current', b.max_current, '%.1f A'; 'Internal R', b.resistance_mohm, '%.1f m\\Omega/cell'; ...
        'Full battery', b.full_battery_min, '%.1f min'};
    lines = {};
    for k = 1:size(rows, 1)
        if ~isempty(rows{k, 2})
            lines{end + 1} = sprintf(['%s: ' rows{k, 3}], rows{k, 1}, rows{k, 2}); %#ok<AGROW>
        end
    end
end
