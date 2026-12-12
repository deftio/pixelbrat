"""tools/pixelbrat.py against the mock camera, plus the version, licence and dependency tools."""
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import pixelbrat  # noqa: E402
import notices  # noqa: E402
import deps_snapshot  # noqa: E402

MOCK = """
const { createMock } = require(process.argv[1]);
const m = createMock({ port: 0, streamPort: 0, password: process.argv[2] || '' });
m.listen().then(a => console.log(JSON.stringify(a)));
"""


def start_mock(password=""):
    p = subprocess.Popen(["node", "-e", MOCK, os.path.join(ROOT, "tools", "mock_device.js"), password],
                         stdout=subprocess.PIPE, text=True)
    ports = json.loads(p.stdout.readline())
    return p, "127.0.0.1:%d" % ports["port"]


class MockCamera(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.proc, cls.host = start_mock()
        cls.cam = pixelbrat.Camera(cls.host)
        cls.tmp = tempfile.mkdtemp()

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait()

    def run_cli(self, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = pixelbrat.main([self.host] + list(args))
        return code, buf.getvalue()

    def test_info_and_capabilities(self):
        self.assertEqual(self.cam.get("/api/info")["device"], "pixelbrat")
        caps = self.cam.get("/api/capabilities")
        self.assertIn("resolutions", caps["camera"])
        self.assertEqual(caps["camera"]["fps_max"], "unknown")

    def test_capture_is_a_jpeg_with_metadata(self):
        jpeg, meta = self.cam.capture()
        self.assertEqual(jpeg[:2], b"\xff\xd8")
        self.assertGreater(meta["seq"], 0)
        self.assertGreater(meta["timestamp"], 0)

    def test_snap_save_and_list(self):
        out = os.path.join(self.tmp, "s.jpg")
        code, text = self.run_cli("snap", out, "--save")
        self.assertEqual(code, 0)
        self.assertTrue(os.path.getsize(out) > 100)
        saved = re.search(r"saved (\S+)", text).group(1)
        names = [e["name"] for e in self.cam.list("/photos")["entries"]]
        self.assertIn(os.path.basename(saved), names)
        dest = os.path.join(self.tmp, "back.jpg")
        self.cam.download(saved, dest)
        self.assertEqual(open(dest, "rb").read(), open(out, "rb").read())   # the saved copy is the photo we got

    def test_set_reports_errors(self):
        self.assertEqual(self.run_cli("set", "quality=70")[0], 0)
        with redirect_stdout(io.StringIO()):
            import contextlib
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(pixelbrat.main([self.host, "set", "quality=500"]), 1)
        self.assertIn("1 to 100", err.getvalue())

    def test_stream_frames(self):
        frames = list(self.cam.frames(max_frames=3))
        self.assertEqual(len(frames), 3)
        for jpeg, headers in frames:
            self.assertEqual(jpeg[:2], b"\xff\xd8")
            self.assertIn("x-frame-seq", headers)

    def test_record_start_stop(self):
        self.cam.post("/api/record", {"action": "start"})
        time.sleep(0.3)
        r = self.cam.post("/api/record", {"action": "stop"})["record"]
        self.assertFalse(r["active"])
        self.assertTrue(r["path"].startswith("/videos/"))

    def test_cli(self):
        self.assertIn("usage", self.cam.cli("help wifi"))

    def test_parse_value(self):
        self.assertEqual(pixelbrat.parse_value("3"), 3)
        self.assertEqual(pixelbrat.parse_value("0.5"), 0.5)
        self.assertIs(pixelbrat.parse_value("on"), True)
        self.assertEqual(pixelbrat.parse_value("SVGA"), "SVGA")


class Password(unittest.TestCase):
    def test_password_is_needed_and_works(self):
        proc, host = start_mock("hunter22")
        try:
            with self.assertRaises(pixelbrat.PixelbratError) as e:
                pixelbrat.Camera(host).get("/api/status")
            self.assertIn("password", str(e.exception))
            self.assertIn("camera", pixelbrat.Camera(host, "hunter22").get("/api/status"))
            url = pixelbrat.Camera(host, "hunter22").stream_url()
            self.assertIn("token=", url)
        finally:
            proc.terminate()
            proc.wait()


class Tools(unittest.TestCase):
    def test_version_files_are_current(self):
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "version.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_generated_data_is_current(self):
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "export_device_data.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_every_component_is_in_the_notices(self):
        md = open(os.path.join(ROOT, "THIRD_PARTY_NOTICES.md"), encoding="utf-8").read()
        for name, lic, _, _ in notices.COMPONENTS:
            self.assertIn("[%s]" % name, md)
            self.assertIn(lic.split(",")[0].split(";")[0].split(" ")[0], md)

    def test_every_dependency_has_a_licence_entry(self):
        names = {c[0] for c in notices.COMPONENTS}
        for dep in deps_snapshot.versions():
            if dep == "platform-espressif32":
                continue   # the toolchain; its framework is the Arduino-ESP32 core entry
            self.assertIn(dep, names)

    def test_vendored_licences_exist(self):
        for _, _, _, files in notices.COMPONENTS:
            for f in files or []:
                if not f.startswith(".pio"):
                    self.assertTrue(os.path.exists(os.path.join(ROOT, f)), f)


if __name__ == "__main__":
    unittest.main()
