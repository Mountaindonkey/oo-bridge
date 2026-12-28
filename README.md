# oo-bridge

让命令行里的 AI 助手直接读取和修改 **ONLYOFFICE Desktop Editors** 中正在打开的 Word 文档。修改立即出现在窗口里，不需要关闭文件。

```
AI -> oo (命令行) -> 本机桥服务 127.0.0.1:17890 <- ONLYOFFICE 后台插件（每个标签页一个）
```

## 环境

- Windows 11
- Node.js 20 或更高，无第三方 npm 依赖
- ONLYOFFICE Desktop Editors 10.0.0

## 安装

```powershell
powershell -ExecutionPolicy Bypass -File plugin\install.ps1
```

保存好文档后重启 ONLYOFFICE，插件会自动在后台启动。

## 使用

```powershell
node bridge\bin\oo.js docs
node bridge\bin\oo.js read report.docx
node bridge\bin\oo.js insert report.docx --end --text "新的一段"
node bridge\bin\oo.js replace report.docx --find "草稿" --with "终稿"
node bridge\bin\oo.js delete report.docx --index 3
```

要直接使用 `oo` 命令，见 [bridge/README.md](bridge/README.md)。

## 限制

- 只支持 Word 文档，不支持表格、演示文稿和 PDF。
- 不会自动保存，需要在编辑器里按 `Ctrl+S`。
- 复杂格式文档的测试很少，重要文件请先备份。

## 安全

桥服务只监听本机回环地址，请求需要令牌。令牌由安装脚本在本机生成，不在仓库里。

## 测试

```powershell
node --test bridge/test/*.test.js plugin/tests/*.test.js
```
