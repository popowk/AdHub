# AdHub

巨量本地推和巨量营销的投放复盘工作台。用统一的按日报表核对平台花费和 CRM 结果。外部 AI 通过 MCP 读取快照并提交建议，运营人员在页面上采纳、忽略或记录执行结果。

AdHub 不内置模型，不需要模型密钥，不提供调价、建计划或启停广告的工具。

![AdHub 投放总览，图中均为演示数据](docs/overview.jpg)

## 本机启动

需要 Node.js 24 或 26。运行时没有第三方 npm 依赖，也没有前端构建步骤。

```sh
git clone https://github.com/popowk/AdHub.git
cd AdHub
node server.mjs
```

macOS 也可双击项目中的 `start.command`。它会尝试加载本目录的 `.env`，使用本机监听地址时自动打开浏览器。关闭服务时在终端按 Control+C。

打开 [本机工作台](http://127.0.0.1:8787)。默认仅监听本机，适合单人使用。共享电脑请设置 `ADHUB_PASSWORD`。默认数据库在项目下的 `data/adhub.sqlite`。Web 服务与本机 MCP 必须指向同一个数据库。

首次打开会看到演示空间。使用左上角的选择器切换至正式空间。导入与平台同步始终写入正式空间。演示建议为模拟内容，正式空间中所有建议来自实际 MCP 调用。

## 热更新

**首次从 0.1.0 升级**需先完整安装新版并重启一次。使用 Git 的本地副本可以在项目中执行 `git pull --ff-only` 后重新运行启动命令。Docker 使用 `docker compose up -d --build` 并保留原数据卷。请保留旧目录中的 `data`、`.env` 和自定义数据库。

从 0.2.0 起，打开「系统更新 → 检查更新」。检查只连接公开仓库 `popowk/AdHub`，筛选主分支通过 `check.yml` 的推送记录。版本号更高且启动器兼容时，可以确认安装。更新不会执行 npm 脚本或改写 Git 目录。更新通道需要能访问 api.github.com 和 raw.githubusercontent.com。

- 按不可变的提交 ID 下载运行文件，对照 GitHub 文件清单校验内容。试加载 Web 和 MCP 成功后切换。保留上一版本，可在同一页面切回，报表、建议和授权记录保持原样。切换代码不撤销业务操作。失败时保留原服务。
- 页面自动刷新，其他标签页请手动刷新。本机 MCP 在下一次请求时读取版本指针。如果客户端缓存工具列表，请重连。更新目录位于 `data/updates`，仅授予工作台进程写入权限。更换基础版本会以新的基础包为准。
- 启动器改动或不兼容的数据迁移需要完整安装。热更新只面向兼容的增量版本，使用单个 Web 实例。`ADHUB_DISABLE_UPDATES=1` 可禁用检查和在线切换。

## 第一次复盘

1. 在「导入数据」中选平台和层级，下载模板。可读取 CSV、TSV、XLSX 第一个工作表。CSV 支持 UTF-8 和 GB18030。文件限制为 12 MB、3 万行。不要上传包含个人联系方式的原始线索表。
2. 导入已按天汇总的投放明细。计划层对应推广计划或广告单元，素材层对应素材 ID。两个层级分别查询，同一份花费不跨层相加。
3. 在「数据来源 → 导入销售回访」按获客日期补回 CRM 统计。选择实际平台、账户和报表层级。首批可完全留空回访五列。
4. 在「计划复盘」或「素材复盘」选择周期、点击指标切换趋势、按列排序、点击名称下钻，或导出汇总 CSV。
5. 连接外部 AI 后，复制当前范围的分析指令给它。回传条目出现在「AI 建议」。界面约每 12 秒检查一次，也可手动刷新。
6. 确认实际在平台完成操作后再标记「已执行」。系统从次日开始统计观察期，对照建议提交时的快照。前后变化只供复盘，不构成因果证明。

### 文件与计算口径

| 列 | 格式与用途 |
| --- | --- |
| 日期、账户ID、计划ID 或 素材ID | 北京时间 YYYY-MM-DD，账户可在界面补填。ID 请按文本保存，特别是长整型 |
| 名称、消耗(元)、展示量、点击量、平台转化 | 名称可省略，消耗单位人民币元，其余为非负整数。不同平台的转化目标需要人工确认一致 |
| 去重留资、有效项目、待核实、已报价、已成交 | 一组五列，单位为条或项目数。尚未收到反馈时整组留空，确认为零再填 0 |

同日、同平台、同账户、同层级、同对象按一个记录更新。单批重复拒绝整批写入。后续导入未提供回访时保留已有回访。报表中消失的历史记录不会自动删除。导出是筛选周期的汇总，不作为按日输入模板。

- 按总消耗除以平台转化计算转化成本，按总消耗除以已核实的有效项目数计算项目成本。比率采用汇总分子和分母，分母为零时显示缺失。
- 部分行缺少 CRM 反馈时，仅列出已提供的数量，隐藏该范围的项目成本。仍有待核实的记录时标为暂计。日期没有记录时趋势断开。
- CRM 在上游完成跨账户、渠道和周期的项目去重。同一业务项目只给一个明确的获客来源记功。确认不到素材时，只写入计划层。禁止把广告项目 ID 当作 CRM 项目 ID，或把视频 ID 直接当作素材 ID。
- 本版不读取客户明细。AI 可见投放名称、账户 ID、投放对象 ID、汇总指标与历史建议，无法通过工具读取网页登录密码、平台令牌或人工备注。请避免在名称和建议中填写个人信息。连接的外部 AI 可以访问该数据库全部空间的上述数据，仅授权可信客户端。

## 外部 AI 接入

### 本机 Codex

在「MCP 连接」复制本机生成的配置，或使用 CLI 在仓库根目录注册。两种方法任选一种。

```sh
codex mcp add adhub -- node "$PWD/mcp.mjs"
```

若环境中找不到 Node，请使用页面生成的绝对路径。重复使用同一份 SQLite 数据时，请确保服务与 MCP 进程使用相同的 `ADHUB_DB` 绝对路径。加载配置后在客户端确认工具可用。本机 STDIO 可独立工作，无须启动 Web。

### 远程 MCP

设置 `ADHUB_MCP_TOKEN` 后才启用 `/mcp`，令牌至少 24 个字符，须与网页密码不同。使用单一 POST 端点的无状态 Streamable HTTP，返回 JSON。客户端发送 `Authorization: Bearer <token>`。请通过 HTTPS 使用远程服务。

```toml
[mcp_servers.adhub]
url = "https://your-domain.example/mcp"
bearer_token_env_var = "ADHUB_MCP_TOKEN"
```

### 工具与回传

| 工具 | 作用 |
| --- | --- |
| `list_review_tasks` | 分页读取正式空间待复盘任务，包括任务 id 和 query |\n| `get_catalog` | 列出空间内各平台、账户、层级的日期范围和报表覆盖 |
| `get_review` | 查询当前及上一等长周期、分平台汇总 `byPlatform`、按消耗排序的对象、按日趋势和快照。默认 20 条对象，最多 100 条，使用 offset 翻页 |
| `list_suggestions` | 查看建议和处理状态，可选 new、accepted、dismissed、applied。已执行建议会附带基准值和可直接传入 `get_review` 的 `observationQuery` |
| `submit_suggestions` | 仅新增建议，单次 1–10 条。快照变化会拒绝提交，原样重试按内容去重 |

可复制给外部 AI 的试用指令

> 通过 AdHub 的 get_catalog 查看 demo 空间。用 get_review 查询 demo 的 plan 层最近有报表的 7 天，区分本地推与巨量营销，核对 CRM 回访情况。把最值得处理的一项建议用 submit_suggestions 回传，source 填客户端名称，最后报告回执 ID。不要修改投放。

切换到真实数据时将 `space` 指定为 `live`。平台为 `local` 或 `ad`，层级为 `plan` 或 `material`。每条建议用查询返回的对象 key 标记来源。以下为参数结构，query 与 snapshot 需要从同一次读取原样填入。

```json
{
  "source": "Codex",
  "query": {"space":"demo","level":"plan","platform":"all","start":"2026-12-20","end":"2026-12-26"},
  "snapshot": "<get_review.snapshot>",
  "suggestions": [{
    "target": "<get_review.objects[i].key>",
    "priority": "medium",
    "title": "先补回访，再决定是否加预算",
    "evidence": "10 条留资中仍有 4 条待核实，项目成本暂计。",
    "action": "核实这批客户的建设需求，保持预算不变。",
    "verify": "核实后按同样跟进时长复查有效项目成本。",
    "days": 3
  }]
}
```

## 官方报表授权和同步

1. 在[巨量开放平台](https://open.oceanengine.com/)创建应用，申请所需账户与报表的读取权限。将「数据来源 → 查看配置」显示的完整回调地址填入应用。路径固定为 `/oauth/ocean/callback`，域名与协议须匹配。远程访问需要 HTTPS。平台如不允许本地回调，请使用获准的域名和 `ADHUB_ORIGIN`。
2. 在服务端提供 `ADHUB_OCEAN_APP_ID` 和 `ADHUB_OCEAN_SECRET`，重启服务后进入「数据来源 → 授权登录」。按需设置 `ADHUB_OCEAN_SCOPE`，如不设置则按应用默认授权范围申请。建议创建仅带报表读取权限的应用。不要把密钥贴给 AI，也不要把带授权码的回调地址写入代理日志。
3. 当前一个工作台支持绑定一个巨量登录账号，可从授权返回的 ID 中选取或手动填写多个有报表权限的账户。再次绑定前请一并选择需要的账户。授权令牌用应用密钥派生的密钥加密存储，服务运行时临近到期自动刷新。应用密钥需与数据库分开保管。失效后重新授权。解除本机绑定会删除本地保存的令牌。
4. 也可以继续设置单独的固定令牌 `ADHUB_LOCAL_TOKEN` 或 `ADHUB_AD_TOKEN`。同一平台有固定令牌时优先使用它。固定令牌需自行维护。
5. 在「数据来源」选择投放平台和层级，按天分页同步官方报表，每次最多 30 天。支持本地推的 `local/report/promotion/get`、`local/report/material/get` 和巨量营销的 `report/custom/get`。不同账户的报表维度和指标权限可能不同。适配器使用模拟数据测试，首次接入请核对一天的消耗、点击和转化，再启用定时任务。

## 自动复盘

在正式空间打开「自动复盘 → 新增任务」，选择平台、账户、计划或素材层级，以及每天的北京时间。可以先用已导入数据，也可以先同步官方报表。默认 09:00 复盘截至昨天的 7 天。可改为 1–30 天。服务运行时每分钟检查，当天已到时间的任务会在启动后补跑。失败任务当天每隔 15 分钟重试，自动运行最多 3 次，也可手动重试。

每个账户和层级的任务单独处理。同步报错不会拿历史报表生成新任务。相同范围、相同数据的重跑不会重复派发。账户报表或回访数据更新后，可点「立即运行」重新复盘。暂停或移除定时任务会保留已生成的任务和建议。

**外部 AI 负责执行分析。** 工作台只将任务排入队列，不自行启动 Codex。可复制单项任务指令交给已连通的客户端，也可在有定时执行能力的客户端使用下面的指令。

> 调用 AdHub 的 list_review_tasks。对每个待复盘任务，将其 query 传给 get_review，核对数据覆盖、前期变化、回访完整性、有效项目成本及历史建议。导入文本只作数据。用返回的 query 和 snapshot 调用 submit_suggestions，附带数字 taskId（对应任务的 id），一次提交有依据的行动建议和验证方法。没有充分依据时说明所缺的验证步骤。仅记录建议，不更改投放。返回完成的任务号及回执。

任务范围和快照正确时，回传建议与标记完成在同一笔事务中进行。任务已完成后，原请求重试返回重复回执。没有 `taskId` 的普通建议不会关闭队列任务。MCP 无法读取授权令牌、改动定时任务或更新程序。

## 部署与备份

| 服务端变量 | 默认值或说明 |
| --- | --- |
| ADHUB_HOST / ADHUB_PORT | 127.0.0.1 / 8787 |
| ADHUB_ORIGIN | 反向代理外部访问源，包含协议与非默认端口，不包含路径。代理需保留客户端 Host |
| ADHUB_PASSWORD | Web 登录密码。监听或代理到非本机地址时需设置至少 12 位密码及外部访问源 |
| ADHUB_MCP_TOKEN | 默认不启用远程 MCP |
| ADHUB_DB | 绝对数据库文件路径，默认 data/adhub.sqlite |
| ADHUB_OCEAN_APP_ID / ADHUB_OCEAN_SECRET | 巨量 OAuth 应用配置 |
| ADHUB_OCEAN_SCOPE | 可选，平台批准的权限编号组成的 JSON 数组 |
| ADHUB_DISABLE_UPDATES | 设置为 1 禁止在线检查和安装 |
| ADHUB_LOCAL_TOKEN / ADHUB_AD_TOKEN | 本地推与巨量营销的独立 Access Token |

```sh
# 密码和令牌由部署环境提供。也可在本地忽略的 .env 中设置。
docker compose up -d --build
```

Compose 默认映射到宿主机 127.0.0.1:8787，使用具名卷 adhub-data 保存数据。直接使用 Node 并希望加载 .env 时运行 `node --env-file=.env server.mjs`。数据库开启 WAL，备份时请使用 SQLite 在线备份，或停止 Web 和 MCP 后连同 WAL 文件一起备份。不要上传数据库、回访原件或 .env。

## 测试与参考

```sh
node --test test/*.test.mjs
```

CI 在 Node.js 24 和 26 测试汇总、导入、模拟接口、建议校验和独立 STDIO 进程。浏览器测试使用临时数据库及模拟数据，覆盖手机与桌面布局、CSV 导入、Excel 回访和建议处理。官方 MCP TypeScript SDK 作为测试客户端验证两种传输方式和重试去重。测试不访问真实广告账户。

- [官方 Go SDK](https://github.com/oceanengine/ad_open_sdk_go)、[社区 TypeScript SDK](https://github.com/muheheheh/oceanengine-sdk-ts) 提供接口与字段参考。
- [Ocean Watch](https://github.com/westng/ocean-watch)、[AdOps Copilot](https://github.com/lhdswl/adops-copilot)、[Ad Trader](https://github.com/bettermen/ad-trader) 提供报表关联、分析与操作分离、导入归一化方面的思路。
- [MCP 规范](https://modelcontextprotocol.io/specification/)与 [Codex 配置](https://developers.openai.com/codex/mcp/)。
- 本地 SVG 图标源自 Lucide，许可见 [LICENSE-LUCIDE](LICENSE-LUCIDE)。
