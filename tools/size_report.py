#!/usr/bin/env python3
"""Where the firmware's bytes go: a size breakdown by feature, from the linker map.

Standard library only. Build first (pio run -e xiao-esp32s3-sense), then:

  python3 tools/size_report.py               table for the XIAO build
  python3 tools/size_report.py --markdown    the same as a markdown table (for the README)
  python3 tools/size_report.py --objects     every input object and archive member, largest first
  options: --map PATH (default .pio/build/xiao-esp32s3-sense/firmware.map), --elf PATH (default: beside
           the map), --bin PATH, --partitions CSV

How it counts. The GNU ld map lists every input section the linker placed, with its size and the object
(or archive member) it came from. Each output section is classed by where its bytes live:
  code     .flash.text, .text                      flash only (run from flash through the cache)
  iram     .iram0.vectors, .iram0.text, .rtc.text  in the image and copied to internal RAM at boot
  rodata   .flash.rodata, .flash.appdesc, .rodata  flash only
  data     .dram0.data, .rtc.data, .data           initialised data: in the image and in RAM
  bss      .dram0.bss, .rtc.bss, .rtc_noinit, .bss RAM only, zeroed (or left alone) at boot
Image bytes = code + iram + rodata + data; static RAM = iram + data + bss. Placeholders that occupy no
bytes (.dram0.dummy, .flash_rodata_dummy, .flash.rodata_noload: NOBITS address reservations) and debug
sections are skipped. Alignment padding (*fill*) and linker-made bytes are counted under "other" so the
totals match the image. The esptool image adds a few headers and a SHA-256 on top (about 100 bytes).

Objects are grouped into features by path (CATEGORIES, first match wins). The gzipped web app is
attributed by symbol: -fdata-sections gives each const array its own input section
(.rodata._ZL13web_js_app_js, .rodata._ZL15bitwrench_js_gz), so those bytes are taken out of net.cpp.o.
"""
import argparse
import csv
import os
import re
import struct
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
ENV = "xiao-esp32s3-sense"
DEFAULT_MAP = os.path.join(ROOT, ".pio", "build", ENV, "firmware.map")

KINDS = ("code", "iram", "rodata", "data", "bss")
IMAGE_KINDS = ("code", "iram", "rodata", "data")
RAM_KINDS = ("iram", "data", "bss")

# Output section name -> kind; None = occupies nothing (placeholders, debug info).
OUTPUT_KINDS = [
    (r"^\.(dram0|iram0)\.dummy$|_dummy$|_noload$|^\.rtc\.dummy$", None),
    (r"^\.(debug|comment|xt\.|xtensa|stab|note|gnu\.attributes)", None),
    (r"^\.flash\.text$|^\.text$|^\.init$|^\.fini$", "code"),
    (r"^\.iram0\.(vectors|text)$|^\.rtc\.text$|^\.rtc\.force_fast$", "iram"),
    (r"^\.flash\.(rodata|appdesc)$|^\.rodata$|^\.eh_frame|^\.ctors$|^\.dtors$|^\.init_array$|^\.fini_array$",
     "rodata"),
    (r"^\.dram0\.data$|^\.rtc\.data$|^\.rtc\.force_slow$|^\.data$|^\.ext_ram\.data$", "data"),
    (r"bss$|noinit$|^\.iram0\.data$|^\.dram0\.heap_start$|^COMMON$", "bss"),
]

# Feature groups: (label, group, regex on the object path); the first match wins. "group" orders the table.
WEB = "web app, embedded gzipped (app.js, filters.js, term.js, index.html, logo)"
BITWRENCH = "bitwrench.js, embedded gzipped (lib/bitwrench)"
WEB_SYMBOL = re.compile(r"_ZL\d+(web_\w+|WEB_ASSETS|bitwrench_js_gz)$")
CATEGORIES = [
    ("cli: src/cli.cpp + xelp", "Pixelbrat", r"src/cli\.cpp\.o|xelp"),
    ("camera: src/camera.cpp", "Pixelbrat", r"src/camera\.cpp\.o"),
    ("stream: src/stream.cpp", "Pixelbrat", r"src/stream\.cpp\.o"),
    ("net: src/net.cpp (HTTP API, SSE, WebSocket, WiFi glue)", "Pixelbrat", r"src/net\.cpp\.o"),
    ("jobs: src/jobs.cpp (recording, timelapse, motion)", "Pixelbrat", r"src/jobs\.cpp\.o"),
    ("storage: src/storage.cpp", "Pixelbrat", r"src/storage\.cpp\.o"),
    ("ble: src/ble.cpp", "Pixelbrat", r"src/ble\.cpp\.o"),
    ("settings: src/settings.cpp", "Pixelbrat", r"src/settings\.cpp\.o"),
    ("device: src/device.cpp, src/main.cpp", "Pixelbrat", r"src/(device|main)\.cpp\.o"),
    ("core: src/core/ (json, avi, motion, tables, help, ...)", "Pixelbrat", r"src/core/"),
    ("other Pixelbrat sources", "Pixelbrat", r"\.pio/build/[^/]+/src/"),
    ("web server: ESPAsyncWebServer + AsyncTCP", "libraries", r"ESPAsyncWebServer|AsyncTCP|libasync"),
    ("JPEG decode and conversion (esp32-camera tjpgd, to_bmp, to_jpg, jpge)", "libraries",
     r"to_bmp|to_jpg|jpge|esp_jpg_decode|tjpgd|libjpeg|esp_jpeg|JPEGDEC"),
    ("camera driver: esp32-camera (sensor drivers, DMA, SCCB)", "libraries", r"libesp32-camera\.a"),
    ("Bluetooth mesh models (Bluedroid, linked by the prebuilt SDK config)", "libraries",
     r"libbt\.a\((\w+_server|cfg_srv|cfg_cli|health_srv|health_cli|state_transition|state_binding|"
     r"btc_ble_mesh_\w+|net|crypto|transport|adv|access|client_common|server_common|mesh_\w+|local_operation|"
     r"device_property|beacon|main|scan|proxy_\w+|prov\w*|friend|lpn|settings|cdb|rpl|heartbeat)\.c\.obj\)"),
    ("Bluetooth host: Bluedroid (GAP, GATT, SMP, L2CAP)", "libraries", r"libbt\.a"),
    ("Bluetooth controller: libbtdm_app, libbtbb", "libraries", r"libbtdm_app|libbtbb"),
    ("Bluetooth: Arduino BLE library", "libraries", r"/BLE/|libBLE\.a"),
    ("WiFi: driver, supplicant, provisioning, Arduino WiFi", "libraries",
     r"libnet80211|libpp\.a|libwpa_supplicant|libesp_wifi|libcore\.a|libmesh|libsmartconfig|libespnow|"
     r"libwapi|libesp_netif|/WiFi/|libWiFi\.a|libwifi_provisioning|libprotocomm|librtc\.a"),
    ("radio: PHY and coexistence (WiFi and Bluetooth)", "libraries", r"libphy|libcoexist|libesp_phy"),
    ("TCP/IP: lwIP, mDNS", "libraries", r"liblwip|libmdns|/ESPmDNS/|libESPmDNS|libtcpip|libesp_eth"),
    ("filesystem: FATFS, SD/MMC, VFS, wear levelling, Arduino FS/SD", "libraries",
     r"libfatfs|libsdmmc|/SD_MMC/|libSD_MMC|/SD/|libSD\.a|/FS/|libFS\.a|libvfs|libwear_levelling|libspiffs|"
     r"libdriver\.a\(sdmmc|/SPI/|libSPI\.a"),
    ("crypto: mbedTLS", "libraries", r"libmbedtls|libmbedcrypto|libmbedx509|libmbedtls_2"),
    ("C/C++ runtime: newlib, libstdc++, libgcc", "libraries",
     r"libc\.a|libm\.a|libg\.a|libstdc\+\+|libsupc\+\+|libgcc|libnosys|libnewlib|libcxx"),
    ("Arduino core", "libraries", r"libFrameworkArduino|framework-arduinoespressif32/cores/"),
    ("settings storage: NVS, Arduino Preferences", "libraries", r"libnvs_flash|libPreferences|/Preferences/"),
    ("FreeRTOS, ESP-IDF system, drivers, other", "libraries",
     r"framework-arduinoespressif32|toolchain-xtensa|esp-idf|/sdk/"),
]
_CATS = [(label, group, re.compile(rx)) for label, group, rx in CATEGORIES]
OTHER = "other (alignment padding, linker-made bytes, unmatched objects)"


def output_kind(name):
    for rx, kind in OUTPUT_KINDS:
        if re.search(rx, name):
            return kind
    return None


def categorise(obj, section=""):
    """(label, group) for one input section from object path `obj`."""
    m = WEB_SYMBOL.search(section.rsplit(".", 1)[-1])
    if m and "src/" in obj.replace("\\", "/"):
        return (BITWRENCH if m.group(1) == "bitwrench_js_gz" else WEB), "Pixelbrat"
    if obj:
        for label, group, rx in _CATS:
            if rx.search(obj):
                return label, group
    return OTHER, "other"


OUT_RE = re.compile(r"^(\.[^\s]+|/DISCARD/|COMMON)(?:\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+))?\s*$")
IN_RE = re.compile(r"^ (\.\S+|COMMON|\*fill\*)(?:\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+)(?:\s+(\S.*?))?)?\s*$")
CONT_RE = re.compile(r"^\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+)(?:\s+(\S.*?))?\s*$")


def parse_map(text):
    """Yield (output_section, input_section, object, address, size) for every placed input section."""
    lines = text.splitlines()
    start = 0
    for i, line in enumerate(lines):
        if line.startswith("Linker script and memory map"):
            start = i + 1
            break
    out = None
    pending = None  # input section name waiting for its address line
    for line in lines[start:]:
        if not line.strip():
            continue
        if not line[0].isspace():
            pending = None
            m = OUT_RE.match(line)
            if m:
                out = None if m.group(1) == "/DISCARD/" else m.group(1)
            elif line.startswith(("OUTPUT(", "LOAD ", "START GROUP", "END GROUP")):
                continue
            else:
                out = None if line.startswith("Cross Reference") else out
            continue
        if pending is not None:
            m = CONT_RE.match(line)
            pending_name, pending = pending, None
            if m:
                if out:
                    yield out, pending_name, (m.group(3) or "").strip(), int(m.group(1), 16), int(m.group(2), 16)
                continue
        m = IN_RE.match(line)
        if not m:
            continue
        name, addr, size, obj = m.groups()
        if addr is None:
            pending = name
        elif out:
            yield out, name, (obj or "").strip(), int(addr, 16), int(size, 16)


def placed(text):
    """(output, input, object, bytes) with each byte counted once. Merged strings (.rodata.*.str1.1) are
    listed with their size before merging but overlap in the image, so an input section only gets the
    bytes past the end of the ones before it in the same output section."""
    by_out = {}
    for n, (out, sect, obj, addr, size) in enumerate(parse_map(text)):
        if size and output_kind(out) is not None:
            by_out.setdefault(out, []).append((addr, n, sect, obj, size))
    for out, items in by_out.items():
        end = None
        for addr, _, sect, obj, size in sorted(items):
            start = addr if end is None else max(addr, end)
            if addr + size > start:
                yield out, sect, obj, addr + size - start
                end = addr + size if end is None else max(end, addr + size)


def summarise(text):
    """Totals by category and by object: {'cats': {label: {kind: n}}, 'groups': {label: group},
    'objects': {obj: {kind: n}}, 'outputs': {out: n}}."""
    cats, groups, objects, outputs = {}, {}, {}, {}
    for out, sect, obj, size in placed(text):
        kind = output_kind(out)
        if sect == "*fill*" or not obj:
            label, group = OTHER, "other"
        else:
            label, group = categorise(obj, sect)
        groups[label] = group
        c = cats.setdefault(label, dict.fromkeys(KINDS, 0))
        c[kind] += size
        key = short_object(obj) if obj else "(fill / linker)"
        if label in (WEB, BITWRENCH):
            key = "%s in %s" % (section_symbol(sect), short_object(obj))
        o = objects.setdefault(key, dict(dict.fromkeys(KINDS, 0), label=label))
        o[kind] += size
        outputs[out] = outputs.get(out, 0) + size
    return {"cats": cats, "groups": groups, "objects": objects, "outputs": outputs}


def section_symbol(sect):
    """.rodata._ZL13web_js_app_js -> web_js_app_js."""
    name = sect.rsplit(".", 1)[-1]
    m = re.match(r"_ZL\d+(\w+)$", name)
    return m.group(1) if m else name


def short_object(obj):
    """A readable name: src/net.cpp.o, libnet80211.a(ieee80211.o), libxelp.a(xelp.c.o)."""
    obj = obj.replace("\\", "/")
    m = re.search(r"\.pio/build/[^/]+/(.*)$", obj)
    if m:
        obj = m.group(1)
    m = re.search(r"([^/]+\.a\(.*\))$", obj)
    return m.group(1) if m else obj


def image_bytes(k):
    return sum(k[x] for x in IMAGE_KINDS)


def ram_bytes(k):
    return sum(k[x] for x in RAM_KINDS)


def elf_sections(path):
    """[(name, type, flags, size)] from an ELF32 little-endian file's section headers."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"\x7fELF" or data[4] != 1:
        raise ValueError("not a 32-bit ELF: %s" % path)
    shoff, = struct.unpack_from("<I", data, 0x20)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x2E)
    hdrs = [struct.unpack_from("<IIIIIIIIII", data, shoff + i * shentsize) for i in range(shnum)]
    stroff = hdrs[shstrndx][4]

    def name(off):
        end = data.index(b"\0", stroff + off)
        return data[stroff + off:end].decode("ascii", "replace")
    return [(name(h[0]), h[1], h[2], h[5]) for h in hdrs]


def elf_totals(path):
    """Image bytes from the ELF: the sum of its SHF_ALLOC PROGBITS sections (what esptool writes)."""
    image = 0
    for _, typ, flags, size in elf_sections(path):
        if flags & 0x2 and typ == 1:  # SHF_ALLOC, SHT_PROGBITS
            image += size
    return image


def partition_info(csv_name):
    """(app partition size, partition name) from a PlatformIO/IDF partitions csv, or (None, None)."""
    candidates = [csv_name] if os.path.isabs(csv_name) else [
        os.path.join(ROOT, csv_name),
        os.path.join(os.path.expanduser("~/.platformio/packages/framework-arduinoespressif32/tools/partitions"),
                     csv_name)]
    for path in candidates:
        if os.path.isfile(path):
            with open(path) as f:
                rows = [r for r in csv.reader(l for l in f if l.strip() and not l.lstrip().startswith("#"))]
            for r in rows:
                r = [x.strip() for x in r]
                if len(r) >= 5 and r[1] == "app":
                    return int(r[4], 0), "%s (%s)" % (r[0], os.path.basename(path))
    return None, None


def ini_partitions(env=ENV):
    """board_build.partitions for the env in platformio.ini, following `extends` and [env]."""
    path = os.path.join(ROOT, "platformio.ini")
    if not os.path.isfile(path):
        return None
    sections, section = {}, None
    with open(path) as f:
        for line in f:
            line = line.split(";")[0].strip()
            m = re.match(r"^\[(.+)\]$", line)
            if m:
                section = sections.setdefault(m.group(1), {})
            elif section is not None and "=" in line and not line.startswith(" "):
                key, value = line.split("=", 1)
                section[key.strip()] = value.strip()
    name, seen = "env:" + env, set()
    while name in sections and name not in seen:
        seen.add(name)
        if "board_build.partitions" in sections[name]:
            return sections[name]["board_build.partitions"]
        name = sections[name].get("extends", "env")
    return sections.get("env", {}).get("board_build.partitions")


def kb(n):
    return "%.1f" % (n / 1024.0)


def rows(summary):
    cats, groups = summary["cats"], summary["groups"]
    order = {"Pixelbrat": 0, "libraries": 1, "other": 2}
    return sorted(cats.items(), key=lambda kv: (order[groups[kv[0]]], -image_bytes(kv[1])))


def report(summary, markdown=False, extra=None):
    out = []
    total = dict.fromkeys(KINDS, 0)
    for _, k in summary["cats"].items():
        for x in KINDS:
            total[x] += k[x]
    timg, tram = image_bytes(total), ram_bytes(total)
    if markdown:
        out.append("| Part | Flash KB | % of image | Code KB | Read-only data KB | Initialised data KB "
                   "| Static RAM KB |")
        out.append("|------|---------:|-----------:|--------:|------------------:|--------------------:"
                   "|--------------:|")
    else:
        out.append("%-76s %9s %6s %8s %9s %8s %8s" % ("part", "flash KB", "%", "code KB", "rodata KB", "data KB",
                                                     "RAM KB"))
    group = None
    sub = dict.fromkeys(KINDS, 0)

    def flush_group():
        if group is None:
            return
        line = (("**%s total**" % group, image_bytes(sub), ram_bytes(sub), sub))
        emit(*line, bold=True)

    def emit(label, img, ram, k, bold=False):
        pct = "%.1f" % (100.0 * img / timg) if timg else "0"
        code = k["code"] + k["iram"]
        if markdown:
            f = (lambda s: "**%s**" % s) if bold else (lambda s: s)
            out.append("| %s | %s | %s | %s | %s | %s | %s |" % (label, f(kb(img)), f(pct), f(kb(code)),
                                                               f(kb(k["rodata"])), f(kb(k["data"])), f(kb(ram))))
        else:
            out.append("%-76s %9s %6s %8s %9s %8s %8s" % (label.replace("**", "")[:76], kb(img), pct, kb(code),
                                                         kb(k["rodata"]), kb(k["data"]), kb(ram)))

    for label, k in rows(summary):
        g = summary["groups"][label]
        if g != group:
            flush_group()
            group, sub = g, dict.fromkeys(KINDS, 0)
        for x in KINDS:
            sub[x] += k[x]
        emit(label, image_bytes(k), ram_bytes(k), k)
    if group != "other":
        flush_group()
    emit("**total**", timg, tram, total, bold=True)
    out.append("")
    out.append("Flash = code + read-only data + initialised data. Code includes IRAM code (%s KB, copied to "
               "internal RAM at boot); static RAM = IRAM code + initialised data + zeroed data "
               "(%s + %s + %s KB). Buffers allocated at run time (heap, PSRAM frame slots) are not "
               "counted." % (kb(total["iram"]), kb(total["iram"]), kb(total["data"]), kb(total["bss"])))
    for line in extra or []:
        out.append(line)
    return "\n".join(out), total


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--map", default=DEFAULT_MAP)
    ap.add_argument("--elf")
    ap.add_argument("--bin")
    ap.add_argument("--partitions", help="partitions csv (default: board_build.partitions in platformio.ini)")
    ap.add_argument("--markdown", action="store_true")
    ap.add_argument("--objects", action="store_true", help="list input objects, largest first")
    a = ap.parse_args(argv)
    if not os.path.isfile(a.map):
        sys.exit("no map file at %s: build first (pio run -e %s)" % (a.map, ENV))
    with open(a.map, errors="replace") as f:
        summary = summarise(f.read())
    if a.objects:
        objs = sorted(summary["objects"].items(), key=lambda kv: -image_bytes(kv[1]) - kv[1]["bss"])
        for obj, k in objs:
            print("%9d %9d  %-56s %s" % (image_bytes(k), ram_bytes(k), obj, k["label"][:50]))
        return 0
    base = os.path.dirname(a.map)
    elf = a.elf or os.path.join(base, "firmware.elf")
    binf = a.bin or os.path.join(base, "firmware.bin")
    extra = []
    text, total = report(summary, a.markdown)
    timg = image_bytes(total)
    extra.append("Image from the map: %d bytes (%s KB)." % (timg, kb(timg)))
    if os.path.isfile(elf):
        e = elf_totals(elf)
        extra.append("ELF loadable sections (SHF_ALLOC, PROGBITS): %d bytes%s." % (
            e, "" if e == timg else " (map differs by %+d)" % (timg - e)))
    if os.path.isfile(binf):
        b = os.path.getsize(binf)
        extra.append("firmware.bin: %d bytes (%+d for esptool headers, padding and SHA-256)." % (b, b - timg))
    else:
        b = timg
    part = a.partitions or ini_partitions()
    if part:
        size, name = partition_info(part)
        if size:
            extra.append("App partition %s: %d bytes (%s KB); used %.1f%%, %s KB free." % (
                name, size, kb(size), 100.0 * b / size, kb(size - b)))
    print(text)
    for line in extra:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
