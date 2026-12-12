// Pixelbrat core: console command help, one table for every place it shows.
//
// The xelp command table (src/cli.cpp) takes its one-line summaries from here,
// `help <command> [<sub>]` prints the detailed entries, and GET /api/help serves
// the same table as JSON, so a script and a person see the same documentation.
// tests/js/consistency.test.mjs checks that every command in src/cli.cpp has an
// entry and that the README lists them.
#pragma once
#include <stddef.h>

namespace pb {

struct HelpEntry {
  const char* topic;     // "cam" or "cam resolution"
  const char* summary;   // one line, shown by `help`
  const char* usage;     // usage lines, '\n'-separated
  const char* details;   // longer text, may be empty; '\n'-separated
  const char* example;   // example lines, may be empty
};

extern const HelpEntry HELP[];
extern const size_t HELP_COUNT;

// Exact topic match ("cam resolution"); case-insensitive; extra spaces ignored.
const HelpEntry* helpFind(const char* topic);
// The summary for a top-level command, or "" if unknown.
const char* helpSummary(const char* command);
// True if `topic` is a top-level command (no space).
bool helpIsCommand(const HelpEntry& e);

}  // namespace pb
