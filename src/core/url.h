// Pixelbrat core: checking a web address the camera sends to (`post`), and a form of it safe to log.
#pragma once
#include <stddef.h>

namespace pb {

const size_t URL_MAX_LEN = 256;

// True for "http://host[:port][/path][?query]" with an optional "user:password@" before the host,
// at most URL_MAX_LEN bytes, no spaces or control characters, a port of 1-65535 when given.
// The camera speaks plain HTTP only: "https://" and everything else are refused (err says why).
bool postUrlCheck(const char* url, const char*& err);

// The address without its user name, password and query (which may carry keys): for logs and replies.
void urlForLog(const char* url, char* out, size_t n);

}  // namespace pb
