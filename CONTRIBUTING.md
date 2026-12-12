# Contributing to Pixelbrat

Thanks for helping. Bug reports, board reports ("it works on board X"), fixes and features are all welcome.

## Getting set up

| You need | For |
|----------|-----|
| [PlatformIO](https://platformio.org/) (CLI or VS Code) | Building, flashing, the native C++ tests |
| Node.js 20+ | JavaScript tests (built-in `node:test`, no npm install), the mock camera |
| Python 3.8+ | Python tests, `tools/pixelbrat.py`, the code generators |
| An ESP32-S3 camera board (optional) | Hardware tests |

```sh
git clone https://github.com/deftio/pixelbrat
cd pixelbrat
make test          # everything that needs no hardware
make build         # all three firmware targets
make flash         # XIAO ESP32S3 Sense (make flash ENV=esp32s3-eye for another)
make mock          # the web app against a pretend camera, at http://127.0.0.1:8080/
make serve         # preview the website from docs/
make test-hw HOST=pixelbrat.local   # a real camera on the network
```

## Where things are

[AGENTS.md](AGENTS.md) has the map of the code, the rules and the gotchas. It is written for AI coding agents
but is just as useful for people. The short version:

- **Firmware** in `src/`. Code with no hardware dependencies (JSON, AVI, motion detection, timelapse timing,
  paths, and the tables of commands, routes, controls, resolutions and boards) is in `src/core/` and is
  unit-tested natively.
- **The web app** is `docs/js/app.js`, one file used by the camera and by the website's demo. It talks to the
  camera only through the public API. The filters are `docs/js/filters.js`; the simulated camera is
  `docs/js/sim.js`.
- **The website** is plain HTML in `docs/` with no build step. `docs/reference.html` and
  `docs/js/device-data.js` are generated from `src/core/` by `make data`.

## Adding a board

Add a `BoardProfile` to `src/core/boards.cpp` (pins from the vendor's schematic; say where they came from in
`source`), an environment to `platformio.ini`, and a row to the README's board table. Run `make data` and
`make test`: the native tests check that no pin is used twice. Then open a PR with a board report.

## Tests

| Command | Covers |
|---------|--------|
| `make test-native` | `src/core/`: JSON, resolutions, paths, rate meters, AVI layout and rollover, motion detection, timelapse, help, controls, routes, board pins (Unity) |
| `make test-js` | The filters, the mock camera's API shapes, the website (tags, links, assets, sitemap), cross-file consistency |
| `make test-py` | `tools/pixelbrat.py` against the mock camera; the version and licence lists |
| `make test-hw` | A real camera on the network |

A bug fix should come with a test that fails without the fix. If your change touches something listed under
"Keep in step" in AGENTS.md (routes, commands, Bluetooth UUIDs, the version), the consistency tests will tell
you if one copy was missed.

## Pull requests

- One topic per PR. Describe what changed and why.
- `make test` and `make build` pass. For firmware changes, say which board you tested on.
- Add a line to `CHANGELOG.md` under the unreleased version.
- The version is set only in `VERSION`. To change it, edit that file, run `make version`, and add a
  `## v<version>` section to `CHANGELOG.md`.
- Keep dependencies pinned. A new or updated dependency needs a reason, and a look at its publisher, source
  repository and release history.
- Styles are written as data (`bw.css()` objects), not stylesheets.

## Licence

Pixelbrat is BSD-2-Clause. By contributing you agree that your contribution is released under the same licence.

## Conduct

Be kind. See the [Code of Conduct](CODE_OF_CONDUCT.md).
