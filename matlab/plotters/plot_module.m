function plot_module(ac_data, f, msg)
%PLOT_MODULE The fields of a module specific message (data.<MODULE>, or data.<MODULE>_UP from the ground): one
%   panel per numeric field with its unit, an array as one line per element, an enum field as steps. Text fields
%   are left out. The fields come from the module XML of the firmware that made the log, so they differ per log.
%   plot_module(f.data, f, 'WIND_ESTIMATOR')
    m = ac_data.(msg);
    def = struct();
    if isfield(f, 'messages') && isfield(f.messages, msg)
        def = f.messages.(msg);
    end
    names = setdiff(fieldnames(m), {'t'}, 'stable');
    keep = cellfun(@(k) isnumeric(m.(k)) && ~isempty(m.(k)) && size(m.(k), 1) == numel(m.t), names);
    names = names(keep);
    if isempty(names)
        error('plot_module:empty', '%s has no numeric fields to plot.', msg);
    end
    axs = pprz.tiles(numel(names), module_title(msg));
    for k = 1:numel(names)
        key = names{k};
        Y = double(m.(key));
        if size(Y, 2) > 1
            pprz.series(axs(k), m.t, Y, arrayfun(@(j) sprintf('%s(%d)', key, j), 1:size(Y, 2), 'UniformOutput', false));
        elseif isfield(def, 'enums') && isfield(def.enums, key)
            stairs(axs(k), m.t, Y, 'DisplayName', key);
        else
            plot(axs(k), m.t, Y, 'DisplayName', key);
        end
        ylabel(axs(k), [key unit_of(def, key)], 'Interpreter', 'none');
    end
end

function name = module_title(msg)
    % 'FOO' downlink, 'FOO_UP' uplink (the export adds _UP to the messages from the ground)
    if numel(msg) > 3 && strcmp(msg(end - 2:end), '_UP')
        name = sprintf('Module %s (from the ground)', msg(1:end - 3));
    else
        name = sprintf('Module %s', msg);
    end
end

function u = unit_of(def, key)
    u = '';
    if isfield(def, 'fields') && isfield(def, 'units')
        j = find(strcmp(cellstr(def.fields), key), 1);
        units = cellstr(def.units);
        if ~isempty(j) && j <= numel(units) && ~isempty(units{j})
            u = sprintf(' [%s]', units{j});
        end
    end
end
