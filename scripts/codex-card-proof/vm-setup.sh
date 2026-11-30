# Runs inside the proof VM (`tart exec -i <vm> sh < vm-setup.sh`), after run.sh copied ChatGPT.app, ~/bao-dev and
# ~/proof in. Points Codex at the scripted stand-in for the Responses API through a custom model provider that needs no
# OpenAI sign-in, adds Bao as a local MCP server, and starts the fixture page. run.sh starts the stand-in.
# The VM's admin password is admin.
set -eu
proof="$HOME/proof"
node=/opt/homebrew/bin/node

# Grow the APFS container into the space run.sh added to the disk.
store=$(diskutil apfs list | awk '/Physical Store/ {print $NF; exit}')
echo admin | sudo -S -p '' diskutil apfs resizeContainer "$store" 0 > /dev/null 2>&1 || true

# The wrapper keeps Bao's MCP traffic for the proof.
mkdir -p "$proof/bao-home" "$proof/profiles/Default" "$proof/work" "$HOME/.codex"
printf '{"profile":{"info_cache":{"Default":{"name":"Proof"}}}}' > "$proof/profiles/Local State"
printf '{}' > "$proof/profiles/Default/Preferences"
cat > "$proof/bao-mcp.sh" <<EOF
#!/bin/sh
export BAO_HOME="$proof/bao-home" BAO_AGENT_BROWSER_PROFILE_ROOT="$proof/profiles" BAO_AGENT_BROWSER="$HOME/bao-dev/agent-browser/agent-browser" BAO_HEAL_CURSOR_ACCOUNT=0 BAO_HEADED=1
tee -a "$proof/mcp-in.jsonl" | $node "$HOME/bao-dev/bao/src/app/cli.js" mcp | tee -a "$proof/mcp-out.jsonl"
EOF
chmod +x "$proof/bao-mcp.sh"

# requires_openai_auth = false lets the Codex app and the CLI start with no account.
cat > "$HOME/.codex/config.toml" <<EOF
check_for_update_on_startup = false
model = "scripted-bao-proof"
model_provider = "proof"
approval_policy = "never"
sandbox_mode = "read-only"

[model_providers.proof]
name = "Scripted Bao proof"
base_url = "http://127.0.0.1:8787/v1"
env_key = "PROOF_API_KEY"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 900000

[projects."$proof/work"]
trust_level = "trusted"

[mcp_servers.bao]
command = "$proof/bao-mcp.sh"
default_tools_approval_mode = "approve"
EOF
launchctl setenv PROOF_API_KEY scripted-proof
# bao-vm keeps a Terminal window from its setup; open the CLI's window alone.
defaults write com.apple.Terminal NSQuitAlwaysKeepsWindows -bool false
rm -rf "$HOME/Library/Saved Application State/com.apple.Terminal.savedState"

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
(nohup python3 -m http.server 8788 --bind 127.0.0.1 > fixture.out 2>&1 &)
until curl -sf http://127.0.0.1:8788/ > /dev/null; do sleep 1; done
