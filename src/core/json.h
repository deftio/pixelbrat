// Pixelbrat core: a tiny JSON writer and a flat-object reader. No Arduino, no heap
// beyond std::string. Everything the device says over HTTP, SSE or BLE is built here,
// so escaping is in one place and unit-tested.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string>

namespace pb {

// Appends JSON to a std::string. Commas are inserted automatically:
//   JsonWriter j; j.beginObject(); j.key("a"); j.num(1); j.key("b"); j.str("x"); j.endObject();
class JsonWriter {
 public:
  JsonWriter& beginObject();
  JsonWriter& endObject();
  JsonWriter& beginArray();
  JsonWriter& endArray();
  JsonWriter& key(const char* k);
  JsonWriter& str(const char* s);          // nullptr writes null
  JsonWriter& str(const std::string& s) { return str(s.c_str()); }
  JsonWriter& num(long long v);
  JsonWriter& unum(unsigned long long v);
  JsonWriter& real(double v, int decimals = 2);
  JsonWriter& boolean(bool v);
  JsonWriter& null();
  JsonWriter& raw(const char* json);       // already-valid JSON (a nested document)

  // Shorthands for "key": value.
  JsonWriter& kv(const char* k, const char* s) { return key(k).str(s); }
  JsonWriter& kv(const char* k, const std::string& s) { return key(k).str(s.c_str()); }
  JsonWriter& kv(const char* k, long long v) { return key(k).num(v); }
  JsonWriter& kv(const char* k, int v) { return key(k).num(v); }
  JsonWriter& kv(const char* k, unsigned v) { return key(k).unum(v); }
  JsonWriter& kv(const char* k, unsigned long v) { return key(k).unum(v); }
  JsonWriter& kv(const char* k, unsigned long long v) { return key(k).unum(v); }
  JsonWriter& kv(const char* k, bool v) { return key(k).boolean(v); }
  JsonWriter& kvReal(const char* k, double v, int decimals = 2) { return key(k).real(v, decimals); }

  const std::string& text() const { return out_; }
  std::string& text() { return out_; }
  void clear() { out_.clear(); depth_ = 0; first_ = true; }

 private:
  void sep();
  std::string out_;
  int depth_ = 0;
  bool first_ = true;     // next value is the first in its container
  bool afterKey_ = false; // a key was just written: no comma before the value
};

// Escapes s for a JSON string body (no surrounding quotes): quotes, backslash,
// control characters. UTF-8 passes through unchanged.
std::string jsonEscape(const char* s);

// Reads top-level members of one flat JSON object: {"a":1,"b":"x","c":true}.
// Nested objects/arrays are skipped (their raw text is available with getRaw).
// Returns false from the getters when the key is absent or of the wrong type.
class JsonReader {
 public:
  explicit JsonReader(const char* text, size_t len = (size_t)-1);
  bool valid() const { return valid_; }
  bool has(const char* key) const;
  bool getString(const char* key, std::string& out) const;
  bool getNumber(const char* key, double& out) const;
  bool getInt(const char* key, long& out) const;
  bool getBool(const char* key, bool& out) const;
  bool getRaw(const char* key, std::string& out) const;   // the value's JSON text
  // Iterate members: index 0..count()-1.
  size_t count() const { return n_; }
  std::string keyAt(size_t i) const;
  std::string rawAt(size_t i) const;

 private:
  static const size_t kMax = 48;
  struct Span { size_t ks, kl, vs, vl; };
  bool find(const char* key, Span& s) const;
  const char* t_;
  size_t len_;
  Span m_[kMax];
  size_t n_ = 0;
  bool valid_ = false;
};

// Decodes a JSON string literal starting at s[0] == '"'. Writes the unescaped
// text to out and returns the number of bytes consumed, or 0 on error.
size_t jsonUnquote(const char* s, size_t len, std::string& out);

}  // namespace pb
