"""tools/hub/pixelbrat_hub.py: the pure parts (clock math, timelapse body, settings match, path safety,
mDNS parsing, Bluetooth photo reassembly) and the hub against two mock cameras (tools/mock_device.js):
discovery, the proxy and stream with the password added by the hub, clock sync, timelapse, pull, match,
and the hub's own access rules (Host, password, Origin)."""
import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zlib

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "tools", "hub"))
import pixelbrat_hub as hubmod  # noqa: E402

MOCK = """
const { createMock } = require(process.argv[1]);
const m = createMock({ port: 0, streamPort: 0, password: process.argv[2] || '', peers: JSON.parse(process.argv[3] || '[]') });
m.listen().then(a => console.log(JSON.stringify(a)));
"""
PASSWORD = "garden-secret"


def start_mock(password="", peers=()):
    p = subprocess.Popen(["node", "-e", MOCK, os.path.join(ROOT, "tools", "mock_device.js"), password, json.dumps(list(peers))],
                         stdout=subprocess.PIPE, text=True)
    ports = json.loads(p.stdout.readline())
    return p, "127.0.0.1:%d" % ports["port"]


def request(url, method="GET", body=None, headers=None, timeout=10):
    """(status, headers, bytes) without raising on HTTP errors."""
    data = json.dumps(body).encode() if body is not None else None
    h = dict(headers or {})
    if body is not None:
        h.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


# =====================================================================================
# Pure functions
# =====================================================================================

class ClockMath(unittest.TestCase):
    def test_offset_uses_the_shortest_round_trip(self):
        # camera 1000 ms ahead; the second sample has the tightest round trip
        samples = [(0, 1000 + 40, 100), (200, 1200 + 6, 210), (300, 1300 + 30, 360)]
        r = hubmod.offset_from_samples(samples)
        self.assertTrue(r["set"])
        self.assertEqual(r["rtt_ms"], 10)
        self.assertEqual(r["offset_ms"], 1206 - 205)
        self.assertEqual(r["error_ms"], 5)

    def test_clock_not_set(self):
        r = hubmod.offset_from_samples([(0, None, 10), (20, None, 25)])
        self.assertFalse(r["set"])
        self.assertIsNone(r["offset_ms"])
        self.assertEqual(r["rtt_ms"], 5)

    def test_camera_behind(self):
        r = hubmod.offset_from_samples([(10000, 9000.0, 10020)])
        self.assertEqual(r["offset_ms"], -1010)


class TimelapseBody(unittest.TestCase):
    def test_aligned(self):
        self.assertEqual(hubmod.timelapse_body(10, count=5, duration_s=60),
                         {"action": "start", "interval_ms": 10000, "count": 5, "duration_s": 60, "align": True})

    def test_at_ms_instead_of_align(self):
        b = hubmod.timelapse_body(2.5, at_ms=1765800060000.4)
        self.assertEqual(b["at_ms"], 1765800060000)
        self.assertEqual(b["interval_ms"], 2500)
        self.assertNotIn("align", b)

    def test_interval_too_short(self):
        with self.assertRaises(ValueError):
            hubmod.timelapse_body(0.1)


class MatchBody(unittest.TestCase):
    def doc(self, res, fps, controls, unsupported=()):
        return {"resolution": {"name": res}, "still_resolution": {"name": "UXGA"}, "fps_target": fps,
                "controls": [dict(name=n, value=v, min=0, max=mx) for n, v, mx in controls], "unsupported": list(unsupported)}

    def test_copies_what_differs_and_skips_what_does_not_fit(self):
        src = self.doc("SVGA", 10, [("quality", 30, 63), ("brightness", 1, 2), ("aec_value", 900, 1200), ("same", 3, 9)])
        dst = self.doc("QVGA", 15, [("quality", 12, 63), ("brightness", 1, 2), ("aec_value", 100, 800), ("same", 3, 9)], ["denoise"])
        src["controls"].append({"name": "denoise", "value": 1})
        body, skipped = hubmod.match_body(src, dst)
        self.assertEqual(body, {"resolution": "SVGA", "fps": 10, "quality": 30})
        self.assertEqual(sorted(skipped), ["aec_value", "denoise"])

    def test_nothing_to_do(self):
        d = self.doc("QVGA", 15, [("quality", 12, 63)])
        self.assertEqual(hubmod.match_body(d, d), ({}, []))


class PathSafety(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)

    def test_normal_paths_stay_inside(self):
        p = hubmod.safe_local_path(self.root, "/timelapse/20261212/frame_00001.jpg")
        self.assertEqual(p, os.path.join(os.path.realpath(self.root), "timelapse", "20261212", "frame_00001.jpg"))
        self.assertTrue(hubmod.safe_local_path(self.root, "//photos//a.jpg").endswith(os.path.join("photos", "a.jpg")))

    def test_refuses_escapes(self):
        for bad in ["/../etc/passwd", "/photos/../../x", "..", "/", "", "/a/./b", "C:/Windows/x", "/a\\..\\b",
                    "/x\x00y", "/name. ", "/trailing.", "/a/\nb"]:
            with self.assertRaises(ValueError, msg=repr(bad)):
                hubmod.safe_local_path(self.root, bad)

    def test_refuses_a_symlink_out(self):
        if not hasattr(os, "symlink"):
            self.skipTest("no symlinks")
        outside = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, outside)
        os.symlink(outside, os.path.join(self.root, "videos"))
        with self.assertRaises(ValueError):
            hubmod.safe_local_path(self.root, "/videos/x.avi")


class Mdns(unittest.TestCase):
    def response(self):
        """A response as a camera sends it: PTR, then SRV/TXT/A in additional records, with name compression."""
        def name(n):
            return hubmod.dns_encode_name(n)
        pkt = struct.pack(">HHHHHH", 0, 0x8400, 0, 1, 0, 3)
        svc_off = len(pkt)
        pkt += name("_pixelbrat._tcp.local") + struct.pack(">HHIH", 12, 1, 120, 0)
        rd = bytes([7]) + b"garden1" + struct.pack(">H", 0xC000 | svc_off)   # garden1.<pointer to the service>
        pkt = pkt[:-2] + struct.pack(">H", len(rd)) + rd
        inst_off = len(pkt) - len(rd)
        ptr = struct.pack(">H", 0xC000 | inst_off)
        target = name("garden1.local")
        pkt += ptr + struct.pack(">HHIH", 33, 0x8001, 120, 6 + len(target)) + struct.pack(">HHH", 0, 0, 80) + target
        txt = b"".join(bytes([len(s)]) + s for s in [b"fw=0.1.4", b"board=xiao-esp32s3-sense", b"stream=81"])
        pkt += ptr + struct.pack(">HHIH", 16, 0x8001, 120, len(txt)) + txt
        pkt += name("garden1.local") + struct.pack(">HHIH", 1, 0x8001, 120, 4) + socket.inet_aton("192.168.1.41")
        return pkt

    def test_parse_and_resolve(self):
        recs = hubmod.dns_parse(self.response())
        found = hubmod.mdns_resolve(recs)
        self.assertEqual(found, [{"name": "garden1", "instance": "garden1._pixelbrat._tcp.local", "host": "garden1.local",
                                  "ip": "192.168.1.41", "port": 80, "txt": {"fw": "0.1.4", "board": "xiao-esp32s3-sense", "stream": "81"}}])

    def test_query_packet(self):
        q = hubmod.dns_query([("_pixelbrat._tcp.local", hubmod.T_PTR)])
        self.assertEqual(struct.unpack(">HHHHHH", q[:12]), (0, 0, 1, 0, 0, 0))
        self.assertTrue(q.endswith(b"\x00\x00\x0c\x80\x01"))   # PTR, QU bit, class IN

    def test_malformed_is_an_error_not_a_hang(self):
        loop = struct.pack(">HHHHHH", 0, 0, 0, 1, 0, 0) + b"\xc0\x0c"   # a pointer to itself
        with self.assertRaises(ValueError):
            hubmod.dns_parse(loop)
        with self.assertRaises(ValueError):
            hubmod.dns_parse(self.response()[:40])


class BlePhoto(unittest.TestCase):
    def packets(self, photo, size=50):
        return [struct.pack("<I", off) + photo[off:off + size] for off in range(0, len(photo), size)]

    def test_out_of_order_duplicates_and_resend(self):
        photo = bytes(range(256)) * 3 + b"\xff\xd9"
        a = hubmod.PhotoAssembler(len(photo), zlib.crc32(photo))
        ps = self.packets(photo)
        for p in reversed(ps[:5] + ps[7:]):   # pieces 5 and 6 lost, the rest backwards
            a.add(p)
        a.add(ps[0])                          # a repeat counts once
        self.assertFalse(a.complete())
        self.assertEqual(a.missing(), [(250, 100)])
        a.add(struct.pack("<I", 250) + photo[250:350])   # resend 250 100
        self.assertTrue(a.complete())
        self.assertTrue(a.ok())

    def test_bad_packets_and_crc(self):
        photo = b"\xff\xd8" + b"x" * 98
        a = hubmod.PhotoAssembler(len(photo), zlib.crc32(photo) ^ 1)
        self.assertFalse(a.add(b"\x00\x00"))
        self.assertFalse(a.add(struct.pack("<I", 90) + b"y" * 20))   # past the end
        for p in self.packets(photo):
            a.add(p)
        self.assertTrue(a.complete())
        self.assertFalse(a.ok())


class Hosts(unittest.TestCase):
    def test_split_host(self):
        self.assertEqual(hubmod.split_host("pixelbrat.local"), ("pixelbrat.local", 80))
        self.assertEqual(hubmod.split_host("http://10.0.0.5:8080/"), ("10.0.0.5", 8080))
        self.assertEqual(hubmod.split_host("[::1]:81"), ("::1", 81))

    def test_dns_rebinding_names_are_refused(self):
        for ok in ["127.0.0.1:8090", "localhost:8090", "[::1]:8090", "192.168.1.9", "raspberrypi.local:8090"]:
            self.assertTrue(hubmod.host_allowed(ok), ok)
        for bad in ["evil.example.com:8090", "", "attacker.net"]:
            self.assertFalse(hubmod.host_allowed(bad), bad)
        self.assertTrue(hubmod.host_allowed("hub.home.arpa", ["hub.home.arpa"]))


# =====================================================================================
# The hub against two mock cameras
# =====================================================================================

class HubWithMocks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.p1, cls.h1 = start_mock(PASSWORD)   # "garden", with a password
        cls.p2, cls.h2 = start_mock()            # "door", without
        cls.tmp = tempfile.mkdtemp()
        cfg = {"cameras": {"garden": {"host": cls.h1, "password": PASSWORD}, "door": {"host": cls.h2}}}
        # the same camera again on the command line: one camera, not two
        cls.hub = hubmod.Hub(config=cfg, cameras=["again=" + cls.h2], mdns=False, peers=False, files_dir=cls.tmp)
        cls.hub.discover()
        cls.srv = hubmod.make_server(cls.hub, "127.0.0.1", 0)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = "http://127.0.0.1:%d" % cls.srv.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        for p in (cls.p1, cls.p2):
            p.terminate()
            p.wait()
            p.stdout.close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def cam(self, key):
        return self.hub.get(key)

    # ---- discovery ----

    def test_discovery_from_config_and_command_line(self):
        self.assertEqual(list(self.hub.cameras), ["garden", "door"])
        self.assertEqual(self.cam("garden").source, "config")
        self.hub.poll_all()
        self.assertTrue(self.cam("garden").to_json()["online"], self.cam("garden").error)
        self.assertTrue(self.cam("garden").to_json()["password"])

    def test_passwords_never_appear(self):
        _, _, body = request(self.base + "/hub/api/cameras")
        self.assertNotIn(PASSWORD.encode(), body)
        self.assertNotIn(PASSWORD, repr(self.cam("garden")))
        self.assertEqual(json.loads(body)["cameras"][0]["password"], True)

    def test_cli_list(self):
        import io
        from contextlib import redirect_stdout
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = hubmod.main(["list", "--json", "--no-mdns", "--no-peers", "--config", os.path.join(self.tmp, "none.json"),
                                "-c", self.h2])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(buf.getvalue())[0]["firmware"], json.loads(request("http://" + self.h2 + "/api/info")[2])["firmware"])

    # ---- the proxy ----

    def test_proxy_adds_the_camera_password(self):
        self.assertEqual(request("http://%s/api/info" % self.h1)[0], 401)   # the camera wants it
        status, _, body = request(self.base + "/cam/garden/api/info")       # the hub supplies it
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["device"], "pixelbrat")

    def test_proxy_post_and_capture(self):
        status, _, body = request(self.base + "/cam/garden/api/cli", "POST", {"cmd": "version"})
        self.assertEqual(status, 200, body)
        self.assertIn("mock", json.loads(body)["output"])
        status, h, jpeg = request(self.base + "/cam/garden/capture?fresh=1")
        self.assertEqual(status, 200)
        self.assertEqual(jpeg[:2], b"\xff\xd8")
        self.assertTrue(h.get("X-Frame-Seq"))

    def test_proxy_only_the_camera_api(self):
        for path in ["/cam/garden/", "/cam/garden/js/app.js", "/cam/garden/api/../x", "/cam/nope/api/info"]:
            self.assertEqual(request(self.base + path)[0], 404, path)

    def test_stream_url_points_at_the_hub_with_no_token(self):
        status, _, body = request(self.base + "/cam/garden/api/stream")
        j = json.loads(body)
        self.assertEqual(j["url"], "/cam/garden/stream")
        self.assertNotIn("token", body.decode())

    def test_stream_through_the_hub(self):
        r = urllib.request.urlopen(self.base + "/cam/garden/stream", timeout=10)
        self.assertTrue(r.headers["Content-Type"].startswith("multipart/x-mixed-replace"))
        n = 0
        while n < 2:
            line = r.readline()
            if not line.startswith(b"--pixelbratframe"):
                continue
            hdr = {}
            while True:
                line = r.readline().strip()
                if not line:
                    break
                k, _, v = line.decode().partition(":")
                hdr[k.lower()] = v.strip()
            jpeg = r.read(int(hdr["content-length"]))
            self.assertEqual(jpeg[:2], b"\xff\xd8")
            n += 1
        r.close()
        # the frame endpoint the page uses: the next frame after the one it has
        status, h, jpeg = request(self.base + "/cam/garden/frame.jpg?after=0")
        self.assertEqual((status, jpeg[:2]), (200, b"\xff\xd8"))
        seq = int(h["X-Hub-Seq"])
        status, h, _ = request(self.base + "/cam/garden/frame.jpg?after=%d" % seq)
        self.assertGreater(int(h["X-Hub-Seq"]), seq)

    def test_stream_relay_lets_go_when_nobody_watches(self):
        relay = hubmod.StreamRelay(self.cam("door"))
        relay.IDLE_S = 0.5
        seq, jpeg, _ = relay.wait(0, 10)
        self.assertEqual(jpeg[:2], b"\xff\xd8")
        relay.thread.join(10)
        self.assertFalse(relay.thread.is_alive())

    # ---- clocks, timelapse, settings, files ----

    def test_clock_sync(self):
        res = self.hub.sync_clocks(force=True)
        self.assertEqual([r["key"] for r in res], ["garden", "door"])
        for r in res:
            self.assertTrue(r["ok"], r)
            self.assertTrue(r["set_clock"])
            self.assertIsNotNone(r["after_ms"], "GET /api/time missing from the mock? %r" % r)
            self.assertLess(abs(r["after_ms"]), 1000)   # the mock keeps its clock in whole ms; locally it is a few ms
        self.assertIsNotNone(self.cam("door").clock)

    def test_aligned_timelapse_on_every_camera(self):
        r = self.hub.timelapse("start", interval_s=1, count=2)
        try:
            self.assertEqual(r["body"], {"action": "start", "interval_ms": 1000, "count": 2, "duration_s": 0, "align": True})
            self.assertTrue(all(c["ok"] for c in r["cameras"]), r)
            for c in self.hub.all():
                t = c.client.get("/api/timelapse")
                self.assertTrue(t["active"])
                self.assertIs(t.get("align"), True, "timelapse align missing from the mock")
                self.assertEqual(t["first_at_ms"] % 1000, 0, t)   # on a whole second
        finally:
            self.hub.timelapse("stop")

    def test_timelapse_at_the_same_instant(self):
        r = self.hub.timelapse("start", interval_s=1, count=1, delay_s=3)
        try:
            at = r["body"]["at_ms"]
            self.assertEqual({c["first_at_ms"] for c in r["cameras"]}, {at})
        finally:
            self.hub.timelapse("stop")

    def test_match_settings(self):
        garden, door = self.cam("garden"), self.cam("door")
        self.assertTrue(garden.client.post("/api/camera", {"quality": 21, "brightness": 1})["ok"])
        self.assertTrue(door.client.post("/api/camera", {"quality": 40, "brightness": 0})["ok"])
        r = self.hub.match("garden")
        self.assertEqual(r["cameras"][0]["key"], "door")
        self.assertTrue(r["cameras"][0]["ok"], r)
        values = {c["name"]: c["value"] for c in door.client.get("/api/camera")["controls"]}
        self.assertEqual((values["quality"], values["brightness"]), (21, 1))
        self.assertEqual(self.hub.match("garden")["cameras"][0]["changed"], [])   # nothing left to change

    def test_snap_all(self):
        res = self.hub.snap_all()
        self.assertEqual(len(res), 2)
        for r in res:
            self.assertTrue(r["ok"], r)
            self.assertTrue(r["path"].startswith(self.tmp))
            with open(r["path"], "rb") as f:
                self.assertEqual(f.read(2), b"\xff\xd8")

    def test_pull_mirrors_and_skips_files_already_here(self):
        door = self.cam("door")
        for _ in range(2):
            door.client.capture(save=True)
        first = hubmod.pull_camera(door, self.tmp)
        self.assertTrue(first["ok"], first)
        self.assertGreaterEqual(first["new"], 2)
        remote = [p for p, _ in hubmod.walk_files(door)]
        for p in remote:
            self.assertTrue(os.path.isfile(hubmod.safe_local_path(first["folder"], p)), p)
        again = hubmod.pull_camera(door, self.tmp)
        self.assertEqual((again["new"], again["same"]), (0, len(remote)))
        # a local copy of another size is fetched again
        local = hubmod.safe_local_path(first["folder"], remote[0])
        with open(local, "ab") as f:
            f.write(b"junk")
        third = hubmod.pull_camera(door, self.tmp)
        self.assertEqual(third["new"], 1)
        self.assertFalse([f for f in os.listdir(os.path.dirname(local)) if f.endswith(".part")])

    def test_pull_refuses_unsafe_names_from_a_camera(self):
        class Client:
            downloads = []

            def get(self, path):
                return {"record": {"active": False}}

            def list(self, path, offset, limit):
                if path == "/":
                    return {"entries": [{"name": "..", "dir": True}, {"name": "a\\..\\..\\x", "dir": False, "size": 1},
                                        {"name": "C:", "dir": True}, {"name": "ok.jpg", "dir": False, "size": 3}], "total": 4}
                return {"entries": [], "total": 0}

            def download(self, path, out):
                self.downloads.append(path)
                with open(out, "wb") as f:
                    f.write(b"abc")
        cam = hubmod.HubCamera("evil", "evil", "127.0.0.1:9")
        cam.client = Client()
        r = hubmod.pull_camera(cam, self.tmp)
        self.assertEqual(Client.downloads, ["/ok.jpg"])
        self.assertEqual(r["new"], 1)
        self.assertEqual(len(r["skipped"]), 1)   # the backslash name; ".." is never followed
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "x")))

    def test_hub_api_actions(self):
        status, _, body = request(self.base + "/hub/api/snap", "POST", {"cameras": ["door"]})
        self.assertEqual(status, 200, body)
        self.assertEqual([c["key"] for c in json.loads(body)["cameras"]], ["door"])
        self.assertEqual(request(self.base + "/hub/api/snap", "POST", {"cameras": ["nope"]})[0], 404)
        status, _, body = request(self.base + "/hub/api/match", "POST", {"from": "door"})
        self.assertEqual(status, 200, body)

    # ---- the hub's own access rules ----

    def test_origin_rules(self):
        url = self.base + "/hub/api/sync"
        self.assertEqual(request(url, "POST", {}, {"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(request(self.base + "/cam/door/api/cli", "POST", {"cmd": "version"}, {"Origin": "http://evil.example"})[0], 403)
        host = self.base[len("http://"):]
        self.assertEqual(request(self.base + "/cam/door/api/cli", "POST", {"cmd": "version"}, {"Origin": "http://" + host})[0], 200)
        self.assertEqual(request(self.base + "/hub/api/cameras", headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        # a plain form post (not JSON) is refused
        req = urllib.request.Request(url, data=b"a=b", method="POST", headers={"Content-Type": "application/x-www-form-urlencoded"})
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(e.exception.code, 415)

    def test_host_header_rule(self):
        self.assertEqual(request(self.base + "/hub/api/cameras", headers={"Host": "evil.example:8090"})[0], 403)

    def test_page_and_headers(self):
        status, h, body = request(self.base + "/")
        self.assertEqual(status, 200)
        self.assertIn(b"/hub.js", body)
        self.assertEqual(h["X-Frame-Options"], "DENY")
        self.assertIn("frame-ancestors 'none'", h["Content-Security-Policy"])
        self.assertEqual(request(self.base + "/bitwrench.js")[0], 200)
        self.assertEqual(request(self.base + "/hub.js")[0], 200)


class Peers(unittest.TestCase):
    def test_cameras_found_through_another_cameras_peers(self):
        pc, hc = start_mock()
        ip, port = hc.split(":")
        pa, ha = start_mock(peers=[{"name": "shed", "ip": ip, "port": int(port)}])
        self.addCleanup(lambda: [(p.terminate(), p.wait(), p.stdout.close()) for p in (pa, pc)])
        hub = hubmod.Hub(config={"cameras": {"porch": {"host": ha}}}, mdns=False, peers=True)
        cams = hub.discover()
        self.assertEqual([(c.key, c.source, c.host) for c in cams], [("porch", "config", ha), ("shed", "peer", hc)])
        self.assertEqual(hub.discover(), cams)   # found again: still two


class HubPassword(unittest.TestCase):
    def test_password_required_off_this_computer(self):
        hub = hubmod.Hub(mdns=False, peers=False)
        with self.assertRaises(SystemExit):
            hubmod.make_server(hub, "0.0.0.0", 0)

    def test_basic_auth(self):
        hub = hubmod.Hub(mdns=False, peers=False)
        srv = hubmod.make_server(hub, "127.0.0.1", 0, password="hub-pw")
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        url = "http://127.0.0.1:%d/hub/api/cameras" % srv.server_address[1]
        auth = lambda pw: {"Authorization": "Basic " + base64.b64encode(("x:" + pw).encode()).decode()}  # noqa: E731
        status, h, _ = request(url)
        self.assertEqual(status, 401)
        self.assertIn("Basic", h["WWW-Authenticate"])
        self.assertEqual(request(url, headers=auth("wrong"))[0], 401)
        self.assertEqual(request(url, headers=auth("hub-pw"))[0], 200)
        self.assertEqual(request("http://127.0.0.1:%d/" % srv.server_address[1], headers=auth("hub-pw"))[0], 200)


class Upload(unittest.TestCase):
    """POST /hub/upload: what a camera's `post` command sends."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        hub = hubmod.Hub(mdns=False, peers=False, files_dir=self.tmp)
        srv = hubmod.make_server(hub, "127.0.0.1", 0, password="hub-pw")
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.url = "http://127.0.0.1:%d/hub/upload" % srv.server_address[1]
        self.auth = {"Authorization": "Basic " + base64.b64encode(b"pixelbrat:hub-pw").decode()}

    def post(self, data, ctype="image/jpeg", name="20261216-101500.jpg", camera="garden", auth=True, extra=None):
        h = {"Content-Type": ctype, "X-Pixelbrat-Camera": camera, "X-File-Name": name}
        h.update(self.auth if auth else {})
        h.update(extra or {})
        req = urllib.request.Request(self.url, data=data, method="POST", headers=h)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def test_saved_under_the_camera_never_over_another_file(self):
        jpeg = b"\xff\xd8" + os.urandom(5000) + b"\xff\xd9"
        status, j = self.post(jpeg)
        self.assertEqual(status, 201, j)
        self.assertEqual(j["path"], os.path.join("garden", "uploads", "20261216-101500.jpg"))
        with open(os.path.join(self.tmp, j["path"]), "rb") as fh:
            self.assertEqual(fh.read(), jpeg)
        status, j = self.post(b"second")
        self.assertEqual(j["path"], os.path.join("garden", "uploads", "20261216-101500-1.jpg"))
        self.assertEqual(self.post(b"third")[1]["path"], os.path.join("garden", "uploads", "20261216-101500-2.jpg"))
        self.assertEqual(sorted(os.listdir(os.path.join(self.tmp, "garden", "uploads"))),
                         ["20261216-101500-1.jpg", "20261216-101500-2.jpg", "20261216-101500.jpg"])

    def test_names_cannot_leave_the_folder(self):
        for name, camera in (("../../evil.jpg", "garden"), ("x.jpg", "../.."), ("/etc/passwd", "/"), ("..\\a.jpg", "a")):
            status, j = self.post(b"x", name=name, camera=camera)
            self.assertEqual(status, 201, j)
            full = os.path.realpath(os.path.join(self.tmp, j["path"]))
            self.assertTrue(full.startswith(os.path.realpath(self.tmp) + os.sep), (name, camera, j["path"]))
            self.assertEqual(j["path"].split(os.sep)[1], "uploads")
        status, j = self.post(b"x", name="", ctype="video/x-msvideo")
        self.assertTrue(j["path"].endswith(".avi") and "upload-" in j["path"], j)

    def test_refused_without_the_password_or_as_a_form(self):
        self.assertEqual(self.post(b"x", auth=False)[0], 401)
        for t in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""):
            self.assertEqual(self.post(b"x", ctype=t)[0], 415, t)
        self.assertEqual(self.post(b"x", extra={"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(request(self.url, headers=self.auth)[0], 405)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "garden")))


class CameraHeaders(unittest.TestCase):
    """A header a camera (or something pretending to be one) folds over two lines never becomes a header of the hub's."""

    RAW = (b"HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\n Set-Cookie: hub=stolen\r\n"
           b"X-Frame-Seq: 7\r\n X-Injected: 1\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")

    def setUp(self):
        cam = socket.socket()
        cam.bind(("127.0.0.1", 0))
        cam.listen(4)
        self.addCleanup(cam.close)

        def serve():
            while True:
                try:
                    c, _ = cam.accept()
                except OSError:
                    return
                c.recv(65536)
                c.sendall(self.RAW)
                c.close()
        threading.Thread(target=serve, daemon=True).start()
        hub = hubmod.Hub(mdns=False, peers=False, files_dir=tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, hub.files_dir, True)
        self.key = hub.add("odd", "127.0.0.1:%d" % cam.getsockname()[1], None, "config").key
        srv = hubmod.make_server(hub, "127.0.0.1", 0)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.base = "http://127.0.0.1:%d" % srv.server_address[1]

    def test_folded_header_stays_one_line(self):
        status, h, body = request(self.base + "/cam/%s/capture" % self.key)
        self.assertEqual((status, body), (200, b"ok"))
        self.assertIsNone(h.get("Set-Cookie"))
        self.assertIsNone(h.get("X-Injected"))
        self.assertIn("Set-Cookie", h.get("Content-Type"))   # kept, as text inside the one header

    def test_header_value(self):
        self.assertEqual(hubmod.header_value("a\r\nX: 1\n\rb"), "a X: 1 b")
        self.assertEqual(hubmod.header_value(12), "12")


class UploadTarget(unittest.TestCase):
    def test_always_inside_the_files_folder(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        root = os.path.realpath(tmp)
        for folder, name in (("..", "../x.jpg"), ("/", "/etc/passwd"), (".", "."), ("a/../..", "..\\..\\b")):
            rel, path = hubmod.upload_target(tmp, folder, name, "image/jpeg")
            self.assertTrue(path.startswith(root + os.sep), (folder, name, path))
            self.assertEqual(os.path.join(root, rel), path)


class Bluetooth(unittest.TestCase):
    def test_without_bleak_it_says_how_to_install(self):
        import builtins
        real = builtins.__import__

        def no_bleak(name, *a, **kw):
            if name == "bleak":
                raise ImportError(name)
            return real(name, *a, **kw)
        builtins.__import__ = no_bleak
        try:
            with self.assertRaises(SystemExit) as e:
                hubmod._bleak()
        finally:
            builtins.__import__ = real
        self.assertIn("pip install bleak==3.1.0", str(e.exception))

    def test_the_uuids_match_the_firmware(self):
        with open(os.path.join(ROOT, "src", "ble.cpp")) as f:
            ble = f.read()
        for u in [hubmod.BLE_SETUP, hubmod.BLE_SSID, hubmod.BLE_PASS, hubmod.BLE_CMD, hubmod.BLE_STATUS,
                  hubmod.BLE_PHOTO, hubmod.BLE_CTRL, hubmod.BLE_INFO, hubmod.BLE_DATA]:
            self.assertIn('"%s"' % u, ble)

    def test_the_hub_imports_without_bleak(self):
        with open(hubmod.__file__) as f:
            src = f.read()
        top = [l for l in src.split("\n") if l.startswith(("import ", "from "))]
        self.assertFalse([l for l in top if "bleak" in l], top)


if __name__ == "__main__":
    unittest.main()
