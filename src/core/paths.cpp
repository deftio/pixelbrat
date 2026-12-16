#include "paths.h"

#include <stdio.h>
#include <string.h>
#include <strings.h>
#include <time.h>

namespace pb {

static bool badChar(char c) {
  unsigned char u = (unsigned char)c;
  return u < 0x20 || u == 0x7F || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' ||
         c == '>' || c == '|';
}

bool pathSanitize(const char* in, char* out, size_t n) {
  if (!in || !out || n < 2) return false;
  size_t o = 0;
  out[o++] = '/';
  const char* p = in;
  while (*p) {
    while (*p == '/') p++;          // collapse separators
    if (!*p) break;
    const char* seg = p;
    while (*p && *p != '/') {
      if (badChar(*p)) return false;
      p++;
    }
    size_t len = (size_t)(p - seg);
    if (len == 1 && seg[0] == '.') continue;                  // "."
    if (len == 2 && seg[0] == '.' && seg[1] == '.') return false;   // ".."
    if (len > 64) return false;
    // A segment of only dots or ending in a dot or space is not a valid FAT name.
    if (seg[len - 1] == '.' || seg[len - 1] == ' ' || seg[0] == ' ') return false;
    if (o > 1) {
      if (o + 1 >= n) return false;
      out[o++] = '/';
    }
    if (o + len >= n || o + len > PATH_MAX_LEN) return false;
    memcpy(out + o, seg, len);
    o += len;
  }
  out[o] = '\0';
  return true;
}

bool pathJoin(const char* dir, const char* name, char* out, size_t n) {
  if (!dir || !name || !*name || strchr(name, '/')) return false;
  char tmp[PATH_MAX_LEN * 2 + 2];
  int w = snprintf(tmp, sizeof tmp, "%s/%s", dir, name);
  if (w < 0 || (size_t)w >= sizeof tmp) return false;
  return pathSanitize(tmp, out, n);
}

const char* pathBase(const char* path) {
  if (!path) return "";
  const char* s = strrchr(path, '/');
  return s ? s + 1 : path;
}

const char* pathExt(const char* path) {
  const char* b = pathBase(path);
  const char* d = strrchr(b, '.');
  return (d && d != b) ? d + 1 : "";
}

bool snapPath(const char* arg, const char* dir, char* out, size_t n) {
  if (!arg || !*arg || !dir) return false;
  char tmp[PATH_MAX_LEN * 2 + 8];
  int w = strchr(arg, '/') ? snprintf(tmp, sizeof tmp, "%s", arg) : snprintf(tmp, sizeof tmp, "%s/%s", dir, arg);
  if (w < 0 || (size_t)w >= sizeof tmp - 4) return false;
  const char* e = pathExt(tmp);
  if (!*e) {
    if (tmp[w - 1] == '/') return false;   // a folder, not a file name
    strcat(tmp, ".jpg");
  } else if (strcasecmp(e, "jpg") != 0 && strcasecmp(e, "jpeg") != 0) {
    return false;
  }
  if (!pathSanitize(tmp, out, n)) return false;
  return strcmp(pathBase(out), "") != 0 && pathBase(out)[0] != '.';
}

bool pathNumbered(const char* path, unsigned i, char* out, size_t n) {
  if (!path) return false;
  const char* base = pathBase(path);
  const char* dot = strrchr(base, '.');
  if (!dot || dot == base) dot = base + strlen(base);
  int w = snprintf(out, n, "%.*s-%u%s", (int)(dot - path), path, i, dot);
  return w > 0 && (size_t)w < n && (size_t)w <= PATH_MAX_LEN;
}

const char* mimeFor(const char* path) {
  const char* e = pathExt(path);
  struct M { const char* ext; const char* mime; };
  static const M kMimes[] = {
      {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"png", "image/png"}, {"bmp", "image/bmp"},
      {"avi", "video/x-msvideo"}, {"mjpeg", "video/x-motion-jpeg"}, {"json", "application/json"},
      {"txt", "text/plain"}, {"log", "text/plain"}, {"csv", "text/csv"}, {"html", "text/html"},
      {"htm", "text/html"}, {"js", "application/javascript"}, {"css", "text/css"}, {"svg", "image/svg+xml"},
  };
  for (const M& m : kMimes)
    if (strcasecmp(e, m.ext) == 0) return m.mime;
  return "application/octet-stream";
}

bool clockValid(int64_t epochSeconds) { return epochSeconds > 1704067200LL; }   // 2024-01-01T00:00:00Z

void stampName(char* out, size_t n, int64_t epochSeconds, uint32_t bootCount, uint32_t uptimeSeconds) {
  if (clockValid(epochSeconds)) {
    time_t t = (time_t)epochSeconds;
    struct tm tmv;
    gmtime_r(&t, &tmv);   // the device clock is set in UTC; names use it as is
    snprintf(out, n, "%04d%02d%02d-%02d%02d%02d", tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday, tmv.tm_hour,
             tmv.tm_min, tmv.tm_sec);
  } else {
    snprintf(out, n, "boot%04u-%06u", (unsigned)(bootCount % 10000), (unsigned)(uptimeSeconds % 1000000));
  }
}

}  // namespace pb
