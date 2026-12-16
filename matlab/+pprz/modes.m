function modes(f, fig, source)
%MODES Shade mode regions behind every time plot of a figure (pprz.time_axes).
%   pprz.modes(f, fig, 'ap')     autopilot mode (ROTORCRAFT_STATUS.ap_mode, named from the protocol)
%   pprz.modes(f, fig, 'rc')     RC mode switch (ROTORCRAFT_RADIO_CONTROL.mode)
%   pprz.modes(f, fig, 'none')   remove the shading
%   pprz.modes([], fig, 'fit')   fit the mode names again, e.g. after the figure changed size
%   fig can also be a tab or panel. Shading again replaces the earlier shading, so the source can be switched.
%   Each region is named at the top, centred in its shown part; a name that does not fit is shortened with …
%   or left out, and the names are laid out again after zooming or panning.
    if strcmp(source, 'fit')
        for ax = reshape(findall(fig, 'Type', 'axes'), 1, [])
            if isappdata(ax, 'pprz_modes_fit')
                fit = getappdata(ax, 'pprz_modes_fit');
                fit();
            end
        end
        return
    end
    for ax = reshape(findall(fig, 'Type', 'axes'), 1, [])
        if isappdata(ax, 'pprz_modes_fit')
            rmappdata(ax, 'pprz_modes_fit');
        end
        if isappdata(ax, 'pprz_modes_listener')
            delete(getappdata(ax, 'pprz_modes_listener'));
            rmappdata(ax, 'pprz_modes_listener');
        end
    end
    delete(findall(fig, 'Tag', 'pprz_modes'));
    switch source
        case 'ap'
            [msg, field] = deal('ROTORCRAFT_STATUS', 'ap_mode');
        case 'rc'
            [msg, field] = deal('ROTORCRAFT_RADIO_CONTROL', 'mode');
        otherwise
            return
    end
    if ~pprz.has(f.data, msg)
        return
    end
    t = f.data.(msg).t;
    v = double(f.data.(msg).(field));
    change = [1; find(diff(v) ~= 0) + 1];
    starts = t(change);
    stops = [t(change(2:end)); t(end)];
    values = unique(v);
    colors = lines(numel(values));
    labels = cellstr(pprz.enum(f, msg, field, values));
    for ax = pprz.time_axes(fig)  % not maps, spectra or other plots that are not against time
        two_sided = numel(ax.YAxis) > 1;
        if two_sided
            side = ax.YAxisLocation;
            yyaxis(ax, 'left');  % the shading spans the left axis
        end
        y = ax.YLim;
        ax.YLimMode = 'manual';
        hold(ax, 'on');
        legend_update = '';
        try  % the shading has no legend entries: no legend update for every region (slow)
            if ~isempty(ax.Legend)
                legend_update = ax.Legend.AutoUpdate;
                ax.Legend.AutoUpdate = 'off';
            end
        catch
        end
        shading = gobjects(numel(change), 1);
        names = gobjects(numel(change), 1);
        for i = 1:numel(change)
            k = values == v(change(i));
            shading(i) = patch(ax, [starts(i) stops(i) stops(i) starts(i)], [y(1) y(1) y(2) y(2)], colors(k, :), ...
                'FaceAlpha', 0.1, 'EdgeColor', 'none', 'HandleVisibility', 'off', 'HitTest', 'off', 'Tag', 'pprz_modes');
            % At the top of the axes (normalized units), so zooming in y keeps it there.
            names(i) = text(ax, 'Units', 'normalized', 'Position', [0.5 1 0], 'String', labels{k}, ...
                'Color', colors(k, :) * 0.7, 'HorizontalAlignment', 'center', 'VerticalAlignment', 'top', ...
                'FontSize', 8, 'Interpreter', 'none', 'HitTest', 'off', 'Visible', 'off', 'Tag', 'pprz_modes', ...
                'UserData', labels{k});  % the full name; mode names such as ATTITUDE_DIRECT have underscores
        end
        % Behind the lines. uistack fails on yyaxis axes ("Children may only be set to a permutation of itself"),
        % so the children of the (left) side are reordered directly.
        kids = ax.Children;
        ax.Children = [kids(~ismember(kids, shading)); shading];
        if ~isempty(legend_update)
            ax.Legend.AutoUpdate = legend_update;
        end
        if two_sided
            yyaxis(ax, lower(side));
        end
        place(ax, names, starts, stops);
        setappdata(ax, 'pprz_modes_fit', @() place(ax, names, starts, stops));
        try
            setappdata(ax, 'pprz_modes_listener', ...
                addlistener(ax, 'XLim', 'PostSet', @(~, ~) place(ax, names, starts, stops)));
        catch  % Octave: no listener, the names stay where they were placed
        end
    end
end

function place(ax, names, starts, stops)
    % Centre each name in the shown part of its region; shorten it with … when it is wider, leave it out when not
    % even three characters fit. A small gap keeps neighbouring names apart.
    if ~isvalid(ax) || ~all(isvalid(names))
        return
    end
    x = ax.XLim;
    a = max(starts, x(1));
    b = min(stops, x(2));
    room = (b - a) / diff(x) - 0.01;  % width of each shown part, as a fraction of the axes width
    % Width of one character as a fraction of the axes width: about 0.7 of the font size for capitals (text
    % Extent is not used: before the window has drawn the plot it still gives the size of the default figure).
    px = getpixelposition(ax);
    char_w = 0.7 * names(1).FontSize * 96 / 72 / max(px(3), 1);
    for i = 1:numel(names)
        full = names(i).UserData;
        if room(i) <= 0
            names(i).Visible = 'off';
            continue
        end
        n = floor(room(i) / char_w);
        if n >= numel(full)
            names(i).String = full;
        elseif n >= 3
            names(i).String = [full(1:n - 1) '…'];
        else
            names(i).Visible = 'off';
            continue
        end
        names(i).Position = [((a(i) + b(i)) / 2 - x(1)) / diff(x), 1, 0];
        names(i).Visible = 'on';
    end
end
