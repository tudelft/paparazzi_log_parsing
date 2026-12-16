function [groups, labels] = tilt_bins(tilt)
%TILT_BINS The samples in each 10° of wing tilt: [groups, labels] = pprz.tilt_bins(s.tilt)
%   groups is a cell array of masks, labels their names. The first and last bin are open, so cruise measured just
%   below 0° and hover at 90° or more count too. NaN is in no bin.
    from = 0:10:80;
    groups = arrayfun(@(e) tilt >= e & tilt < e + 10, from, 'UniformOutput', false);
    labels = arrayfun(@(e) sprintf('%d–%d', e, e + 10), from, 'UniformOutput', false);
    groups{1} = tilt < 10;
    groups{end} = tilt >= 80;
    labels{1} = '< 10';
    labels{end} = '≥ 80';
end
