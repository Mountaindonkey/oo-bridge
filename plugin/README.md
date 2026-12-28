# OO Bridge 插件（ONLYOFFICE Desktop Editors）

本地 HTTP 桥接插件，用于在 ONLYOFFICE Desktop Editors 打开 Word 文档时自动在后台连接 `bridge`（`http://127.0.0.1:17890`），执行 `read`、`insert`、`replace`、`delete` 操作。

## 目录结构

- `config.json`：插件清单（GUID `asc.{DBDCD94B-3EFB-49DF-9AB5-579A33112000}`，`type: "background"`，`autostart: true`，`EditorsSupport: ["word"]`）。
- `index.html`：加载用户插件目录公共运行时 `../v1/plugins.js`、安装生成的 `token.js`、`scripts/ops.js`、`scripts/code.js`。
- `scripts/ops.js`：纯文档操作逻辑与命令代码构造函数，可脱离编辑器在 Node.js 中做单元测试。
- `scripts/code.js`：插件生命周期、注册、HTTP 长轮询、结果回传、断线重连与另存为改名检测。
- `resources/icon.png`、`resources/icon@2x.png`：后台插件菜单图标。
- `install.ps1` / `uninstall.ps1`：安装与卸载脚本。
- `tests/ops.test.js`：基于 Node 内置 `node:test` 的单元测试（模拟 `Api` 与 `fetch`）。

## 安装与卸载

安装（PowerShell）：

```powershell
powershell -ExecutionPolicy Bypass -File E:\prj\mine\com\plugin\install.ps1
```

安装脚本会：

1. 将插件文件复制到 `%LOCALAPPDATA%\ONLYOFFICE\DesktopEditors\data\sdkjs-plugins\{DBDCD94B-3EFB-49DF-9AB5-579A33112000}\`（目录名与 `config.json` 中 `guid` 去掉 `asc.` 后一致）。
2. 若 `%LOCALAPPDATA%\oo-bridge\token` 不存在或为空，则使用 `RandomNumberGenerator` 生成 32 字节随机十六进制令牌并写入（UTF-8 无 BOM）；已存在时默认复用。
3. 在已安装插件目录生成 `token.js`（`window.OO_BRIDGE_TOKEN = "...";`，UTF-8 无 BOM）。

如需强制重新生成令牌：

```powershell
powershell -ExecutionPolicy Bypass -File E:\prj\mine\com\plugin\install.ps1 -RegenerateToken
```

卸载：

```powershell
powershell -ExecutionPolicy Bypass -File E:\prj\mine\com\plugin\uninstall.ps1
```

如需同时删除 `%LOCALAPPDATA%\oo-bridge\token`，追加 `-RemoveToken`。

## 启用与验证

1. 先保存好重要文档，再重启 ONLYOFFICE Desktop Editors（已打开的标签页不会自动加载新安装到用户插件目录的插件）。
2. 打开任意 Word 文档（`.docx`）。本插件配置了 `type: "background"` 与 `autostart: true`，依据本机 ONLYOFFICE 10.0.0 的 `sdkjs/word/sdk-all.js` 注册逻辑，默认会自动在后台启动，无需每个标签页手动点开。
3. 可在编辑器菜单 **插件 -> 后台插件** 中查看 **OO Bridge** 的开关状态。如曾手动关闭过，它会被编辑器写入 `localStorage["asc_plugins_background_stopped"]`，重新打开开关即可恢复自动启动。
4. 启动 `bridge` 服务后，运行 `oo docs` 检查该标签页是否已注册；再用测试文档验证 `read` / `insert` / `replace` / `delete` 和 `Ctrl+Z` 撤销。

## 实现要点

依据本机 `C:\Program Files\ONLYOFFICE\DesktopEditors\editors` 中的源码（版本 10.0.0，build 169）核对：

- **后台自动启动**：`sdk-all-min.js` 中 `CPluginVariation` 解析 `type: "background"` 与 `autostart: true`，`sdk-all.js` 的 `register()` 会将符合条件的插件加入自动启动列表（除非用户手动停止并记入 `asc_plugins_background_stopped`）。
- **文件路径与文件名**：优先读取 `AscDesktopEditor.LocalFileGetSourcePath()`（仅当 `IsLocalFile()` 与 `LocalFileGetSaved()` 为真），其次 `Api.GetFullName()`，再次 `Asc.plugin.info.documentTitle`。另存为改名后，通过每 5 秒检查一次 `AscDesktopEditor`（若 iframe 内可用）及每次命令返回的 `meta` 自动重新调用 `POST /plugin/register`。
- **命令执行与界面刷新**：`scripts/ops.js` 中的 `executeOp(Api, scope)` 完全自包含，通过 `executeCommand("command", ...)` 注入编辑器执行。执行前设置 `Asc.plugin.info.recalculate = true`，以保持 `sdk-all.js` 中 `LDd`/`FDd` 的批量刷新计数 `VBd` 平衡并触发立即重绘；每次修改操作前调用 `doc.CreateNewHistoryPoint()`。
- **编号文本与段落样式**：段落样式通过 `para.GetParaPr().GetStyle().GetName()` 获取（`ApiParagraph` 本身无 `GetStyle()`）。读取文本时传 `Numbering: false`，避免自动编号前缀污染按序号替换与查找匹配。

## 排错

- **`oo docs` 看不到文档**：
  1. 确认安装后已重启 ONLYOFFICE Desktop Editors。
  2. 确认打开的是 Word 文档（本插件仅支持 `word`，不支持表格、演示或 PDF）。
  3. 在 **插件 -> 后台插件** 中确认 **OO Bridge** 处于开启状态。
  4. 确认 `token.js` 与 `%LOCALAPPDATA%\oo-bridge\token` 内容一致（无多余换行或 BOM）。
  5. 确认 `bridge` 正在监听 `127.0.0.1:17890`。
- **HTTP 401 / 403**：重新运行 `install.ps1` 同步令牌，或重启 `bridge` 使其读取最新令牌。
- **插件控制台查看日志**：若插件运行时出现令牌缺失或连接重试日志，可在 ONLYOFFICE 开发者调试工具（如开启 `--remote-debugging-port`）的对应插件 iframe 控制台查看 `[oo-bridge]` 前缀信息。
- **重启 bridge 后需要等多久重连**：连接失败时按 1s -> 2s -> 4s -> 5s（上限）退避重连；收到 `404` 会立即重新注册。

## 单元测试

```powershell
node --test E:\prj\mine\com\plugin\tests\ops.test.js
```

## 尚未在真实 ONLYOFFICE 编辑器中验证的项

本次实现仅在源码核对与 Node.js 模拟环境下完成验证，以下项尚未在真实 ONLYOFFICE Desktop Editors 10.0.0 中实测：

1. **真实自动启动**：安装后重启编辑器，验证 `%LOCALAPPDATA%\ONLYOFFICE\DesktopEditors\data\sdkjs-plugins\{DBDCD94B-3EFB-49DF-9AB5-579A33112000}\` 是否被 `GetInstallPlugins()` 正确扫描，以及 `type: "background"` + `autostart: true` 在多标签 Word 文档下是否每个标签页都自动启动且不互踢。
2. **后台插件菜单与图标**：确认 `resources/icon.png` / `icon@2x.png` 显示正常，开关操作能正常启停。
3. **iframe 内 `fetch` 与 CORS**：确认 `file://` 插件 iframe 访问 `http://127.0.0.1:17890` 时预检请求（`OPTIONS`）和自定义请求头 `X-OO-Token` 在真实 CEF 环境下完全通畅。
4. **真实 `AscDesktopEditor` 接口可用性**：确认 `LocalFileGetSourcePath()`、`IsLocalFile()`、`LocalFileGetSaved()` 在插件 iframe 或 `executeCommand` 编辑器上下文中是否返回预期值，以及“另存为”后是否能自动检测并重新注册。
5. **真实 `callCommand` / `executeCommand` 行为**：确认 `executeOp` 内使用的 `ApiRange.AddText("after")`、`para.GetRange(start, end).Delete()`、`para.InsertParagraph(..., "after", true)`、`para.SetText()`、`doc.Search(find, true)`、`doc.RemoveElement()` 在真实文档（含复杂格式、表格合并单元格、修订模式、编号列表、跨 run 匹配、多行替换）中的实际效果与格式保留程度。
6. **多行 `find` 替换的尾部格式**：当 `replace` 的 `find` 模式中 `replace` 包含 `\n` 时，匹配点之后的尾部文本以纯文本重新写入新段落，尾部若原有粗体/颜色等 run 级格式会丢失（首段替换处保留匹配 run 格式）。
7. **真实 `Ctrl+Z` 撤销与窗口立即刷新**：确认单次操作是否恰好对应一次 `Ctrl+Z`，以及修改后画布是否无需滚动或点击即刻刷新，且 `read` 不会向撤销栈写入空记录。
8. **另存为/未保存修改读取**：确认未保存的新建文档与已修改未保存文档的 `read` 结果和 `title`/`path` 上报准确。
9. **与真实 `bridge/` 的端到端联调**：需待 `bridge/` 实现完成后共同联调。
