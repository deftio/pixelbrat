// The console, built on xelp (github.com/deftio/xelp). One command table, many
// independent sessions: USB serial, the Bluetooth terminal (Nordic UART), each web
// console (/ws), and one-shot commands from POST /api/cli.
#pragma once
#include <Arduino.h>

#include "device.h"

void cliBegin();
void cliLoop();        // polls USB, Bluetooth and web console sessions (loop task)

// Runs one command line and returns everything it printed (POST /api/cli).
String cliRun(const char* line, const Session& s);

// Tell every open console about something another app just did (the web app, a script, the
// Connect page), as the console command that does the same: "# web (192.168.1.20): cam quality 80".
// Safe from any task; printed by cliLoop(). Bluetooth actions skip the Bluetooth console: the
// Connect page writes its own line for them, and USB ones skip USB (its log already said it).
void cliAnnounce(Origin from, const char* fmt, ...) __attribute__((format(printf, 2, 3)));

// Web console sessions (/ws), one per connection. Input arrives on the web task;
// commands run in cliLoop() and output goes back through netWsSend().
bool cliWsOpen(uint32_t id, bool trusted);   // false: too many consoles
void cliWsClose(uint32_t id);
void cliWsInput(uint32_t id, const char* data, size_t len);
