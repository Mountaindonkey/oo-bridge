# oo-bridge

ONLYOFFICE Desktop Editors 实时文档桥的本地 HTTP 桥服务与 `oo` 命令行工具。
零第三方 npm 依赖，基于 Node.js 24（要求 Node.js >= 20）。

## 安装（让 `oo` 在 PowerShell 和 Git Bash 中均可用）

### 方式一：`npm link`（推荐）

在 `bridge/` 目录执行：

```powershell
cd E:\prj\mine\com\bridge
npm link
```

`npm link` 会在 npm 全局目录（例如 `%APPDATA%\npm`）生成 `oo`（Git Bash / POSIX sh）、`oo.cmd`（PowerShell / CMD）和 `oo.ps1`。确保该目录在系统 `PATH` 中。

卸载方式：

```powershell
npm unlink -g oo-bridge
```

### 方式二：直接将 `bridge\bin` 加入 `PATH`

将 `E:\prj\mine\com\bridge\bin` 加入用户 `PATH`：
- PowerShell 会优先调用 `bin\oo.ps1`（直接调用 `node`，可保留多行参数）
- CMD 会调用 `bin\oo.cmd`
- Git Bash 会调用 `bin\oo`

验证：

```powershell
oo --help
```

```bash
oo --help
```

## 运行与鉴权

- 默认仅监听回环地址 `http://127.0.0.1:17890`。
- 令牌文件路径：`%LOCALAPPDATA%\oo-bridge\token`。
  - 通常由插件安装脚本生成并写入插件目录的 `token.js`。
  - 若 `bridge` 启动时该文件不存在，会自动在该位置生成随机 64 位十六进制令牌；插件安装脚本会复用它。
- 调用 `oo docs` / `oo read` / `oo insert` / `oo replace` / `oo delete` 时，如果桥服务未运行，CLI 会自动在后台以无窗口分离进程启动它（通过启动锁避免并发重复拉起），并默认等待 `6000ms` 重连窗口（匹配插件最大 `5s` 退避重连），避免刚启动时返回空列表或不完整文档列表。
- 安全校验：
  - 所有请求校验 `Host` 必须精确等于 `127.0.0.1:17890`（否则返回 `403`）。
  - 携带 `Origin` 请求头时，仅允许 `null`、`file://` 和 `file:///`（否则返回 `403`，且不回写 CORS 或 Private Network Access 允许头）。
  - 除 `OPTIONS` 预检外，所有请求校验请求头 `X-OO-Token`（否则返回 `401`）。
  - 支持 `Origin: null` 和 `Origin: file://` / `file:///` 的 CORS 预检（`OPTIONS` 不校验令牌），并在带 `Access-Control-Request-Private-Network: true` 时应答 `Access-Control-Allow-Private-Network: true`。

## 输出与退出码

- 成功：向 `stdout` 输出 UTF-8 JSON，退出码为 `0`。
  - `oo docs` -> `[{ "sessionId", "title", "path" }, ...]`
  - `oo read` -> `{ "total", "elements": [...] }`
  - `oo insert` -> `{ "inserted": N }`
  - `oo replace` -> `{ "count": N }`
  - `oo delete` -> `{ "count": N }`
- 失败：向 `stderr` 输出 `Error: ...`（若插件返回了附加 `result`，例如多处匹配时的 `{ "count": N }`，或命令超时/会话失效时的 `{ "dispatched": true|false, "maybeExecuted": true|false, "commandId": "..." }`，会在下一行附带该 JSON），退出码为 `1`。
  - 超时返回 `dispatched: false` 表示命令仍在排队中就被取消，插件从未收到、文档未被改动，可安全重试。
  - 超时返回 `dispatched: true`（`maybeExecuted: true`）表示命令已下发给插件，可能仍在执行或已修改文档，重试前请先执行 `oo read` 检查文档状态。

## 给 AI 助手调用的推荐工作流

1. 先执行 `oo docs` 确认当前打开的文档名和数量。
2. 再执行 `oo read` 获取文档元素列表和 `index`（0 开始，段落与表格共用序号）。
3. 尽量用精确的 `--find`（区分大小写）或确认后的 `--index` 执行修改；遇到多处匹配或歧义报错时，先看返回结果再决定是否加 `--all` 或补全文件名。
4. 修改后执行 `oo read`（可配合 `--from` / `--count`）确认结果符合预期。

文档名匹配规则：
- 只打开一个文档时可省略 `[文件名|完整路径]`。
- 匹配顺序：
  1. 完整路径精确匹配（不区分大小写，`/` 与 `\` 等价，用于区分不同目录下的同名文件）
  2. 文件名（`title`）精确匹配（不区分大小写）
  3. 文件名唯一子串匹配（不区分大小写）
- 匹配到 0 个或多个文档时会报错并列出当前打开的文档（附带路径；若显示名仍重复则附带 `sessionId`）。

## 命令示例

### 1. 查看打开的文档

```bash
oo docs
```

### 2. 读取文档

```bash
# 仅打开一个文档时可省略文件名
oo read

# 按文件名或唯一子串读取
oo read report.docx
oo read 需求说明

# 按完整路径精确匹配（区分不同目录下的同名文件；'/' 和 '\' 等价，不区分大小写）
oo read E:\docs\plan.docx
oo read E:/archive/plan.docx

# 分页读取（从第 10 个顶层元素开始，最多读 5 个）
oo read report.docx --from 10 --count 5
```

### 3. 插入段落

```powershell
# PowerShell：追加到末尾
oo insert 需求说明 --end --text "新增说明：请确认第一版排期。"

# PowerShell：在指定元素前/后插入（多段用反引号 `n 表示换行）
oo insert report.docx --after 0 --text "第一段`n第二段"
oo insert report.docx --before 2 --text "插入在索引 2 之前"

# PowerShell 5.1 提示：
# 1) 通过 --stdin 传入中文时，务必先将 $OutputEncoding 设为 UTF-8（默认 US-ASCII 会把中文变成 ?）
# 2) 在默认代码页 936 的 PowerShell 5.1 中捕获或显示中文 JSON 输出时，务必将 [Console]::OutputEncoding 设为 UTF-8
$OutputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
@"
第一行：背景介绍
第二行：核心目标
第三行：验收标准
"@ | oo insert 需求说明 --end --stdin
```

```bash
# Git Bash：单行中文
oo insert 需求说明 --end --text "新增说明：请确认第一版排期。"

# Git Bash：多段文本（推荐 --stdin）
printf '第一行：背景介绍\n第二行：核心目标\n第三行：验收标准\n' | oo insert 需求说明 --end --stdin

# Git Bash：也可以用 ANSI-C 引号传换行
oo insert report.docx --after 0 --text $'第一段\n第二段'

# Git Bash：如果文本以 "/" 开头（避免 MSYS 自动转成 Windows 路径）
MSYS_NO_PATHCONV=1 oo insert report.docx --end --text "/api/v1/docs"
```

> 说明：
> - `--text` 会按原样传递，不会把字面量 `\n` 两个字符转成换行（避免破坏 `C:\new\file` 这类路径）。需要分段时请使用真正的换行符或 `--stdin`。
> - `--stdin` 会按 UTF-8 读取，自动去掉开头的 UTF-8 BOM，将 `\r\n` / `\r` 规范化为 `\n`，并去掉末尾单个换行符。

### 4. 替换内容

```bash
# 按文本查找替换（区分大小写；匹配 0 处或多处且未加 --all 时会报错且不做修改）
oo replace 需求说明 --find "草稿" --with "终稿"

# 替换全部匹配项
oo replace 需求说明 --find "TODO" --with "已完成" --all

# 删除匹配的文本（--with 传空字符串；PowerShell 5.1 会丢弃裸 "" / ''，请改用 --with= 或 --with '""'）
oo replace report.docx --find "（待删）" --with ""
oo replace report.docx --find "（待删）" --with=

# 按元素序号替换整个段落（保留原有段落样式由插件负责）
oo replace report.docx --index 3 --text "替换后的段落正文"
```

若查找文本或替换文本以 `-` 开头，直接使用 `--find "- 旧项" --with "-- 新项"` 或 `--find=--old` 即可。

### 5. 删除内容或元素

```bash
# 按文本删除（区分大小写；多处匹配需加 --all）
oo delete report.docx --find "废弃备注"
oo delete report.docx --find "TMP" --all

# 按元素序号删除（默认删 1 个，--count 必须 >= 1）
oo delete report.docx --index 4
oo delete report.docx --index 4 --count 2
```

### 6. 前台运行桥服务（调试用）

```bash
oo serve
```

启动日志输出到 `stderr`（包含监听地址和令牌文件路径，不打印令牌本身），按 `Ctrl+C` 停止。

## 可选环境变量（主要用于测试/联调）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OO_BRIDGE_PORT` | `17890` | 监听端口（仍强制绑定 `127.0.0.1`） |
| `OO_BRIDGE_TOKEN_FILE` | `%LOCALAPPDATA%\oo-bridge\token` | 令牌文件路径 |
| `OO_BRIDGE_STARTUP_WAIT_MS` | `6000` | 自动拉起（或刚启动）时等待插件重连的毫秒数，设为 `0` 可禁用 |

## 运行测试

测试会使用独立临时目录和随机端口，不会触碰真实 `%LOCALAPPDATA%\oo-bridge\token` 或正在运行的 ONLYOFFICE：

```powershell
cd E:\prj\mine\com\bridge
npm test
```

## 目录结构

- `bin/oo.js`：Node CLI 入口
- `bin/oo.ps1`：PowerShell 包装脚本（直接调用 `node`，保留多行参数）
- `bin/oo.cmd`：Windows CMD 包装脚本
- `bin/oo`：Git Bash / POSIX shell 包装脚本
- `src/config.js`：默认配置、令牌读取/原子创建、常量时间校验
- `src/protocol.js`：命令参数校验、换行符规范化与文档匹配逻辑（含完整路径）
- `src/server.js`：HTTP 长轮询桥服务、CORS/PNA、Host/Origin/Token 安全校验、会话管理、串行队列与超时状态区分
- `src/client.js`：CLI HTTP 客户端、启动锁、后台自动拉起与冷启动重连等待逻辑
- `src/cli.js`：命令行参数解析与输出格式化
- `test/mock-plugin.js`：模拟插件端（完整实现长轮询与 4 个文档操作）
- `test/e2e.test.js`：`node --test` 端到端测试
