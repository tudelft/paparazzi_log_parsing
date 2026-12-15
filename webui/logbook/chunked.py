"""Resumable uploads: a large file is sent in pieces, so a dropped connection (a phone that locks, a train tunnel)
only costs the piece in flight. The finished file is then handed to the normal upload routes by its id:
POST /api/upload (form fields `chunked` and `chunked_names`) and POST /api/attachments (header X-Attachment-Upload).

  POST /api/chunked-uploads          {"size": bytes}  -> 201 {"id": ..., "received": 0}
  PUT  /api/chunked-uploads/<id>     ?offset=N, the bytes from N -> {"received": N + length}
                                     an offset other than what arrived -> 409 {"received": ...}: continue from there

A piece that does not arrive completely is dropped, so what arrived is always a prefix of the file. Pieces live in
DATA_DIR/chunked (local disk) and are removed when taken or after a day without a new piece.
"""
import errno
import json
import os
from pathlib import Path
import threading
import time
import uuid

from flask import g, jsonify, request

from core import storage
from core.config import env_int
import web

routes = web.Routes()

PIECE_MAX = 32 << 20        # the largest piece one request may carry
KEEP_SECONDS = 24 * 3600    # an upload without a new piece for this long is dropped
OPEN_PER_USER = 20
_locks, _locks_guard = {}, threading.Lock()


class Error(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def folder():
    path = Path(web.DATA_DIR) / "chunked"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _paths(upload_id):
    if not isinstance(upload_id, str) or len(upload_id) != 32 or any(c not in "0123456789abcdef" for c in upload_id):
        raise Error("Unknown upload.", 404)
    base = folder() / upload_id
    return base.with_suffix(".part"), base.with_suffix(".json")


def _meta(upload_id, user_id):
    part, meta = _paths(upload_id)
    try:
        info = json.loads(meta.read_text())
    except (OSError, ValueError):
        raise Error("Unknown or expired upload; send the file again.", 404) from None
    if info.get("user_id") != user_id or not part.exists():
        raise Error("Unknown or expired upload; send the file again.", 404)
    return part, meta, info


def _lock(upload_id):
    with _locks_guard:
        return _locks.setdefault(upload_id, threading.Lock())


def _forget(upload_id):
    with _locks_guard:
        _locks.pop(upload_id, None)


def expire():
    """Drop uploads that had no new piece for a day."""
    limit = time.time() - KEEP_SECONDS
    for meta in folder().glob("*.json"):
        part = meta.with_suffix(".part")
        try:
            newest = max(meta.stat().st_mtime, part.stat().st_mtime if part.exists() else 0)
        except OSError:
            continue
        if newest < limit:
            part.unlink(missing_ok=True)
            meta.unlink(missing_ok=True)
            _forget(meta.stem)
    for taken in folder().glob("*.taken"):  # left by a request that stopped before it moved or removed its file
        try:
            if taken.stat().st_mtime < limit:
                taken.unlink(missing_ok=True)
        except OSError:
            continue


def take(upload_id, user_id):
    """The finished file of this user's upload, moved out of the store: (path, size). The caller owns the file
    (moves or deletes it). Raises Error when the upload is unknown, someone else's or incomplete."""
    with _lock(upload_id):
        part, meta, info = _meta(upload_id, user_id)
        if part.stat().st_size != info["size"]:
            raise Error("The upload is not complete yet.", 409)
        taken = part.with_suffix(".taken")
        os.replace(part, taken)
        meta.unlink(missing_ok=True)
    _forget(upload_id)
    return taken, info["size"]


@routes.post("/api/chunked-uploads")
def start_chunked_upload():
    body = request.get_json(silent=True)
    size = body.get("size") if isinstance(body, dict) else None
    if type(size) is not int or not 0 < size <= 2**63 - 1:
        return jsonify(error="Send {\"size\": bytes}."), 400
    expire()
    mine = sum(1 for meta in folder().glob("*.json") if _owner(meta) == g.user["id"])
    if mine >= OPEN_PER_USER:
        return jsonify(error="Too many unfinished uploads; finish or wait for them first."), 429, {"Retry-After": "30"}
    try:
        storage.ensure_space(folder(), size, env_int("LOCAL_MIN_FREE_BYTES"))
    except OSError as exc:
        if exc.errno != errno.ENOSPC:
            raise
        return jsonify(error="The server is short of disk space for this upload; try again later."), 507
    upload_id = uuid.uuid4().hex
    part, meta = _paths(upload_id)
    part.touch()
    meta.write_text(json.dumps({"user_id": g.user["id"], "size": size, "started": time.time()}))
    return jsonify(id=upload_id, received=0), 201


def _owner(meta):
    try:
        return json.loads(meta.read_text()).get("user_id")
    except (OSError, ValueError):
        return None


@routes.put("/api/chunked-uploads/<upload_id>")
def upload_chunk(upload_id):
    request.max_content_length = PIECE_MAX
    try:
        offset = int(request.args.get("offset", ""))
    except ValueError:
        return jsonify(error="Give ?offset=."), 400
    length = request.content_length
    if not length:
        return jsonify(error="Send the piece with its Content-Length."), 400
    try:
        with _lock(upload_id):
            part, _meta_path, info = _meta(upload_id, g.user["id"])
            received = part.stat().st_size
            if offset != received or offset + length > info["size"]:
                return jsonify(error="Continue from the bytes that arrived.", received=received), 409
            storage.ensure_space(folder(), length, env_int("LOCAL_MIN_FREE_BYTES"))
            written = 0
            with open(part, "r+b") as out:
                out.seek(offset)
                try:
                    while written < length and (block := request.stream.read(min(storage.CHUNK, length - written))):
                        out.write(block)
                        written += len(block)
                finally:
                    if written != length:  # connection lost mid-piece: keep only what arrived completely
                        out.truncate(offset)
            if written != length:
                return jsonify(error="The piece did not arrive completely.", received=offset), 400
            return jsonify(received=offset + length)
    except Error as exc:
        return jsonify(error=str(exc)), exc.status
    except OSError as exc:
        if exc.errno != errno.ENOSPC:
            raise
        return jsonify(error="The server is short of disk space for this upload; try again later."), 507
