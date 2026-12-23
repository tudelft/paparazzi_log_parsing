# Coding assistant guidance

## Start here

- [README](README.md): what the repository holds, and the only [quick start](README.md#quick-start) (build and run).
- [User guide](webui/README.md): everyday workflows.
- [Technical guide](webui/TECHNICAL.md): setup, configuration, storage, permissions, tests and detailed feature rules.
- Keep the user guide compact; put implementation and operational detail in the technical guide.
- Each topic is described in one place; elsewhere, link to it instead of repeating it.

## Repository map

- `cpp/`: fast Paparazzi parser; use Release builds for meaningful performance measurements.
- `webui/app.py`: app setup, request hooks, ingestion/parsing coordination and the shared logbook read model. The
  routes are in feature folders, each file adding its own with `routes.register(app)` (or `register(app)`).
  `web.py` holds what they share (paths, `web.conn()`, `web.now()`, access checks, `web.Routes`, which keeps plain
  endpoint names) and `web.app_py.<name>` for helpers still in `app.py`. Import across folders by folder
  (`from core import db`, `from logbook import historical`). Folders:
  - `core/`: `db.py` (SQLite schema and migrations), `config.py` (`LOGDB_*` configuration), storage, mail, audit
    log, retention, SAML, API key scopes, branding.
  - `accounts/`: sign-in, SSO, view-as, Account page and API keys (`accounts.py`), People and account
    administration (`people.py`), profiles, welcome, Statistics' admin tabs and Audit log (`admin.py`).
  - `logbook/`: Logbook and detail pages (`logbook.py`), Logs and uploads (`logs.py`), flight page (`flights.py`),
    paper records (`records.py`, rules in `historical.py`), Home/Statistics/Review (`overview.py`, `home.py`),
    downloads and MATLAB export, other telemetry formats (`mav_parse.py`), attachments, tags, links, weather,
    shared page assets (`pages.py`).
  - `fleet/`: Aircraft page and fleet (`fleet.py`), linking recordings (`recording_links.py`), an aircraft's `technical_log.py`,
    `configuration.py` and `aircraft_documents.py` (shared rules in `aircraft_shared.py`), Locations
    (`places.py`), UAS zones, ground risk.
  - `catalogs/`: operators, authorisations, category rules, choices, Projects (`projects.py`).
  - `training/`: Training, qualifications and their import, licence QR codes.
  - `documents/`: Documents and their import, Safety reports (`safety.py`).
- `webui/modules/`: modules loaded with `LOGDB_MODULES` (the loader and its hooks in `__init__.py`; built-in
  `agenda/`: bookings, Outdoor operations); see the technical guide's [Modules](webui/TECHNICAL.md#modules).
- `python/mavlab-logbook-client/`: Python package `mavlab-logbook-client` (PyPI; browser login, cached downloads, uploads), sharing its
  login and cache with `matlab/` (`+pprz/config.m`); released to PyPI only when a merged pull request raises
  `__version__` to one not on PyPI: `.github/workflows/client.yml` then waits for maintainer approval of the `pypi` environment, publishes
  and creates the `client-v<version>` tag itself. Never push `client-v*` tags by hand.
- `matlab/`: tools for the MATLAB export (`pprz_*.m`, `+pprz/`, `plotters/`); the format is in `matlab/README.md`.
- `webui/static/`: plain HTML/JavaScript pages; styling in `theme.css`, shared navigation and helpers in
  `theme-*.js`, which the server sends as one script, `/theme.js` (see the technical guide's
  [Shared script](webui/TECHNICAL.md#shared-script)).
- `webui/tests/`: unittest regression tests. Reuse existing fixtures; do not start real workers to test routes.

## Change conventions

- Preserve existing access checks, browser-session versus API-key restrictions and project scope.
  Private qualification evidence is separate from shared flight/log attachments.
- Preserve the distinction between uploaded-log `aircraft` rows and fleet `drones` identities.
  Paper records contribute counts/time without fabricated telemetry or automatic merging with digital logs.
- Old logs stay in use next to new ones: parser, MATLAB export and MATLAB tools must keep reading every older
  pprzlink message version when messages or fields are added, renamed, replaced or removed (check fields before use,
  one helper for both forms). Rules and the old/new-format check: [MATLAB README](matlab/README.md#plots).
- Keep SQLite on local disk; log/evidence storage may be on a share. See the technical guide before changing storage.
- Follow the [UI rule](webui/TECHNICAL.md#ui-rule) (no Edit mode: Edit <item> dialog, ⋯ for rare actions, selection
  bar, Add/Manage ▾, item beside the list) and the shared Help, day/night and entity-detail navigation patterns.
  Check both read-only and editing behavior and the relevant user/admin visibility.
- Update directly related documentation; avoid copying detailed rules into multiple guides.
- Do not touch real databases, logs, evidence, credentials or running services for development checks.
  Use isolated temporary fixtures; never add local data or environments to commits.

## Script style (`webui/static/`, modules)

Example: the `media-*.js` files of the flight page. For new code and for what you change; restyle other code in its
own pull request, without changing what it does.

- One file per feature, up to about 300 lines, starting with a comment: what it does and which globals of the page it
  uses. It gives one global (`window.MediaLane = (() => { ... return {render}; })()`); page HTML holds little script.
  Many files do not slow a page down: the server [joins them](webui/TECHNICAL.md#page-scripts).
- Names that say what it is (`file`, `flightTime`, `isRunning`; not `m`, `ft`, `on`), also for numbers with a meaning
  (`const HOLD_S = 10`), with the unit when it has one.
- Functions do one thing and fit on a screen. One statement per line; no nested `?:`; early returns over nesting.
- Longer HTML in its own function or constant (`rowHtml(file)`), one element per line; user text through `esc()`.
- Lines up to 120 characters. Comments give the why, or what a name cannot say.
- Helpers for every page are in the `theme-*.js` files (`esc`, `Times`, `fmtBytes`); do not copy them.

## Links in the Operations Manual (strict rule)

The MAVLab Operations Manual (OM) links to exactly six pages of the production web UI. The OM is sent to the
aviation authority, so every one of these links must keep working in every release:

| Path | Page |
|---|---|
| `/` | Logbook (start page) |
| `/documents` | Documents |
| `/people` | People (personnel and qualifications) |
| `/aircraft` | Aircraft (fleet) |
| `/training` | Training |
| `/safety` | Safety: danger, incident and accident reports (the OM links it from its next release) |

- Never rename, move or remove these paths, and never let them fail for a signed-in user. They must work
  without a query string (filters stay optional). The feature switches behind three of them
  (`LOGDB_DOCUMENTS`, `LOGDB_TRAINING`, `LOGDB_SAFETY`) stay on in production.
- The OM defines these links in one place: the `\logbook[...]` command in `settings.tex` of the OM sources
  (MAVLab flight operations). The OM uses no other path of this server. A new OM link is first agreed there,
  then added to this list.
- A change that would break or redirect one of these paths: stop, raise it with the maintainer (issue with
  label `question`) before implementing, and have the OM updated first.

## Working with the maintainer

- Open questions for the maintainer are GitHub issues with the label `question` (`gh issue list -l question`).
  Check them at the start of a session, and do not implement those items before the maintainer has answered
  in the issue.
- When a request is a question, or says "explain first" or "don't change anything yet", answer briefly and wait.
  For open-ended or ambiguous features, ask concise questions before implementing.
- Keep answers and fixes short and in proportion. A small request needs a small fix, not a long analysis.
- For UI proposals, show rendered mockups or screenshots rather than text descriptions,
  and leave the result pages open at the end so they can be reviewed.
- For UI changes, open the pull request with screenshots but do not merge or tag it until the maintainer
  has reviewed the result and agrees; ask first, even when the change was requested.
- Host pull request screenshots on the single orphan branch `pr-screenshots` (not part of master; never merge it):
  add one commit per pull request on top of `origin/pr-screenshots` (in a separate worktree), with the images in a
  folder named after the feature branch, push it, and link the images in the pull request by commit SHA
  (`https://raw.githubusercontent.com/tudelft/paparazzi_log_parsing/<sha>/<feature-branch>/<image>.png`).
  Cloud sessions (Claude Code on the web) pass pull request text through a filter that can rewrite image embeds
  and Markdown links into plain code, so the maintainer sees no images. There: write the body to a file and send it
  with `-F body=@file`; give the screenshots folder as a bare URL on its own line
  (`https://github.com/tudelft/paparazzi_log_parsing/tree/<sha>/<feature-branch>`, which GitHub links) next to any
  embeds; after creating or editing the pull request, read the body back (`gh api repos/<owner>/<repo>/pulls/<n>
  -q .body`) and check that each `![...](...)` or `<img>` is still intact; when one was rewritten, replace it with the
  folder URL rather than leaving a broken link, and tell the maintainer the images are behind that link. Do not try
  other link forms to get past the filter.
  If the push is rejected, fetch, rebase onto `origin/pr-screenshots` and push again; never force-push or rewrite
  this branch, because older pull requests link to its commits. Never create a separate branch per pull request
  for screenshots. Blur personal details (names, email addresses) in screenshots; see the public-repository rule
  below.
- The service runs in production with a live database: schema changes need idempotent migrations.
  Do not add silent legacy fallbacks unless asked.
- The repository is public. Keep personal names, internal hostnames, server details and other private
  information out of code, templates, docs, issues and PRs.
- Do GitHub work (issues, PRs, merges) directly with the available tools rather than by browser.
  "Commit, PR, merge and version" means doing all of those steps.
- When analysing parser or merge problems, verify a fix against other affected logs so it does not regress them.

## UI preferences

- Keep pages compact: minimise vertical scrolling and avoid horizontal scrolling.
  Truncate long text with an ellipsis and show the full value on hover.
- Put secondary details (validity dates, help text, serial numbers) in tooltips or collapsed Help,
  not inline. Hide empty sections and admin-only controls when they do not apply.
- Put the title, item count, search (first) and then filters/actions on one row where possible.
  Use small dialogs for add/import actions rather than inline unfolding forms.
- Use consistent heading styles and controls across pages, and the same pagination everywhere (at the bottom).
  Cards are equal-sized and fully clickable, with no hover highlight. Links show an underline only on hover.
- Keep the state of page, filter and expansion in the URL so Back returns to the same view.

## Validation

- Use only simple, minimal validation relevant to the change. **Do not run the full test suite unless requested.**
- Documentation-only edits need no application tests; check local links and `git diff --check`.
- For Python changes, use the selected project environment and run a relevant test class/method; commands and
  fixtures are in the technical guide's [Tests](webui/TECHNICAL.md#tests) section.
- For UI-only changes, prefer editor diagnostics and a small mock-data browser check if needed.
  Do not install new tooling just to validate a small change.

### Browser checks (Playwright / integrated browser)

- Never use SAML when testing: a mock or test server runs with `LOGDB_SAML_ENABLED=0` (SAML is on by default and
  would redirect to the real identity provider) and signs in through a local mock route, never the real login.
- Reuse a shared browser page when appropriate. Start an isolated mock server only when needed,
  verify its URL responds before opening it, and use fixtures matching the fields the page actually
  reads (including nested objects). A fixture-caused JavaScript error is not an application bug.
- Read the current page snapshot before interacting. Prefer accessible roles/names or stable IDs;
  check locator uniqueness before acting. Pagination numbers and Next/Last can share `data-page`
  values, so that attribute alone is not necessarily a unique selector.
- Keep each check short and focused: perform one transition, wait for its observable result, then
  inspect it. Avoid long interaction chains that hide which step failed. Wait for rendered rows,
  control values or URLs rather than fixed sleeps or network-idle on polling pages.
- Use normal clicks and keyboard input first. If an action stalls, inspect visibility, enabled
  state, overlays and locator matches before retrying. DOM-dispatched events are suitable for
  isolating handler behavior, but do not prove a real click or keyboard interaction works.
- If a browser call returns a deferred result ID, resume that call before starting another action
  on the same page. Do not leave competing checks running or repeat a timed-out chain unchanged.
- Check `document.visibilityState` when timing is surprising: integrated browser tabs can remain
  hidden even after `bringToFront()`, and `requestAnimationFrame` can be suspended. Do not diagnose
  broken restoration solely from a hidden-tab animation timeout; test the actual saved/restored
  state and distinguish tool limitations from user-visible behavior.
- For navigation checks, record page/filter/expansion state and scroll before leaving, then compare
  after Back/Forward and after rendering completes. Check both same-document history and returning
  from another page; browser back-forward caching can take a different path.
- After editing mock-server code, restart that specific server and verify it responds. Stop only
  the server started for the check when finished; leave loaded previews open when requested.

## Commits and releases

- Develop each change on its own descriptively named branch, following the existing style
  (for example `webui-review-page`; no tool or assistant names), and merge it through a pull request.
  Delete the branch once the pull request is merged.
- Do not add assistant attribution anywhere: no Claude session links, "Generated with" lines or
  `Co-Authored-By`/`Claude-Session` trailers in commits, pull request descriptions, comments or files.
- Author and commit as the maintainer who asked for the work (their usual git name and email, as on their own
  commits), never as an assistant or tool identity such as `Claude <noreply@anthropic.com>`. Set `git config
  user.name`/`user.email` before the first commit, also in worktrees and for subagents, and check
  `git log --format='%an <%ae> | %cn <%ce>'` before pushing.
- When the user asks to commit/push, also create an annotated Web UI release tag
  `webui-vMAJOR.MINOR.PATCH` on the resulting tested master commit, unless they explicitly opt out.
- Inspect existing remote tags and all changes since the previous release: bump PATCH for fixes,
  MINOR for new backward-compatible features, and MAJOR for breaking changes.
- Keep Web UI tags separate from parser versions. Never move or overwrite an existing release tag.
- Where tags or branch deletions cannot be pushed directly (cloud sessions), run the manual
  `Release` workflow (`.github/workflows/release.yml`) with `tag`, `message` and/or `delete_branches`.
  Verify the resulting remote refs afterwards.
