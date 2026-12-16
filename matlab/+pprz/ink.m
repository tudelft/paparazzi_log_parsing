function c = ink(h, color)
%INK A line colour that stands out on the background of the figure of h, in MATLAB's light and dark theme.
%   pprz.ink(ax)          near black, or near white in the dark theme: references, schedules, limits
%   pprz.ink(ax, color)   a stronger shade of color for its setpoint: darker, or lighter in the dark theme
%   The theme is read once, when the plot is drawn. Releases before R2025a have only the light theme.
    dark = false;
    try
        dark = strcmpi(ancestor(h, 'figure').Theme.BaseColorStyle, 'dark');
    catch  % no themes
    end
    if nargin < 2
        c = [0.15 0.15 0.15];
        if dark
            c = [0.85 0.85 0.85];
        end
    elseif dark
        c = 1 - 0.6 * (1 - color);
    else
        c = 0.7 * color;
    end
end
