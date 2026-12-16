function plot_flight_summary(f)
%PLOT_FLIGHT_SUMMARY A table of the flight per phase (autopilot mode, and NAV block in NAV) while in flight:
%   start, duration, mean height, airspeed, wing tilt (tilt wings), power, energy, roll and pitch error (RMS),
%   time with a surface at a limit (WLS_U) and the largest |roll|; then the time and energy per mode. Phases shorter
%   than 2 s join the one before. Airspeed is |ground velocity − wind| (pprz.flight_state).
%   plot_flight_summary(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    dt = 1 / s.rate;
    label = s.mode_name;
    nav = strcmp(label, 'NAV') & ~cellfun(@isempty, s.block_name);
    label(nav) = cellfun(@(b) ['NAV: ' b], s.block_name(nav), 'UniformOutput', false);
    label(cellfun(@isempty, label)) = {'?'};
    [starts, stops] = phases(label, s.airborne, round(2 / dt));

    cols = {'Phase', 'Start [s]', 'Time [s]', 'Height [m]', 'Airspeed [m/s]'};
    if s.has.tilt, cols{end + 1} = 'Tilt [deg]'; end
    cols = [cols, {'Power [W]', 'Energy [Wh]', 'Roll err [deg]', 'Pitch err [deg]'}];
    if s.has.wls && any(s.u_servo), cols{end + 1} = 'At limit [%]'; end
    cols{end + 1} = 'Max roll [deg]';
    sat = false(size(s.t));
    if s.has.wls && any(s.u_servo)
        sat = any(s.u_sat(:, s.u_servo), 2);
    end
    rows = cell(0, numel(cols));
    for p = 1:numel(starts)
        rows(end + 1, :) = row(s, starts(p):stops(p), label{starts(p)}, cols, sat, dt); %#ok<AGROW>
    end
    if any(s.airborne)
        rows(end + 1, :) = row(s, find(s.airborne), 'Whole flight', cols, sat, dt);
        rows{end, 2} = sprintf('%.0f', s.t(find(s.airborne, 1)));
    end

    axs = pprz.tiles([3 2], 'Flight summary (in flight)', [2 2; 1 1; 1 1]);
    table_(axs(1), cols, rows);
    modes = unique(s.mode_name(s.airborne & ~cellfun(@isempty, s.mode_name)), 'stable');
    time = zeros(numel(modes), 1);
    energy = zeros(numel(modes), 1);
    for m = 1:numel(modes)
        k = s.airborne & strcmp(s.mode_name, modes{m});
        time(m) = nnz(k) * dt;
        energy(m) = sum(s.power(k), 'omitnan') * dt / 3600;
    end
    bars(axs(2), time, modes, 'Time [s]');
    bars(axs(3), energy, modes, 'Energy [Wh]');
end

function [starts, stops] = phases(label, airborne, min_len)
    % Runs of the same label in flight; short runs join the one before
    starts = [];
    stops = [];
    k = find(airborne);
    if isempty(k)
        return
    end
    edge = [true; ~strcmp(label(k(2:end)), label(k(1:end - 1))) | diff(k) > 1];
    s0 = k(edge);
    s1 = [k(find(edge(2:end))); k(end)];
    for p = 1:numel(s0)
        if ~isempty(starts) && (s1(p) - s0(p) + 1 < min_len) && stops(end) == s0(p) - 1
            stops(end) = s1(p);
        else
            starts(end + 1, 1) = s0(p); %#ok<AGROW>
            stops(end + 1, 1) = s1(p); %#ok<AGROW>
        end
    end
end

function r = row(s, k, name, cols, sat, dt)
    r = cell(1, numel(cols));
    for c = 1:numel(cols)
        switch cols{c}
            case 'Phase', r{c} = name;
            case 'Start [s]', r{c} = num(s.t(k(1)), '%.0f');
            case 'Time [s]', r{c} = num(numel(k) * dt, '%.0f');
            case 'Height [m]', r{c} = num(mean(s.up(k), 'omitnan'), '%.0f');
            case 'Airspeed [m/s]', r{c} = num(mean(s.vair(k), 'omitnan'), '%.1f');
            case 'Tilt [deg]', r{c} = num(mean(s.tilt(k), 'omitnan'), '%.0f');
            case 'Power [W]', r{c} = num(mean(s.power(k), 'omitnan'), '%.0f');
            case 'Energy [Wh]', r{c} = num(sum(s.power(k), 'omitnan') * dt / 3600, '%.1f');
            case 'Roll err [deg]', r{c} = num(rms_(s.phi_ref(k) - s.phi(k)), '%.1f');
            case 'Pitch err [deg]', r{c} = num(rms_(s.theta_ref(k) - s.theta(k)), '%.1f');
            case 'At limit [%]', r{c} = num(100 * mean(sat(k)), '%.0f');
            case 'Max roll [deg]', r{c} = num(max(abs(s.phi(k))), '%.0f');
        end
    end
end

function v = rms_(x)
    x = x(isfinite(x));
    v = NaN;
    if ~isempty(x)
        v = sqrt(mean(x .^ 2));
    end
end

function t = num(x, fmt)
    if isempty(x) || ~isfinite(x)
        t = '–';
    else
        t = sprintf(fmt, x);
    end
end

function table_(ax, cols, rows)
    % The table as text in an axes (rows top down, the last row in bold when it is the whole flight)
    n = size(rows, 1);
    m = numel(cols);
    widths = [2.2, 1.15 * ones(1, m - 1)];
    x = [0, cumsum(widths)];
    band = [0.94 0.94 0.94];
    if all(pprz.ink(ax) > 0.5)
        band = [0.2 0.2 0.2];  % dark theme: the text is white
    end
    for r = 1:n
        if mod(r, 2) == 1
            patch(ax, [0 x(end) x(end) 0], -[r - 0.5, r - 0.5, r + 0.5, r + 0.5], band, ...
                'EdgeColor', 'none');
        end
    end
    for c = 1:m
        align = 'center';
        pos = (x(c) + x(c + 1)) / 2;
        if c == 1
            align = 'left';
            pos = x(c) + 0.1;
        end
        head = regexp(cols{c}, '^(.*?)\s*(\[.*\])?$', 'tokens', 'once');  % the unit on a second line
        head = head(~cellfun(@isempty, head));
        text(ax, pos, 0.1, head, 'FontWeight', 'bold', 'HorizontalAlignment', align, 'Interpreter', 'none');
        for r = 1:n
            weight = 'normal';
            if r == n && strcmp(rows{r, 1}, 'Whole flight')
                weight = 'bold';
            end
            text(ax, pos, -r, rows{r, c}, 'HorizontalAlignment', align, 'FontWeight', weight, 'Interpreter', 'none');
        end
    end
    set(ax, 'XLim', [0 x(end)], 'YLim', [-n - 0.6, 0.9], 'Visible', 'off');
    xlabel(ax, 'Phase');  % not a time axis (pprz.time_axes)
end

function bars(ax, values, names, label)
    if ~isempty(values)
        bar(ax, (1:numel(values))', values, 'FaceColor', [0 0.45 0.74], 'DisplayName', label);
    end
    set(ax, 'XTick', 1:numel(names), 'XTickLabel', names, 'TickLabelInterpreter', 'none');
    ylabel(ax, label);
    xlabel(ax, 'Mode');
end
