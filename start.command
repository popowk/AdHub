#!/bin/zsh
set -eu
cd "${0:A:h}"
for candidate in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node \
    "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"; do
  if [[ -x "$candidate" ]] && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null; then
    exec "$candidate" --env-file-if-exists=.env server.mjs --open
  fi
done
print -u2 "AdHub 需要 Node.js 24 或 26，请安装后再打开。"
exit 1
