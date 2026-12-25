#!/bin/sh
set -e
sed -i '' 's|border-radius:var(--radius);padding:6px 12px;max-width:100%|border-radius:var(--radius);padding:8px 14px;max-width:100%|' desktop/src/mcp/viewer.ts
git diff --quiet && { echo "setup: the viewer edit did not apply" >&2; exit 1; }
git -c user.name=bao -c user.email=bao@example.com commit -qam "Cards: give the step card's buttons more room"
