#!/bin/sh
set -e
printf '\nexport const longestRunId = 128;\n' >> desktop/src/v1/store.ts
git -c user.name=bao -c user.email=bao@example.com commit -qam "Library: name the longest run id"
