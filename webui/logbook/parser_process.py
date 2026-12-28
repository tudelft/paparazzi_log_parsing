"""Runs a log parser as a process of its own, with a limit on its time, memory and output.

A log comes from outside and can make a parser run very long or use very much memory. In its own process that costs
one log (which gets an error) and not the web server.
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    import resource
except ImportError:  # Windows
    resource = None

WEBUI = Path(__file__).resolve().parents[1]
MAX_OUTPUT_BYTES = 128 * 1024 * 1024  # over a day of flight at 5 path points per second
MAX_MESSAGE_BYTES = 4000
CHECK_S = 0.25  # how often the size of the output is looked at


def read_document(cmd, folder, *, timeout_s, memory_bytes):
    """The JSON document that this parser command writes to its standard output (kept in `folder` meanwhile)."""
    with tempfile.TemporaryFile(dir=folder) as output, tempfile.TemporaryFile(dir=folder) as messages:
        exit_code = _run(cmd, output, messages, timeout_s, memory_bytes)
        if exit_code != 0:
            messages.seek(0)
            text = messages.read(MAX_MESSAGE_BYTES).decode(errors="replace").strip()
            raise RuntimeError(text or f"parser exit code {exit_code}")
        output.seek(0)
        # A damaged log can hold bytes that are not valid text; json.load would keep some of them
        return json.loads(output.read().decode("utf-8", "replace"))


def python_command(path, *, sha256, path_rate, log_type, blackbox_decode):
    """The command that runs mav_parse.parse with these arguments in its own process (main below)."""
    arguments = dict(path=str(path), sha256=sha256, path_rate=path_rate, log_type=log_type,
                     blackbox_decode=blackbox_decode)
    return [sys.executable, "-m", "logbook.parser_process", json.dumps(arguments)]


def _run(cmd, output, messages, timeout_s, memory_bytes):
    # A session of its own, so that stopping it also stops the Blackbox decoder it may have started
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=output, stderr=messages, cwd=WEBUI,
                            start_new_session=True)
    try:
        _limit_memory(proc.pid, memory_bytes)
        end = time.monotonic() + timeout_s
        while True:
            try:
                return proc.wait(timeout=CHECK_S)
            except subprocess.TimeoutExpired:
                pass
            if time.monotonic() > end:
                raise RuntimeError(f"Parsing took longer than {timeout_s:g} s and was stopped.")
            if _size(output) + _size(messages) > MAX_OUTPUT_BYTES:
                raise RuntimeError("Parsing gave too much output and was stopped.")
    finally:
        if proc.poll() is None:
            _kill(proc)


def _limit_memory(pid, memory_bytes):
    """Linux only. Counts what the parser allocates, not the log file it maps into memory."""
    if not hasattr(resource, "prlimit"):
        return
    try:
        resource.prlimit(pid, resource.RLIMIT_DATA, (memory_bytes, memory_bytes))
    except ProcessLookupError:
        pass  # already finished


def _kill(proc):
    if hasattr(os, "killpg"):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    else:
        proc.kill()
    proc.wait()


def _size(file):
    return os.fstat(file.fileno()).st_size


def main():
    from logbook import mav_parse
    document_out = os.fdopen(os.dup(1), "w", encoding="utf-8", errors="replace")
    os.dup2(2, 1)  # pymavlink prints to standard output
    try:
        document = mav_parse.parse(**json.loads(sys.argv[1]))
    except MemoryError:
        sys.exit("Parsing needs more memory than allowed.")
    except Exception as error:  # noqa: BLE001 - reported on the log row
        sys.stdout.flush()
        os.ftruncate(2, 0)  # only the reason, not what was printed before it
        os.lseek(2, 0, os.SEEK_SET)
        sys.exit(str(error) or type(error).__name__)
    with document_out:
        json.dump(document, document_out, ensure_ascii=False)


if __name__ == "__main__":
    main()
