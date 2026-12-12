// xelp configuration overrides (enabled by -DXELP_CONFIG_OVERRIDE in platformio.ini).
// Included by xelpcfg.h after its defaults: #undef, then #define.
#pragma once

// Long enough for `wifi connect "<32-char SSID>" "<63-char password>"` and
// `motion roi 0.25 0.25 0.5 0.5`-style lines from scripts.
#undef  XELP_CMDBUFSZ
#define XELP_CMDBUFSZ     256

// `cam resolution 1600 1200` style commands need a few more words than 8.
#undef  XELP_ARGV_MAX
#define XELP_ARGV_MAX     12

// Not used: pass-through mode.
#undef  XELP_ENABLE_THR
