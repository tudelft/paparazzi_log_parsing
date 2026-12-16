function values = airframe(f, name, prefix)
%AIRFRAME A define of the airframe in the export (f.aircraft.config.xml.airframe), as numbers or names.
%   v = pprz.airframe(f, 'ACT_FREQ', 'STABILIZATION_INDI')   {28.0, 28.0, ..} → [28 28 ..]
%   v = pprz.airframe(f, 'SCHED_SPEED')                       the first section that defines it
%   name is the define's own name (without its section prefix); prefix (optional) picks the section whose
%   prefix starts with it. A list of names (e.g. {COMMAND_A, COMMAND_B}) gives a cell array of text; a value
%   that is not a number or a list of numbers gives its text. [] when the airframe or the define is not there.
    values = [];
    if nargin < 3
        prefix = '';
    end
    try
        xml = char(f.aircraft.config.xml.airframe);
    catch
        return
    end
    sections = regexp(xml, '<section\s([^>]*)>(.*?)</section>', 'tokens');
    for k = 1:numel(sections)
        p = regexp(sections{k}{1}, 'prefix\s*=\s*"([^"]*)"', 'tokens', 'once');
        if ~isempty(prefix) && (isempty(p) || ~strncmp(p{1}, prefix, numel(prefix)))
            continue
        end
        tag = regexp(sections{k}{2}, ['<define\s[^>]*name\s*=\s*"' regexptranslate('escape', name) '"[^>]*>'], ...
            'match', 'once');
        if isempty(tag)
            continue
        end
        v = regexp(tag, 'value\s*=\s*"([^"]*)"', 'tokens', 'once');
        if isempty(v)
            continue
        end
        text = strtrim(v{1});
        items = strsplit(regexprep(text, '[{}\s]', ''), ',');
        numbers = str2double(regexprep(items, '(?<=\d|\.)[fF]$', ''));
        if all(isfinite(numbers))
            values = numbers;
        elseif numel(items) > 1
            values = items;
        else
            values = text;
        end
        return
    end
end
