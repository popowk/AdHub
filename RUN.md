# AdHub Lite

Linux ARM64 和 x64 共用，使用 Node.js 26.x，无需 npm 安装或编译。

## 首次启动

1. 将压缩包解压到 `/www/wwwroot/`，目录为 `/www/wwwroot/AdHub`。使用宝塔 Node 项目时请允许运行用户 `www` 在此目录创建配置和数据。项目不能作为静态站点公开。
2. 在宝塔添加默认 Node 项目，选择该目录、Node 26、启动选项 `start` 或入口 `app.js`、端口 8787、单实例。也可在项目目录运行 `./start.sh`，两种方式只用一种。
3. 绑定自己的 HTTPS 域名，反向代理到 `http://127.0.0.1:8787`，保留原始 Host 和 Authorization。无需对公网开放 8787。
4. 首次启动自动生成 `.env`。用其中的 `ADHUB_PASSWORD` 登录，首次成功登录的访问地址会保存为 `ADHUB_ORIGIN`。有域名时请先从该域名登录。更改地址后重启进程。
5. 外部 AI 使用站点的 `/mcp` 和 `ADHUB_MCP_TOKEN`。如果无需远程接入，可清空该令牌并重启。巨量授权变量见 `.env.example`。

## 更新和备份

在「系统更新」检查并安装兼容版本，可回退到上一个版本。工作台自行获取热更新包，请勿将 JSON 解压覆盖程序。更换基础启动器时需完整安装。
升级前停止工作台及本机 MCP，备份 `.env` 和完整 `data`。压缩包不含这两项。不要覆盖旧库、删除原片或把配置文件公开。
一键安装已由 systemd 管理时请勿另建宝塔 Node 进程，使用 `systemctl status adhub` 查看状态。
