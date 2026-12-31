#!/usr/bin/env bash
# Direct start from the unpacked Lite directory, including from a panel/service.
set -eu
cd "$(dirname "$0")"
umask 077
shopt -s nullglob
if [[ -n "${ADHUB_NODE:-}" && -x "$ADHUB_NODE" ]]; then
  nodes=("$ADHUB_NODE")
else
  nodes=("$PWD/.node/node")
  while IFS= read -r candidate; do
    [[ -z "$candidate" ]] || nodes+=("$candidate")
  done <<< "$(printf '%s\n' /www/server/nodejs/{v,}26.*/bin/node | sort -Vr)"
  nodes+=(/www/server/nodejs/bin/node "$(command -v node || true)" /usr/local/bin/node /usr/bin/node)
fi
for node in "${nodes[@]}"; do
  [[ -x "$node" && -f "$node" ]] || continue
  if "$node" -e 'process.exit(/^26\.\d+\.\d+$/.test(process.versions.node) ? 0 : 1)' 2>/dev/null; then
    exec "$node" app.js "$@"
  fi
done
echo '未找到 Node.js 26，请在宝塔选择 26.x 或使用一键安装命令。' >&2
exit 1
