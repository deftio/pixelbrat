#!/usr/bin/env python3
"""Firmware images for the website's Flash page: docs/firmware/ and its manifest.json.

Only boards Pixelbrat has been run on are published (TESTED below); the others stay a build away
(make release-images). For each, a full image (bootloader at 0x0, partition table at 0x8000, otadata
at 0xe000, app at 0x10000), merged the way `make release-images` merges it. The Flash page writes only
the parts it needs, so the same file both installs and updates (keeping settings).

    python3 tools/site_images.py            # after `make build`: write the images and the manifest
    python3 tools/site_images.py --check    # the manifest matches the files (tests run this too)

Images of an older version are removed: the site carries one version, the one in the manifest.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "firmware")
MANIFEST = os.path.join(OUT, "manifest.json")
BOOT_APP0 = os.path.expanduser("~/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin")

# board build -> (label in the page, what it has been run on). Add a board only after running it.
TESTED = {
    "xiao-esp32s3-sense": ("Seeed Studio XIAO ESP32S3 Sense", "XIAO ESP32S3 Sense with an OV3660"),
    "freenove-esp32s3-cam": ("Freenove ESP32-S3 WROOM CAM and its clones",
                             "an ESP32-S3 WROOM CAM clone (N16R8, CH340 on the COM port) with an OV3660"),
}


def version():
    with open(os.path.join(ROOT, "VERSION")) as f:
        return f.read().strip()


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def build_images():
    v = version()
    with open(os.path.join(ROOT, "include", "version.h")) as f:
        if '"%s"' % v not in f.read():
            raise SystemExit("include/version.h is not %s: run make build first" % v)
    images = []
    for env, (label, tested) in TESTED.items():
        b = os.path.join(ROOT, ".pio", "build", env)
        name = "pixelbrat-v%s-%s-full.bin" % (v, env)
        subprocess.run(["pio", "pkg", "exec", "--package", "tool-esptoolpy", "--", "esptool.py", "--chip", "esp32s3",
                        "merge_bin", "-o", os.path.join(OUT, name), "--flash_mode", "dio", "--flash_freq", "80m",
                        "--flash_size", "8MB", "0x0", os.path.join(b, "bootloader.bin"),
                        "0x8000", os.path.join(b, "partitions.bin"), "0xe000", BOOT_APP0,
                        "0x10000", os.path.join(b, "firmware.bin")], check=True, stdout=subprocess.DEVNULL)
        p = os.path.join(OUT, name)
        images.append({"board": env, "label": label, "tested": tested, "file": name,
                       "size": os.path.getsize(p), "sha256": sha256(p)})
    for f in os.listdir(OUT):   # one version on the site
        if f.endswith(".bin") and f not in {i["file"] for i in images}:
            os.remove(os.path.join(OUT, f))
    with open(MANIFEST, "w") as f:
        json.dump({"version": v, "images": images}, f, indent=2)
        f.write("\n")
    for i in images:
        print("%s  %s" % (i["sha256"], i["file"]))


def check():
    """Problems with docs/firmware: [] when the manifest and the files agree."""
    with open(MANIFEST) as f:
        m = json.load(f)
    errs = []
    v = m.get("version", "")
    if not re.fullmatch(r"\d+\.\d+\.\d+", v):
        errs.append("manifest version %r" % v)
    listed = set()
    for i in m.get("images", []):
        p = os.path.join(OUT, i["file"])
        listed.add(i["file"])
        if i["board"] not in TESTED:
            errs.append("%s: %s is not a tested board" % (i["file"], i["board"]))
        if i["file"] != "pixelbrat-v%s-%s-full.bin" % (v, i["board"]):
            errs.append("%s: name does not match version and board" % i["file"])
        if not os.path.exists(p):
            errs.append("%s: missing" % i["file"])
            continue
        with open(p, "rb") as f:
            head = f.read(0x8002)
        if head[:1] != b"\xe9" or head[0x8000:0x8002] != b"\xaa\x50":
            errs.append("%s: not a full image (bootloader, partition table)" % i["file"])
        if os.path.getsize(p) != i["size"] or sha256(p) != i["sha256"]:
            errs.append("%s: size or SHA-256 differs from the manifest" % i["file"])
    for f in os.listdir(OUT):
        if f.endswith(".bin") and f not in listed:
            errs.append("%s: not in the manifest" % f)
    return errs


if __name__ == "__main__":
    if "--check" in sys.argv:
        problems = check()
        for e in problems:
            print("docs/firmware:", e)
        sys.exit(1 if problems else 0)
    build_images()
