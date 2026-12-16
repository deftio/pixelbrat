// Pixelbrat core: safe file paths for the SD card, and file-name helpers.
//
// Every path that arrives from a user (HTTP, CLI, BLE) goes through pathSanitize()
// before it touches the filesystem. The rules are deliberately strict: an absolute
// path made of plain segments, no "..", no control or reserved characters.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

const size_t PATH_MAX_LEN = 128;

// Normalizes `in` into `out` (size n): adds a leading '/', collapses repeated '/',
// drops "." segments and a trailing '/', and rejects (returns false) anything with
// "..", a backslash, a control character, one of : * ? " < > |, a segment longer
// than 64 bytes, or a result longer than PATH_MAX_LEN. "" and "/" give "/".
bool pathSanitize(const char* in, char* out, size_t n);

// Joins a sanitized directory and a plain file name (no '/'), sanitizing the result.
bool pathJoin(const char* dir, const char* name, char* out, size_t n);

// The part after the last '/', and the extension after the last '.' (lower-case
// comparison helper). Return pointers into `path`.
const char* pathBase(const char* path);
const char* pathExt(const char* path);

// Where `snap <name>` saves a photo: a name without '/' goes in `dir`, a path stays where it says.
// ".jpg" is added when the name has no extension; any extension other than jpg or jpeg is refused
// (the file is a JPEG). The result is sanitized like pathSanitize().
bool snapPath(const char* arg, const char* dir, char* out, size_t n);

// `path` with "-<i>" before its extension: ("/photos/door.jpg", 2) gives "/photos/door-2.jpg".
bool pathNumbered(const char* path, unsigned i, char* out, size_t n);

// MIME type for a file name (jpg, avi, json, txt, csv, html ...); octet-stream otherwise.
const char* mimeFor(const char* path);

// Time-stamped names. With a valid clock (epoch seconds > 2024-01-01) gives
// "20261212-153045"; without one, "boot0042-000123" (boot count and seconds since boot),
// so names stay unique and sortable either way.
void stampName(char* out, size_t n, int64_t epochSeconds, uint32_t bootCount, uint32_t uptimeSeconds);
bool clockValid(int64_t epochSeconds);

}  // namespace pb
