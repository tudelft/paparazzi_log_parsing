# Blackbox decoder

C sources for `blackbox_decode`, used by the web UI to turn Betaflight and
INDIFlight `.bfl`/`.bbl` logs into CSV.

Upstream: INDIFlight log tools at commit
[`9d93ad71b2f2dab02a1e8b5c60e8aaf0e4559528`](https://github.com/tudelft/indiflight/tree/9d93ad71b2f2dab02a1e8b5c60e8aaf0e4559528/support/LogAnalysis/indiflight_log_tools/indiflight_log_tools/blackbox-tools),
which extend [Nicholas Sherlock's blackbox-tools](https://github.com/betaflight/blackbox-tools)
with INDIFlight fields. Stock Betaflight logs use the same container, so one
decoder covers both.

Changed here, in `src/parser.c` and `src/stream.c` only; keep these when taking over a newer upstream version:

- Field indexes, the number of fields and the firmware version are checked against the size of their array.
- A `P interval` with a number below 1 is ignored, and counting skipped frames stops at the largest accepted jump.
- Bytes between the header lines that belong to no line are skipped instead of waited on.
- A prediction from two frames back is left out when there is no such frame, and reading bits checks every byte used.

`webui/tests/test_parser_limits.py` tests them.

Licensed under the GNU GPL v3; see `LICENSE`. Built by the top-level
`cpp/CMakeLists.txt`.
