import { hasTable, openSqlite } from "./bound-sign-in";
import { decryptCookieValue, deriveAesKey, MAC_ITERATIONS } from "./crypto";
import { findCookieDb, readMetaVersion } from "./read";

const MOCK_KEYCHAIN_PASSWORD = "mock_password";

export function storeOldMockCookiesPlain(profileDir: string): void {
  const db = process.platform === "darwin" ? findCookieDb(profileDir) : null;
  if (!db) return;
  const sqlite = openSqlite(db.file);
  try {
    if (!hasTable(sqlite, "cookies")) return;
    const old = sqlite.prepare("SELECT rowid AS id, host_key, encrypted_value FROM cookies WHERE substr(encrypted_value, 1, 3) = CAST('v10' AS BLOB)").all();
    if (!old.length) return;
    const meta = readMetaVersion(sqlite);
    const ring = { v10: deriveAesKey(MOCK_KEYCHAIN_PASSWORD, MAC_ITERATIONS) };
    const store = sqlite.prepare("UPDATE cookies SET value = ?, encrypted_value = x'' WHERE rowid = ?");
    sqlite.exec("BEGIN");
    for (const row of old) {
      const cookie = decryptCookieValue(Buffer.from(row.encrypted_value as Uint8Array), String(row.host_key), meta, ring);
      if (cookie.ok) store.run(cookie.value, row.id);
    }
    sqlite.exec("COMMIT");
  } finally { sqlite.close(); }
}
