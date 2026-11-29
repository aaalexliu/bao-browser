# Runs inside the proof VM (`tart exec -i <vm> sh < vm-setup.sh`), after run.sh copied Claude.app, ~/bao-dev and ~/proof in.
# Puts Claude Desktop in third-party mode against the scripted gateway, adds Bao as a local MCP server,
# and starts the gateway and the fixture page. The VM's admin password is admin.
set -eu
proof="$HOME/proof"
node=/opt/homebrew/bin/node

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
# capability, so Bao would send no cards. The wrapper keeps the MCP traffic for the proof.
mkdir -p "$proof/bao-home" "$proof/profiles/Default" "$HOME/Library/Application Support/Claude-3p"
printf '{"profile":{"info_cache":{"Default":{"name":"Proof"}}}}' > "$proof/profiles/Local State"
printf '{}' > "$proof/profiles/Default/Preferences"
cat > "$proof/bao-mcp.sh" <<EOF
#!/bin/sh
export BAO_HOME="$proof/bao-home" BAO_AGENT_BROWSER_PROFILE_ROOT="$proof/profiles" BAO_AGENT_BROWSER="$HOME/bao-dev/agent-browser/agent-browser" BAO_HEAL_CURSOR_ACCOUNT=0 BAO_HEADED=1
tee -a "$proof/state/mcp-in.jsonl" | $node "$HOME/bao-dev/bao/src/app/cli.js" mcp | tee -a "$proof/state/mcp-out.jsonl"
EOF
chmod +x "$proof/bao-mcp.sh"
printf '{"mcpServers":{"bao":{"command":"%s"}}}' "$proof/bao-mcp.sh" > "$HOME/Library/Application Support/Claude-3p/claude_desktop_config.json"

cp "$proof/fixture.html" "$proof/index.html"
cd "$proof"
(nohup $node gateway.mjs 8787 plan.json state > state/gateway.out 2>&1 &)
(nohup python3 -m http.server 8788 --bind 127.0.0.1 > state/fixture.out 2>&1 &)
until curl -sf http://127.0.0.1:8787/v1/models > /dev/null && curl -sf http://127.0.0.1:8788/ > /dev/null; do sleep 1; done
open -a Claude
