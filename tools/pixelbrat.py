#!/usr/bin/env python3
"""A small Pixelbrat client: the camera's HTTP API from the command line, or from Python.

Standard library only (Python 3.8+).

    python3 tools/pixelbrat.py pixelbrat.local info
    python3 tools/pixelbrat.py pixelbrat.local status
    python3 tools/pixelbrat.py pixelbrat.local snap shot.jpg [--save]
    python3 tools/pixelbrat.py pixelbrat.local set resolution=SVGA quality=85 fps=10
    python3 tools/pixelbrat.py pixelbrat.local record start [--seconds 60] | record stop
    python3 tools/pixelbrat.py pixelbrat.local timelapse start --interval 5 [--count 100] | timelapse stop
    python3 tools/pixelbrat.py pixelbrat.local stream clip.mjpeg --seconds 10
    python3 tools/pixelbrat.py pixelbrat.local ls /videos
    python3 tools/pixelbrat.py pixelbrat.local get /videos/20261212-120000.avi [out.avi]
    python3 tools/pixelbrat.py pixelbrat.local cli "cam controls"
    python3 tools/pixelbrat.py pixelbrat.local events

A host may carry a port (127.0.0.1:8080). With a password set on the camera, pass
--password or set PIXELBRAT_PASSWORD.

As a library:

    from pixelbrat import Camera
    cam = Camera("pixelbrat.local")
    jpeg, meta = cam.capture()
"""

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


class PixelbratError(Exception):
    pass


class Camera:
    def __init__(self, host, password=None, timeout=10):
        self.base = host if host.startswith("http") else "http://" + host
        self.base = self.base.rstrip("/")
        self.password = password
        self.timeout = timeout

    def _request(self, method, path, body=None, raw=False, timeout=None):
        headers = {}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if self.password:
            headers["Authorization"] = "Basic " + base64.b64encode(("pixelbrat:" + self.password).encode()).decode()
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            resp = urllib.request.urlopen(req, timeout=timeout or self.timeout)
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            try:
                j = json.loads(detail)
                detail = j.get("error") or "; ".join(str(v) for v in (j.get("errors") or {}).values()) or detail
            except ValueError:
                pass
            if e.code == 401:
                detail = "this camera has a password: pass --password or set PIXELBRAT_PASSWORD"
            raise PixelbratError("%s %s: %s %s" % (method, path, e.code, detail)) from None
        except urllib.error.URLError as e:
            raise PixelbratError("cannot reach %s: %s" % (self.base, e.reason)) from None
        if raw:
            return resp
        with resp:
            return json.loads(resp.read().decode())

    def get(self, path):
        return self._request("GET", path)

    def post(self, path, body):
        return self._request("POST", path, body)

    def capture(self, save=False):
        """A fresh JPEG: (bytes, {"seq", "timestamp", "size", "saved"})."""
        with self._request("GET", "/capture?fresh=1" + ("&save=1" if save else ""), raw=True) as r:
            meta = {"seq": int(r.headers.get("X-Frame-Seq", "0") or 0), "timestamp": float(r.headers.get("X-Timestamp", "0") or 0),
                    "size": r.headers.get("X-Frame-Size", ""), "saved": r.headers.get("X-Saved-Path", ""),
                    "save_error": r.headers.get("X-Save-Error", "")}
            return r.read(), meta

    def cli(self, line):
        return self.post("/api/cli", {"cmd": line})["output"]

    def stream_url(self):
        return self.get("/api/stream")["url"]

    def frames(self, seconds=None, max_frames=None):
        """Yields (jpeg bytes, headers dict) from the MJPEG stream."""
        url = self.stream_url()
        headers = {}
        if self.password:
            headers["Authorization"] = "Basic " + base64.b64encode(("pixelbrat:" + self.password).encode()).decode()
        resp = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=self.timeout)
        t0, n = time.time(), 0
        with resp:
            while True:
                part = {}
                line = resp.readline()
                while line and not line.startswith(b"--"):
                    line = resp.readline()
                if not line:
                    return
                while True:
                    line = resp.readline().strip()
                    if not line:
                        break
                    k, _, v = line.decode(errors="replace").partition(":")
                    part[k.strip().lower()] = v.strip()
                length = int(part.get("content-length", "0"))
                jpeg = resp.read(length)
                yield jpeg, part
                n += 1
                if (seconds and time.time() - t0 >= seconds) or (max_frames and n >= max_frames):
                    return

    def list(self, path="/", offset=0, limit=500):
        q = urllib.parse.urlencode({"path": path, "offset": offset, "limit": limit})
        return self.get("/api/files?" + q)

    def download(self, path, out):
        with self._request("GET", "/files" + urllib.parse.quote(path), raw=True, timeout=60) as r, open(out, "wb") as f:
            while True:
                chunk = r.read(65536)
                if not chunk:
                    break
                f.write(chunk)

    def events(self):
        """Yields (event, data) from /api/events, forever."""
        with self._request("GET", "/api/events", raw=True, timeout=30) as r:
            ev, data = "message", []
            for raw in r:
                line = raw.decode(errors="replace").rstrip("\r\n")
                if not line:
                    if data:
                        text = "\n".join(data)
                        try:
                            yield ev, json.loads(text)
                        except ValueError:
                            yield ev, text
                    ev, data = "message", []
                elif line.startswith("event:"):
                    ev = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].strip())


def parse_value(v):
    for conv in (int, float):
        try:
            return conv(v)
        except ValueError:
            pass
    return {"true": True, "false": False, "on": True, "off": False}.get(v.lower(), v)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Talk to a Pixelbrat camera over HTTP.",
                                 epilog="Commands: info, status, stats, capabilities, camera, snap, set, record, timelapse, "
                                        "motion, stream, ls, get, rm, cli, events")
    ap.add_argument("host", help="camera address, e.g. pixelbrat.local or 192.168.1.42")
    ap.add_argument("command")
    ap.add_argument("args", nargs="*")
    ap.add_argument("--password", default=os.environ.get("PIXELBRAT_PASSWORD"))
    ap.add_argument("--save", action="store_true", help="snap: also save on the SD card")
    ap.add_argument("--seconds", type=float, default=0, help="record, stream: how long")
    ap.add_argument("--fps", type=float, default=0, help="record: frame rate cap")
    ap.add_argument("--interval", type=float, default=5, help="timelapse: seconds between photos")
    ap.add_argument("--count", type=int, default=0, help="timelapse: number of photos (0 = no limit)")
    a = ap.parse_args(argv)
    cam = Camera(a.host, a.password)
    out = lambda d: print(json.dumps(d, indent=2))  # noqa: E731
    c, args = a.command, a.args
    try:
        if c in ("info", "status", "stats", "capabilities", "camera", "storage", "config", "wifi"):
            out(cam.get("/api/" + c))
        elif c == "snap":
            name = args[0] if args else time.strftime("pixelbrat-%Y%m%d-%H%M%S.jpg")
            jpeg, meta = cam.capture(save=a.save)
            with open(name, "wb") as f:
                f.write(jpeg)
            print("%s: %d bytes, frame %d%s" % (name, len(jpeg), meta["seq"], (", saved " + meta["saved"]) if meta["saved"] else ""))
        elif c == "set":
            if not args:
                raise PixelbratError("set name=value ...: e.g. set resolution=SVGA quality=85")
            body = {}
            for kv in args:
                k, _, v = kv.partition("=")
                body[k] = parse_value(v)
            r = cam.post("/api/camera", body)
            print("ok" if r.get("ok") else json.dumps(r.get("errors")))
        elif c == "record":
            action = args[0] if args else "status"
            if action == "status":
                out(cam.get("/api/record"))
            else:
                out(cam.post("/api/record", {"action": action, "seconds": a.seconds, "fps": a.fps})["record"])
        elif c == "timelapse":
            action = args[0] if args else "status"
            if action == "status":
                out(cam.get("/api/timelapse"))
            else:
                out(cam.post("/api/timelapse", {"action": action, "interval_ms": int(a.interval * 1000), "count": a.count,
                                                "duration_s": int(a.seconds)})["timelapse"])
        elif c == "motion":
            if not args:
                out(cam.get("/api/motion"))
            else:
                body = {}
                for kv in args:
                    k, _, v = kv.partition("=")
                    body[k] = parse_value(v) if v else True
                out(cam.post("/api/motion", body)["motion"])
        elif c == "stream":
            name = args[0] if args else "pixelbrat.mjpeg"
            n = 0
            with open(name, "wb") as f:
                for jpeg, _ in cam.frames(seconds=a.seconds or 10):
                    f.write(jpeg)
                    n += 1
            print("%s: %d frames (play with ffplay -f mjpeg %s)" % (name, n, name))
        elif c == "ls":
            d = cam.list(args[0] if args else "/")
            for e in d["entries"]:
                print(("%-40s %s" % (e["name"] + "/", "")) if e["dir"] else "%-40s %12d" % (e["name"], e["size"]))
            if d["total"] > len(d["entries"]):
                print("(%d of %d)" % (len(d["entries"]), d["total"]))
        elif c == "get":
            if not args:
                raise PixelbratError("get <path on the card> [local file]")
            dest = args[1] if len(args) > 1 else os.path.basename(args[0])
            cam.download(args[0], dest)
            print(dest)
        elif c == "rm":
            for p in args:
                cam._request("DELETE", "/files" + urllib.parse.quote(p))
                print("removed", p)
        elif c == "cli":
            sys.stdout.write(cam.cli(" ".join(args)))
        elif c == "events":
            for ev, data in cam.events():
                print(ev, json.dumps(data), flush=True)
        else:
            raise PixelbratError("unknown command %r: see --help" % c)
    except PixelbratError as e:
        print("error:", e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
