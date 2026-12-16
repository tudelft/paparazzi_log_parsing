function round_empty_lines(parent)
%ROUND_EMPTY_LINES Round corners for the lines under parent that have no finite point.
%   pprz_plot, pprz_compare and the undocked plots of pprz_view draw with chamfered corners (MATLAB's WebGL
%   renderer leaves out segments of wide lines with round ones), but a long line of only NaN with chamfered corners
%   stops the whole figure from drawing (seen in R2025b on Linux: a blank figure and "Could not find node" warnings).
%   Such lines draw nothing, so their corners do not matter: call this after a plotter, before the figure is drawn.
%   pprz.round_empty_lines(fig)
    lines = findall(parent, 'Type', 'line');
    empty = arrayfun(@(h) ~any(isfinite(h.YData(:))) || ~any(isfinite(h.XData(:))), lines);
    set(lines(empty), 'LineJoin', 'round');
end
