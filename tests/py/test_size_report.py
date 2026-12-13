"""tools/size_report.py on a small synthetic linker map."""
import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import size_report as sr  # noqa: E402

B = ".pio/build/xiao-esp32s3-sense/"
SDK = "/home/u/.platformio/packages/framework-arduinoespressif32/tools/sdk/esp32s3/lib/"
MAP = """Archive member included to satisfy reference by file (symbol)

Discarded input sections

 .text          0x0000000000000000      0x999 {b}src/net.cpp.o

Memory Configuration

Linker script and memory map

.iram0.vectors  0x0000000040374000       0x10
 .WindowVectors.text
                0x0000000040374000       0x10 {sdk}libfreertos.a(xtensa_vectors.S.obj)

.iram0.text     0x0000000040374010       0x20
                0x0000000040374010                _iram_text_start = ABSOLUTE (.)
 *(.iram1 .iram1.*)
 .iram1.28.literal
                0x0000000040374010        0xc {b}libFrameworkArduino.a(HWCDC.cpp.o)
                                         0x20 (size before relaxing)
 *fill*         0x000000004037401c        0x4
 .iram1.5       0x0000000040374020       0x10 {sdk}libpp.a(pp.o)

.dram0.dummy    0x000000003fc88000     0x1000
 *(.dram0.dummy)

.dram0.data     0x000000003fc99000        0x8
 .data.x        0x000000003fc99000        0x8 {b}src/jobs.cpp.o

.dram0.bss      0x000000003fc99008      0x100
 .bss.slots     0x000000003fc99008       0xc0 {b}src/jobs.cpp.o
 COMMON         0x000000003fc990c8       0x40 {sdk}libbt.a(btm_main.c.obj)

.flash.text     0x0000000042000020       0x40
 .literal._ZL17newConsoleSessionv
                0x0000000042000020       0x10 {b}src/ble.cpp.o
 .text.XelpHelp
                0x0000000042000030       0x10 {b}lib037/libxelp.a(xelp.c.o)
 .text.cfg      0x0000000042000040       0x10 {sdk}libbt.a(lighting_server.c.obj)
 .text.gatt     0x0000000042000050       0x10 {sdk}libbt.a(gatt_api.c.obj)

.flash.appdesc  0x000000003c140020      0x100
 .rodata_desc   0x000000003c140020      0x100 {sdk}libapp_update.a(esp_app_desc.c.obj)

.flash.rodata   0x000000003c140120      0x130
 .rodata._ZL15bitwrench_js_gz
                0x000000003c140120      0x100 {b}src/net.cpp.o
 .rodata._ZL13web_js_app_js
                0x000000003c140220       0x20 {b}src/net.cpp.o
 .rodata.a.str1.1
                0x000000003c140240        0x8 {b}src/net.cpp.o
 .rodata.b.str1.1
                0x000000003c140244        0xc {b}src/cli.cpp.o

.flash.rodata_noload
                0x000000003c1a6924     0x3e89
 .rodata_wlog_debug.1
                0x000000003c1a6924       0x50 {sdk}libnet80211.a(ieee80211.o)

.debug_info     0x0000000000000000    0x12345
 .debug_info    0x0000000000000000    0x12345 {b}src/net.cpp.o
OUTPUT(.pio/build/xiao-esp32s3-sense/firmware.elf elf32-xtensa-le)
""".format(b=B, sdk=SDK)


class SizeReportTest(unittest.TestCase):
    def setUp(self):
        self.s = sr.summarise(MAP)
        self.cats = self.s["cats"]

    def img(self, label):
        return sr.image_bytes(self.cats[label])

    def test_parses_split_and_single_line_entries(self):
        got = {(o, sect, sr.short_object(obj), size) for o, sect, obj, _, size in sr.parse_map(MAP)}
        self.assertIn((".iram0.text", ".iram1.28.literal", "libFrameworkArduino.a(HWCDC.cpp.o)", 0xc), got)
        self.assertIn((".iram0.text", ".iram1.5", "libpp.a(pp.o)", 0x10), got)
        self.assertIn((".dram0.bss", "COMMON", "libbt.a(btm_main.c.obj)", 0x40), got)
        self.assertNotIn(0x999, {g[3] for g in got})  # discarded sections are not counted

    def test_web_assets_attributed_by_symbol(self):
        self.assertEqual(self.img(sr.BITWRENCH), 0x100)
        self.assertEqual(self.img(sr.WEB), 0x20)
        net = "net: src/net.cpp (HTTP API, SSE, WebSocket, WiFi glue)"
        self.assertEqual(self.img(net), 0x8)

    def test_merged_strings_counted_once(self):
        # b.str1.1 starts inside a.str1.1 (merged): only its 8 bytes past a's end count.
        self.assertEqual(self.cats["cli: src/cli.cpp + xelp"]["rodata"], 0x8)
        self.assertEqual(self.cats["cli: src/cli.cpp + xelp"]["code"], 0x10)  # xelp

    def test_categories(self):
        self.assertEqual(self.img("Bluetooth mesh models (Bluedroid, linked by the prebuilt SDK config)"), 0x10)
        host = self.cats["Bluetooth host: Bluedroid (GAP, GATT, SMP, L2CAP)"]
        self.assertEqual((host["code"], host["bss"]), (0x10, 0x40))
        self.assertEqual(self.cats["ble: src/ble.cpp"]["code"], 0x10)
        self.assertEqual(self.cats["WiFi: driver, supplicant, provisioning, Arduino WiFi"]["iram"], 0x10)
        self.assertEqual(self.cats["Arduino core"]["iram"], 0xc)
        jobs = self.cats["jobs: src/jobs.cpp (recording, timelapse, motion)"]
        self.assertEqual((sr.image_bytes(jobs), sr.ram_bytes(jobs)), (0x8, 0xc8))
        self.assertEqual(self.cats[sr.OTHER]["iram"], 0x4)  # *fill*
        self.assertEqual(self.img("FreeRTOS, ESP-IDF system, drivers, other"), 0x10 + 0x100)

    def test_totals_match_output_sections(self):
        total = dict.fromkeys(sr.KINDS, 0)
        for k in self.cats.values():
            for x in sr.KINDS:
                total[x] += k[x]
        # vectors 0x10 + iram 0x20 + data 0x8 + flash.text 0x40 + appdesc 0x100 + rodata 0x130 (merged)
        self.assertEqual(sr.image_bytes(total), 0x10 + 0x20 + 0x8 + 0x40 + 0x100 + 0x130)
        self.assertEqual(sr.ram_bytes(total), 0x30 + 0x8 + 0x100)
        self.assertNotIn(".dram0.dummy", self.s["outputs"])
        self.assertNotIn(".flash.rodata_noload", self.s["outputs"])
        self.assertNotIn(".debug_info", self.s["outputs"])

    def test_markdown_table(self):
        text, total = sr.report(self.s, markdown=True)
        lines = text.splitlines()
        self.assertTrue(lines[0].startswith("| Part | Flash KB"))
        self.assertIn("| **total** |", text)
        self.assertIn("| **Pixelbrat total** |", text)


if __name__ == "__main__":
    unittest.main()
