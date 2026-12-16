function plot_tracking(f)
%PLOT_TRACKING How well the attitude follows its reference (STAB_ATTITUDE att_ref − att and angular_rate_ref −
%   angular_rate, 10 Hz means): the error over time (RMS over 5 s), and the RMS error in flight per mode and per
%   mean wing tilt (tilt wings, 10° bins) or airspeed (2 m/s bins). Yaw errors are wrapped to ±180°. Groups with
%   less than 5 s are left out. Airspeed is |ground velocity − wind| (pprz.flight_state).
%   plot_tracking(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    if ~s.has.att_ref
        error('plot_tracking:data', 'No attitude reference (STAB_ATTITUDE att_ref) in this flight.');
    end
    err = [s.phi_ref - s.phi, s.theta_ref - s.theta, wrap(s.psi_ref - s.psi)];
    rate_err = [s.p_ref - s.p, s.q_ref - s.q, s.r_ref - s.r];
    names = {'Roll', 'Pitch', 'Yaw'};
    colors = [0 0.45 0.74; 0.85 0.33 0.10; 0.47 0.67 0.19];
    axs = pprz.tiles([3 2], 'Attitude tracking (reference − measured)', [1 2; 1 1; 1 1; 1 1; 1 1]);

    ax = axs(1);
    w = 5 * s.rate;
    for a = 1:3
        plot(ax, s.t, sqrt(movmean(err(:, a) .^ 2, w, 'omitnan')), '-', 'Color', colors(a, :), 'DisplayName', names{a});
    end
    set(ax, 'XLim', s.t([1 end]));
    ylabel(ax, 'Error RMS over 5 s [deg]');
    xlabel(ax, 'Time [s]');
    legend(ax, 'Location', 'eastoutside');

    flying = s.airborne & ~strcmp(s.mode_name, 'KILL');
    modes = unique(s.mode_name(flying & ~cellfun(@isempty, s.mode_name)), 'stable');
    by_mode = cellfun(@(m) strcmp(s.mode_name, m), modes, 'UniformOutput', false);
    if s.has.tilt
        edges = 0:10:90;
        x = s.tilt;
        what = 'Mean tilt [deg]';
        fmt = '%d–%d';
    else
        edges = 0:2:max(2, 2 * ceil(max(s.vair(flying)) / 2));
        x = s.vair;
        what = 'Airspeed [m/s]';
        fmt = '%d–%d';
    end
    by_bin = arrayfun(@(e) x >= e & x < e + edges(2) - edges(1), edges(1:end - 1), 'UniformOutput', false);
    bin_names = arrayfun(@(e) sprintf(fmt, e, e + edges(2) - edges(1)), edges(1:end - 1), 'UniformOutput', false);
    grouped(axs(2), err, flying, by_mode, modes, names, colors, 'Attitude error RMS [deg]', 'Mode');
    grouped(axs(3), err, flying, by_bin, bin_names, names, colors, 'Attitude error RMS [deg]', what);
    if s.has.rate_ref
        rate_names = {'p (roll rate)', 'q (pitch rate)', 'r (yaw rate)'};
        grouped(axs(4), rate_err, flying, by_mode, modes, rate_names, colors, 'Rate error RMS [deg/s]', 'Mode');
        grouped(axs(5), rate_err, flying, by_bin, bin_names, rate_names, colors, 'Rate error RMS [deg/s]', what);
    else
        xlabel(axs(4), 'Mode');
        xlabel(axs(5), what);
    end
end

function grouped(ax, err, flying, groups, labels, names, colors, ylab, xlab)
    % Bars of the RMS error per axis for each group with at least 5 s (at 10 Hz: 50 samples)
    values = nan(numel(groups), size(err, 2));
    for g = 1:numel(groups)
        in = flying & groups{g};
        if nnz(in) >= 50
            for a = 1:size(err, 2)
                e = err(in, a);
                e = e(isfinite(e));
                if ~isempty(e)
                    values(g, a) = sqrt(mean(e .^ 2));
                end
            end
        end
    end
    keep = any(isfinite(values), 2);
    values = values(keep, :);
    labels = labels(keep);
    if ~isempty(values)
        n = size(values, 1);
        if n == 1  % bar would take one row as one group of single bars
            h = bar(ax, [1; 2], [values; nan(1, size(values, 2))]);
            set(ax, 'XLim', [0.5 1.5]);
        else
            h = bar(ax, (1:n)', values);
        end
        for a = 1:min(numel(h), size(colors, 1))
            try
                h(a).FaceColor = colors(a, :);
            catch  % the test stand-in
            end
        end
        legend(ax, names, 'Location', 'best');
    end
    set(ax, 'XTick', 1:numel(labels), 'XTickLabel', labels, 'TickLabelInterpreter', 'none');
    ylabel(ax, ylab);
    xlabel(ax, xlab);
end

function a = wrap(a)
    a = mod(a + 180, 360) - 180;
end
