# TREK for Dopame OS

把自托管旅行规划应用 TREK 迁移到 Dopame OS，保留原项目的行程排期、预算、预订、多端实时协作与离线列表能力，同时补齐 Dopame 桌面多窗口、系统 Agent 语义与动作接口，以及四个面向出行规划的新工具。

## 安装与构建

需要 Bun 1.4.5 和 acdev 1.2.3。克隆仓库时一并拉取子模块：

```bash
git clone --recurse-submodules --shallow-submodules https://github.com/0x00-Migration/app-trek-ByKite.git
cd app-trek-ByKite
bun install --frozen-lockfile
acdev check --platform linux
acdev build
```

`bun install` 会自动执行 `postinstall` 脚本（`scripts/prepare-trek.ts`），把 `upstream/` 复制到临时工作目录 `.work/trek/`、应用 Dopame 适配补丁并产出 `.dopame-build/`。日常运行与验证命令：

```bash
acdev dev                              # 启动本地开发窗口
bun test ./tests/better-sqlite3-shim.test.ts   # SQLite 兼容层单测
acdev test e2e/trek.e2e.ts             # 全流程端到端测试（双轮操作、冷重启持久化、双窗口实时同步）
```

## 原项目

- 仓库：<https://github.com/liketrek/TREK>
- 迁移版本：`v5.2.2`（`upstream/` 子模块固定在 commit `a4446f16bed419279182f02a2684d737cdb01b2e`）
- 许可证：AGPL-3.0-only（根目录 [LICENSE](LICENSE) 原样保留）

## 改了什么

所有对上游源码的修改都收口在 `scripts/prepare-trek.ts`，`upstream/` 子模块保持只读未改动。主要改动原因与落点如下：

1. 用 `bun:sqlite` 替代原生 `better-sqlite3`
   - 原项目后端通过 `@mikro-orm/sqlite` 依赖原生 C++ 插件 `better-sqlite3`，无法直接打进 Dopame OS 的 Bun 单包。
   - 在 `packages/mikro-orm-sqlite/` 实现了基于 Bun 内置 `bun:sqlite` 的兼容层与 `MikroORM` 驱动封装，支持 `get/all/run/iterate/pluck/raw`、命名与位置参数、WAL 模式、`defaultSafeIntegers`、嵌套事务和内存 `serialize/deserialize` 备份。
2. 后端路径、数据库迁移与运行环境适配
   - 入口文件 `src/server.ts` 将所有数据、日志、备份、上传文件与自动生成的密钥目录（`.jwt_secret`、`.encryption_key`）统一指向 `ACDE_APP_DATA`，避免写入应用安装目录。
   - 构建时静态生成全部 348 份数据库迁移的索引模块并直接传入 `DatabaseSeeder`，去掉运行时按工作目录扫描文件的逻辑。
   - 适配 Dopame OS 本地明文 HTTP（`http://acde.local`）：关闭 HSTS 和强制 Secure Cookie，在 CSP 的 `script-src` 中放行 `acde:` 模块；首次启动跳过 Docker 专用的随机密码管理员初始化，直接进入 TREK 自带的管理员注册页，并将注册 Cookie 设为持久会话。
   - 为仅在云端或可选模块中被引用的包（`@aws-sdk/client-s3`、`@nestjs/microservices`、`@nestjs/platform-socket.io`、`class-transformer`、`class-validator`）提供最小本地桩（`packages/stubs/`），避免拉入无关重依赖。
3. 前端打包与桌面交互适配
   - 移除 `vite-plugin-pwa` 与 Service Worker，防止在 `http://acde.local` 下注册失效缓存；在 Vite 构建中把 `acde:*` 标为外部模块。
   - 将上游两处 `window.confirm()`（行程日记草稿丢弃确认、预算重算确认）改为应用内二次确认交互，不弹出浏览器原生对话框。
   - 在顶部导航栏挂载 `src/client-extensions/DopameNavbarTools.tsx`，提供「新窗口打开当前行程」按钮（调用 `acde:open` 配合 `open-trip` 请求在新窗口直达对应行程）与「Trip Toolkit」抽屉。
   - 顶部栏同时通过 `acde:actions` 注册 11 个动作处理器（`src/client-extensions/dopameActions.ts`）。

### 已知限制

- 地图底图渲染和在线地理编码依赖外部网络（OpenStreetMap、OpenFreeMap、Nominatim）。离线状态下地图瓦片不可用，可正常使用列表视图查看和编辑行程、地点、预算与预订。
- 原项目可选的 KDE KItinerary 邮件与 PDF 票据自动解析依赖原生二进制工具，Dopame OS 沙箱内未打包该二进制，自动解析功能默认关闭，手动添加预订不受影响。
- 为控制包体大小，构建脚本跳过了约 104 MB 的上游 `help-media` 教学截图目录，内置帮助页文字内容正常显示，部分示例配图不加载。
- 顶部导航栏的「新窗口打开当前行程」依赖可选的 `open` 能力；在支持多窗口的 Dopame 桌面环境下可打开第二窗口，单窗口独立模式下会提示当前环境不支持开启新窗口。

## 服务

- 应用内置后端：`src/server.ts`（NestJS 11 + Express 5 + WebSocket 实时同步 + MikroORM + `bun:sqlite`，监听端口 `3000`，由 Dopame OS 通过 AF_UNIX 代理到本地 `http://acde.local`，生命周期 `app`）。
- 额外后台服务：`acde.config.jsonc` 中 `services` 为空，不依赖 PostgreSQL、Redis 或其他外部服务。

## 核心功能怎么验

1. 注册并登录
   - 首次打开应用，页面进入注册界面。填写用户名、邮箱和密码，点击「Create Account」。
   - 预期：自动创建管理员账号并登录，进入 Dashboard 看到「New Trip」按钮；关闭应用并重新打开后仍保持登录状态。
2. 新建行程并按天添加地点
   - 在 Dashboard 点击「New Trip」，输入行程名称和天数，提交后点击新建的行程卡片进入规划页。
   - 在左侧地点栏搜索或手动添加地点并分配到具体某一天（也可在列表视图查看）。
   - 预期：地点出现在对应日期的日程中；离线时禁用外网底图后刷新页面，列表视图仍正常显示已保存地点。
3. 记录预算和一条预订
   - 切换到「Budget」标签新增一笔开销（名称、金额、分类）；切换到「Reservations」标签新增一条酒店或交通预订（标题、状态、确认号、关联日期）。
   - 预期：预算总额和预订条目即时更新。修改一次用户设置（如进入 `/settings` 将距离单位切换为 `mi Imperial`），完全退出应用并重新启动后，行程、地点、预算、预订和距离单位设置全部保留。
4. 两个窗口同时编辑行程并实时同步
   - 在 Dopame 桌面环境下打开一个行程，点击顶部导航栏的「Open trip in new window」按钮（授权 `open` 能力后）打开第二个 TREK 窗口，自动定位到同一行程。
   - 在窗口 1 中新增地点、预算或修改日程安排。
   - 预期：无需刷新，窗口 2 在数秒内通过 WebSocket 自动显示窗口 1 的改动。

## 新功能

以下四个功能均收口在行程页顶部导航栏的「Trip Toolkit」抽屉内（实现见 `src/client-extensions/tripToolkitLogic.ts` 和 `src/client-extensions/DopameNavbarTools.tsx`），不改变 TREK 原有页面布局：

1. 行前就绪度体检与一键转待办（Readiness Audit）
   - 作用：自动检查当前行程的排期空档、待确认预订、缺少确认号的预订、过夜住宿覆盖、缺少坐标的地点以及预算缺口，给出 0–100 的就绪度评分与具体问题列表，并支持一键把缺口转成行程 Todo，避免出发前漏订或漏排。
   - 怎么验：进入一个包含未排日期或未填预算的行程，点击顶部「Open Trip Toolkit」打开「Readiness Audit」标签，查看评分和检查项；点击任一条检查项旁的「Add todo: ...」，按钮变为已添加状态，切到行程 Todo 列表可看到新生成的待办项。
2. 便携 JSON 行程快照导出与无损克隆导入（JSON Snapshot）
   - 作用：上游未提供面向单条行程的纯文本结构化导入导出。本功能把单条行程的天数、地点、排期分配、预算、预订和待办导出为自包含的 `trek-trip-snapshot-v1` JSON 文件，也可直接粘贴或上传快照重新导入为一条独立新行程（适合复用行程模板或跨设备备份）。
   - 怎么验：在「Trip Toolkit」切到「JSON Snapshot」标签，点击「Download JSON」或「Load Into Importer」，再点击「Import Snapshot Trip」；应用会自动创建名为 `<原行程名> (Snapshot Copy)` 的新行程并跳转进去，核对地点、预算、预订和待办条数与原行程一致。
3. 结构化 Markdown 行程简报生成（Markdown Brief）
   - 作用：把行程基本信息、逐日安排、预订确认号、预算汇总和未完成待办整理成一份可直接复制或下载的 `.md` 简报，方便发给同行人、归档到笔记软件或离线查阅。
   - 怎么验：切到「Markdown Brief」标签，勾选或取消预算、预订、待办选项，预览框实时更新内容；点击「Copy Markdown」或「Download .md」导出文件。
4. 多日未排地点智能分配与均衡重排（Day Rebalancer）
   - 作用：当行程中收集了大量地点但还没排进具体日期，或某一天排得太满时，自动按距离聚类并结合每天现有负载生成分配预览，一键把未排地点均匀落到各天，或重排全部地点。
   - 怎么验：给一个 3 天行程添加至少 3 个地点（其中 1 个以上暂不分配日期），切到「Day Rebalancer」标签查看推荐分配方案；点击「Apply Day Balance Plan」，返回日程列表或「Readiness Audit」标签，确认全部天数均有地点安排且未排地点归零。

## 总管

### 界面语义与可访问性

在 `scripts/prepare-trek.ts` 中为上游缺少语义标签的控件补充了完整的 `aria-label`、弹窗角色和关联标签，使系统 Agent 通过 `acdev inspect` 可以准确识别并操作页面：

- 顶部导航栏按钮（Dashboard、Files、Journal、Collections、Vacay、Settings、Theme、Language、Sign out、Open Trip Toolkit、Open trip in new window）和关闭按钮均带有明确可访问名称。
- 行程新建弹窗、导航标签页和 Trip Toolkit 抽屉具备标准 `dialog`、`tab`/`tablist`/`tabpanel`、`textbox` 与 `button` 角色和名称，无裸图标无名按钮。

### 声明的 `acde:actions`（共 11 个）

所有动作都在 `acde.config.jsonc` 声明并在 `src/client-extensions/dopameActions.ts` 实现，未登录时统一返回结构化 `unauthenticated` 错误：

- 只读查询：`list_trips`、`get_trip_overview`、`audit_trip_readiness`、`export_trip_brief`、`export_trip_snapshot`
- 写入与编排：`create_trip`、`add_trip_place`、`add_trip_expense`、`add_trip_reservation`、`import_trip_snapshot`、`rebalance_trip_days`

可通过 `acdev test e2e/trek.e2e.ts` 验证全部 11 个动作的端到端调用与数据回写。

## AI 工具

本次迁移使用 Antigravity（基于 Gemini 模型）辅助完成上游代码分析、`bun:sqlite` 适配层开发、无障碍语义与 `acde:actions` 接入、四个新功能实现，以及端到端自动化测试编写与排查。
