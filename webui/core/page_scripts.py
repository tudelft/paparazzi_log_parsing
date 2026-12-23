"""The script files of a page, sent as one script per group.

A page's HTML in static/ lists its script files one by one, in the order in which they run. One request per file made
the pages slow (the flight page has more than 100), so the server replaces each group of <script> lines that follow each
other by one line, /page-scripts/<page>-<number>.js, which has the files of that group in the same order. /theme.js
stays on its own: every page shares it. Scripts of other sites and lines with defer or async stay as they are.
"""
import itertools
import re

SCRIPT = re.compile(r'<script src="/([\w-]+\.js)"></script>')
_LINE = r'<script src="/(?!theme\.js")[\w-]+\.js"></script>'
_BETWEEN = r'(?:\s|<!--(?:(?!-->).)*-->)*'
GROUP = re.compile(f"{_LINE}(?:{_BETWEEN}{_LINE})+", re.S)


def _read(folder, name):
    return (folder / name).read_text(encoding="utf-8")


def page_html(folder, name):
    """The HTML of a page (people.html), with one <script> line for each group."""
    page = name.removesuffix(".html")
    numbers = itertools.count(1)

    def joined(_group):
        return f'<script src="/page-scripts/{page}-{next(numbers)}.js"></script>'

    return GROUP.sub(joined, _read(folder, name))


def group_source(folder, page, number):
    """The files of a page's group (1 is the first) as one script, or None when there is no such page or group. The
    line above each part names its file; the ; keeps a file that ends without one apart from the next."""
    if not re.fullmatch(r"[\w-]+", page) or not (folder / f"{page}.html").is_file():
        return None
    groups = GROUP.findall(_read(folder, f"{page}.html"))
    if not 1 <= number <= len(groups):
        return None
    return "\n;\n".join(f"// ==== {name}\n{_read(folder, name)}" for name in SCRIPT.findall(groups[number - 1]))
