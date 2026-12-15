function battery_levels(ax, b, x)
%BATTERY_LEVELS The airframe's LOW, CRITIC and CATASTROPHIC_BAT_LEVEL per cell as dashed lines from x(1) to x(2)
%   (plot_battery, plot_battery_discharge).
    names = {'low_v', 'LOW\_BAT', [0.74 0.30 0]; 'critic_v', 'CRITIC\_BAT', [0.81 0.13 0.18]; ...
        'catastrophic_v', 'CATASTROPHIC\_BAT', [0.2 0.2 0.2]};
    for k = 1:size(names, 1)
        v = b.settings.(names{k, 1});
        if isempty(v)
            continue
        end
        tag = '';
        if b.settings.guessed.(names{k, 1})
            tag = ' (default)';
        end
        plot(ax, x(:)', v / b.settings.cells * [1 1], '--', 'Color', names{k, 3}, 'DisplayName', [names{k, 2} tag]);
    end
end
