// microSD storage: SDMMC (1-bit) or SPI, per board profile.
//
// The card is mounted at boot if present. A card put in later is mounted on demand
// (`fs mount`, or the next write that needs it, at most every few seconds). A write
// error unmounts it: the card was probably removed, and everything that writes checks
// storageMounted() first.
#pragma once
#include <Arduino.h>
#include <FS.h>

#include <string>

#include "core/boards.h"
#include "core/json.h"

bool storageBegin(const pb::BoardProfile& board);
bool storageConfigured();          // this board has an SD slot
bool storageMounted();
bool storageEnsureMounted();       // mounts if needed (rate-limited); true when mounted
bool storageMount(String& err);
void storageUnmount();             // stops recording and timelapse first
void storageWriteFailed(const char* what);
fs::FS& storageFs();
const char* storageInterface();    // "sdmmc-1bit", "spi", "none"
const char* storageCardType();     // "SDHC", "SDSC", "MMC", "none", "unknown"
uint64_t storageTotal();           // bytes, 0 when not mounted
uint64_t storageUsed();            // cached; refreshed after writes (storageRefreshSoon)
void storageRefreshSoon();
void storageLoop();                // refreshes the cached usage when due (call from a task that may block)

bool storageMkdirs(const char* dir);
bool storageSave(const char* path, const uint8_t* data, size_t len, String& err);
bool storageRemove(const char* path, String& err);   // file or empty directory
bool storageStat(const char* path, bool& isDir, uint64_t& size);
// Lists a directory into w as {"path","entries":[{name,dir,size}],"total","offset"}.
bool storageList(const char* path, int offset, int limit, pb::JsonWriter& w, String& err);
void storageJson(pb::JsonWriter& w);   // GET /api/storage

// Erase the card and make it FAT32 (or FAT16 when small), in a task: a large card takes up to a
// minute. Recording and timelapse stop first; the card mounts again when it is done.
bool storageFormatStart(String& err);
bool storageFormatting();
const char* storageFormatError();      // why the last format failed, "" if it did not
