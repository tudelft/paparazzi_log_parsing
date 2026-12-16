function plot_power_curve(f)
%PLOT_POWER_CURVE Electrical power against airspeed in level flight (1 s means in flight with |climb| < 0.5 m/s
%   and |roll| < 10°), coloured by mean wing tilt (tilt wings) or pitch, with the median per 1 m/s; the energy
%   per km flown through the air (power / airspeed); and the time and mean power per flight regime (tilt wings:
%   hover ≥ 60°, transition 30–60°, forward < 30°; else per mode). Climb power is not taken out, hence the level
%   flight filter. Airspeed is |ground velocity − wind| (pprz.flight_state).
%   plot_power_curve(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    n = s.rate;  % samples per second
    count = floor(numel(s.t) / n);
    k = reshape(1:count * n, n, count);
    avg = @(x) mean(x(k), 1)';
    v = avg(s.vair);
    power = avg(s.power);
    climb = avg(s.vup);
    roll = max(abs(s.phi(k)), [], 1)';
    flying = all(s.airborne(k), 1)';
    level = flying & abs(climb) < 0.5 & roll < 10 & isfinite(power) & isfinite(v);
    if s.has.tilt
        colour = avg(s.tilt);
        colour_label = 'Mean tilt [deg]';
    else
        colour = avg(s.theta);
        colour_label = 'Pitch [deg]';
    end
    axs = pprz.tiles([2 2], sprintf('Power in level flight (%.0f s of 1 s means)', nnz(level)));

    ax = axs(1);
    scatter(ax, v(level), power(level), 14, colour(level), 'filled', 'DisplayName', '1 s means');
    [bx, by] = binned(v(level), power(level));
    plot(ax, bx, by, '-o', 'Color', pprz.ink(ax), 'LineWidth', 1.5, 'MarkerFaceColor', pprz.ink(ax), 'DisplayName', 'Median per 1 m/s');
    colormap(ax, parula(256));
    cb = colorbar(ax);
    try
        cb.Label.String = colour_label;
    catch  % the test stand-in
    end
    ylabel(ax, 'Power [W]');
    xlabel(ax, 'Airspeed [m/s]');
    legend(ax, 'Location', 'best');

    ax = axs(2);
    fast = level & v > 3;
    per_km = power ./ (3.6 * v);  % W / (m/s) = J/m; Wh/km = J/m / 3.6
    scatter(ax, v(fast), per_km(fast), 14, colour(fast), 'filled', 'DisplayName', '1 s means');
    [bx, by] = binned(v(fast), per_km(fast));
    plot(ax, bx, by, '-o', 'Color', pprz.ink(ax), 'LineWidth', 1.5, 'MarkerFaceColor', pprz.ink(ax), 'DisplayName', 'Median per 1 m/s');
    colormap(ax, parula(256));
    ylabel(ax, 'Energy per air km [Wh/km]');
    xlabel(ax, 'Airspeed [m/s] (above 3)');
    legend(ax, 'Location', 'best');

    if s.has.tilt
        t = avg(s.tilt);
        names = {'Hover (≥ 60°)', 'Transition (30–60°)', 'Forward (< 30°)'};
        groups = {t >= 60, t >= 30 & t < 60, t < 30};
    else
        modes = s.mode_name(k(1, :));
        names = unique(modes(flying & ~cellfun(@isempty, modes)), 'stable');
        groups = cellfun(@(m) strcmp(modes, m), names, 'UniformOutput', false);
    end
    time = zeros(numel(names), 1);
    mean_power = nan(numel(names), 1);
    for g = 1:numel(names)
        in = flying & groups{g};
        time(g) = nnz(in);
        mean_power(g) = mean(power(in), 'omitnan');
    end
    bars(axs(3), time, names, 'Time in flight [s]');
    bars(axs(4), mean_power, names, 'Mean power [W]');
end

function [bx, by] = binned(x, y)
    % Median of y per 1 m/s of x, for bins with at least 5 points
    bx = [];
    by = [];
    if isempty(x)
        return
    end
    edges = floor(min(x)):1:ceil(max(x)) + 1;
    for b = 1:numel(edges) - 1
        in = x >= edges(b) & x < edges(b + 1);
        if nnz(in) >= 5
            bx(end + 1, 1) = edges(b) + 0.5; %#ok<AGROW>
            by(end + 1, 1) = median(y(in)); %#ok<AGROW>
        end
    end
end

function bars(ax, values, names, label)
    if ~isempty(values)
        bar(ax, (1:numel(values))', values, 'FaceColor', [0 0.45 0.74], 'DisplayName', label);
    end
    set(ax, 'XTick', 1:numel(names), 'XTickLabel', names, 'TickLabelInterpreter', 'none');
    ylabel(ax, label);
    xlabel(ax, 'Regime');
end
