"use strict";

const vm = require("node:vm");
const ops = require("../scripts/ops.js");

function clonePr(pr) {
  return pr ? Object.assign({}, pr) : {};
}

// Simulates ONLYOFFICE 10.0.0 sdk-all.js behaviors verified from local source and live editor:
// - Every run boundary adds +1 in GetStartPos()/GetEndPos()/GetRange(start, end)
// - Every paragraph ends with a dedicated trailing paragraph-mark run (iEb, length 1)
// - ApiParagraph.GetElementsCount() excludes the trailing paragraph-mark run
// - ApiRange.GetStartPos()/GetEndPos() walk from the root container (this.Sbb().js), returning
//   document-wide offsets (+1 between consecutive runs across paragraphs), while
//   ApiParagraph.GetRange(start, end) expects paragraph-relative offsets
// - ApiParagraph.GetText() (v.prototype.Wg) ignores ParaSeparator/TableCellSeparator/TableRowSeparator
//   and always appends "\r\n" (or "\t" for the last paragraph of a non-last table cell)
// - ApiDocumentContent.GetText() (g.prototype.Wg) forwards those separators (allowing "")
// - ApiParagraph.Copy() deep-copies runs, formatting, and paragraph style
// - ApiDocument.Search(find, true) also searches headers, footers, and footnotes
// - AscCommon.IGc rejects code matching /\bimport\s*\(/ or /\bimport\s+/
function createMockEnv(initialElements, options) {
  const opts = options || {};
  let nextId = 1;
  let historyPoints = 0;
  let failAddTextAfter = !!opts.failAddTextAfter;

  class MockTextPr {
    constructor(props) {
      this.props = clonePr(props);
    }
    GetProps() {
      return clonePr(this.props);
    }
  }

  class MockStyle {
    constructor(name) {
      this.name = name;
    }
    GetName() {
      return this.name;
    }
  }

  class MockParaPr {
    constructor(para) {
      this.para = para;
    }
    GetStyle() {
      return this.para._style ? new MockStyle(this.para._style) : null;
    }
  }

  class MockRun {
    constructor(text, textPr, isParaMark) {
      this.text = text;
      this.textPr = new MockTextPr(textPr);
      this.isParaMark = !!isParaMark;
    }
    GetText() {
      return this.isParaMark ? "" : this.text;
    }
    GetTextPr() {
      return new MockTextPr(this.textPr.props);
    }
  }

  function makeParaMark(textPr) {
    return new MockRun("", textPr, true);
  }

  function makeParagraphFromText(text, style, textPr) {
    const runs = text.length > 0 ? [new MockRun(text, textPr)] : [];
    return new MockParagraph(runs, style, textPr);
  }

  function allRunsOf(para) {
    return para.runs.concat([para._paraMark]);
  }

  // Computes ONLYOFFICE range coordinates (with +1 at every run boundary).
  function locatePos(para, pos) {
    const all = allRunsOf(para);
    let cursor = 0;
    for (let i = 0; i < all.length; i++) {
      if (i > 0) {
        cursor += 1;
      }
      const len = all[i].isParaMark ? 1 : all[i].text.length;
      if (pos >= cursor && pos <= cursor + len) {
        return { runIndex: i, inner: pos - cursor, run: all[i] };
      }
      cursor += len;
    }
    return null;
  }

  function totalRawEnd(para) {
    const all = allRunsOf(para);
    let cursor = 0;
    for (let i = 0; i < all.length; i++) {
      if (i > 0) {
        cursor += 1;
      }
      cursor += all[i].isParaMark ? 1 : all[i].text.length;
    }
    return cursor;
  }

  function charOffsetToPos(para, runIdx, inner) {
    let cursor = 0;
    for (let i = 0; i < runIdx; i++) {
      if (i > 0) {
        cursor += 1;
      }
      cursor += para.runs[i].text.length;
    }
    if (runIdx > 0) {
      cursor += 1;
    }
    return cursor + inner;
  }

  function plainPosToRun(para, plainPos) {
    let cursor = 0;
    for (let i = 0; i < para.runs.length; i++) {
      const len = para.runs[i].text.length;
      if (plainPos <= cursor + len) {
        return { runIndex: i, inner: plainPos - cursor };
      }
      cursor += len;
    }
    return { runIndex: para.runs.length, inner: 0 };
  }

  function buildPlainMap(para) {
    let text = "";
    const runBounds = [];
    for (let i = 0; i < para.runs.length; i++) {
      runBounds.push({ start: text.length, end: text.length + para.runs[i].text.length, runIndex: i });
      text += para.runs[i].text;
    }
    return { text, runBounds };
  }

  function collectParagraphs(elements, out) {
    for (const el of elements) {
      if (el.GetClassType() === "paragraph") {
        out.push(el);
      } else if (el.GetClassType() === "table") {
        for (const row of el.rows) {
          for (const cell of row.cells) {
            collectParagraphs(cell.content.elements, out);
          }
        }
      }
    }
    return out;
  }

  function getRootParagraphList(para) {
    if (para._rootKind === "header") {
      return headerParas;
    }
    if (para._rootKind === "footer") {
      return footerParas;
    }
    if (para._rootKind === "footnote") {
      return footnoteParas;
    }
    return collectParagraphs(doc.elements, []);
  }

  function getParaDocBase(para) {
    const paras = getRootParagraphList(para);
    let offset = 0;
    for (const p of paras) {
      if (p === para) {
        return offset;
      }
      offset += totalRawEnd(p) + 1;
    }
    return 0;
  }

  function getParaMarkSeparator(para, textOpts, allowCustomSeparators) {
    const eZ = allowCustomSeparators && textOpts && textOpts.ParaSeparator !== undefined ? textOpts.ParaSeparator : "\r\n";
    const qza = allowCustomSeparators && textOpts && textOpts.TableCellSeparator !== undefined ? textOpts.TableCellSeparator : "\t";
    const rza = allowCustomSeparators && textOpts && textOpts.TableRowSeparator !== undefined ? textOpts.TableRowSeparator : "\r\n";
    const parent = para._parent;
    if (parent && parent._cell) {
      const isLastInCell = parent.elements[parent.elements.length - 1] === para;
      if (isLastInCell) {
        const cell = parent._cell;
        const row = cell._row;
        const isLastCellInRow = row ? row.cells[row.cells.length - 1] === cell : true;
        return isLastCellInRow ? rza : qza;
      }
    }
    return eZ;
  }

  class MockRange {
    constructor(para, start, end) {
      this.para = para;
      this.start = start;
      this.end = end;
    }
    GetParagraph(idx) {
      return idx === 0 ? this.para : null;
    }
    GetStartPos() {
      // Mirror sdk-all.js k.prototype.cQ: walks from root container (this.Sbb().js).
      return getParaDocBase(this.para) + this.start;
    }
    GetEndPos() {
      // Mirror sdk-all.js k.prototype.A_: walks from root container (this.Sbb().js).
      return getParaDocBase(this.para) + this.end;
    }
    GetText(textOpts) {
      const sLoc = locatePos(this.para, this.start);
      const eLoc = locatePos(this.para, this.end);
      if (!sLoc || !eLoc) {
        return "";
      }
      const all = allRunsOf(this.para);
      const nl = textOpts && typeof textOpts.NewLineSeparator === "string" ? textOpts.NewLineSeparator : "\r";
      let out = "";
      for (let i = sLoc.runIndex; i <= eLoc.runIndex; i++) {
        if (all[i].isParaMark) {
          const fromMark = i === sLoc.runIndex ? sLoc.inner : 0;
          const toMark = i === eLoc.runIndex ? eLoc.inner : 1;
          if (toMark > fromMark) {
            out += getParaMarkSeparator(this.para, textOpts, true);
          }
          continue;
        }
        const from = i === sLoc.runIndex ? sLoc.inner : 0;
        const to = i === eLoc.runIndex ? eLoc.inner : all[i].text.length;
        out += all[i].text.slice(from, to).replace(/\n/g, nl);
      }
      return out;
    }
    AddText(text, where) {
      if (failAddTextAfter && where !== "before") {
        return false;
      }
      const loc = locatePos(this.para, where === "before" ? this.start : this.end);
      if (!loc) {
        return false;
      }
      if (loc.run.isParaMark) {
        this.para.runs.push(new MockRun(text, this.para._defaultRunPr));
        if (where !== "before") {
          this.end += text.length;
        }
        return true;
      }
      const run = this.para.runs[loc.runIndex];
      run.text = run.text.slice(0, loc.inner) + text + run.text.slice(loc.inner);
      if (where !== "before") {
        this.end += text.length;
      }
      return true;
    }
    Delete() {
      if (this.end <= this.start) {
        return true;
      }
      const sLoc = locatePos(this.para, this.start);
      const eLoc = locatePos(this.para, this.end);
      if (!sLoc || !eLoc) {
        return false;
      }
      if (sLoc.run.isParaMark || eLoc.run.isParaMark) {
        throw new Error("MockError: attempted to delete trailing paragraph mark (iEb)!");
      }
      if (sLoc.runIndex === eLoc.runIndex) {
        const run = this.para.runs[sLoc.runIndex];
        run.text = run.text.slice(0, sLoc.inner) + run.text.slice(eLoc.inner);
        if (run.text.length === 0 && this.para.runs.length > 1) {
          this.para.runs.splice(sLoc.runIndex, 1);
        }
        return true;
      }
      const firstRun = this.para.runs[sLoc.runIndex];
      const lastRun = this.para.runs[eLoc.runIndex];
      firstRun.text = firstRun.text.slice(0, sLoc.inner);
      lastRun.text = lastRun.text.slice(eLoc.inner);
      const removeStart = firstRun.text.length === 0 ? sLoc.runIndex : sLoc.runIndex + 1;
      const removeEnd = lastRun.text.length === 0 ? eLoc.runIndex + 1 : eLoc.runIndex;
      if (removeEnd > removeStart) {
        this.para.runs.splice(removeStart, removeEnd - removeStart);
      }
      return true;
    }
  }

  class MockParagraph {
    constructor(runs, style, defaultRunPr) {
      this._id = nextId++;
      this._parent = null;
      this._style = style || null;
      this._defaultRunPr = clonePr(defaultRunPr);
      this.runs = runs || [];
      this._paraMark = makeParaMark(this._defaultRunPr);
      this.numberingPrefix = "";
    }
    GetClassType() {
      return "paragraph";
    }
    GetInternalId() {
      return this._id;
    }
    GetElementsCount() {
      return this.runs.length;
    }
    _plainText() {
      return this.runs.map((r) => r.text).join("");
    }
    GetText(textOpts) {
      const o = textOpts || {};
      const includeNum = o.Numbering !== false;
      const nl = typeof o.NewLineSeparator === "string" && o.NewLineSeparator !== "" ? o.NewLineSeparator : "\r";
      const body = this._plainText().replace(/\n/g, nl);
      // Mirror sdk-all.js v.prototype.Wg + z.Wg + z.Mfa case Bh:
      // ParaSeparator/TableCellSeparator/TableRowSeparator are NOT forwarded by ApiParagraph.GetText.
      const terminator = getParaMarkSeparator(this, null, false);
      return (includeNum ? this.numberingPrefix : "") + body + terminator;
    }
    SetText(text) {
      const pr = this.runs.length > 0 ? clonePr(this.runs[0].textPr.props) : clonePr(this._defaultRunPr);
      this.runs = [new MockRun(String(text), pr)];
      return this.runs[0];
    }
    AddText(text) {
      const pr = this.runs.length > 0 ? clonePr(this.runs[this.runs.length - 1].textPr.props) : clonePr(this._defaultRunPr);
      const run = new MockRun(String(text), pr);
      this.runs.push(run);
      return run;
    }
    GetParaPr() {
      return new MockParaPr(this);
    }
    SetTextPr(textPr) {
      const pr = textPr instanceof MockTextPr ? textPr.props : textPr;
      this._defaultRunPr = clonePr(pr);
      for (const r of this.runs) {
        r.textPr = new MockTextPr(pr);
      }
      return true;
    }
    Copy() {
      const clonedRuns = this.runs.map((r) => new MockRun(r.text, r.textPr.props));
      const copy = new MockParagraph(clonedRuns, this._style, this._defaultRunPr);
      copy.numberingPrefix = this.numberingPrefix;
      return copy;
    }
    GetRange(start, end) {
      const maxPos = totalRawEnd(this);
      const s = start === undefined ? 0 : start;
      const e = end === undefined || end > maxPos ? maxPos : end;
      if (typeof s !== "number" || typeof e !== "number") {
        return null;
      }
      if (s < 0 || e < s || e > maxPos) {
        return null;
      }
      return new MockRange(this, s, e);
    }
    InsertParagraph(paraOrText, where, returnNew) {
      if (!this._parent) {
        return null;
      }
      const list = this._parent.elements;
      const idx = list.indexOf(this);
      if (idx === -1) {
        return null;
      }
      const newPara =
        paraOrText instanceof MockParagraph
          ? paraOrText
          : makeParagraphFromText(String(paraOrText), null, null);
      newPara._parent = this._parent;
      newPara._rootKind = this._rootKind || null;
      const pos = where === "before" ? idx : idx + 1;
      list.splice(pos, 0, newPara);
      return returnNew === true ? newPara : this;
    }
    _search(needle, matchCase) {
      const { text } = buildPlainMap(this);
      const hay = matchCase ? text : text.toLowerCase();
      const target = matchCase ? needle : needle.toLowerCase();
      const found = [];
      let idx = 0;
      while ((idx = hay.indexOf(target, idx)) !== -1) {
        const sLoc = plainPosToRun(this, idx);
        const eLoc = plainPosToRun(this, idx + needle.length);
        // Mirror AscWord.ke.prototype.Yr: end stays inside the run containing the last matched char.
        let endRun = eLoc.runIndex;
        let endInner = eLoc.inner;
        if (endInner === 0 && endRun > 0) {
          endRun -= 1;
          endInner = this.runs[endRun].text.length;
        }
        const sPos = charOffsetToPos(this, sLoc.runIndex, sLoc.inner);
        const ePos = charOffsetToPos(this, endRun, endInner);
        found.push(new MockRange(this, sPos, ePos));
        idx += needle.length;
      }
      return found;
    }
  }

  class MockContent {
    constructor(elements, cell) {
      this._cell = cell || null;
      this.elements = elements.map((el) => {
        el._parent = this;
        return el;
      });
    }
    GetElementsCount() {
      return this.elements.length;
    }
    GetElement(i) {
      return this.elements[i] || null;
    }
    GetText(textOpts) {
      const o = textOpts || {};
      const nl = typeof o.NewLineSeparator === "string" && o.NewLineSeparator !== "" ? o.NewLineSeparator : "\r";
      let out = "";
      for (const el of this.elements) {
        if (el.GetClassType() === "paragraph") {
          const includeNum = o.Numbering !== false;
          const body = el._plainText().replace(/\n/g, nl);
          out += (includeNum ? el.numberingPrefix : "") + body + getParaMarkSeparator(el, o, true);
        } else if (el.GetClassType() === "table") {
          for (const row of el.rows) {
            for (const cell of row.cells) {
              out += cell.content.GetText(o);
            }
          }
        }
      }
      return out;
    }
  }

  class MockTableCell {
    constructor(elements) {
      this._row = null;
      this.content = new MockContent(elements, this);
    }
    GetContent() {
      return this.content;
    }
  }

  class MockTableRow {
    constructor(cells) {
      this.cells = cells;
      for (const c of cells) {
        c._row = this;
      }
    }
    GetCellsCount() {
      return this.cells.length;
    }
    GetCell(c) {
      return this.cells[c] || null;
    }
  }

  class MockTable {
    constructor(rows) {
      this._id = nextId++;
      this._parent = null;
      this.rows = rows;
    }
    GetClassType() {
      return "table";
    }
    GetInternalId() {
      return this._id;
    }
    GetRowsCount() {
      return this.rows.length;
    }
    GetRow(r) {
      return this.rows[r] || null;
    }
  }

  function hydrateElement(spec) {
    if (spec.type === "table") {
      const rows = spec.rows.map(
        (r) =>
          new MockTableRow(
            r.map((cell) => {
              const items = Array.isArray(cell)
                ? cell.map((p) => {
                    if (typeof p === "string") {
                      return makeParagraphFromText(p, null, null);
                    }
                    return hydrateElement(p);
                  })
                : String(cell)
                    .split("\n")
                    .map((line) => makeParagraphFromText(line, null, null));
              return new MockTableCell(items);
            })
          )
      );
      return new MockTable(rows);
    }
    const runs = Array.isArray(spec.runs)
      ? spec.runs.map((r) => new MockRun(r.text, r.textPr))
      : spec.text && spec.text.length > 0
        ? [new MockRun(spec.text, spec.textPr)]
        : [];
    const p = new MockParagraph(runs, spec.style || null, spec.textPr || null);
    if (spec.numberingPrefix) {
      p.numberingPrefix = spec.numberingPrefix;
    }
    return p;
  }

  function tagRootKind(el, kind) {
    el._rootKind = kind;
    if (el.GetClassType() === "table") {
      for (const row of el.rows) {
        for (const cell of row.cells) {
          for (const child of cell.content.elements) {
            tagRootKind(child, kind);
          }
        }
      }
    }
    return el;
  }

  const headerParas = (opts.headers || []).map((s) => tagRootKind(hydrateElement(s), "header"));
  const footerParas = (opts.footers || []).map((s) => tagRootKind(hydrateElement(s), "footer"));
  const footnoteParas = (opts.footnotes || []).map((s) => tagRootKind(hydrateElement(s), "footnote"));

  function searchContent(elements, needle, isCase, results) {
    for (const el of elements) {
      if (el.GetClassType() === "paragraph") {
        results.push(...el._search(needle, isCase));
      } else if (el.GetClassType() === "table") {
        for (const row of el.rows) {
          for (const cell of row.cells) {
            searchContent(cell.content.elements, needle, isCase, results);
          }
        }
      }
    }
  }

  const doc = {
    elements: initialElements.map(hydrateElement),
    GetElementsCount() {
      return this.elements.length;
    },
    GetElement(i) {
      return this.elements[i] || null;
    },
    AddElement(pos, el) {
      el._parent = this;
      this.elements.splice(pos, 0, el);
      return true;
    },
    Push(el) {
      el._parent = this;
      this.elements.push(el);
      return true;
    },
    RemoveElement(i) {
      if (i < 0 || i >= this.elements.length) {
        return false;
      }
      this.elements.splice(i, 1);
      return true;
    },
    GetDefaultStyle(type) {
      return type === "paragraph" ? new MockStyle(opts.defaultStyle || "Normal") : null;
    },
    CreateNewHistoryPoint() {
      historyPoints++;
      return true;
    },
    Search(needle, matchCase) {
      const results = [];
      const isCase = !!matchCase;
      searchContent(this.elements, needle, isCase, results);
      // Mirror real sdk-all.js Document.Yr which also searches headers, footers, and footnotes.
      searchContent(headerParas, needle, isCase, results);
      searchContent(footerParas, needle, isCase, results);
      searchContent(footnoteParas, needle, isCase, results);
      return results;
    }
  };
  for (const el of doc.elements) {
    el._parent = doc;
  }

  let currentFullName = opts.fullName || "";

  const Api = {
    GetDocument() {
      return doc;
    },
    CreateParagraph() {
      return new MockParagraph([], null, null);
    },
    GetFullName() {
      return currentFullName;
    }
  };

  // Match ONLYOFFICE IGc sandbox behavior: AscDesktopEditor is an empty object inside executeCommand.
  const sandboxDesktopEditor = opts.passDesktopEditorToSandbox ? opts.desktopEditor : {};

  function assertSafeForIGc(code) {
    if (/\bimport\s*\(/.test(code)) {
      throw new Error("Security: dynamic import() is not allowed");
    }
    if (/\bimport\s+/.test(code)) {
      throw new Error("Security: static import is not allowed");
    }
  }

  function run(op, args, fallbackTitle) {
    const code = ops.buildCommandCode(op, args, fallbackTitle || "test.docx");
    assertSafeForIGc(code);
    const raw = vm.runInNewContext(code, { Api, AscDesktopEditor: sandboxDesktopEditor });
    return raw === undefined ? undefined : JSON.parse(JSON.stringify(raw));
  }

  function snapshot() {
    return doc.elements.map((el) => {
      if (el.GetClassType() === "table") {
        return {
          type: "table",
          rows: el.rows.map((r) =>
            r.cells.map((c) => c.content.elements.map((p) => (p.GetClassType() === "paragraph" ? p._plainText() : "[TABLE]")).join("\n"))
          )
        };
      }
      return {
        type: "paragraph",
        style: el._style,
        text: el._plainText(),
        runs: el.runs.map((r) => ({ text: r.text, textPr: clonePr(r.textPr.props) }))
      };
    });
  }

  return {
    Api,
    doc,
    headerParas,
    footerParas,
    footnoteParas,
    run,
    snapshot,
    assertSafeForIGc,
    setFullName: (name) => {
      currentFullName = name;
    },
    setFailAddTextAfter: (flag) => {
      failAddTextAfter = !!flag;
    },
    getHistoryPoints: () => historyPoints
  };
}

module.exports = { createMockEnv };
