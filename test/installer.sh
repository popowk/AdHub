#!/usr/bin/env bash
# Disposable GitHub-hosted runner only. Use real systemd, a real Node 26 binary
# and the tested archive, replacing only the as-yet unpublished HTTP responses.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ! -e /www/wwwroot/AdHub ]]
[[ -d /run/systemd/system && ! -e /etc/systemd/system/adhub.service ]]
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
version=$(node -p "require('./package.json').version")
package=AdHub-Lite-$version-linux.tar.gz
cp "dist/$package" "$dir/archive"
size=$(stat -c %s "$dir/archive")
hash=$(sha256sum "$dir/archive" | cut -d' ' -f1)
printf '{"tag_name":"v%s","draft":false,"prerelease":false,"assets":[{"name":"%s","size":%d,"state":"uploaded","digest":"sha256:%s"}]}' \
  "$version" "$package" "$size" "$hash" > "$dir/release"
node_dir=node-$(node -v)-linux-$(node -p process.arch)
if [[ $(uname -m) == x86_64 ]]; then
  expected=/www/server/nodejs/$(node -v)/bin/node
  sudo install -D -m 755 "$(command -v node)" "$expected"
else
  expected=/www/wwwroot/AdHub/.node/node
  mkdir -p "$dir/$node_dir/bin"
  cp "$(command -v node)" "$dir/$node_dir/bin/node"
  echo "test fixture" > "$dir/$node_dir/LICENSE"
  (cd "$dir"; XZ_OPT=-0 tar -cJf "$node_dir.tar.xz" "$node_dir"; sha256sum "$node_dir.tar.xz" > sums)
fi
# Test the pipe invocation, including the systemd unit's chosen binary.
cat > "$dir/run" <<'BASH'
curl(){
  if [[ $1 == -fsS ]]; then command curl "$@"; return; fi
  local url=${*: -3:1} dest=${!#}
  case "$url" in
    "https://api.github.com/repos/popowk/AdHub/releases/latest") cp "$fixtures/release" "$dest" ;;
    "https://github.com/popowk/AdHub/releases/download/v$version/$package") cp "$fixtures/archive" "$dest" ;;
    "https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt") cp "$fixtures/sums" "$dest" ;;
    "https://nodejs.org/dist/latest-v26.x/$node_dir.tar.xz") cp "$fixtures/$node_dir.tar.xz" "$dest" ;;
    *) echo 'unexpected download' >&2; return 1 ;;
  esac
}
BASH
cat install.sh >> "$dir/run"
sudo env fixtures="$dir" version="$version" package="$package" node_dir="$node_dir" bash -s -- ads.example.test < "$dir/run"
sudo grep -Fx "Environment=ADHUB_NODE=$expected" /etc/systemd/system/adhub.service
systemctl is-enabled adhub.service
sudo grep -Fx 'ADHUB_ORIGIN=https://ads.example.test' /www/wwwroot/AdHub/.env
sudo sha256sum /www/wwwroot/AdHub/.env > "$dir/before"
if sudo bash install.sh new.example.test; then exit 1; fi
sudo sha256sum --check "$dir/before"
sudo systemctl restart adhub.service
curl -fsS --retry 6 --retry-connrefused --retry-delay 1 http://127.0.0.1:8787/healthz | grep -q '"ok":true'
sudo systemctl disable --now adhub.service
echo "Passed: one-command install, service start, access settings, repeat install and restart ($expected)"
