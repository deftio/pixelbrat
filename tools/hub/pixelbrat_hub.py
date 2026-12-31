#!/usr/bin/env python3
"""Pixelbrat hub: reach and control all your Pixelbrat cameras at once, from one computer at home.

Standard library only (Python 3.9+). Bluetooth commands use the optional `bleak` package.

    python3 tools/hub/pixelbrat_hub.py list                 # find cameras (mDNS, config, peers)
    python3 tools/hub/pixelbrat_hub.py serve                # multiview page at http://127.0.0.1:8090/
    python3 tools/hub/pixelbrat_hub.py serve --listen 0.0.0.0   # share it on your network (asks for a hub password)
    python3 tools/hub/pixelbrat_hub.py sync                 # set every camera's clock from this computer
    python3 tools/hub/pixelbrat_hub.py snap                 # a photo from every camera, saved here
    python3 tools/hub/pixelbrat_hub.py timelapse start --interval 10   # aligned timelapse on every camera
    python3 tools/hub/pixelbrat_hub.py timelapse stop
    python3 tools/hub/pixelbrat_hub.py pull [--every 15]    # mirror new files from every SD card
    python3 tools/hub/pixelbrat_hub.py match garden         # copy garden's camera settings to the others
    python3 tools/hub/pixelbrat_hub.py ble scan | ble snap <name> | ble wifi <name> <ssid>

Cameras come from the config file (~/.config/pixelbrat/hub.json), --camera on the command line,
mDNS (_pixelbrat._tcp) and each camera's GET /api/peers. See tools/hub/README.md.
"""

import argparse
import base64
import concurrent.futures
import getpass
import hmac
import http.client
import http.server
import ipaddress
import json
import os
import re
import select
import socket
import socketserver
import struct
import sys
import threading
import time
import urllib.parse
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from pixelbrat import Camera, PixelbratError  # noqa: E402

DEFAULT_CONFIG = os.path.join(os.path.expanduser("~"), ".config", "pixelbrat", "hub.json")
DEFAULT_PORT = 8090
DEFAULT_FILES = "pixelbrat-files"
BITWRENCH = os.path.join(ROOT, "docs", "vendor", "bitwrench.umd.min.js")
LOGO = os.path.join(ROOT, "docs", "img", "logo.svg")
VERBOSE = False


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, file=sys.stderr, flush=True)


def debug(*a):
    if VERBOSE:
        log(*a)


def now_ms():
    return time.time() * 1000.0


def basic_auth(password):
    return "Basic " + base64.b64encode(("pixelbrat:" + password).encode()).decode()


def split_host(host, default_port=80):
    """'a.local:8080' -> ('a.local', 8080); 'http://1.2.3.4/' -> ('1.2.3.4', 80); '[::1]:81' -> ('::1', 81)."""
    h = host.strip()
    if "://" in h:
        h = urllib.parse.urlsplit(h).netloc
    h = h.rstrip("/")
    if h.startswith("["):
        addr, _, rest = h[1:].partition("]")
        return addr, int(rest[1:]) if rest.startswith(":") else default_port
    if h.count(":") == 1:
        addr, _, port = h.partition(":")
        return addr, int(port)
    return h, default_port


def slug(name):
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", name or "").strip(".-")
    return s[:48] or "camera"


# =====================================================================================
# mDNS: a small multicast DNS querier for _pixelbrat._tcp (PTR, SRV, TXT, A)
# =====================================================================================

MDNS_GROUP, MDNS_PORT = "224.0.0.251", 5353
SERVICE = "_pixelbrat._tcp.local"
T_A, T_PTR, T_TXT, T_SRV = 1, 12, 16, 33


def dns_encode_name(name):
    out = b""
    for label in name.rstrip(".").split("."):
        raw = label.encode()
        if not raw or len(raw) > 63:
            raise ValueError("bad DNS label in %r" % name)
        out += bytes([len(raw)]) + raw
    return out + b"\0"


def dns_query(questions, unicast=True):
    """A DNS query packet; questions are (name, type). unicast sets the QU bit (answer me directly)."""
    pkt = struct.pack(">HHHHHH", 0, 0, len(questions), 0, 0, 0)
    for name, qtype in questions:
        pkt += dns_encode_name(name) + struct.pack(">HH", qtype, 0x8001 if unicast else 1)
    return pkt


def dns_read_name(data, off):
    """Reads a (possibly compressed) name at off: (name, offset after it)."""
    labels, end, jumps = [], None, 0
    while True:
        if off >= len(data):
            raise ValueError("name runs past the packet")
        n = data[off]
        if n & 0xC0 == 0xC0:
            if off + 1 >= len(data):
                raise ValueError("cut pointer")
            if end is None:
                end = off + 2
            off = ((n & 0x3F) << 8) | data[off + 1]
            jumps += 1
            if jumps > 32:
                raise ValueError("pointer loop")
            continue
        if n == 0:
            off += 1
            break
        labels.append(data[off + 1:off + 1 + n].decode("utf-8", "replace"))
        off += 1 + n
    return ".".join(labels), (end if end is not None else off)


def dns_parse(data):
    """The resource records of a DNS response, as dicts {name, type, ttl, ...}. Raises ValueError if malformed."""
    if len(data) < 12:
        raise ValueError("short packet")
    _id, flags, qd, an, ns, ar = struct.unpack(">HHHHHH", data[:12])
    off = 12
    for _ in range(qd):
        _, off = dns_read_name(data, off)
        off += 4
    records = []
    for _ in range(an + ns + ar):
        name, off = dns_read_name(data, off)
        if off + 10 > len(data):
            raise ValueError("cut record")
        rtype, _cls, ttl, rdlen = struct.unpack(">HHIH", data[off:off + 10])
        off += 10
        rd = data[off:off + rdlen]
        if len(rd) < rdlen:
            raise ValueError("cut rdata")
        rec = {"name": name.lower(), "type": rtype, "ttl": ttl}
        if rtype == T_PTR:
            rec["target"], _ = dns_read_name(data, off)
        elif rtype == T_SRV and rdlen >= 7:
            rec["priority"], rec["weight"], rec["port"] = struct.unpack(">HHH", rd[:6])
            rec["target"], _ = dns_read_name(data, off + 6)
        elif rtype == T_TXT:
            txt, i = {}, 0
            while i < len(rd):
                n = rd[i]
                s = rd[i + 1:i + 1 + n].decode("utf-8", "replace")
                i += 1 + n
                if s:
                    k, _, v = s.partition("=")
                    txt[k.lower()] = v
            rec["txt"] = txt
        elif rtype == T_A and rdlen == 4:
            rec["ip"] = socket.inet_ntoa(rd)
        records.append(rec)
        off += rdlen
    return records


def mdns_resolve(records, service=SERVICE):
    """From collected records: [{name, instance, host, ip, port, txt}] for each instance of the service."""
    service = service.lower()
    instances = sorted({r["target"] for r in records if r["type"] == T_PTR and r["name"] == service})
    out = []
    for inst in instances:
        key = inst.lower()
        srv = next((r for r in records if r["type"] == T_SRV and r["name"] == key), None)
        txt = next((r["txt"] for r in records if r["type"] == T_TXT and r["name"] == key), {})
        host = srv["target"] if srv else ""
        ip = next((r["ip"] for r in records if r["type"] == T_A and host and r["name"] == host.lower()), "")
        label = inst[:-len(service) - 1] if inst.lower().endswith("." + service) else inst
        out.append({"name": label, "instance": inst, "host": host, "ip": ip, "port": srv["port"] if srv else 0, "txt": txt})
    return out


def mdns_browse(timeout=2.0, service=SERVICE):
    """Asks the network for the service; returns mdns_resolve()'s list (only entries with an address)."""
    socks = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
        # Not bound by hand: the first sendto() gives it a free port. A query from a port other than 5353 is
        # answered straight to that port (RFC 6762, 6.7), so this socket alone is enough to find cameras.
        socks.append(s)
    except OSError as e:
        debug("mdns: no socket:", e)
        return []
    try:   # and, if the system lets us share it, listen on 5353 for multicast answers too. Bound to the group
        # address, not to every interface, so only mDNS multicast reaches it. Windows refuses that bind; the
        # unicast answers above still arrive there.
        m = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        m.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            m.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        m.bind((MDNS_GROUP, MDNS_PORT))
        m.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton(MDNS_GROUP) + socket.inet_aton("0.0.0.0"))
        socks.append(m)
    except OSError:
        pass
    records, end, next_send, sends = [], time.time() + timeout, 0.0, 0
    try:
        while True:
            t = time.time()
            if t >= end:
                break
            if t >= next_send and sends < 4:
                qs = [(service, T_PTR)]
                found = mdns_resolve(records, service)
                for f in found:   # ask again for what is still missing
                    if not f["port"]:
                        qs += [(f["instance"], T_SRV), (f["instance"], T_TXT)]
                    elif not f["ip"] and f["host"]:
                        qs.append((f["host"], T_A))
                try:
                    socks[0].sendto(dns_query(qs), (MDNS_GROUP, MDNS_PORT))
                except OSError as e:
                    debug("mdns: send failed:", e)
                sends += 1
                next_send = t + 0.4 * sends
            r, _, _ = select.select(socks, [], [], max(0.01, min(end, next_send if sends < 4 else end) - time.time()))
            for s in r:
                try:
                    data, _addr = s.recvfrom(9000)
                    records += dns_parse(data)
                except (OSError, ValueError):
                    pass
    finally:
        for s in socks:
            s.close()
    return [f for f in mdns_resolve(records, service) if f["port"] and (f["ip"] or f["host"])]


# =====================================================================================
# Cameras and discovery
# =====================================================================================

class HubCamera:
    """One camera as the hub sees it. The password is kept for requests and never shown."""

    def __init__(self, key, name, host, password=None, source="config"):
        self.key, self.name, self.host, self.source = key, name, host, source
        self._password = password or None
        self.client = Camera(host, self._password, timeout=6)
        self.info = None
        self.status = None
        self.error = ""
        self.last_ok = 0.0
        self.clock = None   # the last sync result
        self.relay = None
        self.addr = ""

    @property
    def password(self):
        return self._password

    def __repr__(self):
        return "<HubCamera %s %s>" % (self.key, self.host)

    def auth_headers(self):
        return {"Authorization": basic_auth(self._password)} if self._password else {}

    def to_json(self):
        st, info = self.status or {}, self.info or {}
        cam, tl, rec, sto = st.get("camera") or {}, st.get("timelapse") or {}, st.get("record") or {}, st.get("storage") or {}
        return {
            "key": self.key, "name": self.name, "host": self.host, "source": self.source,
            "online": bool(self.status) and not self.error, "error": self.error,
            "last_ok_s": round(time.time() - self.last_ok, 1) if self.last_ok else None,
            "id": info.get("id"), "firmware": info.get("firmware"), "board": (info.get("board") or {}).get("label"),
            "sensor": (info.get("sensor") or {}).get("model"), "password": bool(self._password),
            "camera_name": st.get("name") or info.get("name"),
            "fps": cam.get("fps"), "fps_target": cam.get("fps_target"), "resolution": cam.get("resolution"),
            "still_resolution": cam.get("still_resolution"),
            "record": {"active": bool(rec.get("active")), "path": rec.get("path", ""), "seconds": rec.get("seconds", 0)},
            "timelapse": {"active": bool(tl.get("active")), "shots": tl.get("shots", 0), "next_in_ms": tl.get("next_in_ms", 0)},
            "storage": {"mounted": bool(sto.get("mounted")), "free_bytes": sto.get("free_bytes"), "total_bytes": sto.get("total_bytes")},
            "time": st.get("time"), "clock": self.clock,
            "app_url": "http://%s/" % self.host,
        }


def load_config(path):
    """The hub's config file as a dict ({} when it does not exist). Warns when others can read its passwords."""
    if not path or not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        cfg = json.load(f)
    if not isinstance(cfg, dict):
        raise ValueError("%s: expected a JSON object" % path)
    has_pw = bool(cfg.get("password") or cfg.get("hub_password") or
                  any(isinstance(c, dict) and c.get("password") for c in (cfg.get("cameras") or {}).values()))
    if has_pw and os.name == "posix" and os.stat(path).st_mode & 0o077:
        log("warning: %s holds passwords and other users can read it: chmod 600 %s" % (path, path))
    return cfg


class Hub:
    """Every camera the hub knows, and the things it does to all of them."""

    def __init__(self, config=None, cameras=(), password=None, mdns=True, peers=True, mdns_timeout=2.0,
                 files_dir=None, stream_fps=0):
        self.config = config or {}
        self.cli_cameras = list(cameras)
        self.default_password = password or os.environ.get("PIXELBRAT_PASSWORD") or self.config.get("password") or None
        self.use_mdns = mdns and self.config.get("mdns", True)
        self.use_peers = peers and self.config.get("peers", True)
        self.mdns_timeout = mdns_timeout
        self.files_dir = os.path.abspath(os.path.expanduser(files_dir or self.config.get("files") or DEFAULT_FILES))
        self.stream_fps = stream_fps or self.config.get("stream_fps", 0)
        self.cameras = {}          # key -> HubCamera, in discovery order
        self.lock = threading.RLock()
        self.jobs = {}             # name -> {"running", "started", "result"}
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=16)

    # ---- discovery ----

    def _password_for(self, name, explicit=None):
        if explicit:
            return explicit
        c = (self.config.get("cameras") or {}).get(name)
        if isinstance(c, dict) and c.get("password"):
            return c["password"]
        return self.default_password

    def _addr_key(self, host):
        h, port = split_host(host)
        try:
            ip = socket.getaddrinfo(h, port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        except (OSError, UnicodeError):
            ip = h.lower()
        return "%s:%d" % (ip, port)

    def candidates(self):
        """Cameras from the config file and the command line: [(name or None, host, password, source)]."""
        out = []
        for name, c in (self.config.get("cameras") or {}).items():
            if isinstance(c, str):
                c = {"host": c}
            if not isinstance(c, dict) or not c.get("host"):
                log("config: camera %r has no host; skipped" % name)
                continue
            out.append((name, c["host"], self._password_for(name, c.get("password")), "config"))
        for spec in self.cli_cameras:
            name, _, host = spec.partition("=") if "=" in spec else ("", "", spec)
            out.append((name or None, host, self._password_for(name), "cli"))
        return out

    def add(self, name, host, password, source, known=None):
        """Adds a camera unless one at the same address is known. Returns the HubCamera, new or existing."""
        addr = self._addr_key(host)
        with self.lock:
            for c in self.cameras.values():
                if c.addr == addr:
                    return c
            if name and source in ("mdns", "peer"):   # a camera found by name that has a new address (DHCP)
                for c in self.cameras.values():
                    if c.source in ("mdns", "peer") and c.name == name:
                        c.host, c.addr, c.client = host, addr, Camera(host, c.password, timeout=6)
                        c.relay = None
                        return c
        cam = HubCamera("", name or host, host, password, source)
        cam.addr = addr
        if not name:   # ask the camera its name
            try:
                cam.info = cam.client.get("/api/info")
                cam.name = cam.info.get("name") or host
                if not password:
                    pw = self._password_for(cam.name)
                    if pw:
                        cam._password = pw
                        cam.client = Camera(host, pw, timeout=6)
            except PixelbratError as e:
                cam.error = str(e)
        with self.lock:
            for c in self.cameras.values():   # another thread may have added it meanwhile
                if c.addr == addr:
                    return c
            base = slug(cam.name)
            key, n = base, 2
            while key in self.cameras:
                key, n = "%s-%d" % (base, n), n + 1
            cam.key = key
            self.cameras[key] = cam
        debug("camera %s at %s (%s)" % (cam.key, host, source))
        return cam

    def discover(self):
        """Config, command line, mDNS, then each camera's /api/peers. Returns the cameras, in order."""
        for name, host, pw, source in self.candidates():
            self.add(name, host, pw, source)
        if self.use_mdns:
            for f in mdns_browse(self.mdns_timeout):
                host = "%s:%d" % (f["ip"] or f["host"], f["port"]) if f["port"] != 80 else (f["ip"] or f["host"])
                self.add(f["name"], host, self._password_for(f["name"]), "mdns")
        if self.use_peers:
            for cam in self.all():
                try:
                    peers = cam.client.get("/api/peers").get("peers") or []
                except PixelbratError:
                    continue
                for p in peers:
                    addr = p.get("ip") or p.get("host")
                    if not addr:
                        continue
                    port = int(p.get("port") or 80)
                    host = addr if port == 80 else "%s:%d" % (addr, port)
                    self.add(p.get("name") or None, host, self._password_for(p.get("name") or ""), "peer")
        return self.all()

    def all(self):
        with self.lock:
            return list(self.cameras.values())

    def get(self, key):
        with self.lock:
            return self.cameras.get(key)

    def select(self, names=None):
        """Cameras by key or name ('all' or empty: every one). Raises KeyError for an unknown one."""
        cams = self.all()
        if not names or names == "all" or names == ["all"]:
            return cams
        out = []
        for n in names:
            c = self.cameras.get(n) or next((x for x in cams if x.name == n or x.host == n), None)
            if not c:
                raise KeyError("no camera %r (known: %s)" % (n, ", ".join(self.cameras) or "none"))
            out.append(c)
        return out

    def each(self, cams, fn):
        """fn(cam) for each camera in parallel; returns [result] in order, an exception becoming {key, ok: False, error}."""
        def run(c):
            try:
                return fn(c)
            except Exception as e:   # noqa: BLE001 - report per camera
                return {"key": c.key, "name": c.name, "ok": False, "error": str(e)}
        return list(self.pool.map(run, cams))

    # ---- status ----

    def poll(self, cam):
        try:
            if not cam.info:
                cam.info = cam.client.get("/api/info")
            cam.status = cam.client.get("/api/status")
            cam.error, cam.last_ok = "", time.time()
        except PixelbratError as e:
            cam.error = str(e)
        return cam

    def poll_all(self):
        return self.each(self.all(), self.poll)

    # ---- clocks ----

    def sync_clocks(self, cams=None, threshold_ms=20, force=False, samples=5):
        cams = cams or self.all()
        res = self.each(cams, lambda c: sync_camera(c, threshold_ms=threshold_ms, force=force, samples=samples))
        for c, r in zip(cams, res):
            c.clock = dict(r, at=time.time())
        return res

    # ---- photos, timelapse, settings ----

    def snap_all(self, cams=None, save_on_card=False):
        stamp = time.strftime("%Y%m%d-%H%M%S")
        return self.each(cams or self.all(), lambda c: snap_camera(c, self.files_dir, stamp, save_on_card))

    def timelapse(self, action, cams=None, interval_s=5.0, count=0, duration_s=0, align=True, delay_s=None, sync=True):
        cams = cams or self.all()
        if action == "status":
            return self.each(cams, lambda c: dict(c.client.get("/api/timelapse"), key=c.key, name=c.name, ok=True))
        if action == "stop":
            return self.each(cams, lambda c: dict(c.client.post("/api/timelapse", {"action": "stop"}), key=c.key, name=c.name))
        if action != "start":
            raise ValueError("timelapse start|stop|status")
        clocks = self.sync_clocks(cams) if sync else []
        at_ms = int(now_ms() + delay_s * 1000) if delay_s else None
        body = timelapse_body(interval_s, count, duration_s, align=align, at_ms=at_ms)

        def start(c):
            r = c.client.post("/api/timelapse", body)
            t = r.get("timelapse") or {}
            return {"key": c.key, "name": c.name, "ok": bool(r.get("ok")), "first_at_ms": t.get("first_at_ms"),
                    "dir": t.get("dir"), "error": r.get("error", "")}
        return {"body": body, "clocks": clocks, "cameras": self.each(cams, start)}

    def match(self, source, targets=None):
        src = self.select([source])[0]
        cams = [c for c in (self.select(targets) if targets else self.all()) if c is not src]
        ref = src.client.get("/api/camera")

        def apply(c):
            body, skipped = match_body(ref, c.client.get("/api/camera"))
            if not body:
                return {"key": c.key, "name": c.name, "ok": True, "changed": [], "skipped": skipped}
            try:
                r = c.client.post("/api/camera", body)
                return {"key": c.key, "name": c.name, "ok": bool(r.get("ok")), "changed": sorted(body), "skipped": skipped,
                        "errors": r.get("errors") or {}}
            except PixelbratError as e:
                return {"key": c.key, "name": c.name, "ok": False, "changed": [], "skipped": skipped, "error": str(e)}
        return {"from": src.key, "cameras": self.each(cams, apply)}

    def pull(self, cams=None):
        return self.each(cams or self.all(), lambda c: pull_camera(c, self.files_dir))

    # ---- background jobs for the web page ----

    def run_job(self, name, fn):
        """Runs fn in the background unless that job is running. Returns the job's state."""
        with self.lock:
            j = self.jobs.get(name)
            if j and j["running"]:
                return j
            j = self.jobs[name] = {"name": name, "running": True, "started": time.time(), "result": None, "error": ""}

        def run():
            try:
                j["result"] = fn()
            except Exception as e:   # noqa: BLE001
                j["error"] = str(e)
            finally:
                j["running"], j["finished"] = False, time.time()
        threading.Thread(target=run, daemon=True).start()
        return j


# =====================================================================================
# Clock sync
# =====================================================================================

def offset_from_samples(samples):
    """Camera clock offset from (t_send_ms, camera_epoch_ms, t_recv_ms) samples, all on the local clock but
    the middle one. Picks the sample with the shortest round trip, where the midpoint guess is tightest:
    {"set", "offset_ms" (camera minus local), "rtt_ms", "error_ms" (at most rtt/2), "samples"}."""
    good = [(t1 - t0, e - (t0 + t1) / 2.0) for t0, e, t1 in samples if e is not None and t1 >= t0]
    if not good:
        return {"set": False, "offset_ms": None, "rtt_ms": min((t1 - t0 for t0, _, t1 in samples), default=None),
                "error_ms": None, "samples": len(samples)}
    rtt, off = min(good)
    return {"set": True, "offset_ms": round(off, 1), "rtt_ms": round(rtt, 1), "error_ms": round(rtt / 2.0, 1),
            "samples": len(samples)}


def _timed_request(cam, method, path, body_fn=None, timeout=5):
    """One request on a fresh, already connected socket, so the TCP handshake is not in the round trip.
    body_fn() builds the body at the last moment (the time to set). Returns (t_send, status, json, t_recv)."""
    host, port = split_host(cam.host)
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        conn.connect()
        headers = dict(cam.auth_headers())
        data = None
        if body_fn:
            headers["Content-Type"] = "application/json"
        t0 = now_ms()
        if body_fn:
            data = json.dumps(body_fn()).encode()
        conn.request(method, path, body=data, headers=headers)
        resp = conn.getresponse()
        t1 = now_ms()
        raw = resp.read()
        try:
            j = json.loads(raw.decode() or "{}")
        except ValueError:
            j = {}
        return t0, resp.status, j, t1
    finally:
        conn.close()


def measure_clock(cam, samples=5):
    """GET /api/time a few times: offset_from_samples()'s result, or None when the camera has no GET /api/time."""
    got = []
    for _ in range(samples):
        t0, status, j, t1 = _timed_request(cam, "GET", "/api/time")
        if status == 404:
            return None
        if status == 401:
            raise PixelbratError("this camera has a password: put it in the config or PIXELBRAT_PASSWORD")
        if status != 200:
            raise PixelbratError("GET /api/time: %d %s" % (status, j.get("error", "")))
        got.append((t0, j.get("epoch_ms") if j.get("set", True) else None, t1))
    return offset_from_samples(got)


def set_clock(cam, one_way_ms=0.0):
    """POST /api/time with this computer's time, plus the expected one-way delay."""
    _, status, j, _ = _timed_request(cam, "POST", "/api/time", lambda: {"epoch_ms": int(round(now_ms() + one_way_ms))})
    if status != 200 or not j.get("ok"):
        raise PixelbratError("POST /api/time: %d %s" % (status, j.get("error", "")))


def sync_camera(cam, threshold_ms=20, force=False, samples=5):
    """Measures the camera's clock, sets it when it is off by more than threshold_ms (or not set, or force),
    and measures again. Returns {key, name, ok, before_ms, after_ms, rtt_ms, error_ms, set_clock}."""
    out = {"key": cam.key, "name": cam.name, "ok": True, "set_clock": False}
    before = measure_clock(cam, samples)
    if before is None:   # older firmware: no way to measure; set it and hope the delay is small
        set_clock(cam, 0)
        out.update(set_clock=True, before_ms=None, after_ms=None, rtt_ms=None, error_ms=None,
                   note="camera has no GET /api/time (firmware before 0.1.4): set, not measured")
        return out
    out["before_ms"] = before["offset_ms"]
    if force or not before["set"] or abs(before["offset_ms"]) > threshold_ms:
        set_clock(cam, (before["rtt_ms"] or 0) / 2.0)
        out["set_clock"] = True
        after = measure_clock(cam, samples) or {}
    else:
        after = before
    out.update(after_ms=after.get("offset_ms"), rtt_ms=after.get("rtt_ms"), error_ms=after.get("error_ms"))
    return out


# =====================================================================================
# Photos, timelapse and settings
# =====================================================================================

def timelapse_body(interval_s, count=0, duration_s=0, align=True, at_ms=None):
    """The POST /api/timelapse body that starts the same timelapse on every camera. With at_ms (epoch ms, on
    synced clocks) the first photo is then; otherwise align puts it on the next multiple of the interval."""
    interval_ms = int(round(float(interval_s) * 1000))
    if interval_ms < 200:
        raise ValueError("interval: at least 0.2 s")
    body = {"action": "start", "interval_ms": interval_ms, "count": int(count or 0), "duration_s": int(duration_s or 0)}
    if at_ms is not None:
        body["at_ms"] = int(at_ms)
    else:
        body["align"] = bool(align)
    return body


def snap_camera(cam, files_dir, stamp, save_on_card=False):
    host, port = split_host(cam.host)
    conn = http.client.HTTPConnection(host, port, timeout=15)
    try:
        conn.request("GET", "/capture?fresh=1" + ("&save=1" if save_on_card else ""), headers=cam.auth_headers())
        r = conn.getresponse()
        data = r.read()
        if r.status != 200:
            raise PixelbratError("GET /capture: %d %s" % (r.status, data[:200].decode(errors="replace")))
        folder = os.path.join(files_dir, slug(cam.key), "hub-snaps")   # not a folder name the cards use
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, "%s-%s.jpg" % (stamp, slug(cam.key)))
        with open(path, "wb") as f:
            f.write(data)
        epoch = r.getheader("X-Epoch-Ms")
        return {"key": cam.key, "name": cam.name, "ok": True, "path": path, "bytes": len(data),
                "epoch_ms": float(epoch) if epoch else None, "size": r.getheader("X-Frame-Size", ""),
                "saved": r.getheader("X-Saved-Path", "")}
    finally:
        conn.close()


def _unsupported_names(doc):
    out = set()
    for u in doc.get("unsupported") or []:
        out.add(u.get("name") if isinstance(u, dict) else u)
    return out


def match_body(src, dst):
    """The POST /api/camera body that gives dst (a GET /api/camera document) src's settings.
    Leaves out what is already equal, and controls dst does not have or whose range does not fit.
    Returns (body, skipped names)."""
    body, skipped = {}, []
    for k in ("resolution", "still_resolution"):
        sv, dv = src.get(k), dst.get(k)
        sv = sv.get("name") if isinstance(sv, dict) else sv
        dv = dv.get("name") if isinstance(dv, dict) else dv
        if sv and sv != dv:
            body[k] = sv
    if src.get("fps_target") is not None and src.get("fps_target") != dst.get("fps_target"):
        body["fps"] = src["fps_target"]
    have = {c.get("name"): c for c in dst.get("controls") or []}
    missing = _unsupported_names(dst)
    for c in src.get("controls") or []:
        n, v = c.get("name"), c.get("value")
        if n is None or v is None:
            continue
        d = have.get(n)
        if d is None or n in missing:
            skipped.append(n)
            continue
        if d.get("value") == v:
            continue
        lo, hi = d.get("min"), d.get("max")
        if isinstance(v, (int, float)) and ((isinstance(lo, (int, float)) and v < lo) or (isinstance(hi, (int, float)) and v > hi)):
            skipped.append(n)
            continue
        body[n] = v
    return body, skipped


# =====================================================================================
# Pull: mirror the SD cards
# =====================================================================================

_BAD_PART = re.compile(r'[\x00-\x1f\\:*?"<>|]')


def safe_local_path(root, remote_path):
    """Where a camera file goes under root. Refuses '..', '.', drive letters, backslashes and control
    characters, and anything that would land outside root. Raises ValueError."""
    parts = [p for p in remote_path.split("/") if p != ""]
    if not parts:
        raise ValueError("empty path")
    for p in parts:
        if p in (".", "..") or _BAD_PART.search(p) or p != p.strip() or p.endswith("."):
            raise ValueError("unsafe path from camera: %r" % remote_path)
    root_real = os.path.realpath(root)
    path = os.path.join(root_real, *parts)
    if os.path.commonpath([root_real, os.path.realpath(path)]) != root_real:
        raise ValueError("path leaves the folder: %r" % remote_path)
    return path


def walk_files(cam, path="/", depth=0, page=200):
    """Yields (remote path, size) for every file on the camera's card, following folders (paged listing)."""
    if depth > 8:
        return
    offset = 0
    while True:
        d = cam.client.list(path, offset, page)
        entries = d.get("entries") or []
        for e in entries:
            name = e.get("name", "")
            if not name or "/" in name or name in (".", ".."):
                continue
            full = (path.rstrip("/") + "/" + name)
            if e.get("dir"):
                yield from walk_files(cam, full, depth + 1, page)
            else:
                yield full, int(e.get("size") or 0)
        offset += len(entries)
        if not entries or offset >= int(d.get("total") or 0):
            return


def pull_camera(cam, files_dir):
    """Downloads files missing here, or of another size, into files_dir/<camera>/. Skips the file being recorded."""
    root = os.path.join(files_dir, slug(cam.key))
    os.makedirs(root, exist_ok=True)
    out = {"key": cam.key, "name": cam.name, "ok": True, "folder": root, "new": 0, "same": 0, "bytes": 0, "skipped": [], "errors": []}
    try:
        st = cam.client.get("/api/status")
        busy = (st.get("record") or {}).get("path") if (st.get("record") or {}).get("active") else None
    except PixelbratError:
        busy = None
    for remote, size in walk_files(cam):
        if remote == busy:
            out["skipped"].append(remote + " (recording)")
            continue
        try:
            local = safe_local_path(root, remote)
        except ValueError as e:
            out["skipped"].append(str(e))
            continue
        if os.path.isfile(local) and os.path.getsize(local) == size:
            out["same"] += 1
            continue
        os.makedirs(os.path.dirname(local), exist_ok=True)
        part = local + ".part"
        try:
            cam.client.download(remote, part)
            os.replace(part, local)
            out["new"] += 1
            out["bytes"] += os.path.getsize(local)
            debug("pulled %s %s" % (cam.key, remote))
        except (PixelbratError, OSError) as e:
            out["errors"].append("%s: %s" % (remote, e))
            try:
                os.remove(part)
            except OSError:
                pass
    out["ok"] = not out["errors"]
    return out


# =====================================================================================
# The stream relay: one connection to each camera, shared by every viewer of the hub
# =====================================================================================

class StreamRelay:
    """Reads a camera's MJPEG stream while someone watches, keeping only the newest frame.
    Viewers wait for a newer frame than the one they have, so a slow viewer skips frames rather
    than filling memory, and the camera spends one of its few stream slots on the hub."""

    IDLE_S = 10

    def __init__(self, cam, fps=0):
        self.cam, self.fps = cam, fps
        self.cond = threading.Condition()
        self.seq, self.frame, self.frame_headers, self.error = 0, None, {}, ""
        self.wanted = 0.0
        self.viewers = 0
        self.thread = None

    def want(self):
        with self.cond:
            self.wanted = time.time()
            if not self.thread or not self.thread.is_alive():
                self.thread = threading.Thread(target=self._run, daemon=True, name="relay-" + self.cam.key)
                self.thread.start()

    def _idle(self):
        return self.viewers == 0 and time.time() - self.wanted > self.IDLE_S

    def wait(self, after, timeout):
        """The newest frame with seq > after: (seq, jpeg, headers), or (seq, None, {}) on timeout."""
        self.want()
        end = time.time() + timeout
        with self.cond:
            while self.seq <= after or self.frame is None:
                left = end - time.time()
                if left <= 0:
                    return self.seq, None, {}
                self.cond.wait(left)
            return self.seq, self.frame, self.frame_headers

    def _open(self):
        info = self.cam.client.get("/api/stream")
        url = urllib.parse.urlsplit(info["url"])
        path = url.path or "/stream"
        q = url.query
        if self.fps:
            q = (q + "&" if q else "") + "fps=%g" % self.fps
        conn = http.client.HTTPConnection(url.hostname, url.port or 81, timeout=15)
        conn.request("GET", path + ("?" + q if q else ""), headers=self.cam.auth_headers())
        resp = conn.getresponse()
        if resp.status != 200:
            body = resp.read(200).decode(errors="replace")
            conn.close()
            raise PixelbratError("stream: %d %s" % (resp.status, body.strip()))
        return conn, resp

    def _run(self):
        while not self._idle():
            conn = None
            try:
                conn, resp = self._open()
                while not self._idle():
                    line = resp.readline()
                    if not line:
                        raise PixelbratError("stream ended")
                    if not line.startswith(b"--"):
                        continue
                    hdr = {}
                    while True:
                        line = resp.readline()
                        if not line:
                            raise PixelbratError("stream ended")
                        line = line.strip()
                        if not line:
                            break
                        k, _, v = line.decode(errors="replace").partition(":")
                        hdr[k.strip().lower()] = v.strip()
                    n = int(hdr.get("content-length") or 0)
                    if n <= 0 or n > 8 * 1024 * 1024:
                        raise PixelbratError("stream: frame without a sensible Content-Length")
                    jpeg = resp.read(n)
                    if len(jpeg) < n:
                        raise PixelbratError("stream ended")
                    with self.cond:
                        self.seq += 1
                        self.frame, self.error = jpeg, ""
                        self.frame_headers = {k: hdr[k] for k in ("x-frame-seq", "x-timestamp", "x-epoch-ms") if k in hdr}
                        self.cond.notify_all()
            except (PixelbratError, OSError, http.client.HTTPException, KeyError, ValueError) as e:
                with self.cond:
                    self.error = str(e)
                    self.cond.notify_all()
                debug("relay %s: %s" % (self.cam.key, e))
                time.sleep(2)
            finally:
                if conn:
                    conn.close()
        debug("relay %s: idle, closed" % self.cam.key)


# =====================================================================================
# The web server: the multiview page, the hub's API, and each camera under /cam/<key>/
# =====================================================================================

PROXY_PATH = re.compile(r"^(api(/[A-Za-z0-9_/-]*)?|files/.*|capture)$")
PASS_HEADERS = ("Content-Type", "Content-Disposition", "X-Frame-Seq", "X-Timestamp", "X-Frame-Size", "X-Epoch-Ms",
                "X-Saved-Path", "X-Save-Error", "Last-Modified")
STATIC = {"/": ("index.html", "text/html; charset=utf-8"), "/index.html": ("index.html", "text/html; charset=utf-8"),
          "/hub.js": ("hub.js", "text/javascript; charset=utf-8")}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")


def is_loopback(addr):
    try:
        return ipaddress.ip_address(addr).is_loopback
    except ValueError:
        return addr == "localhost"


def host_allowed(host_header, allowed_extra=()):
    """Refuses DNS rebinding: a page on another site that points its own name at this computer.
    Allowed: IP addresses, localhost, *.local names, this computer's own names, and --allow-host."""
    h, _ = split_host(host_header or "", 0)
    h = h.lower().rstrip(".")
    if not h:
        return False
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        pass
    own = {"localhost", socket.gethostname().lower(), socket.getfqdn().lower()}
    return h in own or h.endswith(".local") or h in {a.lower() for a in allowed_extra}


UPLOAD_PATH = "/hub/upload"
UPLOAD_MAX = 1 << 30   # a camera's AVI files roll over at 1 GB
UPLOAD_LOCK = threading.Lock()
SIMPLE_TYPES = ("", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data")
UPLOAD_EXT = {"image/jpeg": ".jpg", "video/x-msvideo": ".avi", "application/json": ".json", "text/csv": ".csv",
              "image/png": ".png", "image/bmp": ".bmp"}


def upload_target(files_dir, folder, name, ctype):
    """(relative, absolute) path for an upload: files_dir/<folder>/uploads/<a safe form of name>."""
    base = os.path.basename((name or "").replace("\\", "/"))
    safe = slug(base) if base else ""
    if not safe or safe == "camera":
        ctype = (ctype or "").split(";")[0].strip().lower()
        safe = time.strftime("upload-%Y%m%d-%H%M%S") + UPLOAD_EXT.get(ctype, ".bin")
    root = os.path.realpath(files_dir)
    path = os.path.realpath(os.path.join(root, slug(folder), "uploads", safe))
    if not path.startswith(root + os.sep):   # slug() already keeps both parts to one plain name; checked anyway
        raise ValueError("upload path outside the files folder")
    return os.path.relpath(path, root), path


def header_value(v):
    """A header value with line breaks taken out: a value from a camera never adds a header of its own."""
    return re.sub(r"[\r\n]+", " ", str(v))


def free_name(path):
    """path, or path with -1, -2 ... before its extension when a file of that name exists."""
    if not os.path.exists(path):
        return path
    stem, ext = os.path.splitext(path)
    i = 1
    while os.path.exists("%s-%d%s" % (stem, i, ext)):
        i += 1
    return "%s-%d%s" % (stem, i, ext)


class HubServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, hub, password=None, allow_hosts=()):
        self.hub, self.hub_password, self.allow_hosts = hub, password or None, tuple(allow_hosts)
        family = socket.AF_INET6 if ":" in addr[0] else socket.AF_INET
        self.address_family = family
        super().__init__(addr, HubHandler)


class HubHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "pixelbrat-hub"

    def version_string(self):
        return self.server_version

    def send_header(self, keyword, value):
        """Every header goes out on one line, whatever a camera sent (header_value())."""
        super().send_header(header_value(keyword), header_value(value))

    def log_message(self, fmt, *args):   # never logs query strings (no secrets are in our URLs, but be safe)
        debug("%s %s" % (self.address_string(), (fmt % args).split("?")[0]))

    # ---- responses ----

    def _common(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")

    def send_bytes(self, code, data, ctype, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self._common()
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_json(self, code, obj, extra=None):
        self.send_bytes(code, json.dumps(obj).encode(), "application/json", extra)

    def send_error_json(self, code, msg, extra=None):
        self.send_json(code, {"ok": False, "error": msg}, extra)

    # ---- the gate ----

    def _gate(self):
        """Host, password, and for anything that changes something, the Origin. Sends the refusal; True to go on."""
        srv = self.server
        if not host_allowed(self.headers.get("Host"), srv.allow_hosts):
            self.send_error_json(403, "unknown Host name: open the hub by its IP address or .local name, or start it with --allow-host")
            return False
        if srv.hub_password:
            h = self.headers.get("Authorization") or ""
            ok = False
            if h.startswith("Basic "):
                try:
                    pw = base64.b64decode(h[6:]).decode("utf-8", "replace").partition(":")[2]
                    ok = hmac.compare_digest(pw.encode(), srv.hub_password.encode())
                except (ValueError, UnicodeError):
                    ok = False
            if not ok:
                self.send_error_json(401, "hub password required", {"WWW-Authenticate": 'Basic realm="pixelbrat hub"'})
                return False
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            self.send_error_json(403, "cross-site request refused")
            return False
        if self.command not in ("GET", "HEAD"):
            origin = self.headers.get("Origin")
            if origin and origin != "http://" + (self.headers.get("Host") or ""):
                self.send_error_json(403, "cross-origin request refused")
                return False
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if self.path.split("?")[0] == UPLOAD_PATH:
                # A camera's `post`: any type a plain cross-site form cannot send (those need no preflight).
                if ctype in SIMPLE_TYPES:
                    self.send_error_json(415, "send the file with its own type (image/jpeg, video/x-msvideo, ...)")
                    return False
            elif self.command == "POST" and ctype != "application/json":
                self.send_error_json(415, "send JSON (Content-Type: application/json)")
                return False
        return True

    def _body(self, limit=65536):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("body too large")
        return self.rfile.read(n) if n else b""

    # ---- dispatch ----

    def do_GET(self):
        self._dispatch()

    def do_HEAD(self):
        self._dispatch()

    def do_POST(self):
        self._dispatch()

    def do_DELETE(self):
        self._dispatch()

    def _dispatch(self):
        try:
            if not self._gate():
                return
            url = urllib.parse.urlsplit(self.path)
            p = url.path
            if p.startswith("/cam/"):
                key, _, rest = p[5:].partition("/")
                cam = self.server.hub.get(urllib.parse.unquote(key))
                if not cam:
                    return self.send_error_json(404, "no camera %r" % key)
                return self.camera_route(cam, rest, url.query)
            if p == UPLOAD_PATH:
                if self.command != "POST":
                    return self.send_error_json(405, "use POST")
                return self.upload()
            if p.startswith("/hub/api/"):
                return self.hub_api(p[9:], url.query)
            if self.command in ("GET", "HEAD"):
                if p in STATIC:
                    f, ctype = STATIC[p]
                    with open(os.path.join(HERE, f), "rb") as fh:
                        return self.send_bytes(200, fh.read(), ctype, {"Content-Security-Policy": CSP} if f.endswith(".html") else None)
                if p == "/bitwrench.js":
                    with open(BITWRENCH, "rb") as fh:
                        return self.send_bytes(200, fh.read(), "text/javascript; charset=utf-8")
                if p == "/logo.svg":
                    with open(LOGO, "rb") as fh:
                        return self.send_bytes(200, fh.read(), "image/svg+xml")
            self.send_error_json(404, "not found: " + p)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as e:   # noqa: BLE001
            log("error:", self.command, self.path.split("?")[0], e)
            try:
                self.send_error_json(500, str(e))
            except OSError:
                self.close_connection = True

    # ---- uploads from cameras (the camera's `post` command) ----

    def upload(self):
        """Saves the body as files_dir/<camera>/uploads/<name>, never over another file."""
        try:
            n = int(self.headers.get("Content-Length") or -1)
        except ValueError:
            n = -1
        if n < 0:
            return self.send_error_json(411, "send a Content-Length")
        if n > UPLOAD_MAX:
            self.close_connection = True
            return self.send_error_json(413, "larger than %d bytes" % UPLOAD_MAX)
        hub = self.server.hub
        client = self.client_address[0]
        known = [c for c in hub.all() if c.addr == client]   # the folder pull uses, for a camera we know
        folder = slug(known[0].key if known else self.headers.get("X-Pixelbrat-Camera") or client)
        rel, path = upload_target(hub.files_dir, folder, self.headers.get("X-File-Name"),
                                  self.headers.get("Content-Type"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        part = path + ".part"
        left = n
        try:
            with open(part, "wb") as fh:
                while left > 0:
                    chunk = self.rfile.read(min(65536, left))
                    if not chunk:
                        raise ConnectionError("the upload stopped after %d of %d bytes" % (n - left, n))
                    fh.write(chunk)
                    left -= len(chunk)
            with UPLOAD_LOCK:
                path = free_name(path)
                os.replace(part, path)
        except Exception:
            if os.path.exists(part):
                os.remove(part)
            raise
        rel = os.path.relpath(path, os.path.realpath(hub.files_dir))
        log("upload: %s from %s (%s), %d bytes" % (rel, folder, client, n))
        return self.send_json(201, {"ok": True, "path": rel, "bytes": n})

    # ---- the hub's own API ----

    def hub_api(self, name, query):
        hub = self.server.hub
        if self.command == "GET":
            if name == "cameras":
                return self.send_json(200, {"cameras": [c.to_json() for c in hub.all()],
                                            "files": hub.files_dir, "time_ms": now_ms(),
                                            "jobs": {k: v for k, v in hub.jobs.items()}})
            if name == "jobs":
                return self.send_json(200, {"jobs": hub.jobs})
            return self.send_error_json(404, "not found")
        if self.command != "POST":
            return self.send_error_json(405, "use GET or POST")
        try:
            body = json.loads(self._body().decode() or "{}")
        except ValueError:
            return self.send_error_json(400, "invalid JSON")
        if not isinstance(body, dict):
            return self.send_error_json(400, "send a JSON object")
        try:
            cams = hub.select(body.get("cameras")) if body.get("cameras") else None
        except KeyError as e:
            return self.send_error_json(404, str(e.args[0]))
        try:
            if name == "discover":
                return self.send_json(200, {"ok": True, "job": hub.run_job("discover", lambda: [c.key for c in hub.discover()])})
            if name == "sync":
                return self.send_json(200, {"ok": True, "cameras": hub.sync_clocks(cams, force=bool(body.get("force")))})
            if name == "snap":
                return self.send_json(200, {"ok": True, "cameras": hub.snap_all(cams, save_on_card=bool(body.get("save")))})
            if name == "timelapse":
                r = hub.timelapse(body.get("action", "start"), cams, interval_s=float(body.get("interval_s", 5)),
                                  count=int(body.get("count", 0)), duration_s=int(body.get("duration_s", 0)),
                                  align=bool(body.get("align", True)), delay_s=float(body["delay_s"]) if body.get("delay_s") else None)
                return self.send_json(200, {"ok": True, "result": r})
            if name == "match":
                if not body.get("from"):
                    return self.send_error_json(400, 'send {"from": "<camera>", "cameras": [...]}')
                return self.send_json(200, dict(hub.match(body["from"], body.get("cameras")), ok=True))
            if name == "pull":
                return self.send_json(200, {"ok": True, "job": hub.run_job("pull", lambda: hub.pull(cams))})
        except KeyError as e:
            return self.send_error_json(404, str(e.args[0]))
        except (ValueError, PixelbratError) as e:
            return self.send_error_json(400, str(e))
        return self.send_error_json(404, "not found")

    # ---- a camera through the hub ----

    def camera_route(self, cam, rest, query):
        if rest in ("stream", "frame.jpg") and self.command in ("GET", "HEAD"):
            if cam.relay is None:
                cam.relay = StreamRelay(cam, self.server.hub.stream_fps)
            if rest == "stream":
                return self.relay_stream(cam.relay)
            q = urllib.parse.parse_qs(query)
            after = int((q.get("after") or ["0"])[0] or 0)
            seq, jpeg, hdr = cam.relay.wait(after, 8)
            if jpeg is None:
                return self.send_error_json(503 if cam.relay.error else 504, cam.relay.error or "no frame yet")
            extra = {"X-Hub-Seq": str(seq)}
            extra.update({k.title(): v for k, v in hdr.items()})
            return self.send_bytes(200, jpeg, "image/jpeg", extra)
        if not PROXY_PATH.match(rest) or ".." in rest.split("/"):
            return self.send_error_json(404, "not proxied: /" + rest)
        if self.command not in ("GET", "HEAD", "POST", "DELETE"):
            return self.send_error_json(405, "method not allowed")
        self.proxy(cam, "/" + rest + ("?" + query if query else ""), rest)

    def _client_gone(self):
        try:
            r, _, _ = select.select([self.connection], [], [], 0)
            return bool(r) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def relay_stream(self, relay):
        with relay.cond:
            relay.viewers += 1
        try:
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=pixelbratframe")
            self.send_header("Connection", "close")
            self._common()
            self.end_headers()
            self.close_connection = True
            seq = 0
            while True:
                seq, jpeg, hdr = relay.wait(seq, 15)
                if jpeg is None:   # no frames: notice a browser that left, as no write will
                    if self._client_gone():
                        break
                    continue
                head = "--pixelbratframe\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n" % len(jpeg)
                for k, v in hdr.items():
                    head += "%s: %s\r\n" % (header_value(k.title()), header_value(v))
                self.wfile.write(head.encode() + b"\r\n" + jpeg + b"\r\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass   # the browser left
        finally:
            with relay.cond:
                relay.viewers -= 1

    def proxy(self, cam, path, rest):
        host, port = split_host(cam.host)
        body = self._body(1024 * 1024) if self.command in ("POST", "DELETE") else None
        headers = dict(cam.auth_headers())
        for h in ("Content-Type", "Accept", "Range"):
            if self.headers.get(h):
                headers[h] = self.headers[h]
        streaming = rest == "api/events"
        conn = http.client.HTTPConnection(host, port, timeout=60 if streaming else 20)
        try:
            try:
                conn.request(self.command, path, body=body, headers=headers)
                up = conn.getresponse()
            except (OSError, http.client.HTTPException) as e:
                cam.error = "cannot reach %s: %s" % (cam.host, e)
                return self.send_error_json(502, cam.error)
            if rest == "api/stream" and up.status == 200:   # the browser watches through the hub, with no token
                try:
                    j = json.loads(up.read().decode())
                    j["url"] = "/cam/%s/stream" % urllib.parse.quote(cam.key)
                except ValueError:
                    j = {"url": "/cam/%s/stream" % urllib.parse.quote(cam.key)}
                return self.send_json(200, j)
            self.send_response(up.status)
            for h in PASS_HEADERS:
                v = up.getheader(h)
                if v:
                    self.send_header(h, header_value(v))
            if up.status == 401:
                self.send_header("X-Hub-Note", "the hub has no (or a wrong) password for this camera")
            length = up.getheader("Content-Length")
            if length is not None and length.strip().isdigit() and not streaming:
                self.send_header("Content-Length", length.strip())
            else:
                self.send_header("Connection", "close")
                self.close_connection = True
            self._common()
            self.end_headers()
            if self.command == "HEAD":
                return
            while True:   # chunk by chunk, as it comes: events and big files are never held here
                chunk = up.read1(65536) if hasattr(up, "read1") else up.read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                if streaming:
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except socket.timeout:
            self.close_connection = True
        finally:
            conn.close()


def make_server(hub, listen="127.0.0.1", port=DEFAULT_PORT, password=None, no_auth=False, allow_hosts=()):
    """The hub's web server (not started). Refuses to listen beyond this computer without a password."""
    if not is_loopback(listen) and not password and not no_auth:
        raise SystemExit("listening on %s shares every camera on your network: set a hub password "
                         "(--hub-password, PIXELBRAT_HUB_PASSWORD or \"hub_password\" in the config), "
                         "or pass --no-auth if you really mean it" % listen)
    return HubServer((listen, port), hub, password, allow_hosts)


def background(fn, every_s, name):
    def loop():
        while True:
            time.sleep(every_s)
            try:
                fn()
            except Exception as e:   # noqa: BLE001
                log("%s: %s" % (name, e))
    threading.Thread(target=loop, daemon=True, name=name).start()


# =====================================================================================
# Bluetooth (optional: needs bleak)
# =====================================================================================

BLE_SETUP = "b7e10001-3c4d-4e8a-9f21-7069786c6272"
BLE_SSID = "b7e10002-3c4d-4e8a-9f21-7069786c6272"
BLE_PASS = "b7e10003-3c4d-4e8a-9f21-7069786c6272"
BLE_CMD = "b7e10004-3c4d-4e8a-9f21-7069786c6272"
BLE_STATUS = "b7e10005-3c4d-4e8a-9f21-7069786c6272"
BLE_PHOTO = "b7e10007-3c4d-4e8a-9f21-7069786c6272"
BLE_CTRL = "b7e10008-3c4d-4e8a-9f21-7069786c6272"
BLE_INFO = "b7e10009-3c4d-4e8a-9f21-7069786c6272"
BLE_DATA = "b7e1000a-3c4d-4e8a-9f21-7069786c6272"
BLEAK_PIN = "bleak==3.1.0"


class PhotoAssembler:
    """A photo over Bluetooth put back together (as docs/js/blephoto.js): each data notification is a
    4-byte little-endian offset and then bytes of the JPEG; pieces may be lost or repeated."""

    def __init__(self, size, crc):
        self.size, self.crc = int(size), int(crc) & 0xFFFFFFFF
        self.bytes = bytearray(self.size)
        self.got = bytearray(self.size)
        self.count = 0
        self.packets = 0

    def add(self, packet):
        packet = bytes(packet)
        if len(packet) < 5:
            return False
        off = struct.unpack("<I", packet[:4])[0]
        data = packet[4:]
        if off + len(data) > self.size:
            return False
        self.bytes[off:off + len(data)] = data
        new = len(data) - self.got[off:off + len(data)].count(1)
        self.got[off:off + len(data)] = b"\x01" * len(data)
        self.count += new
        self.packets += 1
        return True

    def missing(self, limit=None):
        out, i = [], 0
        while i < self.size and (limit is None or len(out) < limit):
            if self.got[i]:
                j = self.got.find(0, i)
                if j < 0:
                    break
                i = j
                continue
            j = self.got.find(1, i)
            j = self.size if j < 0 else j
            out.append((i, j - i))
            i = j
        return out

    def complete(self):
        return self.count == self.size

    def ok(self):
        return self.complete() and (zlib.crc32(bytes(self.bytes)) & 0xFFFFFFFF) == self.crc


def _bleak():
    try:
        import bleak  # noqa: PLC0415 - optional, imported only for Bluetooth commands
        return bleak
    except ImportError:
        raise SystemExit("Bluetooth needs the bleak package (hbldh/bleak, MIT):\n    pip install %s\n"
                         "The rest of the hub needs only Python's standard library." % BLEAK_PIN) from None


async def _ble_find(bleak, target, timeout=8.0):
    if re.match(r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$|^[0-9A-Fa-f-]{36}$", target):
        dev = await bleak.BleakScanner.find_device_by_address(target, timeout=timeout)
    else:
        dev = await bleak.BleakScanner.find_device_by_filter(lambda d, ad: (d.name or ad.local_name or "") == target, timeout=timeout)
    if not dev:
        raise SystemExit("no Bluetooth camera %r in range (try: ble scan; Bluetooth on the camera: ble open, or hold BOOT 3 s)" % target)
    return dev


async def ble_scan(timeout=6.0):
    bleak = _bleak()
    found = await bleak.BleakScanner.discover(timeout=timeout, return_adv=True)
    out = []
    for dev, ad in found.values():
        name = ad.local_name or dev.name or ""
        if BLE_SETUP in [u.lower() for u in ad.service_uuids] or name.startswith("pixelbrat"):
            out.append({"name": name, "address": dev.address, "rssi": ad.rssi})
    return sorted(out, key=lambda d: -(d["rssi"] or -999))


async def ble_snap(target, out_path, password=None):
    import asyncio  # noqa: PLC0415
    bleak = _bleak()
    dev = await _ble_find(bleak, target)
    async with bleak.BleakClient(dev) as client:
        infos = asyncio.Queue()
        job = {"asm": None, "early": []}

        async def read_info():
            try:   # a notification can be cut to the MTU: read the whole value
                infos.put_nowait(json.loads(bytes(await client.read_gatt_char(BLE_INFO)).decode()))
            except Exception as e:   # noqa: BLE001
                debug("ble info:", e)

        def on_info(_ch, data):
            try:   # the state at that moment; a notification cut to the MTU is read whole instead
                infos.put_nowait(json.loads(bytes(data).decode()))
            except ValueError:
                asyncio.ensure_future(read_info())

        def on_data(_ch, data):
            if job["asm"] is None:
                job["early"].append(bytes(data))
            else:
                job["asm"].add(data)

        async def next_info(states, timeout=15):
            end = time.time() + timeout
            while True:
                left = end - time.time()
                if left <= 0:
                    raise SystemExit("the camera did not answer")
                i = await asyncio.wait_for(infos.get(), left)
                if i.get("state") in states or i.get("state") == "error":
                    return i

        async def ctrl(text):
            await client.write_gatt_char(BLE_CTRL, text.encode(), response=True)

        await client.start_notify(BLE_DATA, on_data)
        await client.start_notify(BLE_INFO, on_info)
        t0 = time.time()
        if password:
            await ctrl("auth " + password)
            a = await next_info(["ready"])
            if a.get("state") == "error":
                raise SystemExit("Bluetooth photo: " + a.get("error", "wrong password"))
        await ctrl("snap")
        info = await next_info(["sending", "sent"])   # a small photo may be sent before we hear "sending"
        if info.get("state") == "error":
            raise SystemExit("Bluetooth photo: %s%s" % (info.get("error"), " (pass --password or set PIXELBRAT_PASSWORD)" if "password" in info.get("error", "") else ""))
        asm = PhotoAssembler(info["size"], info["crc"])
        for p in job["early"]:
            asm.add(p)
        job["asm"] = asm
        done = info if info.get("state") == "sent" else await next_info(["sent"], 120)
        if done.get("state") == "error":
            raise SystemExit("Bluetooth photo: " + done.get("error", ""))
        for _ in range(6):
            if asm.complete():
                break
            off, n = asm.missing(1)[0]
            await ctrl("resend %d %d" % (off, n))
            r = await next_info(["sent"], 30)
            if r.get("state") == "error":
                raise SystemExit("Bluetooth photo: " + r.get("error", ""))
        if not asm.complete():
            raise SystemExit("pieces still missing after retries; try again closer to the camera")
        if not asm.ok():
            raise SystemExit("the photo arrived damaged (CRC mismatch); try again")
        with open(out_path, "wb") as f:
            f.write(bytes(asm.bytes))
        secs = time.time() - t0
        return {"path": out_path, "bytes": asm.size, "width": info.get("width"), "height": info.get("height"), "seconds": round(secs, 1)}


async def ble_wifi(target, ssid, wifi_password):
    import asyncio  # noqa: PLC0415
    bleak = _bleak()
    dev = await _ble_find(bleak, target)
    async with bleak.BleakClient(dev) as client:
        await client.write_gatt_char(BLE_SSID, ssid.encode(), response=True)
        await client.write_gatt_char(BLE_PASS, wifi_password.encode(), response=True)
        await client.write_gatt_char(BLE_CMD, b"connect", response=True)
        last = None
        for _ in range(40):
            await asyncio.sleep(1)
            st = json.loads(bytes(await client.read_gatt_char(BLE_STATUS)).decode())
            if st.get("refused"):
                raise SystemExit("the camera refused: its setup window is closed. Open it with `ble open` on a console, "
                                 "or hold BOOT for 3 seconds, then try again within 5 minutes")
            line = "%s %s %s" % (st.get("state"), st.get("ssid", ""), st.get("ip", ""))
            if line != last:
                print(" ", line.strip(), flush=True)
                last = line
            if st.get("state") == "connected" and st.get("ip"):
                return st
        raise SystemExit("not connected after 40 s%s" % ((": " + st.get("why")) if st.get("why") else ""))


# =====================================================================================
# Command line
# =====================================================================================

def fmt_bytes(n):
    if n is None:
        return "?"
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return ("%d %s" % (n, unit)) if unit == "B" else ("%.1f %s" % (n, unit))
        n /= 1024.0


def build_hub(a, cfg):
    return Hub(config=cfg, cameras=a.camera or [], password=a.password, mdns=not a.no_mdns, peers=not a.no_peers,
               mdns_timeout=a.mdns_timeout, files_dir=a.files, stream_fps=getattr(a, "stream_fps", 0))


def print_results(rows, fmt):
    bad = 0
    for r in rows:
        if r.get("ok") is False or r.get("error"):
            bad += 1
            print("  %-20s error: %s" % (r.get("name") or r.get("key"), r.get("error") or r))
        else:
            print("  %-20s %s" % (r.get("name") or r.get("key"), fmt(r)))
    return 1 if bad else 0


def cmd_list(hub, a):
    cams = hub.discover()
    hub.poll_all()
    if a.json:
        print(json.dumps([c.to_json() for c in cams], indent=2))
        return 0
    if not cams:
        print("no cameras found. Add some to %s, pass --camera <address>, or check they are on this network." % (a.config or DEFAULT_CONFIG))
        return 1
    print("%-16s %-22s %-7s %-8s %-10s %s" % ("key", "address", "source", "firmware", "fps", "state"))
    for c in cams:
        j = c.to_json()
        state = "offline: " + c.error if c.error else ", ".join(
            x for x in ["recording" if j["record"]["active"] else "", "timelapse %d shots" % j["timelapse"]["shots"] if j["timelapse"]["active"] else "",
                        "SD %s free" % fmt_bytes(j["storage"]["free_bytes"]) if j["storage"]["mounted"] else "no SD"] if x)
        print("%-16s %-22s %-7s %-8s %-10s %s" % (c.key, c.host, c.source, j["firmware"] or "?", j["fps"] if j["fps"] is not None else "-", state))
    return 0


def cmd_sync(hub, a):
    res = hub.sync_clocks(force=a.force, threshold_ms=a.threshold)

    def f(r):
        if r.get("note"):
            return r["note"]
        b = "not set" if r.get("before_ms") is None else "%+.0f ms" % r["before_ms"]
        return "was %s, now %+.0f ms (± %.0f ms)%s" % (b, r.get("after_ms") or 0, r.get("error_ms") or 0, " (set)" if r.get("set_clock") else "")
    return print_results(res, f)


def cmd_snap(hub, a):
    res = hub.snap_all(hub.select(a.cameras) if a.cameras else None, save_on_card=a.save)
    code = print_results(res, lambda r: "%s, %s%s" % (r["path"], fmt_bytes(r["bytes"]), (", card " + r["saved"]) if r.get("saved") else ""))
    stamps = [r["epoch_ms"] for r in res if r.get("epoch_ms")]
    if len(stamps) > 1:
        print("  capture times spread over %.0f ms" % (max(stamps) - min(stamps)))
    return code


def cmd_timelapse(hub, a):
    cams = hub.select(a.cameras) if a.cameras else None
    if a.action == "start":
        r = hub.timelapse("start", cams, interval_s=a.interval, count=a.count, duration_s=a.duration,
                          align=not a.no_align, delay_s=a.at, sync=not a.no_sync)
        if r["clocks"]:
            print("clocks:")
            print_results(r["clocks"], lambda x: "%+.0f ms (± %.0f)" % (x.get("after_ms") or 0, x.get("error_ms") or 0) if x.get("after_ms") is not None else (x.get("note") or "?"))
        print("timelapse %s:" % json.dumps(r["body"]))
        return print_results(r["cameras"], lambda x: "started%s%s" % (
            (", first photo at " + time.strftime("%H:%M:%S", time.localtime(x["first_at_ms"] / 1000)) + ".%03d" % (x["first_at_ms"] % 1000)) if x.get("first_at_ms") else "",
            (" in " + x["dir"]) if x.get("dir") else ""))
    if a.action == "stop":
        return print_results(hub.timelapse("stop", cams), lambda x: "stopped, %s shots" % (x.get("timelapse") or {}).get("shots", "?"))
    return print_results(hub.timelapse("status", cams), lambda x: "%s, %s shots, next in %s ms" % (
        "running" if x.get("active") else "idle", x.get("shots"), x.get("next_in_ms")))


def cmd_pull(hub, a):
    def once():
        res = hub.pull(hub.select(a.cameras) if a.cameras else None)
        return print_results(res, lambda r: "%d new (%s), %d already here%s -> %s" % (
            r["new"], fmt_bytes(r["bytes"]), r["same"], (", %d skipped" % len(r["skipped"])) if r["skipped"] else "", r["folder"]))
    code = once()
    while a.every:
        time.sleep(a.every * 60)
        hub.discover()
        code = once()
    return code


def cmd_match(hub, a):
    r = hub.match(a.source, a.targets or None)
    print("settings of %s:" % r["from"])
    return print_results(r["cameras"], lambda x: ("changed " + ", ".join(x["changed"]) if x["changed"] else "already the same") +
                         (("; errors: " + json.dumps(x["errors"])) if x.get("errors") else "") +
                         (("; not on this camera: " + ", ".join(x["skipped"])) if x.get("skipped") else ""))


def cmd_serve(hub, a, cfg):
    listen = a.listen or cfg.get("listen") or "127.0.0.1"
    port = a.port or cfg.get("port") or DEFAULT_PORT
    hub_pw = a.hub_password or os.environ.get("PIXELBRAT_HUB_PASSWORD") or cfg.get("hub_password")
    if not os.path.exists(BITWRENCH):
        raise SystemExit("cannot find %s: run the hub from a Pixelbrat checkout" % BITWRENCH)
    srv = make_server(hub, listen, port, hub_pw, a.no_auth, a.allow_host or cfg.get("allow_hosts") or ())
    hub.discover()
    hub.poll_all()
    sync_every = a.sync_every if a.sync_every is not None else cfg.get("sync_every_min", 10)
    pull_every = a.pull_every if a.pull_every is not None else cfg.get("pull_every_min", 0)
    if sync_every:
        hub.run_job("sync", hub.sync_clocks)
        background(lambda: hub.run_job("sync", hub.sync_clocks), sync_every * 60, "sync")
    if pull_every:
        background(lambda: hub.run_job("pull", hub.pull), pull_every * 60, "pull")
    background(hub.poll_all, a.poll, "poll")
    background(hub.discover, 60, "discover")
    shown = "localhost" if is_loopback(listen) else (socket.gethostname() if listen in ("0.0.0.0", "::") else listen)
    log("Pixelbrat hub: %d camera(s) at http://%s:%d/%s" % (len(hub.cameras), shown, srv.server_address[1],
                                                         "" if hub_pw else ("  (no hub password: anyone who can reach this port controls the cameras)" if not is_loopback(listen) else "")))
    for c in hub.cameras.values():
        log("  %-16s %-22s %s%s" % (c.key, c.host, c.source, ("  " + c.error) if c.error else ""))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


def cmd_ble(a):
    import asyncio  # noqa: PLC0415
    if a.ble_cmd == "scan":
        found = asyncio.run(ble_scan(a.timeout))
        if not found:
            print("no Pixelbrat cameras advertising. Bluetooth is on when WiFi is not set up, after `ble open`, or holding BOOT 3 s.")
            return 1
        for d in found:
            print("%-24s %-40s %s dBm" % (d["name"], d["address"], d["rssi"]))
        return 0
    if a.ble_cmd == "snap":
        out = a.out or time.strftime("pixelbrat-ble-%Y%m%d-%H%M%S.jpg")
        r = asyncio.run(ble_snap(a.target, out, a.password or os.environ.get("PIXELBRAT_PASSWORD")))
        print("%s: %dx%s, %s in %.1f s, checked" % (r["path"], r["width"] or 0, r["height"] or "?", fmt_bytes(r["bytes"]), r["seconds"]))
        return 0
    if a.ble_cmd == "wifi":
        _bleak()
        pw = getpass.getpass("WiFi password for %s (not shown): " % a.ssid)
        st = asyncio.run(ble_wifi(a.target, a.ssid, pw))
        print("connected: http://%s/ (%s)" % (st.get("ip"), st.get("host") or ""))
        return 0
    return 2


def parser():
    ap = argparse.ArgumentParser(prog="pixelbrat_hub.py", description="Reach and control all your Pixelbrat cameras at once.",
                                 epilog="Cameras come from the config file, --camera, mDNS and each camera's /api/peers. "
                                        "Camera passwords: the config file, or PIXELBRAT_PASSWORD. See tools/hub/README.md.")
    def common(p, top):
        """The options every command takes, before or after the command's name."""
        d = (lambda v: v) if top else (lambda v: argparse.SUPPRESS)
        p.add_argument("--config", default=d(DEFAULT_CONFIG), help="JSON config file (default %s)" % DEFAULT_CONFIG)
        p.add_argument("-c", "--camera", action="append", default=d(None), metavar="[NAME=]HOST", help="a camera by address (repeatable)")
        p.add_argument("--password", default=d(None), help=argparse.SUPPRESS)   # visible in ps: prefer PIXELBRAT_PASSWORD
        p.add_argument("--no-mdns", action="store_true", default=d(False), help="do not look for cameras with mDNS")
        p.add_argument("--no-peers", action="store_true", default=d(False), help="do not ask cameras for the cameras they see")
        p.add_argument("--mdns-timeout", type=float, default=d(2.0), metavar="S", help="how long to listen for mDNS answers (default 2)")
        p.add_argument("--files", default=d(None), metavar="DIR", help="where photos and pulled files go (default ./%s)" % DEFAULT_FILES)
        p.add_argument("-v", "--verbose", action="store_true", default=d(False), help="log requests and background work")

    common(ap, True)
    sub = ap.add_subparsers(dest="cmd", metavar="command")
    sub.required = True
    _add = sub.add_parser

    def add_parser(*args, **kw):
        p = _add(*args, **kw)
        common(p, False)
        return p
    sub.add_parser = add_parser

    p = sub.add_parser("list", help="find cameras and show their state")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("serve", help="the multiview web page and the camera proxy")
    p.add_argument("--listen", metavar="ADDR", help="address to listen on (default 127.0.0.1; 0.0.0.0 for your network)")
    p.add_argument("--port", type=int, help="port (default %d)" % DEFAULT_PORT)
    p.add_argument("--hub-password", help=argparse.SUPPRESS)   # prefer PIXELBRAT_HUB_PASSWORD or the config
    p.add_argument("--no-auth", action="store_true", help="share on the network without a hub password (not recommended)")
    p.add_argument("--allow-host", action="append", metavar="NAME", help="another host name the page may be opened by")
    p.add_argument("--sync-every", type=float, metavar="MIN", help="sync clocks every MIN minutes (default 10; 0 off)")
    p.add_argument("--pull-every", type=float, metavar="MIN", help="pull new files every MIN minutes (default 0, off)")
    p.add_argument("--poll", type=float, default=2.0, metavar="S", help="status poll interval (default 2 s)")
    p.add_argument("--stream-fps", type=float, default=0, metavar="N", help="cap each camera's stream to the hub")

    p = sub.add_parser("sync", help="measure and set every camera's clock")
    p.add_argument("--force", action="store_true", help="set even when within the threshold")
    p.add_argument("--threshold", type=float, default=20, metavar="MS", help="set clocks off by more than this (default 20 ms)")

    p = sub.add_parser("snap", help="a photo from every camera, saved under --files")
    p.add_argument("cameras", nargs="*", help="camera keys or names (default: all)")
    p.add_argument("--save", action="store_true", help="also save on each camera's SD card")

    p = sub.add_parser("timelapse", help="start, stop or show a timelapse on every camera")
    p.add_argument("action", choices=["start", "stop", "status"])
    p.add_argument("cameras", nargs="*", help="camera keys or names (default: all)")
    p.add_argument("--interval", type=float, default=5, metavar="S", help="seconds between photos (default 5)")
    p.add_argument("--count", type=int, default=0, help="photos to take (0: no limit)")
    p.add_argument("--duration", type=int, default=0, metavar="S", help="stop after S seconds (0: no limit)")
    p.add_argument("--at", type=float, metavar="S", help="first photo S seconds from now on every camera (instead of aligning)")
    p.add_argument("--no-align", action="store_true", help="start each camera at once, not on a multiple of the interval")
    p.add_argument("--no-sync", action="store_true", help="do not sync clocks first")

    p = sub.add_parser("pull", help="mirror new files from every SD card under --files")
    p.add_argument("cameras", nargs="*", help="camera keys or names (default: all)")
    p.add_argument("--every", type=float, default=0, metavar="MIN", help="keep going, every MIN minutes")

    p = sub.add_parser("match", help="copy one camera's settings to the others")
    p.add_argument("source", help="the camera to copy from")
    p.add_argument("targets", nargs="*", help="cameras to change (default: all the others)")

    p = sub.add_parser("ble", help="Bluetooth: scan, a photo, WiFi setup (needs: pip install %s)" % BLEAK_PIN)
    bs = p.add_subparsers(dest="ble_cmd", metavar="scan|snap|wifi")
    bs.required = True
    q = bs.add_parser("scan", help="list Pixelbrat cameras advertising")
    q.add_argument("--timeout", type=float, default=6)
    q = bs.add_parser("snap", help="a photo over Bluetooth")
    q.add_argument("target", help="camera name or Bluetooth address")
    q.add_argument("out", nargs="?", help="file to write (default pixelbrat-ble-<time>.jpg)")
    q.add_argument("--password", help=argparse.SUPPRESS)
    q = bs.add_parser("wifi", help="join a WiFi network (asks for its password)")
    q.add_argument("target", help="camera name or Bluetooth address")
    q.add_argument("ssid")
    return ap


def main(argv=None):
    global VERBOSE
    a = parser().parse_args(argv)
    VERBOSE = a.verbose
    if a.cmd == "ble":
        try:
            return cmd_ble(a)
        except KeyboardInterrupt:
            return 130
    try:
        cfg = load_config(a.config)
    except (ValueError, OSError) as e:
        print("error: config %s: %s" % (a.config, e), file=sys.stderr)
        return 2
    hub = build_hub(a, cfg)
    try:
        if a.cmd == "list":
            return cmd_list(hub, a)
        if a.cmd == "serve":
            return cmd_serve(hub, a, cfg)
        if not hub.discover():
            print("no cameras found: add them to %s or pass --camera <address>" % a.config, file=sys.stderr)
            return 1
        return {"sync": cmd_sync, "snap": cmd_snap, "timelapse": cmd_timelapse, "pull": cmd_pull, "match": cmd_match}[a.cmd](hub, a)
    except (PixelbratError, KeyError, ValueError) as e:
        print("error:", e.args[0] if isinstance(e, KeyError) else e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
