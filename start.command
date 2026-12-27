#!/bin/zsh
set -eu
cd "${0:A:h}"
for candidate in "${^path[@]}"/node /opt/homebrew/bin/node /usr/local/bin/node \
    /opt/homebrew/opt/node@26/bin/node /usr/local/opt/node@26/bin/node \
    "${NVM_DIR:-$HOME/.nvm}"/versions/node/v26.*/bin/node(NnOn) \
    "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"; do
  if [[ -x "$candidate" ]] && "$candidate" -e 'process.exit(/^26\.\d+\.\d+$/.test(process.versions.node) ? 0 : 1)' 2>/dev/null; then
    exec "$candidate" server.mjs --open
  fi
done
print -u2 "AdHub 需要 Node.js 26.x，请安装后再打开。"
exit 1
