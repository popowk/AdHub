#!/usr/bin/env bash
# Fresh installation. The panel's Node project and this systemd unit are alternatives.
set +x
set -Eeuo pipefail
umask 022
unset NODE_OPTIONS NODE_PATH
fail() { printf 'AdHub · %s\n' "$*" >&2; exit 1; }
fetch() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 15 --max-time 300 "$1" -o "$2"; }
target=/www/wwwroot/AdHub
unit=/etc/systemd/system/adhub.service
repo=popowk/AdHub
case "$(uname -sm)" in
  'Linux aarch64'|'Linux arm64') arch=arm64 ;;
  'Linux x86_64') arch=x64 ;;
  *) fail '仅支持 Linux ARM64 或 x64。' ;;
esac

# Used in CI against the exact tarball on both architectures. Never installs a service.
if [[ ${1:-} == --check ]]; then
  [[ $# == 2 && -f $2 && $EUID != 0 ]] || fail '请以普通用户运行 bash install.sh --check 本地安装包'
  tmp=$(mktemp -d)
  trap 'rm -rf -- "$tmp"' EXIT
  tar -xzf "$2" -C "$tmp"
  cd "$tmp/AdHub"
  node bt.mjs https://check.example.test
  ./start.sh --check
  exit 0
fi

[[ $EUID == 0 ]] || fail '请使用宝塔 root 终端。'
[[ $# -le 1 ]] || fail '可选参数为 HTTPS 域名。'
[[ ! -e $target && ! -L $target ]] || fail "已保留 $target。现有 Lite 请在工作台检查更新，旧版请先按说明备份迁移。"
[[ -d /run/systemd/system ]] || fail '当前主机未运行 systemd，可改用解压包和宝塔 Node 项目。'
for cmd in curl tar sha256sum runuser systemctl sort awk; do
  command -v "$cmd" >/dev/null || fail "请先安装 $cmd"
done
if [[ -e $unit || -L $unit ]] || systemctl cat adhub.service &>/dev/null; then fail '已存在 adhub.service，未修改原服务。'; fi
user=www
if ! id "$user" >/dev/null 2>&1; then user=www-data; fi
id "$user" >/dev/null 2>&1 && [[ $(id -u "$user") != 0 ]] || fail '请先创建普通运行用户 www 或 www-data。'
group=$(id -gn "$user")
site=${1:-}
if [[ -z $site ]]; then
  read -r -p '请输入宝塔绑定的域名，例如 ads.example.com > ' site </dev/tty || fail '请从交互终端运行，或在 bash -s -- 后提供域名。'
fi
[[ $site == *://* ]] || site="https://$site"
[[ $site =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$ ]] || fail '请填写有效的 HTTPS 域名，不含路径。'

mkdir -p /www/wwwroot
tmp=$(mktemp -d /www/wwwroot/.adhub.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
chmod 711 "$tmp"
cd "$tmp"
asuser() { runuser -u "$user" -- env -i HOME="$target/data" PATH=/usr/bin:/bin "$@"; }
probe() { asuser "$1" -e 'require("node:sqlite");process.exit(/^26\.\d+\.\d+$/.test(process.versions.node)&&process.arch===process.argv[1]?0:1)' "$arch" >/dev/null 2>&1; }
node_bin=
shopt -s nullglob
mapfile -t panel < <(printf '%s\n' /www/server/nodejs/{v,}26.*/bin/node | sort -Vr)
for bin in "${panel[@]}" /www/server/nodejs/bin/node /usr/local/bin/node /usr/bin/node; do
  [[ $bin =~ ^/www/server/nodejs/(v?26\.[0-9]+\.[0-9]+/)?bin/node$ || $bin == /usr/local/bin/node || $bin == /usr/bin/node ]] || continue
  if [[ -f $bin && -x $bin ]] && probe "$bin"; then node_bin=$bin; break; fi
done
if [[ -z $node_bin ]]; then
  echo "未检测到 Node 26，正在为 $arch 下载独立运行时。"
  command -v xz >/dev/null || fail '请安装 xz-utils 或在宝塔选择 Node 26。'
  dist=https://nodejs.org/dist/latest-v26.x
  fetch "$dist/SHASUMS256.txt" "$tmp/sums"
  binary=$(awk -v arch="$arch" '$2 ~ ("^node-v26\\.[0-9]+\\.[0-9]+-linux-" arch "\\.tar\\.xz$"){print $2;exit}' "$tmp/sums")
  [[ -n $binary ]] || fail '未找到本机可用的 Node 26。'
  fetch "$dist/$binary" "$tmp/$binary"
  (cd "$tmp"; awk -v f="$binary" '$2==f' sums | sha256sum --check --strict -)
  dir=${binary%.tar.xz}
  mkdir "$tmp/runtime"
  tar -xJf "$tmp/$binary" -C "$tmp/runtime" --strip-components=2 "$dir/bin/node"
  tar -xJf "$tmp/$binary" -C "$tmp/runtime" --strip-components=1 "$dir/LICENSE"
  node_bin=$tmp/runtime/node
  probe "$node_bin" || fail 'Node 26 无法启动，请检查系统运行库。'
fi
echo '正在校验并下载 AdHub Lite 正式版。'
fetch "https://api.github.com/repos/$repo/releases/latest" "$tmp/release.json"
info=$(asuser "$node_bin" -e '
  const r=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  if(r.draft!==false||r.prerelease!==false||!/^v\d+\.\d+\.\d+$/.test(r.tag_name))process.exit(1);
  const name="AdHub-Lite-"+r.tag_name.slice(1)+"-linux.tar.gz";
  const a=r.assets.find(x=>x.name===name&&x.state==="uploaded");
  if(!a||!/^sha256:[a-f0-9]{64}$/.test(a.digest)||a.size<1||a.size>16777216)process.exit(1);
  console.log(r.tag_name,name,a.digest.slice(7));
' <"$tmp/release.json") || fail '未找到带 SHA-256 校验的正式安装包。'
read -r tag name digest <<<"$info"
fetch "https://github.com/$repo/releases/download/$tag/$name" "$tmp/lite.tar.gz"
(cd "$tmp"; printf '%s  lite.tar.gz\n' "$digest" | sha256sum --check --strict -)
tar -xzf "$tmp/lite.tar.gz" --no-same-owner -C "$tmp"
app=$tmp/AdHub
[[ -x $app/start.sh && -f $app/bt.mjs && -f $app/app.js ]] || fail '运行包不完整。'
asuser "$node_bin" -e '
  const listener=require("node:net").createServer();
  listener.on("error",()=>process.exit(1));
  listener.listen(8787,"127.0.0.1",()=>listener.close());
' || fail '端口 8787 不可用，未启动第二个实例。'
# Only data and the generated configuration require access by the service.
chown "$user:$group" "$app"
asuser "$node_bin" "$app/bt.mjs" "$site" > /dev/null
chown "root:$group" "$app" "$app/.env"
chmod 750 "$app"
chmod 640 "$app/.env"
if [[ $node_bin == "$tmp/runtime/node" ]]; then
  mv "$tmp/runtime" "$app/.node"
  node_bin=$target/.node/node
fi
cat > "$tmp/adhub.service" <<UNIT
[Unit]
Description=AdHub Lite
After=network.target
[Service]
Type=simple
User=$user
Group=$group
WorkingDirectory=$target
Environment=ADHUB_NODE=$node_bin
ExecStart=/bin/bash $target/start.sh
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT
mv -Tn "$app" "$target"
[[ ! -e $app ]] || fail '目标目录已存在，已停止。'
( set -o noclobber; cat "$tmp/adhub.service" > "$unit" )
systemctl daemon-reload
systemctl enable --now adhub.service
for i in {1..30}; do
  if systemctl is-active --quiet adhub.service && curl -fsS --noproxy '*' --max-time 2 http://127.0.0.1:8787/healthz 2>/dev/null | grep -q '"ok":true'; then
    printf 'AdHub Lite %s 已启动，已设为开机自启。\n宝塔反代 %s 到 http://127.0.0.1:8787，保留 Host 和 Authorization。\n网页登录密码见 %s/.env 中的 ADHUB_PASSWORD。无需再建 Node 项目。\n' "$tag" "$site" "$target"
    exit 0
  fi
  sleep 1
done
fail '启动未通过健康检查。已保留配置和程序，请查看 journalctl -u adhub -n 50。'
