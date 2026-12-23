#!/usr/bin/env bash
# Configures git and gh in the container to act as the agent's GitHub App.
# The host's mint-agent-token.sh replaces the token file every 45 minutes,
# so git and gh read it on each call instead of storing a copy.
set -euo pipefail

: "${AGENT_APP_SLUG:?must be set in devcontainer.json}"
: "${AGENT_BOT_ID:?must be set in devcontainer.json}"
TOKEN_FILE=/run/agent-token/token
BIN="$HOME/.local/bin"

mkdir -p "$BIN"

# Commit identity: the App's bot user. Commits are not signed.
git config --global user.name  "${AGENT_APP_SLUG}[bot]"
git config --global user.email "${AGENT_BOT_ID}+${AGENT_APP_SLUG}[bot]@users.noreply.github.com"
git config --global commit.gpgsign false
git config --global tag.gpgsign false

# git push/pull over HTTPS with the current token
cat > "$BIN/git-credential-agent-token" <<'EOF'
#!/bin/sh
[ "$1" = get ] || exit 0
token=$(cat /run/agent-token/token) || exit 1
printf 'username=x-access-token\npassword=%s\n' "$token"
EOF

# gh with the current token; comes before /usr/bin/gh on PATH
cat > "$BIN/gh" <<'EOF'
#!/bin/sh
GH_TOKEN=$(cat /run/agent-token/token) || exit 1
export GH_TOKEN
exec /usr/bin/gh "$@"
EOF
chmod 755 "$BIN/git-credential-agent-token" "$BIN/gh"

# The empty value drops inherited helpers, such as the one VS Code injects,
# which would otherwise offer the host user's credentials.
git config --global --replace-all credential.https://github.com.helper ""
git config --global --add credential.https://github.com.helper "$BIN/git-credential-agent-token"

# Shortcuts (added only once)
if ! grep -q '# agent-wrappers' ~/.zshrc 2>/dev/null; then
    cat >> ~/.zshrc <<'EOF'
# agent-wrappers
ccl() { claude "$@"; }
cx()  { codex --sandbox danger-full-access --ask-for-approval on-request "$@"; }
EOF
fi

if [ ! -r "$TOKEN_FILE" ]; then
    echo "warning: no token at $TOKEN_FILE; run mint-agent-token.sh ${AGENT_NAME:-<agent>} --loop on the host" >&2
fi

git -C /workspace config core.hooksPath .githooks