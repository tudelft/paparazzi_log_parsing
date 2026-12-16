function axs = tiles(n, name, spans)
%TILES n stacked time axes for plotters: hold and grid on, 'Time [s]' under the last. pprz_plot links their
%   x axes after drawing (linking before would freeze the limits).
%   axs = pprz.tiles(3, 'Guidance')    name (optional) titles the figure
%   axs = pprz.tiles([2 3], 'Trim')    a grid of 2 rows and 3 columns (row by row), without x labels
%   axs = pprz.tiles([3 2], 'NAV', [3 1; 1 1; 1 1; 1 1])   tiles spanning rows × columns, placed like
%                                      nexttile: each in the first free place, row by row; without x labels
%   In a grid, give every axes an x label: axes without one count as time axes (pprz.time_axes).
    grid_ = numel(n) == 2;
    if grid_
        rows = n(1);
        cols = n(2);
    else
        rows = n;
        cols = 1;
    end
    if nargin < 3 || isempty(spans)
        spans = ones(rows * cols, 2);
    end
    count = size(spans, 1);
    try
        layout = tiledlayout(rows, cols, 'Padding', 'compact', 'TileSpacing', 'compact');
        if nargin > 1 && ~isempty(name)
            title(layout, name);
        end
        axs = gobjects(1, count);
        for k = 1:count
            axs(k) = nexttile(layout, spans(k, :));
        end
    catch  % Octave
        axs = zeros(1, count);
        used = false(rows, cols);
        for k = 1:count
            [r, c] = free_place(used, spans(k, :));
            used(r:r + spans(k, 1) - 1, c:c + spans(k, 2) - 1) = true;
            first = (r - 1) * cols + c;
            last = (r + spans(k, 1) - 2) * cols + c + spans(k, 2) - 1;
            axs(k) = subplot(rows, cols, [first last]);
        end
    end
    for k = 1:count
        hold(axs(k), 'on');
        grid(axs(k), 'on');
    end
    if ~grid_
        xlabel(axs(count), 'Time [s]');  % pprz_plot links the time axes once they are drawn
    end
end

function [r, c] = free_place(used, span)
    % The first place, row by row, where a tile of this span fits
    [rows, cols] = size(used);
    for r = 1:rows - span(1) + 1
        for c = 1:cols - span(2) + 1
            if ~any(any(used(r:r + span(1) - 1, c:c + span(2) - 1)))
                return
            end
        end
    end
    error('pprz:tiles', 'The tiles do not fit in %d×%d.', rows, cols);
end
