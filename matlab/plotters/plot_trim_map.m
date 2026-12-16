function plot_trim_map(f)
%PLOT_TRIM_MAP Trim of a tilt-wing aircraft at steady points against the mean wing tilt: airspeed (with the
%   airframe's NAV tilt schedule), pitch, electrical power, motor and surface use (front and rear) and the
%   attitude error. A steady point is a 5 s stretch in flight, in one mode, with both wings within 2°, roll
%   within ±10°, airspeed within 1.5 m/s (standard deviation) and a mean climb rate under 1 m/s.
%   Airspeed is |ground velocity − wind| (pprz.flight_state). Markers show the mode, colour the time. The trend
%   lines are the median per 5° of tilt (bins with at least 2 points; broken over gaps of more than 15°).
%   plot_trim_map(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    pts = steady_points(s, 5);
    axs = pprz.tiles([2 3], sprintf('Trim at %d steady points (5 s, level, wings steady)', numel(pts.t)));
    blue = [0 0.45 0.74];
    orange = [0.85 0.33 0.10];
    modes = unique(pts.mode, 'stable');
    markers = {'o', '^', 's', 'd', 'v'};
    % airspeed, pitch, power: one marker per mode, coloured by time
    rows = {'vair', 'Airspeed [m/s]'; 'theta', 'Pitch [deg]'; 'power', 'Power [W]'};
    for p = 1:3
        ax = axs(p);
        for m = 1:numel(modes)
            k = strcmp(pts.mode, modes{m});
            scatter(ax, pts.tilt(k), pts.(rows{p, 1})(k), 40, pts.t(k), 'filled', ...
                'Marker', markers{1 + mod(m - 1, numel(markers))}, 'DisplayName', modes{m});
        end
        trend(ax, pts.tilt, pts.(rows{p, 1}), [0.15 0.15 0.15], 'Trend');
        if p == 1 && ~isempty(s.schedule.speed)
            plot(ax, s.schedule.deg, s.schedule.speed, '-.', 'Color', [0.15 0.15 0.15], 'LineWidth', 1.3, ...
                'DisplayName', 'NAV schedule (airframe)');
        end
        ylabel(ax, rows{p, 2});
        legend(ax, 'Location', 'best', 'Interpreter', 'none');
    end
    colormap(axs(3), parula(256));
    cb = colorbar(axs(3));
    try
        cb.Label.String = 'Time [s]';
    catch  % the test stand-in
    end
    % motors and surfaces, front against rear
    [front, rear] = front_rear(s);
    groups = {~s.u_servo, 'Motors [%]'; s.u_servo, 'Surfaces [%]'};
    for g = 1:2
        ax = axs(3 + g);
        f_cols = find(groups{g, 1} & front);
        r_cols = find(groups{g, 1} & rear);
        if ~isempty(f_cols) && ~isempty(r_cols)
            scatter(ax, pts.tilt, mean(pts.u(:, f_cols), 2), 36, blue, 'filled', 'DisplayName', 'Front');
            scatter(ax, pts.tilt, mean(pts.u(:, r_cols), 2), 36, orange, 'filled', 'DisplayName', 'Rear');
            trend(ax, pts.tilt, mean(pts.u(:, f_cols), 2), blue, 'Front trend');
            trend(ax, pts.tilt, mean(pts.u(:, r_cols), 2), orange, 'Rear trend');
            legend(ax, 'Location', 'best');
        elseif any(groups{g, 1})
            scatter(ax, pts.tilt, mean(pts.u(:, groups{g, 1}), 2), 36, blue, 'filled', 'DisplayName', 'Mean');
            trend(ax, pts.tilt, mean(pts.u(:, groups{g, 1}), 2), blue, 'Trend');
        end
        ylabel(ax, groups{g, 2});
    end
    ax = axs(6);
    scatter(ax, pts.tilt, pts.err_pitch, 36, blue, 'filled', 'DisplayName', 'Pitch');
    scatter(ax, pts.tilt, pts.err_roll, 36, orange, 'filled', 'DisplayName', 'Roll');
    trend(ax, pts.tilt, pts.err_pitch, blue, 'Pitch trend');
    trend(ax, pts.tilt, pts.err_roll, orange, 'Roll trend');
    legend(ax, 'Location', 'best');
    ylabel(ax, 'Attitude error RMS [deg]');
    for p = 1:6
        xlabel(axs(p), 'Mean tilt [deg]');
        set(axs(p), 'XLim', [-2 92]);
    end
end

function trend(ax, x, y, color, name)
    % Median per 5° of tilt (bins with at least 2 points), broken where bins are more than 15° apart
    ok = isfinite(x) & isfinite(y);
    x = x(ok);
    y = y(ok);
    if numel(x) < 2
        return
    end
    centres = unique(5 * round(x / 5));
    bx = [];
    by = [];
    for c = reshape(centres, 1, [])
        in = abs(x - c) <= 2.5;
        if nnz(in) >= 2
            if ~isempty(bx) && c - bx(end) > 15
                bx(end + 1, 1) = NaN; %#ok<AGROW>
                by(end + 1, 1) = NaN; %#ok<AGROW>
            end
            bx(end + 1, 1) = median(x(in)); %#ok<AGROW>
            by(end + 1, 1) = median(y(in)); %#ok<AGROW>
        end
    end
    if nnz(isfinite(bx)) >= 1
        plot(ax, bx, by, '-s', 'Color', color, 'LineWidth', 2, 'MarkerSize', 7, 'MarkerFaceColor', 'w', ...
            'DisplayName', name);  % markers show bins that stand alone (e.g. hover)
    end
end

function pts = steady_points(s, len)
    % Means over non-overlapping windows of len seconds that pass the steady checks
    n = round(len * s.rate);
    count = floor(numel(s.t) / n);
    pts = struct('t', [], 'tilt', [], 'vair', [], 'theta', [], 'power', [], 'u', zeros(0, size(s.u, 2)), ...
        'err_pitch', [], 'err_roll', [], 'mode', {{}});
    for w = 1:count
        k = (w - 1) * n + (1:n);
        if ~all(s.airborne(k)) || numel(unique(s.mode_name(k))) ~= 1 || any(strcmp(s.mode_name(k(1)), {'', 'KILL'}))
            continue
        end
        tilt_range = max(range(s.tilt_front(k)), range(s.tilt_back(k)));
        if ~(tilt_range <= 2) || max(abs(s.phi(k))) > 10 || ~(std(s.vair(k)) <= 1.5) || ~(abs(mean(s.vup(k))) < 1)
            continue
        end
        pts.t(end + 1, 1) = mean(s.t(k));
        pts.tilt(end + 1, 1) = mean(s.tilt(k));
        pts.vair(end + 1, 1) = mean(s.vair(k));
        pts.theta(end + 1, 1) = mean(s.theta(k));
        pts.power(end + 1, 1) = mean(s.power(k));
        if ~isempty(s.u)
            pts.u(end + 1, :) = mean(s.u(k, :), 1);
        end
        pts.err_pitch(end + 1, 1) = rms(s.theta_ref(k) - s.theta(k));
        pts.err_roll(end + 1, 1) = rms(s.phi_ref(k) - s.phi(k));
        pts.mode{end + 1, 1} = s.mode_name{k(1)};
    end
end

function [front, rear] = front_rear(s)
    names = upper(s.u_names);
    front = ~cellfun(@isempty, regexp(names, '(^|_)FRONT|(^|_)F[LR]($|_)|CANARD', 'once'));
    rear = ~cellfun(@isempty, regexp(names, '(^|_)(REAR|BACK)|(^|_)R[LR]($|_)', 'once'));
end

function r = range(x)
    r = max(x) - min(x);
end
