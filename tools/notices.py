#!/usr/bin/env python3
"""Third-party licences: one list, used for the release bundle and checked by tests.

Pixelbrat itself is BSD-2-Clause (LICENSE). Everything here is someone else's code (or deftio's other
libraries) that ships in the firmware image or on the website, under its own licence.
THIRD_PARTY_NOTICES.md describes the same list for people; tests/py/test_tools.py keeps them in step.

  python3 tools/notices.py <out.txt>   write Pixelbrat's LICENSE plus every licence text below into one
                                       file (`make release-images` attaches it to each release). Fetched
                                       libraries are read from .pio/libdeps, so build first.
"""
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
LIBDEPS = ".pio/libdeps/xiao-esp32s3-sense"

# (name, licence, where it ships, licence file(s) relative to ROOT; None = no file in the build, see URLS)
COMPONENTS = [
    ("bitwrench", "BSD-2-Clause", "firmware, website", ["lib/bitwrench/LICENSE.txt"]),
    ("quikdown", "BSD-2-Clause", "website", ["docs/vendor/quikdown-LICENSE.txt"]),
    ("esptool-js", "Apache-2.0", "website (the Flash page)", ["docs/vendor/esptool-js-0.7.1/LICENSE"]),
    ("pako", "MIT", "website (the Flash page)", ["docs/vendor/pako-2.1.0/LICENSE"]),
    ("xelp", "BSD-2-Clause", "firmware", [LIBDEPS + "/xelp/LICENSE.txt"]),
    ("AsyncTCP", "LGPL-3.0", "firmware", [LIBDEPS + "/AsyncTCP/LICENSE"]),
    ("ESPAsyncWebServer", "LGPL-3.0", "firmware", [LIBDEPS + "/ESPAsyncWebServer/LICENSE"]),
    ("esp32-camera", "Apache-2.0", "firmware (part of the Arduino-ESP32 core)", None),
    ("Arduino-ESP32 core", "LGPL-2.1, with ESP-IDF under Apache-2.0", "firmware", None),
]
URLS = {
    "esp32-camera": "https://github.com/espressif/esp32-camera (LICENSE)",
    "Arduino-ESP32 core": "https://github.com/espressif/arduino-esp32 (LICENSE.md) and "
                          "https://github.com/espressif/esp-idf (LICENSE, plus each component's own)",
}


def bundle():
    parts = ["Pixelbrat firmware: licences\n" + "=" * 28 + "\n\nPixelbrat is BSD-2-Clause. The firmware "
             "image also contains the components below, each under its own licence.\nSource for Pixelbrat "
             "and for every component is public; ESPAsyncWebServer, AsyncTCP and the Arduino-ESP32 core\n"
             "are LGPL, and you may replace them and relink: build from source with PlatformIO.\n",
             "\n---- Pixelbrat (BSD-2-Clause) ----\n\n" + open(os.path.join(ROOT, "LICENSE")).read()]
    for name, lic, where, files in COMPONENTS:
        head = "\n---- %s (%s; %s) ----\n\n" % (name, lic, where)
        if not files:
            parts.append(head + "See " + URLS[name] + "\n")
            continue
        for f in files:
            path = os.path.join(ROOT, f)
            if not os.path.exists(path):
                raise SystemExit("notices: %s is missing (build first: pio run -e xiao-esp32s3-sense)" % f)
            parts.append(head + open(path, encoding="utf-8", errors="replace").read())
    return "".join(parts)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1].startswith("-"):
        raise SystemExit(__doc__)
    with open(sys.argv[1], "w") as f:
        f.write(bundle())
    print("wrote", sys.argv[1])
