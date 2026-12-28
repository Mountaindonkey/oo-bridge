# ONLYOFFICE 实时文档桥

## 目标

用户在 ONLYOFFICE Desktop Editors 里用多标签开着 Word 文档。命令行里的 AI 助手能直接读取和修改这些文档，修改立即显示在窗口里，不需要关闭或重新打开文件。目前只支持 Word 文档。

API 设计可参考 Word VBA 对象模型：https://learn.microsoft.com/office/vba/api/overview/word
实现走 ONLYOFFICE 插件 API 和 Document Builder API，不使用 VBA。

## 架构

    AI -> oo (CLI) --HTTP--> bridge (Node, 127.0.0.1) <--HTTP 长轮询-- 插件 (每个标签页一个实例)

目录：

- `plugin/`：ONLYOFFICE 插件与安装脚本
- `bridge/`：本地桥服务与 `oo` 命令行

环境：Windows 11，Node 24，ONLYOFFICE Desktop Editors 10.0.0
（`C:\Program Files\ONLYOFFICE\DesktopEditors`，用户插件目录 `%LOCALAPPDATA%\ONLYOFFICE\DesktopEditors\data\sdkjs-plugins\`）。
不引入第三方 npm 依赖。

## 配置与安全

- 监听 `127.0.0.1:17890`，只绑定回环地址。
- 令牌：安装脚本生成随机串，写入 `%LOCALAPPDATA%\oo-bridge\token`，并写入已安装插件目录的 `token.js`（内容为 `window.OO_BRIDGE_TOKEN = "...";`）。
- 所有请求必须带请求头 `X-OO-Token`，否则返回 401。`Host` 不是 `127.0.0.1:17890` 时返回 403。
- 插件页面的 Origin 可能是 `null` 或 `file://`，服务端需正确处理 CORS 预检（OPTIONS 不校验令牌）。

## 插件协议（插件 -> bridge）

请求与响应体均为 UTF-8 JSON。

- `POST /plugin/register` `{sessionId, title, path}`：`title` 为带扩展名的文件名，`path` 取不到时为 `null`。可重复调用（用于另存为改名）。
- `GET /plugin/poll?sessionId=..`：最长挂起 25 秒。有命令返回 `200 {id, op, args}`，无命令返回 204。未知 sessionId 返回 404，插件据此重新注册。
- `POST /plugin/result` `{sessionId, id, ok, result, error}`

超过 40 秒没有 poll 的会话视为已关闭。bridge 重启后插件要能自动重连。

## 客户端接口（oo -> bridge）

- `GET /docs` -> `[{sessionId, title, path}]`
- `POST /cmd` `{doc, op, args}` -> `{ok, result, error}`，超时 20 秒。

`doc` 匹配规则：先按文件名精确匹配（不区分大小写），再按唯一子串匹配；零个或多个匹配时报错并列出当前打开的文档。只打开一个文档时可省略。

## 操作

段落序号从 0 开始，指文档正文的顶层元素序号（段落与表格共用序号）。

| op | args | result |
|---|---|---|
| `read` | `{from?, count?}` | `{total, elements:[{index, type:"paragraph", text, style} 或 {index, type:"table", rows:[[text]]}]}` |
| `insert` | `{text, index, where:"before"或"after"}` 或 `{text, end:true}` | `{inserted}` |
| `replace` | `{find, replace, all?}` 或 `{index, text}` | `{count}` |
| `delete` | `{find, all?}` 或 `{index, count?}` | `{count}` |

规则：

- `text` 中的 `\n` 表示分段。
- `find` 区分大小写。匹配 0 处报错；匹配多处且没有 `all` 时报错并返回匹配数，不做任何修改。
- 修改应尽量保留原有格式，并且能用 Ctrl+Z 撤销。
- 读取内容必须包含尚未保存的修改。
- 参数非法或越界时返回明确错误，不做部分修改。

## 补充约定

- `doc` 也可以是完整路径。匹配顺序：完整路径精确匹配（不区分大小写，`/` 与 `\` 等价）、文件名精确匹配、文件名唯一子串匹配。用于区分不同目录下的同名文件。
- `find` 覆盖正文段落和表格单元格，不覆盖页眉页脚、脚注和批注；不支持跨段落匹配。
- 匹配多处而未指定 `all` 时：`ok: false`，`result: {count}`。
- `read` 与 `find` 使用的文本不含自动编号前缀。
- `text` 中的 `\r\n` 和 `\r` 统一为 `\n`。`--text` 里的字面量 `\n`（反斜杠加 n）不转换。
- `read` 的 `count` 允许为 0。`replace --index` 指向表格时报错。
- 插件业务错误返回 HTTP 200 和 `ok: false`；桥层错误返回 4xx 或 5xx。
- CLI 成功时 stdout 只输出 `result`。
- 令牌文件不存在时由 bridge 或安装脚本生成，已存在则复用；读取时忽略 UTF-8 BOM。
- 预检请求带 `Access-Control-Request-Private-Network` 时需应答允许。
- 另存为改名允许数秒后才反映到 `oo docs`。

## 命令行

    oo docs
    oo read [文件名] [--from N] [--count N]
    oo insert [文件名] (--after N | --before N | --end) (--text T | --stdin)
    oo replace [文件名] (--find T --with T [--all] | --index N --text T)
    oo delete [文件名] (--find T [--all] | --index N [--count N])
    oo serve

其他命令发现 bridge 没在运行时自动在后台启动它。成功时向 stdout 输出 JSON，失败时向 stderr 输出错误并以非零码退出。
中文内容在 PowerShell 和 Git Bash 下都不能乱码。

## 分工与约束

- 只修改自己负责的目录。本文件有问题时在最终回复里指出，不要单方面改协议。
- 用户的 ONLYOFFICE 正在运行，可能有未保存的文档：不要结束它的进程，也不要改动用户的任何文档。需要重启才能生效时，在最终回复里说明。
- 测试用的文档只建在 `E:\prj\mine\com\test\`。
