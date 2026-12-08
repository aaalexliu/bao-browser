# Runs inside the proof VM (`tart exec -i <vm> sh < vm-setup.sh`), after run.sh copied Claude.app, ~/bao-dev and ~/proof in.
# Puts Claude Desktop in third-party mode against the scripted gateway, adds Bao as a local MCP server,
# and starts the gateway and the fixture page. The VM's admin password is admin.
set -eu
proof="$HOME/proof"
node=/opt/homebrew/bin/node

# Grow the APFS container into the space run.sh added to the disk.
store=$(diskutil apfs list | awk '/Physical Store/ {print $NF; exit}')
echo admin | sudo -S -p '' diskutil apfs resizeContainer "$store" 0 > /dev/null 2>&1 || true
df -h / | tail -1

# Third-party mode with a gateway needs no Claude account. A machine-wide managed profile is the
# documented place for these keys; Claude reads it at launch.
plist=/tmp/com.anthropic.claudefordesktop.plist
plutil -create xml1 "$plist"
plutil -insert inferenceProvider -string gateway "$plist"
plutil -insert inferenceGatewayBaseUrl -string http://127.0.0.1:8787 "$plist"
plutil -insert inferenceGatewayApiKey -string scripted-proof "$plist"
plutil -insert inferenceModels -string '["claude-sonnet-4-5"]' "$plist"
plutil -insert deploymentMode -string 3p "$plist"
plutil -insert coworkTabEnabled -bool false "$plist"
plutil -insert isClaudeCodeForDesktopEnabled -bool false "$plist"
plutil -insert chatTabEnabled -bool true "$plist"
plutil -insert disableAutoUpdates -bool true "$plist"
echo admin | sudo -S -p '' mkdir -p "/Library/Managed Preferences"
echo admin | sudo -S -p '' cp "$plist" "/Library/Managed Preferences/com.anthropic.claudefordesktop.plist"

# Bao must be a user local server: Claude connects a managedMcpServers entry without the MCP Apps
# capability, so Bao would send no cards. mcp-tap.mjs keeps the MCP traffic for the proof. The wrapper starts Bao
# inside its folder, as Bao.app's bao-mcp does, so an update that replaces the folder hits the same case.
mkdir -p "$proof/bao-home" "$proof/profiles/Default" "$HOME/Library/Application Support/Claude-3p"
printf '{"profile":{"info_cache":{"Default":{"name":"Proof"}}}}' > "$proof/profiles/Local State"
printf '{}' > "$proof/profiles/Default/Preferences"
cat > "$proof/bao-mcp.sh" <<EOF
#!/bin/sh
export BAO_HOME="$proof/bao-home" BAO_AGENT_BROWSER_PROFILE_ROOT="$proof/profiles" BAO_AGENT_BROWSER="$HOME/bao-dev/agent-browser/agent-browser" BAO_HEADED=1
cd "$HOME/bao-dev/bao" && exec $node "$proof/mcp-tap.mjs" "$proof/state" $node "$HOME/bao-dev/bao/src/app/cli.js" mcp
EOF
chmod +x "$proof/bao-mcp.sh"
printf '{"mcpServers":{"bao":{"command":"%s"}}}' "$proof/bao-mcp.sh" > "$HOME/Library/Application Support/Claude-3p/claude_desktop_config.json"

# The first Chrome start in a fresh clone takes longer than the 15 seconds Bao gives it, so start it once here.
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$chrome" --headless=new --user-data-dir=/tmp/warm-chrome --remote-debugging-port=0 --no-first-run about:blank > /dev/null 2>&1 &
warm=$!
i=0
until [ -s /tmp/warm-chrome/DevToolsActivePort ] || [ $i -ge 90 ]; do sleep 2; i=$((i + 1)); done
kill $warm 2> /dev/null || true; wait $warm 2> /dev/null || true
sleep 2; rm -rf /tmp/warm-chrome || true

cp "$proof/fixture.html" "$proof/index.html"
cd "$proof"
(nohup $node gateway.mjs 8787 plan.json state > state/gateway.out 2>&1 &)
(nohup python3 -m http.server 8788 --bind 127.0.0.1 > state/fixture.out 2>&1 &)
until curl -sf http://127.0.0.1:8787/v1/models > /dev/null && curl -sf http://127.0.0.1:8788/ > /dev/null; do sleep 1; done
open -a Claude
