"""Vercel Python Function entrypoint for a single leased supervisor tick.

Triggered every 5 minutes by the Cloudflare Worker cron in strattice-d1-gateway.
"""
from __future__ import annotations

import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
WORKER_DIR = REPO / "strattice" / "worker"
for _p in (str(REPO), str(WORKER_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import supervisor  # noqa: E402
from bot.reliability import scrub  # noqa: E402

_MAX_BODY_BYTES = 64 * 1024


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        expected = (
            os.getenv("D1_GATEWAY_TOKEN")
            or os.getenv("INTERNAL_API_KEY")
            or ""
        ).strip()
        if not expected:
            return False
        auth = (self.headers.get("Authorization") or "").strip()
        if not auth.startswith("Bearer "):
            return False
        supplied = auth[7:].strip()
        if not supplied:
            return False
        return hmac.compare_digest(supplied, expected)

    def do_GET(self) -> None:  # noqa: N802
        self._send_json(405, {"ok": False, "error": "method not allowed"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            cl = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            cl = 0
        if cl > 0:
            self.rfile.read(min(cl, _MAX_BODY_BYTES))
        if not self._authorized():
            self._send_json(401, {"ok": False, "error": "unauthorized"})
            return
        try:
            result = supervisor.run_single_tick()
            self._send_json(200, result)
        except Exception as e:
            err_s = scrub(str(e))
            self._send_json(500, {"ok": False, "error": err_s})

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return
