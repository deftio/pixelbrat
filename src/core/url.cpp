#include "url.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

namespace pb {

bool postUrlCheck(const char* url, const char*& err) {
  err = "";
  if (!url || !*url) { err = "no address"; return false; }
  if (strncasecmp(url, "https://", 8) == 0) {
    err = "https is not supported: post to an http:// address on your network (the hub, or your own server)";
    return false;
  }
  if (strncasecmp(url, "http://", 7) != 0) { err = "the address starts with http://"; return false; }
  size_t len = strlen(url);
  if (len > URL_MAX_LEN) { err = "the address is longer than 256 characters"; return false; }
  for (const char* p = url; *p; p++)
    if ((unsigned char)*p <= 0x20 || *p == 0x7F) { err = "spaces or control characters in the address"; return false; }
  const char* host = url + 7;
  const char* end = host + strcspn(host, "/?#");
  const char* at = nullptr;
  for (const char* p = host; p < end; p++)
    if (*p == '@') at = p;
  if (at) host = at + 1;
  if (host == end || *host == ':') { err = "no host in the address"; return false; }
  const char* colon = nullptr;
  for (const char* p = host; p < end; p++)
    if (*p == ':') colon = p;
  if (colon) {
    if (colon + 1 == end) { err = "no port after ':'"; return false; }
    long port = 0;
    for (const char* p = colon + 1; p < end; p++) {
      if (*p < '0' || *p > '9') { err = "the port is not a number"; return false; }
      port = port * 10 + (*p - '0');
      if (port > 65535) break;
    }
    if (port < 1 || port > 65535) { err = "the port is 1-65535"; return false; }
  }
  return true;
}

void urlForLog(const char* url, char* out, size_t n) {
  if (!n) return;
  out[0] = '\0';
  if (!url) return;
  const char* host = url;
  const char* scheme = strstr(url, "://");
  size_t pre = 0;
  if (scheme) { pre = (size_t)(scheme + 3 - url); host = scheme + 3; }
  const char* hostEnd = host + strcspn(host, "/?#");
  for (const char* p = host; p < hostEnd; p++)
    if (*p == '@') host = p + 1;
  const char* q = hostEnd + strcspn(hostEnd, "?#");
  snprintf(out, n, "%.*s%.*s%s", (int)pre, url, (int)(q - host), host, *q ? "?..." : "");
}

}  // namespace pb
