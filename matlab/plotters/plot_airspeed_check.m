function plot_airspeed_check(f)
%PLOT_AIRSPEED_CHECK Does the pitot read the airspeed? The pitot against the airspeed from ground velocity −
%   wind (wind and pitot scale fitted by pprz.flight_state on steady wing-borne flight), with the stretches where
%   the pitot reads under half of it above 8 m/s (dropouts; tilt wings: below 60° mean tilt only); the differential pressure, negative values marked
%   (the sensor sees the flow from behind or across, the airspeed is clamped to 0); the angle of the wing (or
%   body) to the flow: mean tilt + pitch − climb angle; and the pitot against that airspeed, coloured by it.
%   plot_airspeed_check(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    if ~s.has.pitot
        error('plot_airspeed_check:data', 'No pitot airspeed (AIR_DATA.airspeed or AIRSPEED_RAW) in this flight.');
    end
    k = s.wind.k_pitot;
    dropout = s.airborne & s.vair > 8 & s.pitot * k < 0.5 * s.vair;
    if s.has.tilt
        dropout = dropout & s.tilt < 60;  % in hover the pitot sees the wind from any side
    end
    climb = atan2d(s.vup, max(s.vair, 0.1));
    angle = s.theta - climb;
    what = 'Pitch − climb angle [deg]';
    if s.has.tilt
        angle = s.tilt + angle;
        what = 'Tilt + pitch − climb angle [deg]';
    end
    angle(s.vair < 3) = NaN;
    switch s.wind.source
        case 'fit'
            source = sprintf('wind %.1f m/s from %.0f° and pitot scale %.2f fitted on %.0f s', ...
                s.wind.speed, s.wind.from, k, s.wind.fit_s);
        case 'none'
            source = 'no wind known: airspeed = ground speed';
        otherwise
            source = sprintf('wind %.1f m/s from %.0f° (%s)', s.wind.speed, s.wind.from, s.wind.source);
    end
    axs = pprz.tiles(4, sprintf('Airspeed check (%s); %.0f s of pitot dropouts', source, nnz(dropout) / s.rate));

    ax = axs(1);
    plot(ax, s.t, s.vair, '-', 'Color', [0 0.45 0.74], 'LineWidth', 1.2, 'DisplayName', 'Ground velocity − wind');
    plot(ax, s.t, s.pitot, '-', 'Color', [0.5 0.5 0.5], 'DisplayName', 'Pitot');
    if k ~= 1
        plot(ax, s.t, k * s.pitot, '-', 'Color', [0.47 0.67 0.19], 'DisplayName', sprintf('Pitot × %.2f', k));
    end
    bad = k * s.pitot;
    bad(~dropout) = NaN;
    plot(ax, s.t, bad, '-', 'Color', [0.85 0.1 0.1], 'LineWidth', 3, 'DisplayName', 'Dropout');
    ylabel(ax, 'Airspeed [m/s]');

    ax = axs(2);
    plot(ax, s.t, s.diff_p, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Differential pressure');
    neg = s.diff_p;
    neg(~(neg < 0)) = NaN;
    plot(ax, s.t, neg, '-', 'Color', [0.85 0.1 0.1], 'LineWidth', 2, 'DisplayName', 'Negative');
    ylabel(ax, 'Pressure [Pa]');

    ax = axs(3);
    plot(ax, s.t, angle, '-', 'Color', [0 0.45 0.74], 'DisplayName', 'Above 3 m/s');
    ylabel(ax, 'Angle to the flow [deg]');
    xlabel(ax, 'Time [s]');
    for a = 1:3
        legend(axs(a), 'Location', 'eastoutside');
    end
    set(axs(1:3), 'XLim', s.t([1 end]));

    ax = axs(4);
    fly = s.airborne & isfinite(s.vair) & isfinite(s.pitot);
    scatter(ax, s.vair(fly), s.pitot(fly), 8, angle(fly), 'filled', 'DisplayName', 'In flight (colour: angle)');
    top = max([s.vair(fly); s.pitot(fly); 1]);
    plot(ax, [0 top], [0 top], '--', 'Color', pprz.ink(ax), 'DisplayName', 'Pitot = airspeed');
    if k ~= 1
        plot(ax, [0 top], [0 top] / k, '-', 'Color', [0.47 0.67 0.19], 'LineWidth', 1.5, ...
            'DisplayName', sprintf('Pitot = airspeed / %.2f (fit)', k));
    end
    colormap(ax, parula(256));
    if s.has.tilt
        set(ax, 'CLim', [-10 90]);
    else
        set(ax, 'CLim', [-15 25]);
    end
    cb = colorbar(ax);
    try
        cb.Label.String = what;
    catch  % the test stand-in
    end
    ylabel(ax, 'Pitot [m/s]');
    xlabel(ax, 'Ground velocity − wind [m/s]');
    legend(ax, 'Location', 'eastoutside');
end
