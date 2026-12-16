function plot_wing_tilt(ac_data, f)
%PLOT_WING_TILT Front and back wing tilt of a tilt-wing aircraft (EFF_SCHEDULING_CARGODRONE): measured angle against
%   its setpoint and the NAV tilt schedule (CARGODRONE_PITCH_TRIM), the linear actuator position (and command),
%   its power and its status (named from the protocol). Older logs have actuator force and speed instead of the
%   status and command: those are shown then. Panels without data are left out.
%   plot_wing_tilt(f.data, f)   f gives the status names; plot_wing_tilt(f.data) shows the numbers
    if nargin < 2
        f = [];
    end
    m = ac_data.EFF_SCHEDULING_CARGODRONE;
    wings = {'front', 'Front', [0 0.45 0.74]; 'back', 'Back', [0.85 0.33 0.10]};
    has = @(field) any(cellfun(@(w) isfield(m, [w '_' field]) && ~isempty(m.([w '_' field])), wings(:, 1)));
    schedule = pprz.has(ac_data, 'CARGODRONE_PITCH_TRIM') && isfield(ac_data.CARGODRONE_PITCH_TRIM, 'tilt_sched');
    panels = {};
    if has('deg') || has('sp'), panels{end + 1} = 'tilt'; end
    if has('mm') || has('cmd_mm'), panels{end + 1} = 'mm'; end
    if has('power'), panels{end + 1} = 'power'; end
    if has('status'), panels{end + 1} = 'status'; end
    if has('force') || has('speed'), panels{end + 1} = 'force'; end
    if isempty(panels)
        return
    end
    axs = pprz.tiles(numel(panels), 'Wing tilt');
    for p = 1:numel(panels)
        ax = axs(p);
        switch panels{p}
            case 'tilt'
                for w = 1:2
                    line_of(ax, m, [wings{w, 1} '_deg'], [wings{w, 2} ' measured'], wings{w, 3}, '-', 1);
                    line_of(ax, m, [wings{w, 1} '_sp'], [wings{w, 2} ' setpoint'], pprz.ink(ax, wings{w, 3}), '--', 1.3);
                end
                if schedule
                    s = ac_data.CARGODRONE_PITCH_TRIM;
                    plot(ax, s.t, double(s.tilt_sched), '-.', 'Color', pprz.ink(ax), 'LineWidth', 1.3, ...
                        'DisplayName', 'NAV schedule');
                end
                ylabel(ax, 'Tilt [deg]');
            case 'mm'
                for w = 1:2
                    line_of(ax, m, [wings{w, 1} '_mm'], [wings{w, 2} ' position'], wings{w, 3}, '-', 1);
                    line_of(ax, m, [wings{w, 1} '_cmd_mm'], [wings{w, 2} ' command'], pprz.ink(ax, wings{w, 3}), '--', 1.3);
                end
                ylabel(ax, 'Actuator [mm]');
            case 'power'
                for w = 1:2
                    line_of(ax, m, [wings{w, 1} '_power'], wings{w, 2}, wings{w, 3}, '-', 1);
                end
                ylabel(ax, 'Actuator power [%]');
            case 'status'
                values = [];
                for w = 1:2
                    field = [wings{w, 1} '_status'];
                    if isfield(m, field) && ~isempty(m.(field))
                        v = double(m.(field));
                        stairs(ax, m.t, v + 0.08 * (w - 1.5), 'Color', wings{w, 3}, 'LineWidth', 1.2, ...
                            'DisplayName', wings{w, 2});  % a small offset keeps both wings visible when equal
                        values = union(values, unique(v(isfinite(v))));
                    end
                end
                names = status_names(f, values);
                if ~isempty(values)
                    set(ax, 'YTick', values, 'YTickLabel', names, 'TickLabelInterpreter', 'none', ...
                        'YLim', [min(values) - 0.5, max(values) + 0.5]);
                end
                ylabel(ax, 'Actuator status');
            case 'force'
                for w = 1:2
                    line_of(ax, m, [wings{w, 1} '_force'], [wings{w, 2} ' force'], wings{w, 3}, '-', 1);
                    line_of(ax, m, [wings{w, 1} '_speed'], [wings{w, 2} ' speed'], pprz.ink(ax, wings{w, 3}), '--', 1.3);
                end
                ylabel(ax, 'Actuator force, speed');
        end
        legend(ax, 'Location', 'eastoutside', 'Interpreter', 'none');  % the panels keep the same width
    end
end

function line_of(ax, m, field, name, color, style, width)
    if isfield(m, field) && ~isempty(m.(field))
        plot(ax, m.t, double(m.(field)), style, 'Color', color, 'LineWidth', width, 'DisplayName', name);
    end
end

function names = status_names(f, values)
    % The status names from the log's protocol; the numbers when the flight or the names are not at hand.
    names = arrayfun(@(v) sprintf('%g', v), values, 'UniformOutput', false);
    if isempty(f) || isempty(values)
        return
    end
    try
        named = cellstr(pprz.enum(f, 'EFF_SCHEDULING_CARGODRONE', 'front_status', values));
        if numel(named) == numel(values)
            names = named;
        end
    catch
    end
end
