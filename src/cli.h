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

// Web console sessions (/ws), one per connection. Input arrives on the web task;
// commands run in cliLoop() and output goes back through netWsSend().
bool cliWsOpen(uint32_t id, bool trusted);   // false: too many consoles
void cliWsClose(uint32_t id);
void cliWsInput(uint32_t id, const char* data, size_t len);
