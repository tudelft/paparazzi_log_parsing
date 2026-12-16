function ev = tilt_changes(s, min_step)
%TILT_CHANGES The wing tilt changes of a tilt-wing flight and how each wing followed them.
%   ev = pprz.tilt_changes(pprz.flight_state(f))         changes of the mean setpoint of at least 5°
%   ev = pprz.tilt_changes(s, 10)                        at least 10°
%   A change starts when the mean tilt setpoint starts to move (faster than 0.5°/s) and ends when it has not
%   moved for 2 s; changes during the NAV schedule (setpoint moving continuously) are one change.
%   ev is a struct array with t0, t1 (start and end of the setpoint change), from, to (mean setpoint before
%   and after) and per wing (front, back): delay50, delay90, the lag of the wing behind its own setpoint: the time
%   from the setpoint passing 50 % (90 %) of its change until the wing does (NaN when the wing does not within
%   10 s after t1). This works for steps and for the ramps of the NAV schedule alike. Empty without tilt.
    if nargin < 2
        min_step = 5;
    end
    ev = struct('t0', {}, 't1', {}, 'from', {}, 'to', {}, 'front_delay50', {}, 'front_delay90', {}, ...
        'back_delay50', {}, 'back_delay90', {});
    sp = s.tilt_sp;
    if ~any(isfinite(sp)) || numel(s.t) < 3
        return
    end
    dt = 1 / s.rate;
    moving = [false; abs(diff(sp)) / dt > 0.5];
    moving(~isfinite(sp)) = false;
    idx = find(moving);
    if isempty(idx)
        return
    end
    gap = round(2 / dt);
    breaks = [0; find(diff(idx) > gap); numel(idx)];
    for b = 1:numel(breaks) - 1
        i0 = idx(breaks(b) + 1) - 1;  % the last sample before the setpoint moved
        i1 = idx(breaks(b + 1));
        if i0 < 1 || ~isfinite(sp(i0)) || ~isfinite(sp(i1))
            continue
        end
        e = struct('t0', s.t(i0), 't1', s.t(i1), 'from', sp(i0), 'to', sp(i1));
        if abs(e.to - e.from) < min_step
            continue
        end
        for w = {'front', 'back'}
            x = s.(['tilt_' w{1}]);
            sp_w = s.(['tilt_' w{1} '_sp']);
            [e.([w{1} '_delay50']), e.([w{1} '_delay90'])] = lags(s.t, x, sp_w, i0, i1, round(10 / dt));
        end
        ev(end + 1) = e; %#ok<AGROW>
    end
end

function [d50, d90] = lags(t, x, sp, i0, i1, extra)
    % Time from the setpoint passing 50 % (90 %) of its change until the wing does
    d50 = NaN;
    d90 = NaN;
    x0 = x(i0);
    target = sp(i1);
    if ~isfinite(x0) || ~isfinite(sp(i0)) || ~isfinite(target) || abs(target - sp(i0)) < 1 || abs(target - x0) < 1
        return
    end
    last = min(numel(t), i1 + extra);
    k = (i0:last)';
    span = target - sp(i0);
    sp_frac = (sp(k) - sp(i0)) / span;
    x_frac = (x(k) - x0) / (target - x0);
    for level = [0.5 0.9]
        a = find(sp_frac >= level, 1);
        b = find(x_frac >= level, 1);
        if ~isempty(a) && ~isempty(b)
            if level == 0.5
                d50 = t(k(b)) - t(k(a));
            else
                d90 = t(k(b)) - t(k(a));
            end
        end
    end
end
