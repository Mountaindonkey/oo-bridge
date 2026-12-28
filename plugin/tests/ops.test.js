"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const ops = require("../scripts/ops.js");
const clientMod = require("../scripts/code.js");
const { createMockEnv } = require("./mock-api.js");

test("read: paragraphs, tables, numbering, styles, slicing, and no history point", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "标题", style: "Heading 1", numberingPrefix: "1. " },
    { type: "table", rows: [["A1", "B1\nB1b"], ["A2", ""]] },
    { type: "paragraph", text: "正文", style: null },
    { type: "paragraph", text: "末尾", style: "Normal" }
  ]);

  const full = env.run("read", {});
  assert.equal(full.ok, true);
  assert.equal(full.result.total, 4);
  assert.deepEqual(full.result.elements, [
    { index: 0, type: "paragraph", text: "标题", style: "Heading 1" },
    { index: 1, type: "table", rows: [["A1", "B1\nB1b"], ["A2", ""]] },
    { index: 2, type: "paragraph", text: "正文", style: "Normal" },
    { index: 3, type: "paragraph", text: "末尾", style: "Normal" }
  ]);

  const slice = env.run("read", { from: 1, count: 2 });
  assert.equal(slice.ok, true);
  assert.equal(slice.result.total, 4);
  assert.equal(slice.result.elements.length, 2);
  assert.equal(slice.result.elements[0].index, 1);
  assert.equal(slice.result.elements[1].index, 2);

  const zeroCount = env.run("read", { from: 2, count: 0 });
  assert.equal(zeroCount.ok, true);
  assert.deepEqual(zeroCount.result.elements, []);

  assert.equal(env.getHistoryPoints(), 0);
});

test("read: empty document and validation errors", () => {
  const empty = createMockEnv([]);
  assert.deepEqual(empty.run("read", {}).result, { total: 0, elements: [] });
  assert.equal(empty.run("read", { from: 1 }).ok, false);

  const env = createMockEnv([{ type: "paragraph", text: "only" }]);
  assert.equal(env.run("read", { from: 1 }).ok, false);
  assert.equal(env.run("read", { from: -1 }).ok, false);
  assert.equal(env.run("read", { count: -1 }).ok, false);
  assert.equal(env.run("read", { from: 0.5 }).ok, false);
});

test("insert: before/after paragraph, before/after table, end:true, multiline", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "P0" },
    { type: "table", rows: [["C1"]] },
    { type: "paragraph", text: "P2" }
  ]);

  let r = env.run("insert", { text: "B1\r\nB2", index: 0, where: "before" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { inserted: 2 });

  r = env.run("insert", { text: "AT1\nAT2", index: 3, where: "after" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { inserted: 2 });

  r = env.run("insert", { text: "END1\nEND2", end: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { inserted: 2 });

  const texts = env.run("read", {}).result.elements.map((e) => (e.type === "paragraph" ? e.text : "[TABLE]"));
  assert.deepEqual(texts, ["B1", "B2", "P0", "[TABLE]", "AT1", "AT2", "P2", "END1", "END2"]);
  assert.equal(env.getHistoryPoints(), 3);
});

test("insert: empty doc end:true, after table end:true, and invalid args do not mutate", () => {
  const empty = createMockEnv([]);
  assert.equal(empty.run("insert", { text: "first\nsecond", end: true }).ok, true);
  assert.deepEqual(empty.snapshot().map((e) => e.text), ["first", "second"]);

  const tailTable = createMockEnv([{ type: "table", rows: [["X"]] }]);
  assert.equal(tailTable.run("insert", { text: "afterTable", end: true }).ok, true);
  assert.equal(tailTable.snapshot()[1].text, "afterTable");

  const before = tailTable.snapshot();
  assert.equal(tailTable.run("insert", { text: "bad", end: true, index: 0 }).ok, false);
  assert.equal(tailTable.run("insert", { text: "bad", index: 9, where: "after" }).ok, false);
  assert.equal(tailTable.run("insert", { text: "bad", index: 0, where: "middle" }).ok, false);
  assert.deepEqual(tailTable.snapshot(), before);
  assert.equal(tailTable.getHistoryPoints(), 1);
});

test("replace by find: case sensitivity, 0-match & multi-match errors, formatting preservation, all:true", () => {
  const env = createMockEnv([
    {
      type: "paragraph",
      runs: [
        { text: "Hello ", textPr: { bold: false } },
        { text: "World", textPr: { bold: true, color: "FF0000" } },
        { text: " and world and World!", textPr: { bold: false } }
      ]
    },
    { type: "table", rows: [["World in table"]] }
  ]);

  const snapBefore = env.snapshot();

  const zero = env.run("replace", { find: "WORLD", replace: "X" });
  assert.equal(zero.ok, false);
  assert.deepEqual(env.snapshot(), snapBefore);
  assert.equal(env.getHistoryPoints(), 0);

  const multi = env.run("replace", { find: "World", replace: "Cat" });
  assert.equal(multi.ok, false);
  assert.deepEqual(multi.result, { count: 3 });
  assert.match(multi.error, /3/);
  assert.deepEqual(env.snapshot(), snapBefore);
  assert.equal(env.getHistoryPoints(), 0);

  const one = env.run("replace", { find: "world", replace: "planet" });
  assert.equal(one.ok, true);
  assert.deepEqual(one.result, { count: 1 });
  assert.equal(env.doc.elements[0]._plainText(), "Hello World and planet and World!");

  const all = env.run("replace", { find: "World", replace: "World2", all: true });
  assert.equal(all.ok, true);
  assert.deepEqual(all.result, { count: 3 });
  assert.equal(env.doc.elements[0]._plainText(), "Hello World2 and planet and World2!");
  assert.deepEqual(env.doc.elements[0].runs[1].textPr.props, { bold: true, color: "FF0000" });
  assert.equal(env.doc.elements[1].rows[0].cells[0].content.elements[0]._plainText(), "World2 in table");
  assert.equal(env.getHistoryPoints(), 2);
});

test("replace by find: multiline on multi-run paragraph preserves offsets and ALL formatting", () => {
  const env = createMockEnv([
    {
      type: "paragraph",
      style: "Body Text",
      runs: [
        { text: "Head ", textPr: { color: "00AA00" } },
        { text: "MID", textPr: { bold: true, color: "FF0000" } },
        { text: " and tail more", textPr: { italic: true, color: "0000FF" } }
      ]
    }
  ]);

  const res = env.run("replace", { find: "MID", replace: "L1\nL2\nL3" });
  assert.equal(res.ok, true);
  assert.deepEqual(res.result, { count: 1 });

  const snap = env.snapshot();
  assert.equal(snap.length, 3);
  assert.deepEqual(
    snap.map((p) => p.text),
    ["Head L1", "L2", "L3 and tail more"]
  );
  assert.equal(snap[0].style, "Body Text");
  assert.equal(snap[1].style, "Body Text");
  assert.equal(snap[2].style, "Body Text");
  assert.deepEqual(snap[0].runs, [
    { text: "Head ", textPr: { color: "00AA00" } },
    { text: "L1", textPr: { bold: true, color: "FF0000" } }
  ]);
  assert.deepEqual(snap[1].runs, [
    { text: "L2", textPr: { bold: true, color: "FF0000" } }
  ]);
  assert.deepEqual(snap[2].runs, [
    { text: "L3", textPr: { bold: true, color: "FF0000" } },
    { text: " and tail more", textPr: { italic: true, color: "0000FF" } }
  ]);
});

test("replace by find: cross-run match, multiple multiline matches, and multiline inside table cell", () => {
  const env = createMockEnv([
    {
      type: "paragraph",
      runs: [
        { text: "He", textPr: { bold: true } },
        { text: "llo", textPr: { color: "FF0000" } },
        { text: " world!", textPr: { italic: true } }
      ]
    },
    { type: "paragraph", text: "A [X] middle [X] Z" },
    {
      type: "table",
      rows: [
        [
          [
            {
              type: "paragraph",
              runs: [
                { text: "Cell ", textPr: { bold: true } },
                { text: "KEY", textPr: { color: "112233" } },
                { text: " end", textPr: { underline: true } }
              ]
            }
          ]
        ]
      ]
    }
  ]);

  const cross = env.run("replace", { find: "Hello", replace: "Hi" });
  assert.equal(cross.ok, true);
  assert.deepEqual(env.snapshot()[0].runs, [
    { text: "Hi", textPr: { color: "FF0000" } },
    { text: " world!", textPr: { italic: true } }
  ]);

  const multi = env.run("replace", { find: "[X]", replace: "1\n2", all: true });
  assert.equal(multi.ok, true);
  assert.deepEqual(multi.result, { count: 2 });
  assert.deepEqual(
    env.snapshot().slice(1, 4).map((e) => e.text),
    ["A 1", "2 middle 1", "2 Z"]
  );

  const cellMl = env.run("replace", { find: "KEY", replace: "V1\nV2" });
  assert.equal(cellMl.ok, true);
  const cellParas = env.doc.elements[4].rows[0].cells[0].content.elements;
  assert.equal(cellParas.length, 2);
  assert.equal(cellParas[0]._plainText(), "Cell V1");
  assert.equal(cellParas[1]._plainText(), "V2 end");
  assert.deepEqual(cellParas[1].runs[1].textPr.props, { underline: true });
});

test("find ignores headers, footers, and footnotes while covering body and nested tables", () => {
  const env = createMockEnv(
    [
      { type: "paragraph", text: "Body SECRET" },
      {
        type: "table",
        rows: [
          [
            [
              {
                type: "table",
                rows: [["Nested SECRET"]]
              }
            ]
          ]
        ]
      }
    ],
    {
      headers: [{ type: "paragraph", text: "Header SECRET ONLY_HDR" }],
      footers: [{ type: "paragraph", text: "Footer SECRET ONLY_FTR" }],
      footnotes: [{ type: "paragraph", text: "Footnote SECRET ONLY_FN" }]
    }
  );

  assert.equal(env.run("replace", { find: "ONLY_HDR", replace: "X" }).ok, false);
  assert.equal(env.run("replace", { find: "ONLY_FTR", replace: "X" }).ok, false);
  assert.equal(env.run("replace", { find: "ONLY_FN", replace: "X" }).ok, false);
  assert.equal(env.run("delete", { find: "ONLY_HDR" }).ok, false);

  const multi = env.run("replace", { find: "SECRET", replace: "PUB" });
  assert.equal(multi.ok, false);
  assert.deepEqual(multi.result, { count: 2 });

  const repAll = env.run("replace", { find: "SECRET", replace: "PUB", all: true });
  assert.equal(repAll.ok, true);
  assert.deepEqual(repAll.result, { count: 2 });
  assert.equal(env.doc.elements[0]._plainText(), "Body PUB");
  assert.equal(env.doc.elements[1].rows[0].cells[0].content.elements[0].rows[0].cells[0].content.elements[0]._plainText(), "Nested PUB");
  assert.equal(env.headerParas[0]._plainText(), "Header SECRET ONLY_HDR");
  assert.equal(env.footerParas[0]._plainText(), "Footer SECRET ONLY_FTR");
  assert.equal(env.footnoteParas[0]._plainText(), "Footnote SECRET ONLY_FN");
});

test("IGc import regex safety: user text containing 'import ' or 'import(' works", () => {
  const env = createMockEnv([{ type: "paragraph", text: "placeholder" }]);
  const r1 = env.run("replace", { find: "placeholder", replace: "please import data and import(module)" });
  assert.equal(r1.ok, true);
  assert.equal(env.doc.elements[0]._plainText(), "please import data and import(module)");

  const r2 = env.run("insert", { end: true, text: "import something\nimport(foo)" });
  assert.equal(r2.ok, true);
  assert.equal(env.doc.elements[1]._plainText(), "import something");
  assert.equal(env.doc.elements[2]._plainText(), "import(foo)");
});

test("replace by find: AddText returning false aborts without deleting original text", () => {
  const env = createMockEnv([{ type: "paragraph", text: "keep me intact" }], { failAddTextAfter: true });
  const res = env.run("replace", { find: "keep", replace: "new" });
  assert.equal(res.ok, false);
  assert.equal(env.doc.elements[0]._plainText(), "keep me intact");
});

test("replace by index: preserves style & run formatting, supports multiline, rejects table", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "Old heading", style: "Heading 1", textPr: { bold: true, fontSize: 16 } },
    { type: "table", rows: [["Cell"]] }
  ]);

  const badTable = env.run("replace", { index: 1, text: "nope" });
  assert.equal(badTable.ok, false);
  assert.equal(env.getHistoryPoints(), 0);

  const ok = env.run("replace", { index: 0, text: "New heading\nSecond line" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.result, { count: 1 });
  const snap = env.snapshot();
  assert.equal(snap.length, 3);
  assert.equal(snap[0].style, "Heading 1");
  assert.equal(snap[0].text, "New heading");
  assert.deepEqual(snap[0].runs[0].textPr, { bold: true, fontSize: 16 });
  assert.equal(snap[1].text, "Second line");
  assert.deepEqual(snap[1].runs[0].textPr, { bold: true, fontSize: 16 });
  assert.equal(snap[2].type, "table");
  assert.equal(env.getHistoryPoints(), 1);
});

test("delete: find mode and index/count mode with atomic bounds validation", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "foo bar foo" },
    { type: "table", rows: [["foo"]] },
    { type: "paragraph", text: "keep" }
  ]);

  const snap0 = env.snapshot();
  const multi = env.run("delete", { find: "foo" });
  assert.equal(multi.ok, false);
  assert.deepEqual(multi.result, { count: 3 });
  assert.deepEqual(env.snapshot(), snap0);

  const delAll = env.run("delete", { find: "foo", all: true });
  assert.equal(delAll.ok, true);
  assert.deepEqual(delAll.result, { count: 3 });
  assert.equal(env.doc.elements[0]._plainText(), " bar ");
  assert.equal(env.doc.elements[1].rows[0].cells[0].content.elements[0]._plainText(), "");

  const snap1 = env.snapshot();
  assert.equal(env.run("delete", { index: 1, count: 5 }).ok, false);
  assert.equal(env.run("delete", { index: 1, count: 0 }).ok, false);
  assert.equal(env.run("delete", { find: "x", index: 0 }).ok, false);
  assert.deepEqual(env.snapshot(), snap1);

  const delIdx = env.run("delete", { index: 0, count: 2 });
  assert.equal(delIdx.ok, true);
  assert.deepEqual(delIdx.result, { count: 2 });
  assert.deepEqual(env.snapshot().map((e) => e.text), ["keep"]);
});

test("extractDocMeta and buildMetaCommandCode sandbox", () => {
  const savedMeta = ops.extractDocMeta({
    desktopEditor: {
      IsLocalFile: () => true,
      LocalFileGetSaved: () => true,
      LocalFileGetSourcePath: () => "C:\\Users\\demo\\Notes\\报告.docx"
    },
    Api: { GetFullName: () => "ignored.docx" },
    fallbackTitle: "fallback.docx"
  });
  assert.deepEqual(savedMeta, {
    title: "报告.docx",
    path: "C:\\Users\\demo\\Notes\\报告.docx"
  });

  const unsavedMeta = ops.extractDocMeta({
    desktopEditor: {
      IsLocalFile: () => true,
      LocalFileGetSaved: () => false,
      LocalFileGetSourcePath: () => "C:\\Temp\\unsaved.docx"
    },
    Api: { GetFullName: () => "" },
    fallbackTitle: "文档1.docx"
  });
  assert.deepEqual(unsavedMeta, { title: "文档1.docx", path: null });

  const sandboxMeta = JSON.parse(
    JSON.stringify(
      vm.runInNewContext(ops.buildMetaCommandCode("fb.docx"), {
        Api: { GetFullName: () => "E:\\prj\\mine\\com\\test\\sample.docx" },
        AscDesktopEditor: {}
      })
    )
  );
  assert.deepEqual(sandboxMeta, {
    title: "sample.docx",
    path: "E:\\prj\\mine\\com\\test\\sample.docx"
  });
});

test("edge cases: unknown op, replace with empty string, multiline replace at end of paragraph", () => {
  const env = createMockEnv([{ type: "paragraph", text: "Hello World" }]);
  assert.equal(env.run("unknownOp", {}).ok, false);
  assert.equal(env.run("read", undefined).ok, true);
  assert.equal(env.run("replace", { find: "a\nb", replace: "c" }).ok, false);

  const mlEnd = env.run("replace", { find: "World", replace: "A\nB" });
  assert.equal(mlEnd.ok, true);
  assert.deepEqual(env.snapshot().map((e) => e.text), ["Hello A", "B"]);

  const emptyRep = env.run("replace", { find: " A", replace: "" });
  assert.equal(emptyRep.ok, true);
  assert.deepEqual(env.snapshot().map((e) => e.text), ["Hello", "B"]);

  const mlEmpty = env.run("replace", { find: "Hello", replace: "\n" });
  assert.equal(mlEmpty.ok, true);
  assert.deepEqual(env.snapshot().map((e) => e.text), ["", "", "B"]);
});

test("bridge client: register, poll 200/204/404, reconnect after failure, path preservation, and rename", async () => {
  const calls = [];
  let metaState = { title: "draft.docx", path: "E:\\prj\\mine\\com\\test\\draft.docx" };
  let client;

  const sequence = [
    async () => ({ ok: true, status: 200 }),
    async () => ({ ok: false, status: 204 }),
    async () => ({ ok: false, status: 404 }),
    async () => ({ ok: true, status: 200 }),
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: "cmd-1", op: "read", args: {} })
    }),
    async () => ({ ok: true, status: 200 }),
    async () => {
      throw new Error("ECONNREFUSED");
    },
    async () => ({ ok: true, status: 200 }),
    async () => {
      client.stop();
      return { ok: false, status: 204 };
    }
  ];

  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, cache: init.cache, body: init.body ? JSON.parse(init.body) : null });
    const step = sequence.shift();
    if (!step) {
      client.stop();
      return { ok: false, status: 204 };
    }
    return step();
  };

  let resolvedDone;
  const donePromise = new Promise((r) => {
    resolvedDone = r;
  });

  client = clientMod.createBridgeClient({
    token: "secret-token",
    sessionId: "sess-1",
    fetchImpl,
    backoffMs: [1, 1],
    metaCheckIntervalMs: 0,
    logger: { warn() {}, error() {} },
    getMeta: async () => Object.assign({}, metaState),
    runCommand: async (op, args) => {
      assert.equal(op, "read");
      assert.deepEqual(args, {});
      // Simulate executeCommand sandbox returning path: null while title matches.
      return { ok: true, result: { total: 0, elements: [] }, error: null, meta: { title: "draft.docx", path: null } };
    },
    setTimeoutImpl: (fn, ms) => setTimeout(() => { fn(); if (sequence.length === 0) resolvedDone(); }, ms)
  });

  client.start();
  await new Promise((r) => setTimeout(r, 80));
  if (sequence.length > 0) {
    await donePromise;
  }

  assert.ok(calls.length >= 8);
  for (const c of calls) {
    assert.equal(c.headers["X-OO-Token"], "secret-token");
    assert.equal(c.cache, "no-store");
  }

  const registerCalls = calls.filter((c) => c.url.endsWith("/plugin/register"));
  assert.equal(registerCalls.length, 3);
  assert.deepEqual(registerCalls[0].body, {
    sessionId: "sess-1",
    title: "draft.docx",
    path: "E:\\prj\\mine\\com\\test\\draft.docx"
  });
  // Path must NOT have been wiped to null by the sandboxed command response.
  assert.equal(client.getLastMeta().path, "E:\\prj\\mine\\com\\test\\draft.docx");

  const resultCalls = calls.filter((c) => c.url.endsWith("/plugin/result"));
  assert.equal(resultCalls.length, 1);
  assert.deepEqual(resultCalls[0].body, {
    sessionId: "sess-1",
    id: "cmd-1",
    ok: true,
    result: { total: 0, elements: [] },
    error: null
  });

  metaState = { title: "final.docx", path: "E:\\prj\\mine\\com\\test\\final.docx" };
  const renameCalls = [];
  const renameClient = clientMod.createBridgeClient({
    token: "secret-token",
    sessionId: "sess-2",
    metaCheckIntervalMs: 0,
    fetchImpl: async (url, init) => {
      renameCalls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
    getMeta: async () => Object.assign({}, metaState)
  });
  await renameClient.register({ title: "draft.docx", path: "E:\\draft.docx" });
  const updated = await renameClient.syncMetaIfChanged();
  assert.equal(updated, true);
  assert.equal(renameCalls.length, 2);
  assert.equal(renameCalls[1].body.title, "final.docx");
});

test("attachToPlugin wires init, sets recalculate=true, and stops cleanly on beforeunload", async () => {
  const seenRecalc = [];
  const beforeUnloadHandlers = [];
  const registeredBodies = [];
  const commandOrder = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const win = {
    OO_BRIDGE_URL: "http://127.0.0.1:19999",
    OO_BRIDGE_TOKEN: "tok",
    OOBridgeOps: ops,
    fetch: async (url, init) => {
      if (url.endsWith("/plugin/register")) {
        registeredBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      }
      if (url.includes("/plugin/poll")) {
        return new Promise((_resolve, reject) => {
          if (init.signal) {
            init.signal.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        });
      }
      return { ok: true, status: 200 };
    },
    addEventListener(name, fn) {
      if (name === "beforeunload") {
        beforeUnloadHandlers.push(fn);
      }
    },
    Asc: {
      plugin: {
        info: { editorType: "word", documentTitle: "race.docx" },
        executeCommand(_type, code, cb) {
          seenRecalc.push(this.info.recalculate);
          inFlight++;
          if (inFlight > maxInFlight) {
            maxInFlight = inFlight;
          }
          commandOrder.push(code.includes("extractDocMeta") ? "meta" : "cmd");
          // Simulate ONLYOFFICE's single onCallCommandCallback slot.
          win.Asc.plugin.onCallCommandCallback = cb;
          setTimeout(() => {
            inFlight--;
            if (win.Asc.plugin.onCallCommandCallback) {
              win.Asc.plugin.onCallCommandCallback({ title: "race.docx", path: "E:\\race.docx" });
            }
          }, 15);
        }
      }
    }
  };

  clientMod.attachToPlugin(win);
  assert.equal(typeof win.Asc.plugin.init, "function");
  win.Asc.plugin.init();
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(maxInFlight, 1);
  assert.deepEqual(commandOrder, ["meta"]);
  assert.deepEqual(seenRecalc, [true]);
  assert.deepEqual(registeredBodies, [{ sessionId: registeredBodies[0].sessionId, title: "race.docx", path: "E:\\race.docx" }]);
  assert.equal(beforeUnloadHandlers.length, 1);

  for (const fn of beforeUnloadHandlers) {
    fn();
  }
});

test("read: strips paragraph/cell trailing terminators while keeping real trailing soft break or tab", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "标题" },
    { type: "paragraph", text: "带软换行\n" },
    { type: "paragraph", text: "带制表符\t" },
    { type: "paragraph", text: "" },
    {
      type: "table",
      rows: [
        ["功能", "状态"],
        ["带制表符\t", "待测试"],
        [[{ type: "table", rows: [["内表A", "内表B"]] }], ""]
      ]
    }
  ]);

  const res = env.run("read", {});
  assert.equal(res.ok, true);
  assert.deepEqual(res.result.elements, [
    { index: 0, type: "paragraph", text: "标题", style: "Normal" },
    { index: 1, type: "paragraph", text: "带软换行\n", style: "Normal" },
    { index: 2, type: "paragraph", text: "带制表符\t", style: "Normal" },
    { index: 3, type: "paragraph", text: "", style: "Normal" },
    {
      index: 4,
      type: "table",
      rows: [
        ["功能", "状态"],
        ["带制表符\t", "待测试"],
        ["内表A\t内表B", ""]
      ]
    }
  ]);
});

test("replace & delete by find: document-wide range offsets on later paragraphs and table cells", () => {
  const env = createMockEnv([
    { type: "paragraph", text: "实时编辑测试文档" },
    { type: "paragraph", text: "这一段用来测试替换：原来的文字。" },
    { type: "paragraph", text: "这一段用来测试删除。" },
    {
      type: "table",
      rows: [
        ["功能", "状态"],
        ["替换文字", "待测试"]
      ]
    },
    { type: "paragraph", text: "结尾段落。" }
  ]);

  // Verify mock matches real ONLYOFFICE 10.0.0 coordinates measured on the live document.
  const p0 = env.doc.GetElement(0);
  const p1 = env.doc.GetElement(1);
  const c00 = env.doc.GetElement(3).GetRow(0).GetCell(0).GetContent().GetElement(0);
  const c01 = env.doc.GetElement(3).GetRow(0).GetCell(1).GetContent().GetElement(0);
  const c11 = env.doc.GetElement(3).GetRow(1).GetCell(1).GetContent().GetElement(0);
  const p4 = env.doc.GetElement(4);
  assert.deepEqual([p0.GetRange().GetStartPos(), p0.GetRange().GetEndPos()], [0, 10]);
  assert.deepEqual([p1.GetRange().GetStartPos(), p1.GetRange().GetEndPos()], [11, 29]);
  assert.deepEqual([c00.GetRange().GetStartPos(), c00.GetRange().GetEndPos()], [43, 47]);
  assert.deepEqual([c01.GetRange().GetStartPos(), c01.GetRange().GetEndPos()], [48, 52]);
  assert.deepEqual([c11.GetRange().GetStartPos(), c11.GetRange().GetEndPos()], [60, 65]);
  assert.deepEqual([p4.GetRange().GetStartPos(), p4.GetRange().GetEndPos()], [66, 73]);

  const r1 = env.run("replace", { find: "原来的文字", replace: "X" });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.result, { count: 1 });

  const rCell = env.run("replace", { find: "待测试", replace: "已通过" });
  assert.equal(rCell.ok, true);
  assert.deepEqual(rCell.result, { count: 1 });

  const rMl = env.run("replace", { find: "结尾", replace: "第一行\n第二行" });
  assert.equal(rMl.ok, true);
  assert.deepEqual(rMl.result, { count: 1 });

  const d1 = env.run("delete", { find: "测试删除" });
  assert.equal(d1.ok, true);
  assert.deepEqual(d1.result, { count: 1 });

  const dCell = env.run("delete", { find: "替换文字" });
  assert.equal(dCell.ok, true);
  assert.deepEqual(dCell.result, { count: 1 });

  const readAfter = env.run("read", {});
  assert.deepEqual(
    readAfter.result.elements.map((e) => (e.type === "paragraph" ? e.text : e.rows)),
    [
      "实时编辑测试文档",
      "这一段用来测试替换：X。",
      "这一段用来。",
      [["功能", "状态"], ["", "已通过"]],
      "第一行",
      "第二行段落。"
    ]
  );
});

test("attachToPlugin prefers win.parent.AscDesktopEditor over empty iframe AscDesktopEditor", async () => {
  const registeredBodies = [];
  const win = {
    OO_BRIDGE_URL: "http://127.0.0.1:19999",
    OO_BRIDGE_TOKEN: "tok",
    OOBridgeOps: ops,
    AscDesktopEditor: {
      IsLocalFile: () => true,
      LocalFileGetSaved: () => false,
      LocalFileGetSourcePath: () => ""
    },
    parent: {
      AscDesktopEditor: {
        IsLocalFile: () => true,
        LocalFileGetSaved: () => true,
        LocalFileGetSourcePath: () => "E:/prj/mine/com/test/parent-path.docx"
      }
    },
    fetch: async (url, init) => {
      if (url.endsWith("/plugin/register")) {
        registeredBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      }
      return new Promise((_resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    },
    Asc: {
      plugin: {
        info: { editorType: "word", documentTitle: "parent-path.docx" },
        executeCommand() {
          throw new Error("should not need executeCommand when parent.AscDesktopEditor has path");
        }
      }
    }
  };
  let unloadHandler = null;
  win.addEventListener = (name, fn) => {
    if (name === "beforeunload") unloadHandler = fn;
  };

  clientMod.attachToPlugin(win);
  win.Asc.plugin.init();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(registeredBodies.length, 1);
  assert.equal(registeredBodies[0].title, "parent-path.docx");
  assert.equal(registeredBodies[0].path, "E:/prj/mine/com/test/parent-path.docx");
  unloadHandler();

  // Cross-origin parent throws: must fall back cleanly to win.AscDesktopEditor.
  const fallbackBodies = [];
  const fallbackWin = {
    OO_BRIDGE_URL: "http://127.0.0.1:19999",
    OO_BRIDGE_TOKEN: "tok",
    OOBridgeOps: ops,
    AscDesktopEditor: {
      IsLocalFile: () => true,
      LocalFileGetSaved: () => true,
      LocalFileGetSourcePath: () => "E:/prj/mine/com/test/self-path.docx"
    },
    fetch: async (url, init) => {
      if (url.endsWith("/plugin/register")) {
        fallbackBodies.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      }
      return new Promise((_resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    },
    Asc: {
      plugin: {
        info: { editorType: "word", documentTitle: "self-path.docx" },
        executeCommand() {
          throw new Error("should not call executeCommand");
        }
      }
    }
  };
  Object.defineProperty(fallbackWin, "parent", {
    get() {
      throw new Error("SecurityError: blocked cross-origin frame");
    }
  });
  let fallbackUnload = null;
  fallbackWin.addEventListener = (name, fn) => {
    if (name === "beforeunload") fallbackUnload = fn;
  };
  clientMod.attachToPlugin(fallbackWin);
  fallbackWin.Asc.plugin.init();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(fallbackBodies.length, 1);
  assert.equal(fallbackBodies[0].path, "E:/prj/mine/com/test/self-path.docx");
  fallbackUnload();
});

test("install.ps1 strips UTF-8 BOM when reusing an existing token file", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oo-install-bom-"));
  const pluginsRoot = path.join(tmpDir, "plugins");
  const tokenDir = path.join(tmpDir, "token");
  fs.mkdirSync(tokenDir, { recursive: true });
  const expectedToken = "deadbeef0123456789abcdef";
  // Write UTF-8 WITH BOM
  fs.writeFileSync(path.join(tokenDir, "token"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(expectedToken + "\r\n", "utf8")]));

  try {
    const installScript = path.resolve(__dirname, "..", "install.ps1");
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installScript, "-PluginsRoot", pluginsRoot, "-TokenDir", tokenDir],
      { stdio: "pipe" }
    );
    const tokenJsPath = path.join(pluginsRoot, "{DBDCD94B-3EFB-49DF-9AB5-579A33112000}", "token.js");
    const tokenJs = fs.readFileSync(tokenJsPath, "utf8");
    assert.equal(tokenJs, `window.OO_BRIDGE_TOKEN = "${expectedToken}";\n`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
