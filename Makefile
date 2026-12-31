# Pixelbrat: common tasks. `make test` runs everything that needs no hardware.

ENVS = xiao-esp32s3-sense esp32s3-eye freenove-esp32s3-cam
ENV ?= xiao-esp32s3-sense
HOST ?= pixelbrat.local

.PHONY: help test test-native test-js test-py test-data test-hw build flash monitor serve mock data version release-images site-images size vendor-sums

help:
	@echo "make test        host tests: C++ core (native), JavaScript, Python, generated data current"
	@echo "make build       build all three firmware targets"
	@echo "make flash       build and flash ENV (default $(ENV)); make flash ENV=esp32s3-eye"
	@echo "make monitor     USB console (115200)"
	@echo "make test-hw     smoke test a camera on the network: make test-hw HOST=192.168.1.42"
	@echo "make serve       preview the website from docs/ at http://127.0.0.1:8000/"
	@echo "make mock        a pretend camera at http://127.0.0.1:8080/ (tools/mock_device.js)"
	@echo "make data        after editing a table in src/core/: rewrite docs/js/device-data.js and docs/reference.html"
	@echo "make version     write VERSION into the README, website, llms.txt (tools/version.py)"
	@echo "make release-images  dist/: upgrade and full images for every board, licences, SHA-256 sums"
	@echo "make site-images firmware for the Flash page (tested boards): docs/firmware/ and its manifest"
	@echo "make size        where the firmware's bytes go, by feature (after make build)"
	@echo "make vendor-sums after a deliberate vendored-code update: rewrite VENDOR_SHA256SUMS.txt"

test: test-data test-native test-js test-py

test-data:
	python3 tools/export_device_data.py --check
	python3 tools/version.py --check
	python3 tools/site_images.py --check

test-native:
	pio test -e native

test-js:
	node --test tests/js/*.test.mjs

test-py:
	python3 -m unittest discover -s tests/py

test-hw:
	PIXELBRAT_HOST=$(HOST) python3 -m unittest discover -s tests/hw -v

build:
	pio run $(addprefix -e ,$(ENVS))

flash:
	pio run -e $(ENV) -t upload

monitor:
	pio device monitor

serve:
	cd docs && python3 -m http.server 8000 --bind 127.0.0.1

mock:
	node tools/mock_device.js

data:
	python3 tools/export_device_data.py

version:
	python3 tools/version.py

# Release images in dist/, with SHA-256 sums, for each board:
#   -upgrade.bin  the app only. Flash at 0x10000. Keeps saved WiFi and settings (NVS at 0x9000 is untouched).
#   -full.bin     bootloader + partitions + app, merged. Flash at 0x0 on a new board. merge_bin pads the gaps
#                 with 0xFF, so this image ERASES NVS (saved WiFi and settings). Never use it to upgrade.
VERSION = $(shell cat VERSION)
BOOT_APP0 = $(HOME)/.platformio/packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin
release-images: build
	mkdir -p dist
	set -e; for e in $(ENVS); do \
	  b=.pio/build/$$e; \
	  cp $$b/firmware.bin dist/pixelbrat-v$(VERSION)-$$e-upgrade.bin; \
	  pio pkg exec --package tool-esptoolpy -- esptool.py --chip esp32s3 merge_bin \
	    -o dist/pixelbrat-v$(VERSION)-$$e-full.bin --flash_mode dio --flash_freq 80m --flash_size 8MB \
	    0x0 $$b/bootloader.bin 0x8000 $$b/partitions.bin 0xe000 $(BOOT_APP0) 0x10000 $$b/firmware.bin; \
	done
	python3 tools/notices.py dist/pixelbrat-v$(VERSION)-LICENSES.txt
	cd dist && shasum -a 256 pixelbrat-v$(VERSION)-*.bin pixelbrat-v$(VERSION)-LICENSES.txt > pixelbrat-v$(VERSION)-SHA256SUMS.txt
	@cat dist/pixelbrat-v$(VERSION)-SHA256SUMS.txt

# The Flash page's images: full images for the boards Pixelbrat has run on (tools/site_images.py).
site-images: build
	python3 tools/site_images.py

size:
	python3 tools/size_report.py $(if $(ENV),--map .pio/build/$(ENV)/firmware.map)

# Vendored third-party code, pinned by SHA-256 (tests/js/security.test.mjs checks it).
vendor-sums:
	find docs/vendor lib/bitwrench tests/js/vendor -type f ! -name '.*' | LC_ALL=C sort | xargs shasum -a 256 > VENDOR_SHA256SUMS.txt
