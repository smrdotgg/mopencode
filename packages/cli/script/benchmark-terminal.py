"""Compare extracted OpenCode builds in isolated homes. Requires Python 3 and pexpect."""

import argparse
import base64
import http.client
import json
import os
import secrets
import signal
import statistics
import tempfile
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit

import pexpect


def terminal(binary, url, home, env):
    start = perf_counter()
    ui = pexpect.spawn(str(binary), ["--server", url], cwd=str(home), env=env,
                       dimensions=(32, 120), timeout=30, echo=False)
    ui.delaybeforesend = 0
    # Answer cursor position and device attribute queries like an xterm.
    queries = [b"\x1b[6n", b"\x1b[c", b"\x1b[>c"]
    replies = [b"\x1b[1;1R", b"\x1b[?1;2c", b"\x1b[>0;100;0c"]
    try:
        while True:
            index = ui.expect_exact([*queries, b"Ask anything"])
            if index == len(queries):
                break
            ui.send(replies[index])
        prompt = perf_counter() - start
        start = perf_counter()
        ui.send(b"hello comparison")
        ui.expect_exact(b"hello comparison")
        echo = perf_counter() - start
        ui.sendcontrol("c")
        if ui.expect_exact([b"Ask anything", pexpect.EOF], timeout=5) == 0:
            ui.sendcontrol("c")
            ui.expect(pexpect.EOF, timeout=8)
    finally:
        ui.close(force=True)
    if ui.exitstatus != 0:
        raise RuntimeError(f"TUI exit {ui.exitstatus}, signal {ui.signalstatus}")
    return prompt, echo


def measure(binary, home):
    password = secrets.token_urlsafe()
    env = dict(os.environ, HOME=str(home), OPENCODE_TEST_HOME=str(home),
               OPENCODE_PASSWORD=password, OPENCODE_DISABLE_AUTOUPDATE="1",
               OPENCODE_DB=str(home / "test.db"), OPENCODE_CONFIG_DIR=str(home / "config"),
               TERM="xterm-256color", COLORTERM="truecolor")
    for key in ("data", "cache", "state", "config"):
        env[f"XDG_{key.upper()}_HOME"] = str(home / key)
    token = base64.b64encode(f"opencode:{password}".encode()).decode()
    auth = {"Authorization": f"Basic {token}"}
    start = perf_counter()
    server = pexpect.spawn(str(binary), ["serve", "--stdio", "--port", "0"],
                           env=env, cwd=str(home), timeout=35, echo=False)
    try:
        server.expect(rb'\{"url":"(http://127.0.0.1:[0-9]+)"\}')
        url = server.match[1].decode()
        conn = http.client.HTTPConnection(urlsplit(url).netloc, timeout=10)

        def get(path, headers=auth, status=200):
            conn.request("GET", path, headers=headers)
            response = conn.getresponse()
            body = response.read()
            if response.status != status:
                raise RuntimeError(f"{path} expected {status}, got {response.status}")
            return response.headers, body

        info = json.loads(get("/api/info")[1])
        if info["pid"] != server.pid:
            raise RuntimeError("Server PID mismatch")
        ready = perf_counter() - start
        get("/api/info", {}, 401)
        headers, _ = get("/api/project")
        get("/api/project", {**auth, "If-None-Match": headers["etag"]}, 304)
        get("/api/session")
        timings = []
        for _ in range(30):
            start = perf_counter()
            get("/api/info")
            timings.append(perf_counter() - start)
        conn.close()
        prompt, echo = terminal(binary, url, home, env)
        return [seconds * 1000 for seconds in (ready, prompt, statistics.median(timings), echo)]
    finally:
        server.kill(signal.SIGTERM)
        server.expect(pexpect.EOF, timeout=12)
        server.close(force=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binaries", nargs="+", type=Path)
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    results = {path.resolve(): [] for path in args.binaries}
    print("Times in ms: server ready, prompt visible, median /api/info, text visible")
    with tempfile.TemporaryDirectory() as tmp:
        builds = list(enumerate(results))
        for n in range(args.runs + 1):
            for index, binary in builds:
                home = Path(tmp) / str(index)
                home.mkdir(exist_ok=True)
                sample = measure(binary, home)
                print(binary.name, n or "warmup", [round(v, 2) for v in sample], flush=True)
                if n:
                    results[binary].append(sample)
            builds.reverse()
    for binary, rows in results.items():
        print(binary.name, "median", [round(statistics.median(col), 2) for col in zip(*rows)])


if __name__ == "__main__":
    main()
