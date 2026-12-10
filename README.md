# TREK for Dopame OS

将自托管旅行规划应用 TREK 迁移到 Dopame OS。应用保留原项目的行程排期、地点地图、预算、预订、多窗口实时同步与离线列表能力，补齐 Dopame 桌面多窗口、系统 Agent 无障碍语义与 11 个动作接口，并在行程页加入四个面向出行规划的新工具。

## 安装与构建

需要 Bun 1.4.5 和 acdev 1.2.3-ces.11。克隆仓库时同步拉取 `upstream` 子模块：

```bash
git clone --recurse-submodules --shallow-submodules https://github.com/0x00-Migration/app-trek-ByKite.git
cd app-trek-ByKite
bun install --frozen-lockfile
acdev check --platform linux
acdev build
```

`bun install` 会触发 `postinstall` 脚本（`scripts/prepare-trek.ts`），把 `upstream/` 复制到临时目录 `.work/trek/`，打入 Dopame 适配补丁，编译前后端并生成预迁移空模板库，最终产出 `.dopame-build/`。常用开发与验证命令：

```bash
acdev dev                                     # 启动本地开发窗口
bun test ./tests/better-sqlite3-shim.test.ts  # SQLite 兼容层单元测试
acdev test e2e/trek.e2e.ts                    # 端到端测试（双轮操作、冷重启持久化、双窗口实时同步）
```

## 原项目

- 仓库：<https://github.com/liketrek/TREK>
- 迁移版本：`v5.2.2`（`upstream/` 子模块固定在 commit `a4446f16bed419279182f02a2684d737cdb01b2e`）
- 许可证：AGPL-3.0-only（根目录 [LICENSE](LICENSE) 原样保留）

## 改了什么

所有上游源码补丁集中在 `scripts/prepare-trek.ts`，`upstream/` 子模块保持只读。主要改动包括：

1. 用 `bun:sqlite` 替换原生 `better-sqlite3`
   - 原项目通过 `@mikro-orm/sqlite` 依赖原生 C++ 插件 `better-sqlite3`，无法直接打进 Dopame OS 的 Bun 单包。
   - 在 `packages/mikro-orm-sqlite/` 基于 Bun 内置 `bun:sqlite` 实现兼容层与 `MikroORM` 驱动封装，覆盖 `get/all/run/iterate/pluck/raw`、命名与位置参数、WAL 模式、`defaultSafeIntegers`、嵌套事务以及内存 `serialize/deserialize` 备份。
2. 后端启动加速、持久化路径与跨进程同步
   - `src/server.ts` 将数据库、日志、备份、上传文件与密钥（`.jwt_secret`、`.encryption_key`）全部定向到 `ACDE_APP_DATA`，安装目录零写入。
   - 构建时生成全部 348 份迁移的静态索引并直接传入 `DatabaseSeeder`，同时预跑出一份空结构模板库 `.dopame-build/runtime/template-travel.db`；首次启动直接复制模板库，跳过在沙箱文件系统上逐条执行 348 份迁移的耗时。
   - 将 NestJS 主体单独打成懒加载包 `.dopame-build/runtime/trek-nest.cjs`；`src/server.ts` 保持轻量（约 7 KB），启动后立即监听 `3000` 端口接收连接并暂存首屏请求，后台加载完 NestJS（约 1–2 秒）后无缝回放响应，避免慢盘或虚拟机冷启动触发 WebView 10 秒连接超时。
   - 通过 `ACDE_APP_DATA/data/.dopame-ws-relay.jsonl` 转发行程与用户级 WebSocket 广播，即便宿主为多窗口分别启动独立后端进程，双窗口改动仍可实时同步。
   - 适配本地明文 `http://acde.local`：关闭 HSTS 与强制 Secure Cookie，CSP `script-src` 放行 `acde:` 模块；首次启动跳过 Docker 专用的随机密码管理员初始化，直接进入注册页并将注册 Cookie 设为持久会话。
   - 为仅在云端或可选路径引用的依赖（`@aws-sdk/client-s3`、`@nestjs/microservices`、`@nestjs/platform-socket.io`、`class-transformer`、`class-validator`）提供轻量本地桩（`packages/stubs/`）。
3. 前端打包、软渲染兼容与桌面交互
   - 移除 `vite-plugin-pwa` 与 Service Worker，在 Vite 配置中将 `acde:*` 标为外部模块。
   - 优化 Dopame OS 软件渲染（`ACDE_RENDER=cpu`）兼容性：将 `LoginWorld.tsx` 持续 60fps 的隐藏 `<canvas>` 航线动画切换为按需静态世界点阵图绘制，并移除 `LoginPage.tsx` 与 `TripLoadingSplash.tsx` 的大半径高斯模糊动画（`filter: blur(90px/110px)`），避免登录页内存持续上涨与交互卡死。
   - 将上游两处 `window.confirm()` 改为应用内非阻塞二次确认交互。
   - 在顶部导航栏挂载 `src/client-extensions/DopameNavbarTools.tsx`，提供「新窗口打开当前行程」按钮（`acde:open` 配合 `open-trip` 请求）与「Trip Toolkit」抽屉，并注册全部 11 个 `acde:actions`（`src/client-extensions/dopameActions.ts`）。

### 已知限制

- 在线地图底图和地理编码依赖外部网络（OpenStreetMap、OpenFreeMap、Nominatim）。离线时地图瓦片无法加载，列表视图仍可正常查看和编辑行程、地点、预算与预订。
- 原项目可选的 KDE KItinerary 邮件与 PDF 票据自动解析依赖原生二进制，沙箱内未打包该工具，默认关闭，手动录入预订不受影响。
- 构建脚本跳过了约 104 MB 的上游 `help-media` 教学截图目录，内置帮助页文字正常展示，部分示意配图不加载。
- 顶部导航栏「新窗口打开当前行程」依赖可选的 `open` 能力；单窗口独立模式下会提示当前环境不支持打开新窗口。

## 服务

- 应用内置后端：`src/server.ts`（轻量前置 HTTP 入口 + 懒加载 NestJS 11 / Express 5 / WebSocket / MikroORM / `bun:sqlite`，监听端口 `3000`，由 Dopame OS 通过 AF_UNIX 代理到本地 `http://acde.local`，生命周期 `app`）。
- 额外后台服务：`acde.config.jsonc` 中 `services` 为空，不依赖 PostgreSQL、Redis 或其他外部进程。

## 核心功能怎么验

1. 注册并登录
   - 首次打开应用，页面进入注册界面。填写用户名、邮箱和密码，点击「Create Account」。
   - 预期：创建管理员账号并自动进入 Dashboard，看到「New Trip」按钮；关闭应用冷重启后保持登录状态。
2. 新建行程并按天添加地点
   - 在 Dashboard 点击「New Trip」，输入行程名称和天数，提交后点击新行程进入规划页。
   - 在左侧地点栏搜索或手动添加地点并分配到具体日期。
   - 预期：地点出现在对应日程中；离线禁用外网底图后刷新，列表视图仍显示已保存地点。
3. 记录预算和预订并验证冷重启持久化
   - 切到「Budget」新增一笔开销，切到「Reservations」新增一条酒店或交通预订，再到 `/settings` 修改一次距离单位（如切为 `mi Imperial`）。
   - 完全退出并冷重启应用。
   - 预期：行程、地点、预算、预订及距离单位设置全部保留。
4. 双窗口同时编辑并实时同步
   - 在已打开的行程页点击顶部「Open trip in new window」（授权 `open` 能力），第二窗口自动定位到同一行程。
   - 在窗口 1 新增地点、预算或调整日程。
   - 预期：窗口 2 无需刷新，数秒内自动同步显示改动。

## 新功能

以下四个功能集中在行程页顶部导航栏的「Trip Toolkit」抽屉内（实现见 `src/client-extensions/tripToolkitLogic.ts` 和 `src/client-extensions/DopameNavbarTools.tsx`），不打乱原页面布局：

1. 行前就绪度体检与一键转待办（Readiness Audit）
   - 作用：扫描当前行程的排期空档、待确认预订、缺少确认号的预订、过夜住宿覆盖、缺少坐标的地点及预算缺口，给出 0–100 分评分与缺口清单，支持一键将缺口转成行程 Todo。
   - 怎么验：在含空日程或未填预算的行程里点击顶部「Open Trip Toolkit」进入「Readiness Audit」，查看评分与问题项；点击某项旁的「Add todo: ...」，按钮切换为已添加，切到 Todo 列表可见新增条目。
2. 便携 JSON 行程快照导出与无损克隆导入（JSON Snapshot）
   - 作用：将单条行程的天数、地点、排期、预算、预订和待办导出为自包含的 `trek-trip-snapshot-v1` JSON，可粘贴或上传导入为独立新行程，方便模板复用与备份。
   - 怎么验：切到「JSON Snapshot」点击「Download JSON」或「Load Into Importer」，再点「Import Snapshot Trip」；应用新建 `<原行程名> (Snapshot Copy)` 并跳转，核对地点、预算、预订和待办条数一致。
3. 结构化 Markdown 行程简报生成（Markdown Brief）
   - 作用：把行程信息、逐日安排、预订确认号、预算汇总和待办整理为可复制或下载的 `.md` 简报，适合分享同行人或离线归档。
   - 怎么验：切到「Markdown Brief」，切换勾选预算、预订、待办选项观察预览实时更新；点击「Copy Markdown」或「Download .md」导出。
4. 多日未排地点智能分配与均衡重排（Day Rebalancer）
   - 作用：按地理距离聚类并结合各天现有负载，将未排地点均匀分配到各天或重排全部停靠点，先给预览再一键应用。
   - 怎么验：在 3 天行程中添加至少 3 个地点（其中至少 1 个未排期），打开「Day Rebalancer」查看推荐方案，点击「Apply Day Balance Plan」后核对日程列表与「Readiness Audit」中未排地点归零。

## 总管

### 界面语义与可访问性

`scripts/prepare-trek.ts` 为上游缺少语义标签的控件补充了 `aria-label`、弹窗角色和表单关联名称，配合 `acdev inspect` 可准确识别页面结构：

- 顶部导航栏按钮（Dashboard、Files、Journal、Collections、Vacay、Settings、Theme、Language、Sign out、Open Trip Toolkit、Open trip in new window）以及登录表单、弹窗关闭按钮均带有明确可访问名称。
- 新建行程弹窗、导航标签页与 Trip Toolkit 抽屉具备标准 `dialog`、`tab`/`tablist`/`tabpanel`、`textbox` 与 `button` 角色。

### 声明的 `acde:actions`（共 11 个）

所有动作均在 `acde.config.jsonc` 声明并由 `src/client-extensions/dopameActions.ts` 注册；未登录时统一返回结构化 `unauthenticated` 错误。各动作与核心任务、测试数据及预期结果对应如下：

| 动作名 | 对应核心任务 / 场景 | 测试数据（JSON） | 预期结果 | 风险级别 |
| :--- | :--- | :--- | :--- | :--- |
| `list_trips` | 查看当前账号下的行程列表（核心任务 1/2） | `{"archived": false}` | 返回 `{ ok: true, output: { trips: [...] } }`，包含已创建行程的 `id`、标题与日期 | `readOnly` |
| `get_trip_overview` | 读取行程全景数据（核心任务 2/3） | `{"tripId": 1}` | 返回行程的 `trip`、逐日 `days`、`places`、`budget`、`reservations` 与待办概览 | `readOnly` |
| `create_trip` | 新建一条旅行行程（核心任务 2） | `{"title": "Kyoto Autumn", "dayCount": 3, "currency": "JPY"}` | 写入 SQLite 并返回新建行程 `trip.id` 与标题，界面列表中立即出现该行程 | `risky` |
| `add_trip_place` | 添加地点并按天排入日程（核心任务 2） | `{"tripId": 1, "name": "Fushimi Inari", "address": "Kyoto, Japan", "dayNumber": 1}` | 地点入库并关联到第 1 天，返回 `place` 与排期记录，多窗口实时刷新 | `risky` |
| `add_trip_expense` | 记录一笔行程预算开销（核心任务 3） | `{"tripId": 1, "name": "Shinkansen Ticket", "totalPrice": 14170, "category": "transport", "currency": "JPY"}` | 预算条目写入数据库，返回新建 `expense`，预算页总额同步更新 | `risky` |
| `add_trip_reservation` | 新增酒店或交通预订（核心任务 3） | `{"tripId": 1, "title": "Hotel Granvia Kyoto", "type": "hotel", "status": "confirmed", "confirmationNumber": "HGK-8821", "dayNumber": 1}` | 预订记录持久化并返回 `reservation`，预订页列表即时显示确认号 | `risky` |
| `audit_trip_readiness` | 行前就绪度体检（新功能 1） | `{"tripId": 1}` | 返回 `score`（0–100）、分项检查结果与待补齐缺口列表 | `readOnly` |
| `export_trip_brief` | 生成结构化 Markdown 行程简报（新功能 3） | `{"tripId": 1, "includeSchedule": true, "includeReservations": true, "includeBudget": true}` | 返回包含完整 Markdown 正文的 `markdown` 字段及摘要统计 | `readOnly` |
| `export_trip_snapshot` | 导出便携行程 JSON 快照（新功能 2） | `{"tripId": 1}` | 返回 `schema: "trek-trip-snapshot-v1"` 的完整单行程快照对象 | `readOnly` |
| `import_trip_snapshot` | 从 JSON 快照克隆导入新行程（新功能 2） | `{"snapshot": "<export_trip_snapshot 返回的 snapshot 对象>", "titleOverride": "Kyoto Autumn Copy"}` | 落盘生成一条新行程并返回新 `tripId` 与导入统计，所有地点、预算和预订完整还原 | `risky` |
| `rebalance_trip_days` | 多日未排地点均衡分配与重排（新功能 4） | `{"tripId": 1, "mode": "assign_unplanned", "apply": true}` | 返回 `{ applied: true, plan, result }`，未排地点按距离和负载自动落到各天 | `risky` |

可通过 `acdev test e2e/trek.e2e.ts` 或在运行期执行 `acdev action trek <action_name> '<json>'` 验证全部动作。

## AI 工具

本次迁移的方案设计、适配实现、虚拟机真机排查与最终验收由开发者本人主导，期间借助 Gemini 辅助进行上游代码检索、部分兼容层与测试样板编写及文档整理。
