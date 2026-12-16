function plot_tiltwing_overview(f)
%PLOT_TILTWING_OVERVIEW One page of a tilt-wing flight: wing tilt (measured, setpoint, NAV schedule), airspeed
%   against ground speed, height and climb rate, pitch and roll against their references, motor and surface
%   use (WLS_U, % of range) and electrical power. The true airspeed is |ground velocity − wind| with the wind
%   and pitot scale fitted by pprz.flight_state; the fitted wind is in the title.
%   plot_tiltwing_overview(f)   f from pprz_flight (or a data struct)
    s = pprz.flight_state(f);
    blue = [0 0.45 0.74];
    orange = [0.85 0.33 0.10];
    grey = [0.15 0.15 0.15];
    panels = {'tilt', 'speed', 'height', 'pitch', 'roll'};
    if s.has.wls && any(~s.u_servo), panels{end + 1} = 'motors'; end
    if s.has.wls && any(s.u_servo), panels{end + 1} = 'surfaces'; end
    if s.has.battery, panels{end + 1} = 'power'; end
    axs = pprz.tiles(numel(panels), ['Tilt-wing overview' wind_text(s.wind)]);
    for p = 1:numel(panels)
        ax = axs(p);
        switch panels{p}
            case 'tilt'
                plot(ax, s.t, s.tilt_front_sp, '--', 'Color', 0.7 * blue, 'LineWidth', 1.3, 'DisplayName', 'Front setpoint');
                plot(ax, s.t, s.tilt_front, '-', 'Color', blue, 'DisplayName', 'Front');
                plot(ax, s.t, s.tilt_back_sp, '--', 'Color', 0.7 * orange, 'LineWidth', 1.3, 'DisplayName', 'Back setpoint');
                plot(ax, s.t, s.tilt_back, '-', 'Color', orange, 'DisplayName', 'Back');
                nav = strcmp(s.mode_name, 'NAV');
                if ~any(~cellfun(@isempty, regexp(s.mode_name, '[A-Za-z]', 'once')))
                    nav(:) = true;  % mode names unknown: show the schedule throughout
                end
                if any(isfinite(s.tilt_sched) & nav)
                    sched = s.tilt_sched;
                    sched(~nav) = NaN;  % it is used in NAV only
                    plot(ax, s.t, sched, '-.', 'Color', grey, 'LineWidth', 1.3, 'DisplayName', 'NAV schedule');
                end
                ylabel(ax, 'Tilt [deg]');
            case 'speed'
                plot(ax, s.t, s.vair, '-', 'Color', blue, 'LineWidth', 1.2, 'DisplayName', 'Airspeed (ground − wind)');
                if s.has.pitot
                    plot(ax, s.t, s.wind.k_pitot * s.pitot, '-', 'Color', [0.47 0.67 0.19], ...
                        'DisplayName', sprintf('Pitot × %.2f', s.wind.k_pitot));
                end
                plot(ax, s.t, s.gs, '-', 'Color', orange, 'DisplayName', 'Ground speed');
                ylabel(ax, 'Speed [m/s]');
            case 'height'
                yyaxis(ax, 'left');
                plot(ax, s.t, s.up, '-', 'Color', blue, 'DisplayName', 'Height');
                ylabel(ax, 'Height [m]');
                yyaxis(ax, 'right');
                plot(ax, s.t, s.vup, '-', 'Color', orange, 'DisplayName', 'Climb rate');
                ylabel(ax, 'Climb [m/s]');
                yyaxis(ax, 'left');
            case 'pitch'
                ref_and(ax, s, 'theta', 'Pitch', blue);
                ylabel(ax, 'Pitch [deg]');
            case 'roll'
                ref_and(ax, s, 'phi', 'Roll', blue);
                ylabel(ax, 'Roll [deg]');
            case 'motors'
                group(ax, s, ~s.u_servo);
                ylabel(ax, 'Motors [%]');
            case 'surfaces'
                group(ax, s, s.u_servo);
                ylabel(ax, 'Surfaces [%]');
            case 'power'
                plot(ax, s.t, s.power / 1000, '-', 'Color', blue, 'DisplayName', 'Power');
                ylabel(ax, 'Power [kW]');
        end
        legend(ax, 'Location', 'eastoutside', 'Interpreter', 'none');  % the panels keep the same width
    end
    set(axs, 'XLim', s.t([1 end]));
end

function ref_and(ax, s, name, label, color)
    if s.has.att_ref
        plot(ax, s.t, s.([name '_ref']), '--', 'Color', [0.15 0.15 0.15], 'LineWidth', 1.2, 'DisplayName', 'Reference');
    end
    plot(ax, s.t, s.(name), '-', 'Color', color, 'DisplayName', label);
end

function group(ax, s, which)
    cols = find(which);
    for k = cols
        plot(ax, s.t, s.u(:, k), 'DisplayName', s.u_names{k});
    end
end

function txt = wind_text(w)
    switch w.source
        case 'fit'
            txt = sprintf(' (wind %.1f m/s from %.0f°, fitted)', w.speed, w.from);
        case 'none'
            txt = ' (no wind known: airspeed = ground speed)';
        otherwise
            txt = sprintf(' (wind %.1f m/s from %.0f°, %s)', w.speed, w.from, w.source);
    end
end
