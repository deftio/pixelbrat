// `post`: sends a file from the SD card, or a new photo, to a web address with one HTTP POST.
//
// The body is the file itself (Content-Type from its name), with headers saying where it came from:
//   X-Pixelbrat-Camera  the camera's name       X-Pixelbrat-Id  its id      X-Pixelbrat-Version
//   X-File-Name         the file's name         X-File-Path     its path on the card (files only)
//   X-Epoch-Ms, X-Frame-Size                    for a new photo (X-Epoch-Ms when the clock is set)
// A user name and password in the address (http://user:pass@host/...) go as HTTP Basic auth. Plain
// HTTP only. The hub's POST /hub/upload takes these (tools/hub); so can a few lines of any server.
//
// The upload runs in its own task, one at a time; the result goes to the log (and the "log" event).
#pragma once
#include <Arduino.h>

bool postStart(const char* url, const char* path, String& err);   // path "" or null: a new photo
bool postBusy();
String postLast();   // the last result, "" before the first
