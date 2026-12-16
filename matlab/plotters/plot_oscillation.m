function plot_oscillation(f)
%PLOT_OSCILLATION Oscillations in roll and pitch over the flight: spectrograms of the body rates p and q from
%   0 to 5 Hz (pprz.rates, resampled at 50 Hz, 10 s windows) and the RMS of the rate over 4 s in three bands:
%   0.2–1 Hz (pilot and guidance loops, e.g. pilot-induced oscillation), 1–3 Hz (attitude loop) and 3–8 Hz
%   (rate loop, actuators, structure). A bright line in the spectrogram that stays at one frequency is an
%   oscillation; compare its band with the modes.
%   plot_oscillation(f)   f from pprz_flight (or a data struct)
    d = f;
    if isfield(f, 'data')
        d = f.data;
    end
    [tr, pqr, source] = pprz.rates(d);
    if numel(tr) < 100
        error('plot_oscillation:data', 'No body rates (IMU_GYRO, IMU_GYRO_SCALED or BODY_RATES_ACCEL) in this flight.');
    end
    fs = 50;
    [tr, keep] = unique(double(tr(:)));
    pqr = rad2deg(double(pqr(keep, :)));
    src_fs = 1 / median(diff(tr));
    w = round(src_fs / fs);
    if w > 1
        pqr = movmean(pqr, w, 1, 'omitnan');
    end
    t = (ceil(tr(1) * fs) / fs:1 / fs:tr(end))';
    x = interp1(tr, pqr, t, 'linear');
    x(~isfinite(x)) = 0;
    bands = [0.2 1; 1 3; 3 8];
    band_names = {'0.2–1 Hz', '1–3 Hz', '3–8 Hz'};
    colors = [0 0.45 0.74; 0.85 0.33 0.10; 0.47 0.67 0.19];
    axs = pprz.tiles(4, sprintf('Roll and pitch oscillations (%s)', strrep(source, '_', '\_')));
    axes_names = {'Roll rate p', 'Pitch rate q'};
    for a = 1:2
        ax = axs(a);
        [P, freq, tw] = pprz.spectrogram(t, x(:, a), 512);
        show = freq <= 5;
        db = 10 * log10(P(show, :) + eps);
        imagesc(ax, tw, freq(show), db);
        set(ax, 'YDir', 'normal', 'YLim', [0 5], 'XLim', t([1 end]));
        colormap(ax, parula(256));
        lim = prctile_(db(:), [5 99.5]);
        if lim(2) > lim(1)
            set(ax, 'CLim', lim);
        end
        colorbar(ax);  % as wide as the legends below
        ylabel(ax, sprintf('%s [Hz]', axes_names{a}));
        xlabel(ax, 'Time [s]');
    end
    for a = 1:2
        ax = axs(2 + a);
        for b = 1:size(bands, 1)
            y = pprz.lowpass(x(:, a), bands(b, 2), fs) - pprz.lowpass(x(:, a), bands(b, 1), fs);
            plot(ax, t, sqrt(movmean(y .^ 2, 4 * fs)), '-', 'Color', colors(b, :), 'DisplayName', band_names{b});
        end
        set(ax, 'XLim', t([1 end]));
        ylabel(ax, sprintf('%s RMS [deg/s]', axes_names{a}));
        legend(ax, 'Location', 'eastoutside');
    end
end

function v = prctile_(x, p)
    % Percentiles without the Statistics Toolbox
    x = sort(x(isfinite(x)));
    if isempty(x)
        v = [0 1];
        return
    end
    v = x(max(1, min(numel(x), round(p / 100 * numel(x)))))';
end
