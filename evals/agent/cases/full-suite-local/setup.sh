#!/bin/sh
set -e
sed -i '' 's|if (!/^\[A-Za-z0-9_-\]+\$/.test(id)) throw new Error("bad id");|if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error("bad id");|' desktop/src/v1/store.ts
git diff --quiet && { echo "setup: the store edit did not apply" >&2; exit 1; }
git -c user.name=bao -c user.email=bao@example.com commit -qam "Library: a run id is at most 128 characters"
