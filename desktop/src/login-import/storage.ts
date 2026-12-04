// localStorage and IndexedDB for the clicked site's origins only.
// localStorage is one LevelDB (`Local Storage/leveldb`), or from Chromium 156
// one SQLite file (`LocalStorage`), for every origin. IndexedDB is one
// directory per origin. Other origins are not returned and not copied.

import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { siteOrigin } from "./sites";

export interface StorageItem {
  origin: string;
  key: string;
  value: string;
}

interface LevelDb {
  open(): Promise<void>;
  iterator(): AsyncIterable<[Uint8Array, Uint8Array]>;
  close(): Promise<void>;
}

export function originsForSite(site: string, extra: string[] = []): string[] {
  const clicked = siteOrigin(site);
  const host = new URL(clicked).hostname;
  const out: string[] = [];
  for (const candidate of [clicked, ...extra]) {
    let origin: string;
    try {
      origin = siteOrigin(candidate);
    } catch {
      continue;
    }
    if (new URL(origin).hostname !== host) continue;
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

/** Chrome's database identifier: scheme_host_port, default port as 0. */
export function indexedDbIdentifier(origin: string): string {
  const url = new URL(origin);
  const scheme = url.protocol.replace(":", "");
  let host = url.hostname.toLowerCase();
  if (host.includes(":")) {
    if (!host.startsWith("[")) host = `[${host}]`;
    host = host.replace(/:/g, "_");
  }
  const port = url.port || "0";
  return `${scheme}_${host}_${port}`;
}

/**
 * A profile with no store, or a SQLite store with no maps tables, has zero items.
 * A store that exists but cannot be read throws, so the import does not report zero.
 */
export async function readLocalStorage(profileDir: string, origins: string[]): Promise<StorageItem[]> {
  const wanted = new Set(origins);
  const items: StorageItem[] = [];
  const levelDir = path.join(profileDir, "Local Storage", "leveldb");
  if (existsSync(levelDir)) {
    items.push(...entriesToItems(await readStore(levelDir, () => readLevelDb(levelDir)), wanted));
  }
  const sqliteFile = path.join(profileDir, "LocalStorage");
  if (existsSync(sqliteFile)) {
    items.push(...await readStore(sqliteFile, () => readSqliteLocalStorage(sqliteFile, wanted)));
  }
  return items;
}

/** A LevelDB open error says only "Database failed to open", so the message names the store and the cause. */
async function readStore<T>(store: string, read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Bao could not read Chrome's localStorage at ${store}: ${reason}${cause}`, { cause: error });
  }
}

/** A profile with no IndexedDB folder has no databases. A folder that exists but cannot be listed throws, so the import does not report zero. */
function indexedDbNames(root: string): string[] {
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root);
  } catch (error) {
    throw new Error(`Bao could not read Chrome's IndexedDB at ${root}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export function matchingIndexedDbOrigins(profileDir: string, origins: string[]): string[] {
  const names = indexedDbNames(path.join(profileDir, "IndexedDB"));
  const found: string[] = [];
  for (const origin of origins) {
    const prefix = `${indexedDbIdentifier(origin)}.indexeddb`;
    if (names.some((name) => name.startsWith(prefix) && !name.includes(".."))) found.push(origin);
  }
  return found;
}

export function copyIndexedDb(sourceProfile: string, baoUserData: string, origins: string[]): string[] {
  const srcRoot = path.join(sourceProfile, "IndexedDB");
  const names = indexedDbNames(srcRoot);
  const destRoot = path.join(baoUserData, "Default", "IndexedDB");
  const copied: string[] = [];
  for (const origin of origins) {
    const prefix = `${indexedDbIdentifier(origin)}.indexeddb`;
    let any = false;
    for (const name of names) {
      if (!name.startsWith(prefix) || name.includes("..")) continue;
      const from = path.join(srcRoot, name);
      mkdirSync(destRoot, { recursive: true });
      cpSync(from, path.join(destRoot, name), {
        recursive: true,
        filter: (src) => path.basename(src) !== "LOCK",
      });
      any = true;
    }
    if (any) copied.push(origin);
  }
  return copied;
}

/** Chrome can leave LOCK behind after a clean exit. A stale lock blocks the next open. */
export function clearIndexedDbLocks(profileDir: string): void {
  const root = path.join(profileDir, "Default", "IndexedDB");
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const lock = path.join(root, name, "LOCK");
    if (existsSync(lock)) unlinkSync(lock);
  }
}

export async function setLocalStorageItems(
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  items: StorageItem[],
): Promise<number> {
  try {
    await send("DOMStorage.enable", {});
  } catch {
    // setDOMStorageItem still works on current Chrome without the enable call.
  }
  let stored = 0;
  for (const item of items) {
    try {
      await send("DOMStorage.setDOMStorageItem", {
        storageId: { securityOrigin: item.origin, isLocalStorage: true },
        key: item.key,
        value: item.value,
      });
      stored += 1;
    } catch {
      // One bad item does not drop the rest. The value stays out of the error.
    }
  }
  return stored;
}

export function decodeStorageBytes(bytes: Buffer): string {
  if (bytes.length === 0) return "";
  const tag = bytes[0];
  const rest = bytes.subarray(1);
  if (tag === 0x01) return rest.toString("latin1");
  if (tag === 0x00) return rest.toString("utf16le");
  return bytes.toString("utf16le");
}

export function encodeStorageBytes(value: string, utf16 = false): Buffer {
  if (!utf16 && [...value].every((ch) => ch.charCodeAt(0) <= 0xff)) {
    return Buffer.concat([Buffer.from([0x01]), Buffer.from(value, "latin1")]);
  }
  return Buffer.concat([Buffer.from([0x00]), Buffer.from(value, "utf16le")]);
}

export function localStorageKey(origin: string, itemKey: string, utf16Key = false): Buffer {
  return Buffer.concat([
    Buffer.from("_", "utf8"),
    Buffer.from(origin, "utf8"),
    Buffer.from([0x00]),
    encodeStorageBytes(itemKey, utf16Key),
  ]);
}

function entriesToItems(entries: { key: Buffer; value: Buffer }[], wanted: Set<string>): StorageItem[] {
  const items: StorageItem[] = [];
  for (const entry of entries) {
    const parsed = parseLocalStorageKey(entry.key);
    if (!parsed || !wanted.has(parsed.origin)) continue;
    items.push({ origin: parsed.origin, key: parsed.itemKey, value: decodeStorageBytes(entry.value) });
  }
  return items;
}

function parseLocalStorageKey(key: Buffer): { origin: string; itemKey: string } | null {
  if (key.length < 3 || key[0] !== 0x5f) return null;
  const sep = key.indexOf(0x00, 1);
  if (sep < 0) return null;
  const origin = key.subarray(1, sep).toString("utf8");
  if (!origin.startsWith("http://") && !origin.startsWith("https://")) return null;
  return { origin, itemKey: decodeStorageBytes(key.subarray(sep + 1)) };
}

async function readLevelDb(dir: string): Promise<{ key: Buffer; value: Buffer }[]> {
  const { ClassicLevel } = require("classic-level") as {
    ClassicLevel: new (location: string, options: Record<string, unknown>) => LevelDb;
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "bao-level-"));
  const copy = path.join(tmp, "leveldb");
  cpSync(dir, copy, { recursive: true, filter: (src) => path.basename(src) !== "LOCK" });
  const db = new ClassicLevel(copy, { createIfMissing: false, readOnly: true, keyEncoding: "buffer", valueEncoding: "buffer" });
  const entries: { key: Buffer; value: Buffer }[] = [];
  try {
    // An explicit open throws the open error. A deferred open surfaces only as "Iterator is not open".
    await db.open();
    for await (const [key, value] of db.iterator()) {
      entries.push({ key: Buffer.from(key), value: Buffer.from(value) });
    }
  } finally {
    await db.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
  return entries;
}

function readSqliteLocalStorage(file: string, wanted: Set<string>): StorageItem[] {
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (file: string, options: { readOnly: boolean }) => {
      prepare(sql: string): { all(): Record<string, unknown>[] };
      close(): void;
    };
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "bao-lsql-"));
  const dest = path.join(tmp, "local.sqlite");
  try {
    copyFileSync(file, dest);
    for (const ext of ["-wal", "-shm"]) {
      if (existsSync(file + ext)) copyFileSync(file + ext, dest + ext);
    }
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  const db = new DatabaseSync(dest, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name)));
    if (!tables.has("maps") || !tables.has("map_entries")) return [];
    const rows = db.prepare("SELECT maps.storage_key AS storage_key, map_entries.key AS item_key, map_entries.value AS item_value, map_entries.value_compression_type AS compression FROM maps JOIN map_entries ON map_entries.map_id = maps.row_id").all();
    const items: StorageItem[] = [];
    for (const row of rows) {
      const origin = storageKeyOrigin(asBuffer(row.storage_key));
      if (!origin || !wanted.has(origin)) continue;
      const value = storedValue(asBuffer(row.item_value), Number(row.compression));
      if (!value) continue;
      items.push({ origin, key: decodeStorageBytes(asBuffer(row.item_key)), value: decodeStorageBytes(value) });
    }
    return items;
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Chrome compresses a large value with zstd (type 1). An unknown type is skipped. */
function storedValue(bytes: Buffer, compression: number): Buffer | null {
  if (compression === 0) return bytes;
  if (compression === 1) return zstdDecompressSync(bytes);
  return null;
}

/** A first-party storage key is the origin and a slash. A partitioned key carries more after it and is skipped. */
function storageKeyOrigin(bytes: Buffer): string | null {
  const text = bytes.toString("utf8");
  if (!text.startsWith("http://") && !text.startsWith("https://")) return null;
  let origin: string;
  try { origin = new URL(text).origin; } catch { return null; }
  return text === `${origin}/` ? origin : null;
}

function asBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === "string") return Buffer.from(value);
  return Buffer.alloc(0);
}
