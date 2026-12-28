"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const ops = require("../scripts/ops.js");
const clientMod = require("../scripts/code.js");
const { createMockEnv } = require("./mock-api.js");

const BRIDGE_ENTRY = path.resolve(__dirname, "..", "..", "bridge", "bin", "oo.js");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForFileAndPort(port, tokenFile, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(tokenFile)) {
      const connected = await new Promise((resolve) => {
        const sock = net.createConnection({ host: "127.0.0.1", port });
        sock.setTimeout(200);
        sock.once("connect", () => {
          sock.destroy();
          resolve(true);
        });
        sock.once("timeout", () => {
          sock.destroy();
          resolve(false);
        });
        sock.once("error", () => {
          sock.destroy();
          resolve(false);
        });
      });
      if (connected) {
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`bridge failed to start on 127.0.0.1:${port}`);
}

async function startTempBridge(t) {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-plugin-int-"));
  const tokenFile = path.join(tmpDir, "token");
  const child = spawn(process.execPath, [BRIDGE_ENTRY, "serve"], {
    env: Object.assign({}, process.env, {
      OO_BRIDGE_PORT: String(port),
      OO_BRIDGE_TOKEN_FILE: tokenFile
    }),
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  t.after(async () => {
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill();
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  try {
    await waitForFileAndPort(port, tokenFile);
  } catch (err) {
    throw new Error(`${err.message}\nbridge stderr:\n${stderr}`);
  }

  const token = fs.readFileSync(tokenFile, "utf8").replace(/^\uFEFF/, "").trim();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(method, reqPath, body) {
    const headers = { "X-OO-Token": token };
    const init = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(baseUrl + reqPath, init);
    const json = await res.json();
    return { status: res.status, json };
  }

  async function waitForDocs(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { status, json } = await api("GET", "/docs");
      if (status === 200 && predicate(json)) {
        return json;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    const last = await api("GET", "/docs");
    throw new Error(`Timed out waiting for /docs condition. Last: ${JSON.stringify(last.json)}`);
  }

  return { port, tokenFile, token, baseUrl, api, waitForDocs };
}

function createPluginInstance({ baseUrl, token, sessionId, initialElements, fullPath, title, headers, footers, footnotes }) {
  const env = createMockEnv(initialElements, {
    fullName: title,
    headers,
    footers,
    footnotes
  });

  let currentPath = fullPath;
  let currentTitle = title;
  const desktopEditor = {
    IsLocalFile: () => true,
    LocalFileGetSaved: () => currentPath !== null,
    LocalFileGetSourcePath: () => currentPath || ""
  };

  const client = clientMod.createBridgeClient({
    baseUrl,
    token,
    sessionId,
    fetchImpl: globalThis.fetch,
    backoffMs: [50, 100],
    metaCheckIntervalMs: 0,
    logger: { warn() {}, error() {} },
    getMeta: async (allowEditorQuery) => {
      const iframeMeta = ops.extractDocMeta({
        desktopEditor,
        Api: null,
        fallbackTitle: currentTitle
      });
      if (iframeMeta.path || !allowEditorQuery) {
        return iframeMeta;
      }
      const code = ops.buildMetaCommandCode(currentTitle);
      env.assertSafeForIGc(code);
      return JSON.parse(
        JSON.stringify(
          vm.runInNewContext(code, { Api: env.Api, AscDesktopEditor: {} })
        )
      );
    },
    runCommand: async (op, args) => {
      return env.run(op, args, currentTitle);
    }
  });

  return {
    env,
    client,
    rename(newTitle, newPath) {
      currentTitle = newTitle;
      currentPath = newPath;
      env.setFullName(newTitle);
    }
  };
}

test("integration: real plugin client + mock Api <-> real bridge (register, 4 ops, multi-doc, rename)", async (t) => {
  const bridge = await startTempBridge(t);

  // Verify CORS + Private Network Access preflight as a file:// / null Origin plugin iframe sends it.
  const preflight = await fetch(`${bridge.baseUrl}/plugin/poll?sessionId=probe`, {
    method: "OPTIONS",
    headers: {
      Origin: "null",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "X-OO-Token",
      "Access-Control-Request-Private-Network": "true"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "null");
  assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");

  const docA = createPluginInstance({
    baseUrl: bridge.baseUrl,
    token: bridge.token,
    sessionId: "sess-doc-a",
    title: "alpha.docx",
    fullPath: "E:\\prj\\mine\\com\\test\\dirA\\alpha.docx",
    initialElements: [
      { type: "paragraph", text: "第一章 引言", style: "Heading 1", numberingPrefix: "1. " },
      {
        type: "paragraph",
        style: "Body Text",
        runs: [
          { text: "前缀 ", textPr: { color: "00AA00" } },
          { text: "关键词", textPr: { bold: true, color: "FF0000" } },
          { text: " 后缀文字保留格式", textPr: { italic: true, color: "0000FF" } }
        ]
      },
      { type: "table", rows: [["表头A", "表头B"], ["值1", "关键词"]] }
    ],
    headers: [{ type: "paragraph", text: "页眉 关键词 HEADER_ONLY" }],
    footers: [{ type: "paragraph", text: "页脚 FOOTER_ONLY" }],
    footnotes: [{ type: "paragraph", text: "脚注 FOOTNOTE_ONLY" }]
  });

  const docB = createPluginInstance({
    baseUrl: bridge.baseUrl,
    token: bridge.token,
    sessionId: "sess-doc-b",
    title: "beta.docx",
    fullPath: "E:\\prj\\mine\\com\\test\\dirB\\beta.docx",
    initialElements: [{ type: "paragraph", text: "Beta 文档初始内容" }]
  });

  t.after(() => {
    docA.client.stop();
    docB.client.stop();
  });

  docA.client.start();
  docB.client.start();

  // 1. Register + multi-doc listing
  const docs = await bridge.waitForDocs((list) => list.length === 2);
  assert.deepEqual(
    docs.map((d) => ({ sessionId: d.sessionId, title: d.title, path: d.path })).sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    [
      { sessionId: "sess-doc-a", title: "alpha.docx", path: "E:\\prj\\mine\\com\\test\\dirA\\alpha.docx" },
      { sessionId: "sess-doc-b", title: "beta.docx", path: "E:\\prj\\mine\\com\\test\\dirB\\beta.docx" }
    ]
  );

  // Ambiguous omitted doc when multiple docs are open -> 409
  const omitted = await bridge.api("POST", "/cmd", { op: "read", args: {} });
  assert.equal(omitted.status, 409);
  assert.equal(omitted.json.ok, false);

  // 2. read (doc A by exact filename, doc B by unique substring)
  const readA = await bridge.api("POST", "/cmd", { doc: "alpha.docx", op: "read", args: {} });
  assert.equal(readA.status, 200);
  assert.equal(readA.json.ok, true);
  assert.equal(readA.json.result.total, 3);
  assert.equal(readA.json.result.elements[0].text, "第一章 引言");
  assert.equal(readA.json.result.elements[0].style, "Heading 1");
  assert.deepEqual(readA.json.result.elements[2], {
    index: 2,
    type: "table",
    rows: [["表头A", "表头B"], ["值1", "关键词"]]
  });

  // Path must NOT be wiped to null after a sandboxed command runs on doc A.
  const docsAfterRead = await bridge.api("GET", "/docs");
  const entryA = docsAfterRead.json.find((d) => d.sessionId === "sess-doc-a");
  assert.equal(entryA.path, "E:\\prj\\mine\\com\\test\\dirA\\alpha.docx");

  // read count: 0
  const readZero = await bridge.api("POST", "/cmd", { doc: "beta", op: "read", args: { from: 0, count: 0 } });
  assert.equal(readZero.status, 200);
  assert.equal(readZero.json.ok, true);
  assert.deepEqual(readZero.json.result, { total: 1, elements: [] });

  // 3. replace: excluded header/footer/footnote, multi-match error, multiline preserving tail formatting, import text
  const hdrMiss = await bridge.api("POST", "/cmd", {
    doc: "alpha.docx",
    op: "replace",
    args: { find: "HEADER_ONLY", replace: "X" }
  });
  assert.equal(hdrMiss.status, 200);
  assert.equal(hdrMiss.json.ok, false);

  const multiErr = await bridge.api("POST", "/cmd", {
    doc: "alpha.docx",
    op: "replace",
    args: { find: "关键词", replace: "新词" }
  });
  assert.equal(multiErr.status, 200);
  assert.equal(multiErr.json.ok, false);
  assert.deepEqual(multiErr.json.result, { count: 2 });

  // Replace unique multi-run match with multiline text via bridge
  const mlRep = await bridge.api("POST", "/cmd", {
    doc: "alpha.docx",
    op: "replace",
    args: { find: "前缀 ", replace: "第一行\r\n第二行 " }
  });
  assert.equal(mlRep.status, 200);
  assert.equal(mlRep.json.ok, true);
  assert.deepEqual(mlRep.json.result, { count: 1 });

  const snapA = docA.env.snapshot();
  assert.equal(snapA[1].text, "第一行");
  assert.equal(snapA[2].text, "第二行 关键词 后缀文字保留格式");
  assert.deepEqual(snapA[2].runs[2].textPr, { italic: true, color: "0000FF" });

  // Replace table index must fail cleanly
  const badIdx = await bridge.api("POST", "/cmd", {
    doc: "alpha.docx",
    op: "replace",
    args: { index: 3, text: "fail" }
  });
  assert.equal(badIdx.status, 200);
  assert.equal(badIdx.json.ok, false);

  // Replace in doc B with text containing "import "
  const importRep = await bridge.api("POST", "/cmd", {
    doc: "beta",
    op: "replace",
    args: { index: 0, text: "please import data\nimport(helper)" }
  });
  assert.equal(importRep.status, 200);
  assert.equal(importRep.json.ok, true);
  assert.deepEqual(
    docB.env.snapshot().map((e) => e.text),
    ["please import data", "import(helper)"]
  );

  // 4. insert (end: true + before/after)
  const insB = await bridge.api("POST", "/cmd", {
    doc: "beta.docx",
    op: "insert",
    args: { end: true, text: "末尾一\n末尾二" }
  });
  assert.equal(insB.status, 200);
  assert.equal(insB.json.ok, true);
  assert.deepEqual(insB.json.result, { inserted: 2 });

  const insBefore = await bridge.api("POST", "/cmd", {
    doc: "beta.docx",
    op: "insert",
    args: { index: 0, where: "before", text: "顶部行" }
  });
  assert.equal(insBefore.status, 200);
  assert.equal(insBefore.json.ok, true);
  assert.deepEqual(
    docB.env.snapshot().map((e) => e.text),
    ["顶部行", "please import data", "import(helper)", "末尾一", "末尾二"]
  );

  // 5. delete (find all + index/count + out-of-bounds)
  const delAllA = await bridge.api("POST", "/cmd", {
    doc: "alpha.docx",
    op: "delete",
    args: { find: "关键词", all: true }
  });
  assert.equal(delAllA.status, 200);
  assert.equal(delAllA.json.ok, true);
  assert.deepEqual(delAllA.json.result, { count: 2 });
  assert.equal(docA.env.headerParas[0]._plainText(), "页眉 关键词 HEADER_ONLY");

  const delOob = await bridge.api("POST", "/cmd", {
    doc: "beta.docx",
    op: "delete",
    args: { index: 3, count: 10 }
  });
  assert.equal(delOob.status, 200);
  assert.equal(delOob.json.ok, false);
  assert.equal(docB.env.doc.GetElementsCount(), 5);

  const delIdxB = await bridge.api("POST", "/cmd", {
    doc: "beta.docx",
    op: "delete",
    args: { index: 1, count: 2 }
  });
  assert.equal(delIdxB.status, 200);
  assert.equal(delIdxB.json.ok, true);
  assert.deepEqual(delIdxB.json.result, { count: 2 });
  assert.deepEqual(
    docB.env.snapshot().map((e) => e.text),
    ["顶部行", "末尾一", "末尾二"]
  );

  // Verify doc A was unaffected by doc B edits
  assert.equal(docA.env.doc.GetElementsCount(), 4);

  // 6. Save As rename triggers re-registration on real bridge
  docB.rename("beta-renamed.docx", "E:\\prj\\mine\\com\\test\\dirB\\beta-renamed.docx");
  const renamed = await docB.client.syncMetaIfChanged();
  assert.equal(renamed, true);
  const docsAfterRename = await bridge.waitForDocs((list) =>
    list.some((d) => d.sessionId === "sess-doc-b" && d.title === "beta-renamed.docx")
  );
  assert.ok(docsAfterRename.some((d) => d.path === "E:\\prj\\mine\\com\\test\\dirB\\beta-renamed.docx"));
});
