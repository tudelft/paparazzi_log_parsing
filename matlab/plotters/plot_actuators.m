function plot_actuators(ac_data, idx)
%PLOT_ACTUATORS Actuator commands by name (airframe servo names when the export has them), one panel per
%   kind of actuator (names that differ only in their number, such as MOTOR_1 … MOTOR_12). With more than four
%   kinds: one panel for the motors, one for the control surfaces (flaps, ailerons, elevators, rudders, …) and
%   one for the rest (tilt, brakes, steering, …), each only when the airframe has them.
%   plot_actuators(f.data)       all actuators
%   plot_actuators(f.data, idx)  only columns idx
    [values, names, t] = pprz.actuators(ac_data);
    if nargin < 2
        idx = 1:size(values, 2);
    end
    values = values(:, idx);
    names = names(idx);
    groups = regexprep(names, '_?\d+$', '');
    kinds = unique(groups, 'stable');
    if numel(kinds) > 4
        [groups, kinds] = by_role(names);
    end
    axs = pprz.tiles(numel(kinds), 'Actuators');
    for k = 1:numel(kinds)
        in = strcmp(groups, kinds{k});
        pprz.series(axs(k), t, values(:, in), names(in));
        ylabel(axs(k), strtrim(sprintf('%s [pprz]', kinds{k})), 'Interpreter', 'none');
        if numel(kinds) > 1
            legend(axs(k), 'Location', 'eastoutside', 'Interpreter', 'none');  % the panels keep the same width
        end
    end
end

function [groups, kinds] = by_role(names)
    % Motors, control surfaces and the rest, by the words in the names (separated by _ or a number); the names
    % that match neither go to the rest. One panel ('') when the names say nothing.
    words = @(list) ['(^|_)(' list ')S?(_|\d|$)'];
    motor = ~cellfun(@isempty, regexpi(names, words('MOT|MOTOR|ESC|PROP|THR|THROTTLE'), 'once'));
    surface = ~motor & ~cellfun(@isempty, regexpi(names, ...
        words('AIL|AILERON|FLAP|FLAPERON|ELEV|ELEVATOR|ELEVON|RUD|RUDDER|CANARD|SURF|SURFACE|SPOILER|RUDDERVATOR'), 'once'));
    groups = repmat({'Other'}, size(names));
    groups(motor) = {'Motors'};
    groups(surface) = {'Surfaces'};
    kinds = intersect({'Motors', 'Surfaces', 'Other'}, groups, 'stable');
    if numel(kinds) == 1
        groups(:) = {''};
        kinds = {''};
    end
end
