#!/usr/bin/env python3
"""
claude-bridge: a thin, throwaway-grade OpenAI-compatible HTTP shim over the
`claude -p` CLI, for the CON-128 R3 inference spike.

It exposes POST /v1/chat/completions and forwards the chat to the host's
logged-in `claude` subscription session via `claude -p --output-format json`.
It is the order=1 backend behind LiteLLM; the order=2 backend (local Ollama
qwen3.5) is reached directly by LiteLLM, not through this bridge.

Two things this bridge proves for the spike:
  1. A subscription `claude -p` call can be fronted as an OpenAI chat endpoint.
  2. The usage-EXHAUSTION signal from `claude -p` is mapped to HTTP 429 +
     Retry-After so LiteLLM fails over to Ollama immediately and cools Claude
     down for the reset window (not the 5s default).

Stdlib only (no pip deps), so it runs as the host user that owns the claude
session with zero install. NOT production code (Child B builds the durable
version): no TLS, single-threaded-per-request via ThreadingHTTPServer, minimal
input validation.

Exhaustion is the named spike unknown. Because real quota cannot be burned on
demand, the bridge ALSO supports a deterministic simulation switch so the
failover loop can be demonstrated repeatably:
  POST /__sim/exhaust?secs=N   -> force the next N seconds of chats to 429
  POST /__sim/clear            -> clear the forced state
The REAL detection (parsing `claude -p` output / exit code) is always active
too; the sim switch only forces it on demand.

Env:
  BRIDGE_PORT          (default 8788)
  BRIDGE_LOG           access log path (default ./bridge-access.log)
  CLAUDE_BIN           claude binary (default "claude")
  CLAUDE_CWD           cwd to run claude in (default /tmp, a neutral dir)
  CLAUDE_TIMEOUT_S     per-call timeout (default 120)
  BRIDGE_DEFAULT_COOLDOWN_S  Retry-After when reset time is unknown (default 60)
"""

import json
import os
import re
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("BRIDGE_PORT", "8788"))
LOG_PATH = os.environ.get("BRIDGE_LOG", os.path.join(os.path.dirname(os.path.abspath(__file__)), "bridge-access.log"))
CLAUDE_BIN = os.environ.get("CLAUDE_BIN", "claude")
CLAUDE_CWD = os.environ.get("CLAUDE_CWD", "/tmp")
CLAUDE_TIMEOUT_S = int(os.environ.get("CLAUDE_TIMEOUT_S", "120"))
DEFAULT_COOLDOWN_S = int(os.environ.get("BRIDGE_DEFAULT_COOLDOWN_S", "60"))

# Forced-exhaustion window (epoch seconds until which we 429). 0 = off.
_forced_exhausted_until = 0.0

# Phrases that indicate a Claude subscription usage / rate limit was hit. The
# claude CLI prints variants of "Claude usage limit reached" / "rate limit"
# either in the JSON `result`/error text or on stderr, and (newer CLIs) sets
# api_error_status=429. We match defensively across all of those surfaces.
EXHAUSTION_PATTERNS = re.compile(
    r"usage limit reached|usage limit|rate limit|rate.?limited|"
    r"too many requests|quota|overloaded|resets? at|limit will reset",
    re.IGNORECASE,
)

# "Your limit will reset at 3pm (America/Los_Angeles)" or a bare unix ts.
RESET_AT_EPOCH = re.compile(r"reset[^0-9]{0,20}(\d{10})")


def log(line: str) -> None:
    stamp = time.strftime("%Y-%m-%dT%H:%M:%S")
    msg = f"{stamp} {line}"
    try:
        with open(LOG_PATH, "a") as f:
            f.write(msg + "\n")
    except OSError:
        pass
    print(msg, file=sys.stderr, flush=True)


def messages_to_prompt(messages):
    """Flatten OpenAI chat messages into (system_text, user_prompt)."""
    system_parts = []
    convo_parts = []
    for m in messages or []:
        role = m.get("role", "user")
        content = m.get("content", "")
        if isinstance(content, list):
            # OpenAI content-parts array -> concat text parts.
            content = "".join(
                p.get("text", "") for p in content if isinstance(p, dict)
            )
        if role == "system":
            system_parts.append(content)
        elif role == "assistant":
            convo_parts.append(f"Assistant: {content}")
        else:
            convo_parts.append(content if role == "user" else f"{role}: {content}")
    return "\n\n".join(system_parts), "\n\n".join(convo_parts)


def detect_exhaustion(returncode, parsed, raw_stdout, stderr):
    """Return (is_exhausted, retry_after_s). Real detection across CLI surfaces."""
    api_status = None
    text_blobs = [stderr or "", raw_stdout or ""]
    if isinstance(parsed, dict):
        api_status = parsed.get("api_error_status")
        text_blobs.append(str(parsed.get("result", "")))
        text_blobs.append(str(parsed.get("error", "")))
        text_blobs.append(str(parsed.get("subtype", "")))
    blob = "\n".join(text_blobs)

    is_exhausted = False
    if api_status in (429, "429"):
        is_exhausted = True
    if EXHAUSTION_PATTERNS.search(blob):
        is_exhausted = True
    # A non-zero exit whose text mentions a limit is exhaustion (not a generic
    # crash, which we surface as a normal 5xx).
    if returncode not in (0, None) and re.search(r"limit|quota|rate", blob, re.IGNORECASE):
        is_exhausted = True

    if not is_exhausted:
        return False, 0

    retry_after = DEFAULT_COOLDOWN_S
    m = RESET_AT_EPOCH.search(blob)
    if m:
        reset_epoch = int(m.group(1))
        delta = reset_epoch - int(time.time())
        if delta > 0:
            retry_after = delta
    return True, retry_after


def call_claude(system_text, user_prompt):
    """Invoke `claude -p`. Returns (status_code, body_dict_or_text, headers)."""
    global _forced_exhausted_until

    # Simulation: force exhaustion deterministically for the failover demo.
    now = time.time()
    if now < _forced_exhausted_until:
        retry_after = max(1, int(_forced_exhausted_until - now))
        log(f"backend=claude decision=EXHAUSTED-SIM http=429 retry_after={retry_after}s")
        return 429, {"error": {"message": "Claude usage limit reached (simulated)", "type": "rate_limit_exceeded"}}, {"Retry-After": str(retry_after)}

    cmd = [CLAUDE_BIN, "-p", user_prompt, "--output-format", "json"]
    if system_text:
        cmd += ["--append-system-prompt", system_text]

    t0 = time.time()
    try:
        proc = subprocess.run(
            cmd, cwd=CLAUDE_CWD, capture_output=True, text=True, timeout=CLAUDE_TIMEOUT_S
        )
    except subprocess.TimeoutExpired:
        log(f"backend=claude decision=TIMEOUT http=504 dur={time.time()-t0:.1f}s")
        return 504, {"error": {"message": "claude -p timed out", "type": "timeout"}}, {}

    raw = proc.stdout or ""
    parsed = None
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        parsed = None

    exhausted, retry_after = detect_exhaustion(proc.returncode, parsed, raw, proc.stderr)
    if exhausted:
        log(f"backend=claude decision=EXHAUSTED http=429 retry_after={retry_after}s rc={proc.returncode}")
        return 429, {"error": {"message": "Claude usage limit reached", "type": "rate_limit_exceeded"}}, {"Retry-After": str(retry_after)}

    if not isinstance(parsed, dict) or parsed.get("is_error"):
        emsg = (parsed or {}).get("result") if isinstance(parsed, dict) else (proc.stderr or raw)[:500]
        log(f"backend=claude decision=ERROR http=502 rc={proc.returncode}")
        return 502, {"error": {"message": f"claude -p error: {emsg}", "type": "upstream_error"}}, {}

    text = parsed.get("result", "")
    usage = parsed.get("usage", {}) or {}
    dur = time.time() - t0
    log(f"backend=claude decision=SERVED http=200 dur={dur:.1f}s in_tok={usage.get('input_tokens')} out_tok={usage.get('output_tokens')}")

    completion = {
        "id": "chatcmpl-bridge-" + parsed.get("session_id", "x")[:8],
        "object": "chat.completion",
        "created": int(time.time()),
        "model": "claude-sub",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": text},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": usage.get("input_tokens", 0) or 0,
            "completion_tokens": usage.get("output_tokens", 0) or 0,
            "total_tokens": (usage.get("input_tokens", 0) or 0) + (usage.get("output_tokens", 0) or 0),
        },
    }
    return 200, completion, {}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, code, obj, extra_headers=None):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length else b""
        try:
            return json.loads(raw) if raw else {}
        except (json.JSONDecodeError, ValueError):
            return {}

    def log_message(self, *args):
        pass  # silence default stderr noise; we log explicitly

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/health":
            self._send(200, {"status": "ok", "backend": "claude-bridge"})
            return
        self._send(404, {"error": {"message": "not found"}})

    def do_POST(self):
        global _forced_exhausted_until
        parsed_url = urlparse(self.path)
        path = parsed_url.path

        if path == "/__sim/exhaust":
            qs = parse_qs(parsed_url.query)
            secs = int(qs.get("secs", ["60"])[0])
            _forced_exhausted_until = time.time() + secs
            log(f"SIM set: forced exhaustion for {secs}s")
            self._send(200, {"forced_exhausted_for_s": secs})
            return
        if path == "/__sim/clear":
            _forced_exhausted_until = 0.0
            log("SIM cleared")
            self._send(200, {"forced_exhausted": False})
            return

        if path == "/v1/chat/completions" or path == "/chat/completions":
            body = self._read_json()
            system_text, user_prompt = messages_to_prompt(body.get("messages", []))
            code, obj, headers = call_claude(system_text, user_prompt)
            self._send(code, obj, headers)
            return

        self._send(404, {"error": {"message": "not found"}})


def main():
    log(f"claude-bridge starting on 127.0.0.1:{PORT} (claude_bin={CLAUDE_BIN}, cwd={CLAUDE_CWD})")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
