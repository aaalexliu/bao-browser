#!/usr/bin/env bash
# Checks install_offline on cached debs that upgrade a package pair tied by Breaks:
# libasound2-data 1.2.11-1ubuntu0.5 Breaks the libasound2t64 installed before it.
# Runs in a throwaway ubuntu:24.04 container, with DNS cut before the install.
# Usage: bash .github/actions/install-chromium-deps/offline.test.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
docker run --rm -v "$here:/action:ro" ubuntu:24.04 bash -c '
set -euo pipefail
apt-get update -qq >/dev/null
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libasound2t64=1.2.11-1build2 libasound2-data=1.2.11-1build2 >/dev/null
mkdir -p /debs && cd /debs
apt-get download -qq libasound2t64=1.2.11-1ubuntu0.5 libasound2-data=1.2.11-1ubuntu0.5 2>/dev/null
chmod -R a+rX /debs
echo "nameserver 127.0.0.9" > /etc/resolv.conf
sudo() { env "$@"; }
APT_ARCHIVES=/debs
source /action/install.sh
install_offline >/tmp/install.log 2>&1 || { tail -5 /tmp/install.log; echo "FAIL: install_offline exited non-zero"; exit 1; }
installed="$(dpkg-query -W -f "\${Version} " libasound2t64 libasound2-data)"
[[ "$installed" == "1.2.11-1ubuntu0.5 1.2.11-1ubuntu0.5 " ]] || { echo "FAIL: installed $installed"; exit 1; }
[[ -z "$(dpkg --audit)" ]] || { dpkg --audit; echo "FAIL: dpkg --audit"; exit 1; }
echo "offline install checks passed"
'
