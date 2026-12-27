#!/bin/sh
# Run from a checkout (build), or next to compose.yaml (pull / local).
set -eu
cd "$(dirname "$0")"
mode=build
origin=
mcp=no
usage() {
  echo '用法  sh docker.sh [--build|--pull|--local] [--mcp] [https://你的域名]' >&2
  exit 2
}
for arg in "$@"; do
  case "$arg" in
    --build|--pull|--local) mode=${arg#--} ;;
    --mcp) mcp=yes ;;
    http://*|https://*) [ -z "$origin" ] || usage; origin=${arg%/} ;;
    *) usage ;;
  esac
done
docker compose version >/dev/null
if [ -e .env ] || [ -L .env ]; then
  if [ -n "$origin" ] || [ "$mcp" = yes ]; then
    echo '已有 .env，已保留原配置。请在文件中设置域名或 MCP 令牌，再去掉这两个首次配置参数运行。' >&2
    exit 1
  fi
else
  # A blank address lets Compose derive the loopback URL from ADHUB_PORT.
  if [ -n "$origin" ]; then
    case "$origin" in *[!a-zA-Z0-9.:/-]*) usage ;; esac
    case "${origin#*://}" in ''|*/*) usage ;; esac
  fi
  random_hex() {
    value=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
    [ "${#value}" = 48 ] || exit 1
    printf '%s' "$value"
  }
  password=$(random_hex)
  token=
  if [ "$mcp" = yes ]; then token=$(random_hex); fi
  # Do not source .env, overwrite an existing file, or print credentials.
  (umask 077; set -C
    printf 'ADHUB_ORIGIN=%s\nADHUB_PASSWORD=%s\nADHUB_MCP_TOKEN=%s\n' "$origin" "$password" "$token" >.env)
  echo '已生成 .env，请在该文件中查看登录密码和配置。'
fi
docker compose config --quiet
case "$mode" in
  build)
    if [ -d .git ] && command -v git >/dev/null 2>&1 && git diff --quiet HEAD -- src public Dockerfile *.mjs app.js package.json; then
      ADHUB_REVISION=$(git rev-parse HEAD)
      export ADHUB_REVISION
    fi
    docker compose build --pull adhub ;;
  pull) docker compose pull adhub ;;
  local) : ;;
esac
docker compose run --rm --no-deps --pull never -T adhub node app.js --check
docker compose up -d --no-build --pull never --wait --wait-timeout 90 adhub
docker compose ps adhub
