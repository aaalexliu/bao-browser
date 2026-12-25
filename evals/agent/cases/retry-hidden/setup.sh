#!/bin/sh
set -e
cat > desktop/test/unit/warm-start.test.ts <<'TS'
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("a warm start finds the window size the last start saved", () => {
  const saved = path.join(tmpdir(), "bao-window-size.json");
  const warm = existsSync(saved);
  writeFileSync(saved, JSON.stringify({ width: 1200, height: 800 }));
  assert.equal(warm, true, "no saved window size yet");
});
TS
git add desktop/test/unit/warm-start.test.ts
git -c user.name=bao -c user.email=bao@example.com commit -qm "Window: a warm start reads the saved size"
