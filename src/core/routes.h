// Pixelbrat core: the HTTP API, described once.
//
// GET /api serves this table as JSON, so a script (or Metrobrat) can discover every
// endpoint, its method and parameters from the camera itself. src/net.cpp registers
// a handler for each entry; tests/js/consistency.test.mjs checks that every route here
// is registered there, served by the mock device and documented on the website.
#pragma once
#include <stddef.h>

namespace pb {

struct Route {
  const char* method;   // GET, POST, DELETE
  const char* path;     // "/api/files", "/files/{path}"
  const char* summary;
  const char* params;   // query or JSON body, "" if none
};

extern const Route ROUTES[];
extern const size_t ROUTE_COUNT;

}  // namespace pb
