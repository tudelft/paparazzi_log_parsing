function fig = pprz_view(logs, numbers)
%PPRZ_VIEW Interactive viewer for logbook MATLAB exports, in one window.
%   pprz_view               pick .mat / .zip files in a dialog
%   pprz_view(path)         a .mat file, a folder or a bulk .zip
%   pprz_view(logs)         exports loaded with pprz_load
%   pprz_view([1234 1240])  flights from the logbook server by number (pprz_fetch, after pprz_connect)
%   pprz_view('log', 4824)  whole logs by log number (Logs page), also logs without flights
%   Left: pick a flight, the time window (applied live to every plot), shading and event markers, and tick plots
%   (search; unlogged plots are greyed out): a tick opens the plot as a tab on the right, unticking closes it, so
%   the ticks show what is open for the selected flight. Same plots opens, for another flight, the plots that were
%   open for the previous one. Undock moves a plot to its own figure. Click or drag in any time plot to move the cursor on all of them (arrow keys step it);
%   below the plots are the values at the cursor and the events near it (click one to jump there).
%   Analysis: 3-D replay (follows the cursor), system identification and control effectiveness.
%   Compare flights… overlays the ticked plots of several flights (pprz_compare).
%   Save PDF… puts every plot open for the selected flight (the ticked ones) into one PDF, one plot per page.
%   Every plot can also be made from a script with pprz_plot. getappdata(fig, 'pprz_view') holds functions
%   to drive the window from code: plot(names), select(row), close_all(), save_pdf(file).
    if nargin < 1
        logs = pprz_load();
    elseif nargin > 1 && (ischar(logs) || isstring(logs)) && strcmpi(logs, 'log')
        logs = pprz_fetch('log', numbers);
    elseif ischar(logs) || isstring(logs)
        logs = pprz_load(logs);
    elseif isnumeric(logs)
        logs = pprz_fetch(logs);
    end
    if isempty(logs)
        fig = [];
        return
    end
    T = pprz_flights(logs);
    T = T(T.has_data, :);
    if isempty(T)
        error('pprz_view:nodata', 'These exports contain no flight data.');
    end
    list = pprz_plots();
    f = [];
    span = [0 1];
    nearby = struct('t', {}, 'kind', {}, 'label', {}, 'text', {});
    fkey = '';           % the selected flight (log/aircraft/flight): tabs remember theirs
    previous = {};       % the plots open for the previously selected flight (Same plots)
    kinds = {'mode', 'Modes', true; 'setting', 'Settings', false; 'checklist', 'Checklist', false; ...
        'message', 'Messages', true};

    cursor = pprz.Cursor();
    fig = uifigure('Name', 'pprz_view', 'Position', [60 60 1320 840]);
    grey = muted(fig);  % secondary text, readable in the light and the dark theme
    main = uigridlayout(fig, [1 2], 'ColumnWidth', {350, '1x'}, 'Padding', [0 0 0 0], 'ColumnSpacing', 0);

    % ---- left: controls
    side = uigridlayout(main, [14 1], 'RowSpacing', 4, 'Scrollable', 'on', 'RowHeight', ...
        {'fit', 'fit', 'fit', 'fit', 'fit', 'fit', 'fit', 'fit', 'fit', '1x', 'fit', 'fit', 'fit', 'fit'});  % the tree grows
    heading(side, 'Flight');
    rows = arrayfun(@(r) row_label(T(r, :)), 1:height(T), 'UniformOutput', false);
    fg = uigridlayout(side, [1 2], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', 'fit'});
    pick = uidropdown(fg, 'Items', rows, 'ItemsData', 1:height(T), 'ValueChangedFcn', @(~, ~) select());
    uibutton(fg, 'Text', 'From logbook…', 'Tooltip', ...
        'Add flights from the logbook server by number (pprz_fetch, after pprz_connect)', ...
        'ButtonPushedFcn', @(~, ~) add_from_logbook());
    info = uilabel(side, 'Text', '', 'WordWrap', 'on', 'FontColor', grey, 'FontSize', 11);

    window_label = heading(side, 'Time window');
    try  % range slider (R2023b and later)
        window = uislider(side, 'range', 'ValueChangedFcn', @(~, ~) apply_window(), ...
            'ValueChangingFcn', @(~, evt) show_window(evt.Value));
        window_fields = [];
    catch
        window = [];
        wg = uigridlayout(side, [1 4], 'Padding', [0 0 0 0], 'ColumnWidth', {'fit', '1x', 'fit', '1x'});
        uilabel(wg, 'Text', 'From');
        window_fields = uieditfield(wg, 'numeric', 'ValueChangedFcn', @(~, ~) apply_window());
        uilabel(wg, 'Text', 'to');
        window_fields(2) = uieditfield(wg, 'numeric', 'ValueChangedFcn', @(~, ~) apply_window());
    end

    heading(side, 'Display');
    dg = uigridlayout(side, [4 3], 'Padding', [0 0 0 0], 'RowSpacing', 2, 'ColumnWidth', {58, 'fit', 'fit'}, ...
        'RowHeight', {'fit', 'fit', 'fit', 'fit'});
    uilabel(dg, 'Text', 'Shading', 'FontColor', grey);
    shade = uidropdown(dg, 'Items', {'None', 'Autopilot mode', 'RC mode'}, 'ItemsData', {'none', 'ap', 'rc'}, ...
        'Value', 'ap', 'Tooltip', 'Shade mode regions behind every plot', 'ValueChangedFcn', @(~, ~) update_shading());
    shade.Layout.Column = [2 3];
    events = gobjects(1, size(kinds, 1));
    for i = 1:size(kinds, 1)
        if i == 1 || i == 3
            uilabel(dg, 'Text', ifelse(i == 1, 'Events', ''), 'FontColor', grey, 'Tooltip', ...
                'Event markers on the plots; click a marker to read its full text');
        end
        events(i) = uicheckbox(dg, 'Text', kinds{i, 2}, 'Value', kinds{i, 3}, ...
            'ValueChangedFcn', @(~, ~) update_markers());
    end
    uilabel(dg, 'Text', 'Filter', 'FontColor', grey);
    event_filter = uieditfield(dg, 'text', 'Placeholder', 'e.g. kill, ekf2', 'ValueChangedFcn', @(~, ~) update_markers(), ...
        'Tooltip', 'Only events whose text contains one of these words (separate with commas); empty: all');
    event_filter.Layout.Column = [2 3];

    plots_label = heading(side, 'Plots');
    sg = uigridlayout(side, [1 2], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', 'fit'});
    search = uieditfield(sg, 'text', 'Placeholder', 'Search plots…', 'ValueChangingFcn', @(~, evt) fill_tree(evt.Value));
    logged_only = uicheckbox(sg, 'Text', 'Logged only', 'Value', true, 'ValueChangedFcn', @(~, ~) fill_tree(), ...
        'Tooltip', 'Only plots whose messages are in this flight (untick to see every plot, greyed out when not logged)');
    tree = uitree(side, 'checkbox', 'CheckedNodesChangedFcn', @(~, evt) ticks_changed(evt));
    pg = uigridlayout(side, [1 2], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', '1x'});
    plot_button = uibutton(pg, 'Text', 'Same plots', 'ButtonPushedFcn', @(~, ~) same_plots(), ...
        'Tooltip', 'Open, for this flight, the plots that were open for the previously selected flight');
    uibutton(pg, 'Text', 'Compare flights…', 'ButtonPushedFcn', @(~, ~) compare(), ...
        'Tooltip', 'Overlay the ticked plots of several flights (pprz_compare)');

    heading(side, 'Analysis');
    ag = uigridlayout(side, [1 3], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', '1x', '1x'});
    uibutton(ag, 'Text', '3-D replay', 'ButtonPushedFcn', @(~, ~) replay(), ...
        'Tooltip', 'Replay the flight with the airframe model; follows the cursor (pprz_replay)');
    uibutton(ag, 'Text', 'System ID', 'ButtonPushedFcn', @(~, ~) sysid(), ...
        'Tooltip', 'Doublets, chirps, setting and RC stick steps (pprz_sysid)');
    uibutton(ag, 'Text', 'Effectiveness', 'ButtonPushedFcn', @(~, ~) effectiveness(), ...
        'Tooltip', 'Control effectiveness in the time window (pprz_effectiveness)');
    status = uilabel(side, 'Text', '', 'WordWrap', 'on', 'FontColor', grey, 'FontSize', 11);

    % ---- right: plot tabs, cursor values and nearby events
    right = uigridlayout(main, [3 1], 'RowHeight', {'fit', '1x', 170}, 'RowSpacing', 4);
    tg = uigridlayout(right, [1 6], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', 'fit', 'fit', 'fit', 'fit', 'fit'});
    open_label = uilabel(tg, 'Text', 'No plots open', 'FontColor', grey);
    uibutton(tg, 'Text', 'Undock', 'Tooltip', 'Move this plot to its own figure', 'ButtonPushedFcn', @(~, ~) undock());
    uibutton(tg, 'Text', 'Save PNG…', 'ButtonPushedFcn', @(~, ~) save_png());
    uibutton(tg, 'Text', 'Save PDF…', 'Tooltip', 'All open plots of this flight in one PDF, one plot per page', ...
        'ButtonPushedFcn', @(~, ~) save_pdf());
    uibutton(tg, 'Text', 'Close', 'ButtonPushedFcn', @(~, ~) close_tab(tabs.SelectedTab));
    uibutton(tg, 'Text', 'Close all', 'ButtonPushedFcn', @(~, ~) close_all());
    tabs = uitabgroup(right);
    bottom = uigridlayout(right, [1 2], 'Padding', [0 0 0 0], 'ColumnWidth', {'1x', 320});
    cg = uigridlayout(bottom, [2 4], 'Padding', [4 4 4 4], 'RowHeight', {'fit', '1x'}, ...
        'ColumnWidth', {'1x', 160, 'fit', 'fit'});
    at = uilabel(cg, 'Text', 'Cursor: click or drag in a time plot', 'FontWeight', 'bold');
    signal_filter = uieditfield(cg, 'text', 'Placeholder', 'Filter signals…', ...
        'ValueChangingFcn', @(~, evt) show_values(cursor.time, evt.Value));
    uibutton(cg, 'Text', '◀', 'Tooltip', 'Step back 0.1 s (arrow keys in a plot; shift: 1 s)', ...
        'ButtonPushedFcn', @(~, ~) step(-0.1));
    uibutton(cg, 'Text', '▶', 'Tooltip', 'Step forward 0.1 s', 'ButtonPushedFcn', @(~, ~) step(0.1));
    values = uitable(cg, 'ColumnName', {'Plot', 'Signal', 'Value'}, 'RowName', {}, ...
        'ColumnWidth', {'1x', '1x', 80}, 'Data', cell(0, 3));
    values.Layout.Column = [1 4];
    eg = uigridlayout(bottom, [2 1], 'Padding', [4 4 4 4], 'RowHeight', {'fit', '1x'});
    uilabel(eg, 'Text', 'Events near the cursor', 'FontWeight', 'bold');
    near = uilistbox(eg, 'Items', {}, 'ValueChangedFcn', @(~, ~) jump_to_event(), ...
        'Tooltip', 'Click an event to move the cursor there');

    cursor.attach(fig);
    cursor.listen(@(t) show_values(t));
    setappdata(fig, 'pprz_view', struct('plot', @(names) draw(cellstr(names)), ...
        'select', @(row) select_row(row), 'close_all', @() close_all(), 'save_pdf', @(file) save_pdf(file)));
    select();

    % ---- flight and plot list
    function add_from_logbook()
        answer = inputdlg('Flight numbers (as in /flight/<number>), separated by spaces or commas:', ...
            'From logbook', [1 50]);
        ids = str2double(regexp(strjoin(answer, ' '), '\d+', 'match'));
        if isempty(ids)
            return
        end
        try
            added = pprz_fetch(ids);
        catch err
            uialert(fig, err.message, 'From logbook');
            return
        end
        before = numel(logs);
        logs = [logs(:)', added(:)'];
        T = pprz_flights(logs);
        T = T(T.has_data, :);
        rows = arrayfun(@(r) row_label(T(r, :)), 1:height(T), 'UniformOutput', false);
        pick.Items = rows;
        pick.ItemsData = 1:height(T);
        first = find(T.log > before, 1);  % show the first added flight
        pick.Value = ifelse(isempty(first), pick.Value, first);
        select();
    end

    function select_row(row)
        pick.Value = row;
        select();
    end

    function select()
        r = T(pick.Value, :);
        key = sprintf('%d/%d/%d', r.log, r.aircraft, r.flight);
        if ~strcmp(key, fkey) && ~isempty(open_plots())
            previous = open_plots();
        end
        fkey = key;
        f = pprz_flight(logs, r.log, r.aircraft, r.flight);
        list = pprz_plots(f);  % the module message plots differ per log
        crew = f.aircraft.crew;
        text = sprintf('PIC %s · PAC %s · GCS %s', blank(crew.pic), blank(crew.pac), blank(crew.gcs));
        if isfield(f.summary, 'verdict')
            text = sprintf('%s · %s', text, f.summary.verdict);
        end
        info.Text = sprintf('%s\n%d flights in %d export(s)', text, height(T), numel(logs));
        pick.Tooltip = rows{pick.Value};  % the full name when the list cuts it off
        span = data_span(f);
        if ~isempty(window)
            window.Limits = span;
            window.Value = span;
            ticks = unique(round([span(1), 0, linspace(span(1), span(2), 4), span(2)]));
            window.MajorTicks = ticks(ticks >= span(1) & ticks <= span(2));
        else
            set(window_fields, {'Value'}, num2cell(span(:)));
        end
        show_window(span);
        fill_tree();
        status.Text = '';
    end

    function fill_tree(query)
        if nargin < 1
            query = search.Value;
        end
        checked = open_plots();  % the ticks are the plots open for this flight
        delete(tree.Children);
        words = lower(strtrim(query));
        logged = arrayfun(@(p) isempty(p.needs) || any(cellfun(@(m) pprz.has(f.data, m), p.needs)), list);
        grey = [];
        try
            grey = uistyle('FontColor', [0.62 0.62 0.62], 'FontAngle', 'italic');
        catch
        end
        groups = unique({list.group}, 'stable');
        for i = 1:numel(groups)
            members = find(strcmp({list.group}, groups{i}));
            shown = members(arrayfun(@(j) (logged(j) || ~logged_only.Value) && (isempty(words) || ...
                contains(lower([list(j).title ' ' list(j).name ' ' list(j).group]), words)), members));
            if isempty(shown)
                continue
            end
            parent = uitreenode(tree, 'Text', sprintf('%s  (%d)', groups{i}, nnz(logged(shown))));
            for j = shown
                label = list(j).title;
                if ~logged(j)
                    label = [label ' · not logged']; %#ok<AGROW>
                end
                node = uitreenode(parent, 'Text', label, 'NodeData', list(j).name);
                if ~logged(j) && ~isempty(grey)
                    try
                        addStyle(tree, grey, 'node', node);
                    catch
                    end
                end
                if logged(j) && any(strcmp(checked, list(j).name))
                    tree.CheckedNodes = [tree.CheckedNodes; node];
                end
            end
            if ~isempty(words) || any(arrayfun(@(j) any(strcmp(checked, list(j).name)), shown))
                expand(parent);
            end
        end
        count_ticked();
    end

    function names = checked_plots()
        names = {};
        for node = reshape(tree.CheckedNodes, 1, [])
            j = find(strcmp({list.name}, node.NodeData), 1);
            if ~isempty(j) && (isempty(list(j).needs) || any(cellfun(@(m) pprz.has(f.data, m), list(j).needs)))
                names{end + 1} = node.NodeData; %#ok<AGROW>
            end
        end
    end

    function names = open_plots()
        % The plots open as tabs for the selected flight, in tab order.
        names = {};
        if isempty(tabs) || ~isvalid(tabs)
            return
        end
        for tab = reshape(tabs.Children, 1, [])
            if strcmp(getappdata(tab, 'pprz_view_key'), fkey)
                names{end + 1} = getappdata(tab, 'pprz_view_plot'); %#ok<AGROW>
            end
        end
        names = names(~cellfun(@isempty, names));
    end

    function ticks_changed(evt)
        % A tick opens the plot, unticking closes it (a group tick opens its logged plots).
        want = checked_plots();
        have = open_plots();
        % A group whose logged plots are all open still shows half ticked (its unlogged plots cannot be open);
        % clicking it ticks everything, which adds nothing: the click means untick, so close the group.
        group = clicked_full_group(evt, want, have);
        want = want(~ismember(want, group));  % sync_ticks below then unticks the group
        for tab = reshape(tabs.Children, 1, [])
            name = getappdata(tab, 'pprz_view_plot');
            if strcmp(getappdata(tab, 'pprz_view_key'), fkey) && ~isempty(name) && ~any(strcmp(want, name))
                delete(tab);
            end
        end
        add = want(~ismember(want, have));
        if ~isempty(add)
            draw(add);
        else
            refresh_tabs();
            show_values(cursor.time);
        end
        sync_ticks();  % also unticks plots that were not logged (nothing opened)
    end

    function names = clicked_full_group(evt, want, have)
        % The logged plots of the group(s) whose box was clicked when all of them were already open; {} otherwise.
        names = {};
        try
            newly = evt.CheckedNodes(~ismember(evt.CheckedNodes, evt.PreviousCheckedNodes));
        catch
            return  % older MATLAB without the previous ticks in the event
        end
        if isempty(newly) || ~all(ismember(want, have)) || any(arrayfun(@(n) is_logged(n.NodeData), newly))
            return  % something new to open: a normal tick
        end
        for g = reshape(newly, 1, [])
            if ~ischar(g.NodeData)  % a group box (plots have their name as NodeData): not a single greyed plot
                names = [names, arrayfun(@(c) c.NodeData, g.Children(:)', 'UniformOutput', false)]; %#ok<AGROW>
            end
        end
        names = names(cellfun(@ischar, names));
        names = unique(names(ismember(names, have)), 'stable');
    end

    function ok = is_logged(name)
        j = find(strcmp({list.name}, name), 1);
        ok = ischar(name) && ~isempty(j) && (isempty(list(j).needs) || any(cellfun(@(m) pprz.has(f.data, m), list(j).needs)));
    end

    function sync_ticks()
        % After tabs were closed or undocked elsewhere: tick exactly the open plots (no callback runs).
        open = open_plots();
        ticked = [];
        for group = reshape(tree.Children, 1, [])  % the plot nodes are the children of the group nodes
            for node = reshape(group.Children, 1, [])
                if ischar(node.NodeData) && any(strcmp(open, node.NodeData))
                    ticked = [ticked; node]; %#ok<AGROW>
                end
            end
        end
        if isempty(ticked)
            tree.CheckedNodes = [];  % an empty list of nodes is not accepted, [] clears every tick
        else
            tree.CheckedNodes = ticked;
        end
        count_ticked();
    end

    function same_plots()
        names = previous(~ismember(previous, open_plots()));
        if isempty(names)
            status.Text = 'They are open already.';
            return
        end
        draw(names);
        sync_ticks();
    end

    function count_ticked()
        n = numel(open_plots());
        add = previous(~ismember(previous, open_plots()));
        plot_button.Text = sprintf('Same plots (%d)', numel(add));
        plot_button.Enable = ~isempty(add);
        plots_label.Text = sprintf('PLOTS · %d OPEN', n);
    end

    % ---- time window: applied to every time axis, no replotting
    function range = time_window()
        if ~isempty(window)
            range = window.Value;
        else
            range = [window_fields.Value];
        end
        if ~(range(2) > range(1))
            range = span;
        end
    end

    function show_window(range)
        window_label.Text = sprintf('TIME WINDOW · %.0f … %.0f s', range(1), range(2));
    end

    function apply_window()
        % Per tab the top time axis only: its linked axes follow. Setting every axis one by one made each change
        % ripple through the links and redraw the event markers once per axis (slow with many plots).
        range = time_window();
        show_window(range);
        for tab = reshape(tabs.Children, 1, [])
            axs = pprz.time_axes(tab);
            for k = 1:numel(axs)  % normally only k = 1 is set; axes that are not linked are set too
                if ~isequal(get(axs(k), 'XLim'), range)
                    set(axs(k), 'XLim', range);
                end
            end
        end
    end

    % ---- plots as tabs
    function draw(names)
        if nargin < 1
            names = checked_plots();
        end
        if isempty(names)
            status.Text = 'Tick one or more plots.';
            return
        end
        status.Text = 'Plotting…';
        drawnow;
        names = names(~ismember(names, open_plots()));  % never the same plot twice for a flight
        new = gobjects(1, 0);
        for k = 1:numel(names)
            % linked here, after the move into a tab: linkaxes on hidden figures then moved costs seconds per plot
            made = pprz_plot(f, names{k}, 'modes', 'none', 'visible', false, 'link', false);
            for m = reshape(made, 1, [])
                tab = adopt(m, f);
                setappdata(tab, 'pprz_view_plot', names{k});
                setappdata(tab, 'pprz_view_key', fkey);
                pprz.link_x(pprz.time_axes(tab));
                new(end + 1) = tab; %#ok<AGROW>
            end
        end
        apply_window();  % first the window, then the markers: drawn once, for the shown range
        for k = 1:numel(new)
            pprz.markers(f, new(k), event_kinds(), event_filter.Value);
        end
        drawnow;  % shaded last, when the tabs have their size: the mode names are fitted to it
        for k = 1:numel(new)
            pprz.modes(f, new(k), shade.Value);
        end
        cursor.attach(fig);
        if isnan(cursor.time) && ~isempty(new)
            cursor.move(min(max(0, span(1)), span(2)));  % shown from the first plot on, at takeoff
        end
        status.Text = sprintf('%d plot(s) added.', numel(new));
        sync_ticks();
        if numel(new) < numel(names)
            status.Text = [status.Text ' Some plots failed: see the MATLAB command window.'];
        end
    end

    function tab = adopt(src, flight)
        % Move a figure's plots into a new tab, named after the figure and the flight (tabs of several flights
        % can be open). Only axes and layouts move: legends and colour bars follow their axes, and the
        % figure's annotation layer cannot move.
        name = regexprep(get(src, 'Name'), ' - .*$', '');
        if ~isempty(flight) && isfield(flight, 'index')
            name = sprintf('%s · %s', name, ifelse(flight.index > 0, sprintf('flight %d', flight.index), 'log'));
        end
        tab = uitab(tabs, 'Title', name, 'Tooltip', get(src, 'Name'));  % background from the MATLAB theme
        % The window reports the plots' real size only after drawing (and again after a resize): fit the mode names
        % to it then. SizeChangedFcn needs AutoResizeChildren off; the plots are in normalized units and still
        % follow the tab.
        set(tab, 'AutoResizeChildren', 'off', 'SizeChangedFcn', @(h, ~) pprz.modes([], h, 'fit'));
        setappdata(tab, 'pprz_view_flight', flight);
        delete(findall(src, 'Type', 'subplottext'));  % sgtitle stays with its figure; the tab names the plot
        kids = allchild(src);
        keep = ismember(get(kids, {'Type'}), {'axes', 'geoaxes', 'polaraxes', 'tiledlayout', 'uipanel'});
        for layout = reshape(kids(strcmp(get(kids, {'Type'}), 'tiledlayout')), 1, [])
            if ~isempty(flight) && contains(strrep(strjoin(cellstr(layout.Title.String), ' '), '\_', '_'), flight.title)
                layout.Title.String = '';  % the flight title is in the tab
            end
        end
        set(kids(keep), 'Parent', tab);
        delete(src);
        tabs.SelectedTab = tab;
        refresh_tabs();
    end

    function refresh_tabs()
        n = numel(tabs.Children);
        if n == 0
            open_label.Text = 'No plots open';
        else
            open_label.Text = sprintf('%d plot(s) open · %s', n, f.title);
        end
    end

    function undock()
        tab = tabs.SelectedTab;
        if isempty(tab)
            return
        end
        out = figure('Name', char(tab.Tooltip), 'NumberTitle', 'off', 'DefaultLineLineJoin', 'chamfer', ...
            'SizeChangedFcn', @(h, ~) pprz.modes([], h, 'fit'));  % the mode names follow the window's size
        pprz.round_empty_lines(tab);  % before the chamfered figure draws them
        kids = allchild(tab);  % axes and layouts; their legends and colour bars follow
        set(kids(ismember(get(kids, {'Type'}), {'axes', 'geoaxes', 'polaraxes', 'tiledlayout', 'uipanel'})), 'Parent', out);
        flight = getappdata(tab, 'pprz_view_flight');
        delete(tab);
        if ~isempty(flight)
            pprz.markers(flight, out, event_kinds(), event_filter.Value);
        end
        cursor.attach(out);
        refresh_tabs();
        sync_ticks();
    end

    function close_tab(tab)
        if ~isempty(tab) && isvalid(tab)
            delete(tab);
        end
        refresh_tabs();
        sync_ticks();
        show_values(cursor.time);
    end

    function close_all()
        delete(tabs.Children);
        refresh_tabs();
        sync_ticks();
        show_values(cursor.time);
    end

    function save_png()
        tab = tabs.SelectedTab;
        if isempty(tab)
            status.Text = 'No plot to save.';
            return
        end
        [file, folder] = uiputfile('*.png', 'Save plot as PNG', [regexprep(tab.Title, '[^\w\-]+', '_') '.png']);
        figure(fig);
        if isequal(file, 0)
            return
        end
        try
            exportgraphics(tab, fullfile(folder, file), 'Resolution', 150);
            status.Text = sprintf('Saved %s.', file);
        catch err
            status.Text = err.message;
        end
    end

    function save_pdf(file)
        % All plots open for the selected flight (the ticked ones), in tab order, one per page of one PDF
        pages = [];
        for tab = reshape(tabs.Children, 1, [])
            if strcmp(getappdata(tab, 'pprz_view_key'), fkey) && ~isempty(getappdata(tab, 'pprz_view_plot'))
                pages = [pages, tab]; %#ok<AGROW>
            end
        end
        if isempty(pages)
            status.Text = 'No plots open for this flight: tick the plots to put in the PDF.';
            return
        end
        if nargin < 1
            [name, folder] = uiputfile('*.pdf', 'Save the open plots as one PDF', ...
                [regexprep(f.title, '[^\w\-]+', '_') '_plots.pdf']);
            figure(fig);
            if isequal(name, 0)
                return
            end
            file = fullfile(folder, name);
        end
        shown = tabs.SelectedTab;
        try
            part = [tempname '.pdf'];  % an existing file is replaced only once every page is written
            remove = onCleanup(@() delete_file(part));
            for k = 1:numel(pages)
                status.Text = sprintf('PDF: page %d of %d (%s)…', k, numel(pages), pages(k).Title);
                tabs.SelectedTab = pages(k);  % a tab is drawn only while it is shown
                drawnow;
                exportgraphics(pages(k), part, 'ContentType', 'image', 'Resolution', 200, 'Append', k > 1);
            end
            [moved, message] = movefile(part, file, 'f');
            if ~moved
                error('pprz_view:pdf', 'PDF not saved: %s', message);
            end
            [~, name, ext] = fileparts(file);
            status.Text = sprintf('Saved %s%s (%d pages).', name, ext, numel(pages));
        catch err
            status.Text = err.message;
        end
        if ~isempty(shown) && isvalid(shown)
            tabs.SelectedTab = shown;
        end
    end

    % ---- event markers and the cursor panel
    function k = event_kinds()
        k = kinds([events.Value], 1)';
    end

    function update_markers()
        for tab = reshape(tabs.Children, 1, [])
            flight = getappdata(tab, 'pprz_view_flight');
            if ~isempty(flight)
                pprz.markers(flight, tab, event_kinds(), event_filter.Value);
            end
        end
        show_values(cursor.time);
    end

    function update_shading()
        % The shading of the open plots follows the Shading choice (only plots of pprz_plot: not the comparisons of
        % several flights, nor the System ID and effectiveness results with their frequency axes).
        for tab = reshape(tabs.Children, 1, [])
            flight = getappdata(tab, 'pprz_view_flight');
            if ~isempty(flight) && ~isempty(getappdata(tab, 'pprz_view_plot'))
                pprz.modes(flight, tab, shade.Value);
            end
        end
        cursor.attach(fig);  % the cursor line stays in front of the new shading
    end

    function show_values(t, query)
        if ~isvalid(fig)
            return
        end
        if nargin < 2
            query = signal_filter.Value;
        end
        if isnan(t)
            values.Data = cell(0, 3);
            near.Items = {};
            return
        end
        at.Text = sprintf('Cursor at %.2f s', t);
        v = cursor.values();
        if ~isempty(strtrim(query))
            v = v(contains(lower(strcat({v.plot}, ' ', {v.signal})), lower(strtrim(query))));
        end
        values.Data = [{v.plot}', {v.signal}', num2cell([v.value]')];
        ev = pprz.events(f, event_kinds(), event_filter.Value);
        nearby = ev;
        if ~isempty(ev)
            [~, order] = sort(abs([ev.t] - t));
            nearby = ev(sort(order(1:min(8, end))));
        end
        near.Items = arrayfun(@(e) sprintf('%7.1f s · %s', e.t, e.label), nearby, 'UniformOutput', false);
        near.ItemsData = 1:numel(nearby);
        try  % no selection, so clicking the same event again still jumps
            near.Value = {};
        catch
        end
    end

    function step(dt)
        t = cursor.time;
        if isnan(t)
            t = max(span(1), 0) - dt;  % start at takeoff
        end
        cursor.move(t + dt);
    end

    function jump_to_event()
        if ~isempty(near.Value)
            cursor.move(nearby(near.Value).t);
        end
    end

    % ---- analysis and comparison (their figures become tabs too)
    function replay()
        try
            rf = pprz_replay(f);
            cursor.listen(getappdata(rf, 'pprz_show'));  % the replay follows the linked cursor
            status.Text = '3-D replay opened in its own window; it follows the cursor.';
        catch err
            status.Text = err.message;
        end
    end

    function sysid()
        status.Text = 'Looking for identification experiments…';
        drawnow;
        try
            [ex, made] = pprz_sysid(f);
            for k = 1:numel(made)
                adopt(made(k), f);
            end
            apply_window();
            cursor.attach(fig);
            status.Text = sprintf('System ID: %d experiment(s) found; the table is in the command window.', numel(ex));
        catch err
            status.Text = err.message;
        end
    end

    function effectiveness()
        status.Text = 'Estimating control effectiveness…';
        drawnow;
        try
            [r, made] = pprz_effectiveness(f, 'range', time_window());
            adopt(made, f);
            cursor.attach(fig);
            status.Text = sprintf('Effectiveness from %s: R² %.2f / %.2f / %.2f (p, q, r).', r.input, r.fit);
        catch err
            status.Text = err.message;
        end
    end

    function compare()
        names = checked_plots();
        if isempty(names)
            status.Text = 'Tick the plots to compare.';
            return
        end
        d = uifigure('Name', 'Compare flights', 'Position', [fig.Position(1) + 60, fig.Position(2) + 200, 520 380], ...
            'WindowStyle', 'modal');
        cg2 = uigridlayout(d, [5 2], 'RowHeight', {'fit', '1x', 'fit', 'fit', 'fit'}, 'ColumnWidth', {'fit', '1x'});
        l = uilabel(cg2, 'Text', 'Flights (Ctrl/Cmd-click several)', 'FontWeight', 'bold');
        l.Layout.Column = [1 2];
        flights = uilistbox(cg2, 'Items', rows, 'ItemsData', 1:height(T), 'Multiselect', 'on', 'Value', pick.Value);
        flights.Layout.Column = [1 2];
        uilabel(cg2, 'Text', 'Align at');
        how = uidropdown(cg2, 'Items', {'Takeoff', 'First change of setting', 'First switch to mode'}, ...
            'ItemsData', {'takeoff', 'setting', 'mode'});
        uilabel(cg2, 'Text', 'Setting / mode');
        what = uieditfield(cg2, 'text', 'Placeholder', 'e.g. guidance_h.gain_p or NAV', ...
            'Tooltip', 'Name of the setting (as in the settings list) or autopilot mode');
        ok = uibutton(cg2, 'Text', 'Compare', 'ButtonPushedFcn', @(~, ~) run());
        ok.Layout.Column = [1 2];

        function run()
            align = how.Value;
            if ~strcmp(align, 'takeoff')
                if isempty(strtrim(what.Value))
                    uialert(d, 'Give the setting or mode name to align at.', 'Compare flights');
                    return
                end
                align = {align, strtrim(what.Value)};
            end
            sel = T(flights.Value, :);
            chosen = arrayfun(@(k) pprz_flight(logs, sel.log(k), sel.aircraft(k), sel.flight(k)), ...
                1:height(sel), 'UniformOutput', false);
            delete(d);
            status.Text = 'Comparing…';
            drawnow;
            try
                made = pprz_compare(chosen, names{:}, 'align', align);
                for k = 1:numel(made)
                    adopt(made(k), []);  % several flights: no event markers
                end
                apply_window();
                cursor.attach(fig);
                status.Text = sprintf('Compared %d flight(s) in %d tab(s).', numel(chosen), numel(made));
            catch err
                status.Text = err.message;
            end
        end
    end
end

function delete_file(file)
    if isfile(file)
        delete(file);
    end
end

function label = heading(parent, text)
    label = uilabel(parent, 'Text', upper(text), 'FontWeight', 'bold', 'FontSize', 11, ...
        'FontColor', muted(parent, 0.35));
end

function c = muted(h, level)
    % A grey for secondary text: level (default 0.4) in the light theme, as far from the background in the dark
    % theme (MATLAB R2025a and later; older releases have only the light theme).
    if nargin < 2
        level = 0.4;
    end
    dark = false;
    try
        dark = strcmpi(ancestor(h, 'figure').Theme.BaseColorStyle, 'dark');
    catch
    end
    c = level * [1 1 1];
    if dark
        c = (1 - level) * [1 1 1];
    end
end

function span = data_span(f)
    % Time span of the flight's data [s]: from the export window, else from the messages.
    if isfield(f.time, 'start_s') && all(isfinite([f.time.start_s, f.time.end_s, f.time.offset_s]))
        span = [f.time.start_s, f.time.end_s] - f.time.offset_s;
        return
    end
    span = [Inf -Inf];
    for name = reshape(fieldnames(f.data), 1, [])
        m = f.data.(name{1});
        if isstruct(m) && isfield(m, 't') && ~isempty(m.t)
            span = [min(span(1), min(m.t)), max(span(2), max(m.t))];
        end
    end
    if ~all(isfinite(span)) || span(2) <= span(1)
        span = [0 1];
    end
    span = [floor(span(1)), ceil(span(2))];
end

function text = row_label(r)
    if r.flight == 0
        text = sprintf('%s · %s · whole log', r.file, r.name);
        return
    end
    utc = char(r.takeoff_utc);
    if numel(utc) >= 16
        utc = utc(12:16);
    end
    text = sprintf('%s · %s · flight %d · %s · %dm%02ds', r.file, r.name, r.index, utc, ...
        floor(r.duration_s / 60), round(mod(r.duration_s, 60)));
end

function s = blank(s)
    if isempty(s)
        s = '-';
    end
end

function v = ifelse(c, a, b)
    if c
        v = a;
    else
        v = b;
    end
end
