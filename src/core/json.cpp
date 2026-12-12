#include "json.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace pb {

void JsonWriter::sep() {
  if (afterKey_) { afterKey_ = false; return; }
  if (!first_) out_ += ',';
  first_ = false;
}

JsonWriter& JsonWriter::beginObject() { sep(); out_ += '{'; depth_++; first_ = true; return *this; }
JsonWriter& JsonWriter::endObject() { out_ += '}'; depth_--; first_ = false; return *this; }
JsonWriter& JsonWriter::beginArray() { sep(); out_ += '['; depth_++; first_ = true; return *this; }
JsonWriter& JsonWriter::endArray() { out_ += ']'; depth_--; first_ = false; return *this; }

JsonWriter& JsonWriter::key(const char* k) {
  sep();
  out_ += '"';
  out_ += jsonEscape(k);
  out_ += "\":";
  afterKey_ = true;
  return *this;
}

JsonWriter& JsonWriter::str(const char* s) {
  if (!s) return null();
  sep();
  out_ += '"';
  out_ += jsonEscape(s);
  out_ += '"';
  return *this;
}

JsonWriter& JsonWriter::num(long long v) {
  sep();
  char b[24];
  snprintf(b, sizeof b, "%lld", v);
  out_ += b;
  return *this;
}

JsonWriter& JsonWriter::unum(unsigned long long v) {
  sep();
  char b[24];
  snprintf(b, sizeof b, "%llu", v);
  out_ += b;
  return *this;
}

JsonWriter& JsonWriter::real(double v, int decimals) {
  if (isnan(v) || isinf(v)) return null();   // JSON has no NaN: unknown is null
  sep();
  char b[40];
  snprintf(b, sizeof b, "%.*f", decimals < 0 ? 0 : decimals > 9 ? 9 : decimals, v);
  // Trim trailing zeros (and a trailing point) so 12.50 reads 12.5 and 3.00 reads 3.
  char* dot = strchr(b, '.');
  if (dot) {
    char* e = b + strlen(b) - 1;
    while (e > dot && *e == '0') *e-- = '\0';
    if (e == dot) *e = '\0';
  }
  if (strcmp(b, "-0") == 0) strcpy(b, "0");
  out_ += b;
  return *this;
}

JsonWriter& JsonWriter::boolean(bool v) { sep(); out_ += v ? "true" : "false"; return *this; }
JsonWriter& JsonWriter::null() { sep(); out_ += "null"; return *this; }
JsonWriter& JsonWriter::raw(const char* json) { sep(); out_ += json ? json : "null"; return *this; }

std::string jsonEscape(const char* s) {
  std::string o;
  if (!s) return o;
  for (const unsigned char* p = (const unsigned char*)s; *p; p++) {
    unsigned char c = *p;
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      case '\b': o += "\\b"; break;
      case '\f': o += "\\f"; break;
      default:
        if (c < 0x20) {
          char b[8];
          snprintf(b, sizeof b, "\\u%04x", c);
          o += b;
        } else {
          o += (char)c;
        }
    }
  }
  return o;
}

// ---------------- reader ----------------

static size_t skipWs(const char* t, size_t i, size_t len) {
  while (i < len && (t[i] == ' ' || t[i] == '\t' || t[i] == '\n' || t[i] == '\r')) i++;
  return i;
}

// Length of the JSON value at t[i] (string, number, literal, object or array), 0 if malformed.
static size_t valueLen(const char* t, size_t i, size_t len) {
  if (i >= len) return 0;
  char c = t[i];
  if (c == '"') {
    size_t j = i + 1;
    while (j < len && t[j] != '"') j += (t[j] == '\\') ? 2 : 1;
    return j < len ? j - i + 1 : 0;
  }
  if (c == '{' || c == '[') {
    int depth = 0;
    size_t j = i;
    while (j < len) {
      char d = t[j];
      if (d == '"') {
        size_t l = valueLen(t, j, len);
        if (!l) return 0;
        j += l;
        continue;
      }
      if (d == '{' || d == '[') depth++;
      if (d == '}' || d == ']') {
        if (--depth == 0) return j - i + 1;
      }
      j++;
    }
    return 0;
  }
  size_t j = i;
  while (j < len && t[j] != ',' && t[j] != '}' && t[j] != ']' && t[j] != ' ' && t[j] != '\n' && t[j] != '\r' &&
         t[j] != '\t')
    j++;
  return j - i;
}

JsonReader::JsonReader(const char* text, size_t len) : t_(text), len_(0) {
  if (!text) return;
  len_ = len == (size_t)-1 ? strlen(text) : len;
  size_t i = skipWs(t_, 0, len_);
  if (i >= len_ || t_[i] != '{') return;
  i = skipWs(t_, i + 1, len_);
  if (i < len_ && t_[i] == '}') { valid_ = true; return; }
  while (i < len_) {
    if (t_[i] != '"') return;
    size_t kl = valueLen(t_, i, len_);
    if (!kl) return;
    Span s;
    s.ks = i + 1;
    s.kl = kl - 2;
    i = skipWs(t_, i + kl, len_);
    if (i >= len_ || t_[i] != ':') return;
    i = skipWs(t_, i + 1, len_);
    size_t vl = valueLen(t_, i, len_);
    if (!vl) return;
    s.vs = i;
    s.vl = vl;
    if (n_ < kMax) m_[n_++] = s;
    i = skipWs(t_, i + vl, len_);
    if (i < len_ && t_[i] == ',') { i = skipWs(t_, i + 1, len_); continue; }
    if (i < len_ && t_[i] == '}') { valid_ = true; return; }
    return;
  }
}

bool JsonReader::find(const char* key, Span& s) const {
  if (!valid_) return false;
  size_t kl = strlen(key);
  for (size_t i = 0; i < n_; i++) {
    if (m_[i].kl == kl && memcmp(t_ + m_[i].ks, key, kl) == 0) { s = m_[i]; return true; }
  }
  return false;
}

bool JsonReader::has(const char* key) const { Span s; return find(key, s); }

bool JsonReader::getString(const char* key, std::string& out) const {
  Span s;
  if (!find(key, s) || t_[s.vs] != '"') return false;
  return jsonUnquote(t_ + s.vs, s.vl, out) == s.vl;
}

bool JsonReader::getNumber(const char* key, double& out) const {
  Span s;
  if (!find(key, s)) return false;
  char c = t_[s.vs];
  if (!(c == '-' || (c >= '0' && c <= '9'))) return false;
  std::string v(t_ + s.vs, s.vl);
  char* end = nullptr;
  out = strtod(v.c_str(), &end);
  return end && *end == '\0';
}

bool JsonReader::getInt(const char* key, long& out) const {
  double d;
  if (!getNumber(key, d)) return false;
  out = (long)(d < 0 ? d - 0.5 : d + 0.5);
  return true;
}

bool JsonReader::getBool(const char* key, bool& out) const {
  Span s;
  if (!find(key, s)) return false;
  if (s.vl == 4 && memcmp(t_ + s.vs, "true", 4) == 0) { out = true; return true; }
  if (s.vl == 5 && memcmp(t_ + s.vs, "false", 5) == 0) { out = false; return true; }
  return false;
}

bool JsonReader::getRaw(const char* key, std::string& out) const {
  Span s;
  if (!find(key, s)) return false;
  out.assign(t_ + s.vs, s.vl);
  return true;
}

std::string JsonReader::keyAt(size_t i) const {
  if (i >= n_) return std::string();
  std::string k;
  jsonUnquote(t_ + m_[i].ks - 1, m_[i].kl + 2, k);
  return k;
}

std::string JsonReader::rawAt(size_t i) const {
  return i < n_ ? std::string(t_ + m_[i].vs, m_[i].vl) : std::string();
}

static int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static void putUtf8(std::string& o, unsigned cp) {
  if (cp < 0x80) o += (char)cp;
  else if (cp < 0x800) { o += (char)(0xC0 | (cp >> 6)); o += (char)(0x80 | (cp & 0x3F)); }
  else if (cp < 0x10000) {
    o += (char)(0xE0 | (cp >> 12)); o += (char)(0x80 | ((cp >> 6) & 0x3F)); o += (char)(0x80 | (cp & 0x3F));
  } else {
    o += (char)(0xF0 | (cp >> 18)); o += (char)(0x80 | ((cp >> 12) & 0x3F));
    o += (char)(0x80 | ((cp >> 6) & 0x3F)); o += (char)(0x80 | (cp & 0x3F));
  }
}

size_t jsonUnquote(const char* s, size_t len, std::string& out) {
  out.clear();
  if (!len || s[0] != '"') return 0;
  size_t i = 1;
  while (i < len) {
    char c = s[i];
    if (c == '"') return i + 1;
    if ((unsigned char)c < 0x20) return 0;
    if (c != '\\') { out += c; i++; continue; }
    if (i + 1 >= len) return 0;
    char e = s[i + 1];
    i += 2;
    switch (e) {
      case '"': out += '"'; break;
      case '\\': out += '\\'; break;
      case '/': out += '/'; break;
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'u': {
        if (i + 4 > len) return 0;
        unsigned cp = 0;
        for (int k = 0; k < 4; k++) {
          int h = hexVal(s[i + k]);
          if (h < 0) return 0;
          cp = cp * 16 + (unsigned)h;
        }
        i += 4;
        // Surrogate pair.
        if (cp >= 0xD800 && cp <= 0xDBFF && i + 6 <= len && s[i] == '\\' && s[i + 1] == 'u') {
          unsigned lo = 0;
          bool ok = true;
          for (int k = 0; k < 4; k++) {
            int h = hexVal(s[i + 2 + k]);
            if (h < 0) { ok = false; break; }
            lo = lo * 16 + (unsigned)h;
          }
          if (ok && lo >= 0xDC00 && lo <= 0xDFFF) {
            cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
            i += 6;
          }
        }
        putUtf8(out, cp);
        break;
      }
      default: return 0;
    }
  }
  return 0;
}

}  // namespace pb
