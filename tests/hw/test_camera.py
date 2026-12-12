"""Smoke test against a real Pixelbrat on the network.

    make test-hw HOST=pixelbrat.local          (or PIXELBRAT_HOST=... python3 -m unittest discover -s tests/hw)
    PIXELBRAT_PASSWORD=...                     if the camera has a password

Skips without PIXELBRAT_HOST. Changes nothing permanent: camera settings it touches are put back,
and the short recording it makes (only with an SD card) is deleted. Never touches WiFi.
"""
import os
import sys
import time
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import pixelbrat  # noqa: E402

HOST = os.environ.get("PIXELBRAT_HOST")


@unittest.skipUnless(HOST, "set PIXELBRAT_HOST (make test-hw HOST=...) to test a real camera")
class Camera(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cam = pixelbrat.Camera(HOST, os.environ.get("PIXELBRAT_PASSWORD"), timeout=15)
        cls.caps = cls.cam.get("/api/capabilities")

    def test_identity(self):
        info = self.cam.get("/api/info")
        self.assertEqual(info["device"], "pixelbrat")
        self.assertEqual(info["firmware"], open(os.path.join(ROOT, "VERSION")).read().strip())
        print("\n  %s on %s, sensor %s %s" % (info["firmware"], info["board"]["name"], info["sensor"]["model"], info["sensor"]["pid"]))

    def test_camera_detected(self):
        self.assertTrue(self.caps["camera"]["detected"], self.caps["camera"].get("error"))
        self.assertTrue(self.caps["camera"]["resolutions"])

    def test_capture(self):
        jpeg, meta = self.cam.capture()
        self.assertEqual(jpeg[:2], b"\xff\xd8")
        self.assertEqual(jpeg[-2:], b"\xff\xd9")
        _, meta2 = self.cam.capture()
        self.assertGreater(meta2["seq"], meta["seq"], "fresh=1 gives a newer frame")

    def test_stream_rate(self):
        t0, n = time.time(), 0
        for jpeg, _ in self.cam.frames(seconds=3):
            self.assertEqual(jpeg[:2], b"\xff\xd8")
            n += 1
        fps = n / (time.time() - t0)
        print("\n  stream: %.1f fps at %s" % (fps, self.cam.get("/api/status")["camera"]["resolution"]))
        self.assertGreater(fps, 1)

    def test_resolution_round_trip(self):
        before = self.cam.get("/api/camera")["resolution"]["name"]
        names = self.caps["camera"]["resolution_names"]
        target = "QVGA" if "QVGA" in names and before != "QVGA" else names[0]
        try:
            self.cam.post("/api/camera", {"resolution": target})
            time.sleep(0.5)
            jpeg, meta = self.cam.capture()
            self.assertEqual(self.cam.get("/api/status")["camera"]["resolution"], target)
        finally:
            self.cam.post("/api/camera", {"resolution": before})

    def test_bad_control_is_refused(self):
        with self.assertRaises(pixelbrat.PixelbratError):
            self.cam.post("/api/camera", {"quality": 1000})

    def test_console(self):
        self.assertIn("usage", self.cam.cli("help cam"))
        self.assertIn("camera", self.cam.cli("status"))

    def test_recording_if_card(self):
        if not self.cam.get("/api/storage")["mounted"]:
            self.skipTest("no SD card mounted")
        r = self.cam.post("/api/record", {"action": "start", "seconds": 3})["record"]
        time.sleep(3.5)
        r = self.cam.get("/api/record")
        self.assertFalse(r["active"], r)
        self.assertGreater(r["frames"], 0)
        path = r["path"]
        tmp = os.path.join(os.environ.get("TMPDIR", "/tmp"), "pixelbrat-hw.avi")
        self.cam.download(path, tmp)
        data = open(tmp, "rb").read()
        self.assertEqual(data[:4], b"RIFF")
        self.assertIn(b"idx1", data[-16 * (r["frames"] + 1) - 8:])
        self.cam._request("DELETE", "/files" + path)
        os.remove(tmp)


if __name__ == "__main__":
    unittest.main()
