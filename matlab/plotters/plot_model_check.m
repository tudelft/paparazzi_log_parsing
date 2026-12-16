function plot_model_check(f)
%PLOT_MODEL_CHECK Does the onboard INDI model predict the measured angular acceleration? Per axis, the change of
%   the angular acceleration over 0.1 s measured (pprz.rates) against the one the logged effectiveness predicts
%   from the actuator commands: G1 (EFF_MAT_STAB, as scheduled in flight) × the change of the modelled actuator
%   state (WLS_U of the stabilisation loop through the first-order actuator model of the airframe's
%   STABILIZATION_INDI ACT_FREQ [rad/s]; without it the commands themselves). Both are low-passed at 5 Hz alike,
%   and the prediction is shifted by the delay (0–100 ms) that best matches. The last panel is the gain
%   measured/predicted (least squares) per mean wing tilt (tilt wings) or per mode, in flight: 1 means the model
%   is right, below 1 that the model expects more effect than there is. Actuator rate limits and G2 are left out.
%   plot_model_check(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    fs = 100;
    fc = 5;
    lag = round(0.1 * fs);
    [tr, pqr] = pprz.rates(d);
    m = d.WLS_U;
    rows = true(size(m.t));
    if isfield(m, 'loop') && any(strcmp(strtrim(cellstr(m.loop)), 'stab'))
        rows = strcmp(strtrim(cellstr(m.loop)), 'stab');
    end
    [tu, k] = unique(double(m.t(rows)));
    u = double(m.u(rows, :));
    u = u(k, :);
    G = d.EFF_MAT_STAB;
    t = (ceil(max([tr(1), tu(1), G.t(1)]) * fs) / fs:1 / fs:min([tr(end), tu(end), G.t(end)]))';
    if numel(t) < 10 * fs
        error('plot_model_check:data', 'Too little overlap of rates, WLS_U and EFF_MAT_STAB.');
    end
    [tr, k] = unique(double(tr(:)));
    pqr = double(pqr(k, :));
    w = round(1 / median(diff(tr)) / fs);
    if w > 1
        pqr = movmean(pqr, w, 1);
    end
    rate = pprz.lowpass(interp1(tr, pqr, t, 'linear', 'extrap'), fc, fs);
    accel = [zeros(1, 3); diff(rate) * fs];
    measured = [zeros(lag, 3); accel(lag + 1:end, :) - accel(1:end - lag, :)];

    act = interp1(tu, u, t, 'previous', 'extrap');
    freq = pprz.airframe(f, 'ACT_FREQ', 'STABILIZATION_INDI');
    model = 'commands';
    if isnumeric(freq) && numel(freq) == size(act, 2)
        a = 1 - exp(-reshape(freq, 1, []) / fs);
        for i = 2:numel(t)
            act(i, :) = act(i - 1, :) + a .* (act(i, :) - act(i - 1, :));
        end
        model = 'actuator model';
    end
    act = pprz.lowpass(act, fc, fs);
    du = [zeros(lag, size(act, 2)); act(lag + 1:end, :) - act(1:end - lag, :)];
    rows_g = {'G1_roll', 'G1_pitch', 'G1_yaw'};
    predicted = zeros(numel(t), 3);
    [tg, k] = unique(double(G.t));
    for a = 1:3
        g = interp1(tg, double(G.(rows_g{a})(k, :)), t, 'previous', 'extrap');
        predicted(:, a) = sum(g .* du, 2);
    end

    flying = interp1(s.t, double(s.airborne & ~strcmp(s.mode_name, 'KILL')), t, 'previous', 0) > 0.5;
    names = {'Roll (p)', 'Pitch (q)', 'Yaw (r)'};
    delays = (0:0.01:0.1)';
    best = zeros(1, 3);
    for a = 1:3
        score = -Inf(size(delays));
        for i = 1:numel(delays)
            shift = round(delays(i) * fs);
            p = [zeros(shift, 1); predicted(1:end - shift, a)];
            c = corrcoef(measured(flying, a), p(flying));
            if all(isfinite(c(:)))
                score(i) = c(1, 2);
            end
        end
        [~, i] = max(score);
        best(a) = delays(i);
        shift = round(best(a) * fs);
        predicted(:, a) = [zeros(shift, 1); predicted(1:end - shift, a)];
    end

    if s.has.tilt
        x = interp1(s.t, s.tilt, t, 'linear', NaN);
        edges = 0:10:90;
        groups = arrayfun(@(e) x >= e & x < e + 10, edges(1:end - 1), 'UniformOutput', false);
        labels = arrayfun(@(e) sprintf('%d–%d', e, e + 10), edges(1:end - 1), 'UniformOutput', false);
        xname = 'Mean tilt [deg]';
    else
        mode = interp1(s.t, s.mode, t, 'previous', NaN);
        values = unique(mode(flying & isfinite(mode)));
        labels = arrayfun(@(v) s.mode_name{find(s.mode == v, 1)}, values, 'UniformOutput', false);
        groups = arrayfun(@(v) mode == v, values, 'UniformOutput', false);
        xname = 'Mode';
    end
    gains = nan(numel(groups), 3);
    for g = 1:numel(groups)
        in = flying & groups{g};
        if nnz(in) >= 5 * fs
            for a = 1:3
                gains(g, a) = (predicted(in, a)' * measured(in, a)) / (predicted(in, a)' * predicted(in, a));
            end
        end
    end

    axs = pprz.tiles(4, sprintf('INDI model check: Δ angular acceleration over %.1f s (%s, %g Hz low-pass)', ...
        lag / fs, model, fc));
    colors = [0 0.45 0.74; 0.85 0.33 0.10; 0.47 0.67 0.19];
    for a = 1:3
        ax = axs(a);
        whole = (predicted(flying, a)' * measured(flying, a)) / (predicted(flying, a)' * predicted(flying, a));
        res = measured(flying, a) - predicted(flying, a);
        r2 = 1 - sum(res .^ 2) / sum((measured(flying, a) - mean(measured(flying, a))) .^ 2);
        plot(ax, t, measured(:, a), '-', 'Color', [0.5 0.5 0.5], 'DisplayName', 'Measured');
        plot(ax, t, predicted(:, a), '-', 'Color', colors(a, :), 'DisplayName', ...
            sprintf('Predicted (+%.0f ms): gain %.2f, R² %.2f', 1000 * best(a), whole, r2));
        set(ax, 'XLim', t([1 end]));
        ylabel(ax, sprintf('%s [rad/s²]', names{a}));
        legend(ax, 'Location', 'eastoutside');
    end
    xlabel(axs(3), 'Time [s]');
    ax = axs(4);
    keep = any(isfinite(gains), 2);
    if any(keep)
        n = nnz(keep);
        if n == 1
            h = bar(ax, [1; 2], [gains(keep, :); nan(1, 3)]);
            set(ax, 'XLim', [0.5 1.5]);
        else
            h = bar(ax, (1:n)', gains(keep, :));
        end
        for a = 1:min(numel(h), 3)
            try
                h(a).FaceColor = colors(a, :);
            catch  % the test stand-in
            end
        end
        plot(ax, [0.5 n + 0.5], [1 1], 'k--', 'DisplayName', 'Model right');
        legend(ax, [names, {'Model right'}], 'Location', 'eastoutside');
    end
    set(ax, 'XTick', 1:nnz(keep), 'XTickLabel', labels(keep), 'TickLabelInterpreter', 'none');
    ylabel(ax, 'Gain measured / predicted');
    xlabel(ax, xname);
end
