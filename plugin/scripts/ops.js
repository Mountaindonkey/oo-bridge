(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.OOBridgeOps = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function normalizeNewlines(text) {
    return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }

  function splitLines(text) {
    return normalizeNewlines(text).split("\n");
  }

  function parseTitleFromPath(fullPath) {
    if (typeof fullPath !== "string" || fullPath.length === 0) {
      return "";
    }
    var idx = Math.max(fullPath.lastIndexOf("\\"), fullPath.lastIndexOf("/"));
    return idx >= 0 ? fullPath.substring(idx + 1) : fullPath;
  }

  function extractDocMeta(options) {
    var opts = options || {};
    var desktop = opts.desktopEditor || null;
    var api = opts.Api || null;
    var fallbackTitle = typeof opts.fallbackTitle === "string" ? opts.fallbackTitle : "";
    var path = null;
    var fullName = "";

    if (desktop && typeof desktop.LocalFileGetSourcePath === "function") {
      try {
        var isLocal = typeof desktop.IsLocalFile === "function" ? desktop.IsLocalFile() : true;
        var isSaved = typeof desktop.LocalFileGetSaved === "function" ? desktop.LocalFileGetSaved() : true;
        if (isLocal && isSaved) {
          var rawPath = desktop.LocalFileGetSourcePath();
          if (typeof rawPath === "string" && rawPath.trim().length > 0) {
            path = rawPath;
          }
        }
      } catch (_err) {
        path = null;
      }
    }

    if (api && typeof api.GetFullName === "function") {
      try {
        var fn = api.GetFullName();
        if (typeof fn === "string" && fn.trim().length > 0) {
          fullName = fn;
        }
      } catch (_err2) {
        fullName = "";
      }
    }

    if (!path && fullName && (fullName.indexOf("\\") !== -1 || fullName.indexOf("/") !== -1)) {
      path = fullName;
    }

    var title = "";
    if (path) {
      title = parseTitleFromPath(path);
    } else if (fullName) {
      title = parseTitleFromPath(fullName) || fullName;
    } else if (fallbackTitle) {
      title = fallbackTitle;
    } else {
      title = "Untitled.docx";
    }

    return {
      title: title,
      path: path
    };
  }

  // Self-contained function: serialized with .toString() and evaluated inside
  // ONLYOFFICE's editor context via executeCommand("command", ...).
  // Do NOT reference variables outside this function.
  function executeOp(Api, scope) {
    function normalize(text) {
      return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    }

    function splitTextLines(text) {
      return normalize(text).split("\n");
    }

    function isPlainObject(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function isNonNegInt(value) {
      return typeof value === "number" && isFinite(value) && Math.floor(value) === value && value >= 0;
    }

    function isPosInt(value) {
      return isNonNegInt(value) && value >= 1;
    }

    function getBaseName(fullPath) {
      if (typeof fullPath !== "string" || fullPath.length === 0) {
        return "";
      }
      var idx = Math.max(fullPath.lastIndexOf("\\"), fullPath.lastIndexOf("/"));
      return idx >= 0 ? fullPath.substring(idx + 1) : fullPath;
    }

    function getMeta(fallbackTitle) {
      var host = typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null);
      var desktop = host && host.AscDesktopEditor ? host.AscDesktopEditor : null;
      if (!desktop && typeof AscDesktopEditor !== "undefined") {
        desktop = AscDesktopEditor;
      }

      var path = null;
      var fullName = "";

      if (desktop && typeof desktop.LocalFileGetSourcePath === "function") {
        try {
          var isLocal = typeof desktop.IsLocalFile === "function" ? desktop.IsLocalFile() : true;
          var isSaved = typeof desktop.LocalFileGetSaved === "function" ? desktop.LocalFileGetSaved() : true;
          if (isLocal && isSaved) {
            var rawPath = desktop.LocalFileGetSourcePath();
            if (typeof rawPath === "string" && rawPath.trim().length > 0) {
              path = rawPath;
            }
          }
        } catch (_e1) {
          path = null;
        }
      }

      if (Api && typeof Api.GetFullName === "function") {
        try {
          var fn = Api.GetFullName();
          if (typeof fn === "string" && fn.trim().length > 0) {
            fullName = fn;
          }
        } catch (_e2) {
          fullName = "";
        }
      }

      if (!path && fullName && (fullName.indexOf("\\") !== -1 || fullName.indexOf("/") !== -1)) {
        path = fullName;
      }

      var title = "";
      if (path) {
        title = getBaseName(path);
      } else if (fullName) {
        title = getBaseName(fullName) || fullName;
      } else if (fallbackTitle) {
        title = String(fallbackTitle);
      } else {
        title = "Untitled.docx";
      }

      return { title: title, path: path };
    }

    function stripTrailingParaTerminator(raw) {
      var str = String(raw);
      if (str.length >= 2 && str.slice(-2) === "\r\n") {
        return str.slice(0, -2);
      }
      if (str.length >= 1 && str.slice(-1) === "\t") {
        return str.slice(0, -1);
      }
      return str;
    }

    function getParaText(para) {
      // ApiParagraph.GetText (sdk-all.js v.prototype.Wg) drops ParaSeparator,
      // TableCellSeparator, and TableRowSeparator, so the trailing iEb mark always
      // appends "\r\n" (body, non-last paragraph in cell, or last cell in row) or
      // "\t" (last paragraph in a non-last table cell). Strip that terminator before
      // normalizing internal newlines so real trailing soft line breaks survive.
      var raw = para.GetText({
        Numbering: false,
        NewLineSeparator: "\n",
        TabSymbol: "\t"
      });
      return normalize(stripTrailingParaTerminator(raw));
    }

    function getParaStyle(doc, para) {
      try {
        if (typeof para.GetParaPr === "function") {
          var paraPr = para.GetParaPr();
          if (paraPr && typeof paraPr.GetStyle === "function") {
            var style = paraPr.GetStyle();
            if (style && typeof style.GetName === "function") {
              var name = style.GetName();
              if (name) {
                return name;
              }
            }
          }
        }
        if (doc && typeof doc.GetDefaultStyle === "function") {
          var defStyle = doc.GetDefaultStyle("paragraph");
          if (defStyle && typeof defStyle.GetName === "function") {
            var defName = defStyle.GetName();
            if (defName) {
              return defName;
            }
          }
        }
      } catch (_e) {
        return null;
      }
      return null;
    }

    function getCellText(cell) {
      var content = typeof cell.GetContent === "function" ? cell.GetContent() : null;
      if (!content) {
        return "";
      }

      if (typeof content.GetElementsCount === "function" && typeof content.GetElement === "function") {
        var count = content.GetElementsCount();
        var parts = [];
        var allParagraphs = true;
        for (var i = 0; i < count; i++) {
          var el = content.GetElement(i);
          if (!el || typeof el.GetClassType !== "function" || el.GetClassType() !== "paragraph") {
            allParagraphs = false;
            break;
          }
          parts.push(getParaText(el));
        }
        if (allParagraphs) {
          return parts.join("\n");
        }
      }

      var fallbackRaw = content.GetText({
        Numbering: false,
        ParaSeparator: "\r\n",
        NewLineSeparator: "\n",
        TabSymbol: "\t",
        TableCellSeparator: "\t",
        TableRowSeparator: "\r\n"
      });
      return normalize(stripTrailingParaTerminator(fallbackRaw));
    }

    function readElement(doc, index) {
      var el = doc.GetElement(index);
      if (!el) {
        return { index: index, type: "unknown", text: "" };
      }
      var cls = typeof el.GetClassType === "function" ? el.GetClassType() : "unknown";
      if (cls === "paragraph") {
        return {
          index: index,
          type: "paragraph",
          text: getParaText(el),
          style: getParaStyle(doc, el)
        };
      }
      if (cls === "table") {
        var rows = [];
        var rowCount = el.GetRowsCount();
        for (var r = 0; r < rowCount; r++) {
          var row = el.GetRow(r);
          var rowCells = [];
          var cellCount = row.GetCellsCount();
          for (var c = 0; c < cellCount; c++) {
            rowCells.push(getCellText(row.GetCell(c)));
          }
          rows.push(rowCells);
        }
        return {
          index: index,
          type: "table",
          rows: rows
        };
      }
      var fallbackText = "";
      if (typeof el.GetText === "function") {
        fallbackText = normalize(el.GetText());
      }
      return {
        index: index,
        type: cls,
        text: fallbackText
      };
    }

    function beginHistoryPoint(doc) {
      if (typeof doc.CreateNewHistoryPoint === "function") {
        doc.CreateNewHistoryPoint();
      }
    }

    function makeParagraph(text) {
      var para = Api.CreateParagraph();
      if (text.length > 0) {
        para.AddText(text);
      }
      return para;
    }

    function insertAfterParagraph(anchor, line) {
      var created = anchor.InsertParagraph(line, "after", true);
      if (!created) {
        throw new Error("插入段落失败");
      }
      return created;
    }

    function insertBeforeParagraph(anchor, line) {
      var created = anchor.InsertParagraph(line, "before", true);
      if (!created) {
        throw new Error("插入段落失败");
      }
      return created;
    }

    function collectAllowedParaIds(doc) {
      var allowed = Object.create(null);
      var count = 0;

      function visitContent(content) {
        if (!content || typeof content.GetElementsCount !== "function" || typeof content.GetElement !== "function") {
          return;
        }
        var elCount = content.GetElementsCount();
        for (var i = 0; i < elCount; i++) {
          var el = content.GetElement(i);
          if (!el || typeof el.GetClassType !== "function") {
            continue;
          }
          var cls = el.GetClassType();
          if (cls === "paragraph") {
            if (typeof el.GetInternalId === "function") {
              var pid = el.GetInternalId();
              if (pid !== undefined && pid !== null && pid !== "") {
                allowed["id:" + String(pid)] = true;
                count++;
              }
            }
          } else if (cls === "table") {
            var rCount = el.GetRowsCount();
            for (var r = 0; r < rCount; r++) {
              var row = el.GetRow(r);
              if (!row) {
                continue;
              }
              var cCount = row.GetCellsCount();
              for (var c = 0; c < cCount; c++) {
                var cell = row.GetCell(c);
                if (cell && typeof cell.GetContent === "function") {
                  visitContent(cell.GetContent());
                }
              }
            }
          }
        }
      }

      visitContent(doc);
      return { map: allowed, count: count };
    }

    function searchBodyMatches(doc, needle) {
      var rawMatches = doc.Search(needle, true) || [];
      if (rawMatches.length === 0) {
        return [];
      }
      var allowed = collectAllowedParaIds(doc);
      var filtered = [];
      for (var i = 0; i < rawMatches.length; i++) {
        var range = rawMatches[i];
        var para = range && typeof range.GetParagraph === "function" ? range.GetParagraph(0) : null;
        if (!para) {
          continue;
        }
        var pid = typeof para.GetInternalId === "function" ? para.GetInternalId() : null;
        if (pid === undefined || pid === null || pid === "") {
          // If internal IDs are unavailable, keep only matches whose parent chain stays in body/table.
          filtered.push(range);
          continue;
        }
        if (allowed.map["id:" + String(pid)]) {
          filtered.push(range);
        }
      }
      return filtered;
    }

    function getParaRangeBounds(para) {
      var fullRange = para.GetRange();
      if (!fullRange || typeof fullRange.GetStartPos !== "function" || typeof fullRange.GetEndPos !== "function") {
        throw new Error("无法获取段落范围");
      }
      var base = fullRange.GetStartPos();
      var rawEnd = fullRange.GetEndPos();
      if (!isNonNegInt(base) || !isNonNegInt(rawEnd) || rawEnd < base) {
        throw new Error("无法获取段落位置范围");
      }
      var rawLen = rawEnd - base;
      var hasContent = true;
      if (typeof para.GetElementsCount === "function") {
        hasContent = para.GetElementsCount() > 0;
      }
      // In ONLYOFFICE sdk-all.js, GetStartPos()/GetEndPos() walk from the root container
      // (this.Sbb().js), while para.GetRange(start, end) expects paragraph-local offsets.
      // Every run boundary adds +1 and the trailing paragraph-mark run (iEb) adds length 1
      // plus 1 boundary before it, so contentEnd = rawLen - 2 when the paragraph is non-empty.
      var contentEnd = !hasContent ? 0 : (rawLen >= 2 ? rawLen - 2 : 0);
      return {
        base: base,
        rawEnd: rawEnd,
        rawLen: rawLen,
        contentEnd: contentEnd
      };
    }

    function deleteRange(para, start, end) {
      if (end <= start) {
        return;
      }
      var range = para.GetRange(start, end);
      if (!range) {
        throw new Error("无法获取待删除的文本范围");
      }
      var ok = range.Delete();
      if (ok === false) {
        throw new Error("删除文本范围失败");
      }
    }

    function addTextAfterRange(para, start, end, text) {
      if (text.length === 0) {
        return;
      }
      var target = para.GetRange(start, end);
      if (!target) {
        throw new Error("无法获取待插入文本的范围");
      }
      var ok = target.AddText(text, "after");
      if (ok === false) {
        throw new Error("插入替换文本失败，已中止修改");
      }
    }

    function collectMatchRecords(matches) {
      var paraRefs = [];
      var records = [];

      function getParaKey(para) {
        if (typeof para.GetInternalId === "function") {
          var id = para.GetInternalId();
          if (id !== undefined && id !== null && id !== "") {
            return "id:" + String(id);
          }
        }
        for (var k = 0; k < paraRefs.length; k++) {
          if (paraRefs[k] === para) {
            return "ref:" + k;
          }
        }
        paraRefs.push(para);
        return "ref:" + (paraRefs.length - 1);
      }

      for (var i = 0; i < matches.length; i++) {
        var range = matches[i];
        var para = range && typeof range.GetParagraph === "function" ? range.GetParagraph(0) : null;
        if (!para) {
          throw new Error("无法定位匹配文本所在的段落，未做任何修改");
        }
        var extraPara = typeof range.GetParagraph === "function" ? range.GetParagraph(1) : null;
        if (extraPara) {
          throw new Error("不支持跨段落匹配替换，未做任何修改");
        }
        var bounds = getParaRangeBounds(para);
        var start = typeof range.GetStartPos === "function" ? range.GetStartPos() : -1;
        var end = typeof range.GetEndPos === "function" ? range.GetEndPos() : -1;
        if (!isNonNegInt(start) || !isNonNegInt(end) || end < start) {
          throw new Error("无法获取匹配文本的有效范围，未做任何修改");
        }
        var localStart = start - bounds.base;
        var localEnd = end - bounds.base;
        if (localStart < 0 || localEnd < localStart || end > bounds.rawEnd) {
          throw new Error("无法获取匹配文本在段落内的有效范围，未做任何修改");
        }
        records.push({
          key: getParaKey(para),
          para: para,
          range: range,
          start: localStart,
          end: localEnd,
          order: i
        });
      }

      var groups = {};
      var groupKeys = [];
      for (var j = 0; j < records.length; j++) {
        var rec = records[j];
        if (!groups[rec.key]) {
          groups[rec.key] = [];
          groupKeys.push(rec.key);
        }
        groups[rec.key].push(rec);
      }

      for (var g = 0; g < groupKeys.length; g++) {
        var list = groups[groupKeys[g]];
        list.sort(function (a, b) {
          if (b.start !== a.start) {
            return b.start - a.start;
          }
          return b.end - a.end;
        });
        for (var m = 1; m < list.length; m++) {
          if (list[m].end > list[m - 1].start) {
            throw new Error("检测到重叠匹配范围，未做任何修改");
          }
        }
      }

      return {
        total: records.length,
        groups: groups,
        groupKeys: groupKeys
      };
    }

    function replaceRangeSingleLine(para, start, end, replacement) {
      var target = para.GetRange(start, end);
      if (!target) {
        throw new Error("无法获取待替换的文本范围");
      }
      if (replacement.length === 0) {
        var delOnlyOk = target.Delete();
        if (delOnlyOk === false) {
          throw new Error("删除匹配文本失败");
        }
        return;
      }
      var addOk = target.AddText(replacement, "after");
      if (addOk === false) {
        throw new Error("插入替换文本失败，已中止删除原始文本");
      }
      var delRange = para.GetRange(start, end);
      if (!delRange) {
        throw new Error("无法移除被替换的原始文本");
      }
      var delOk = delRange.Delete();
      if (delOk === false) {
        throw new Error("移除原始文本失败");
      }
    }

    function replaceRangeMultiLine(para, start, end, repLines) {
      var checkRange = para.GetRange(start, end);
      if (!checkRange) {
        throw new Error("无法获取待替换的文本范围");
      }
      var contentEnd = getParaRangeBounds(para).contentEnd;
      var hasTail = contentEnd > end;

      if (typeof para.Copy === "function") {
        // Clone the paragraph for each subsequent line before mutating the anchor so that
        // head, match, intermediate lines, and tail preserve their original run & paragraph formatting.
        var copies = [];
        for (var ci = 1; ci < repLines.length; ci++) {
          copies.push(para.Copy());
        }
        var prevPara = para;
        for (var li = 1; li < repLines.length; li++) {
          var copy = copies[li - 1];
          var inserted = prevPara.InsertParagraph(copy, "after", true);
          if (!inserted) {
            throw new Error("插入拆分段落失败");
          }
          var isLastLine = li === repLines.length - 1;
          if (isLastLine && hasTail) {
            addTextAfterRange(inserted, start, end, repLines[li]);
            deleteRange(inserted, 0, end);
          } else {
            if (hasTail) {
              deleteRange(inserted, end, contentEnd);
            }
            replaceRangeSingleLine(inserted, start, end, repLines[li]);
            if (start > 0) {
              deleteRange(inserted, 0, start);
            }
          }
          prevPara = inserted;
        }
        if (hasTail) {
          deleteRange(para, end, contentEnd);
        }
        replaceRangeSingleLine(para, start, end, repLines[0]);
        return;
      }

      // Fallback when paragraph Copy() is unavailable: still use range coordinates (never GetText().length).
      var tailText = "";
      if (hasTail) {
        var tailRange = para.GetRange(end, contentEnd);
        if (tailRange) {
          tailText = normalize(
            tailRange.GetText({
              Numbering: false,
              NewLineSeparator: "\n",
              TabSymbol: "\t"
            })
          );
          var tailDelOk = tailRange.Delete();
          if (tailDelOk === false) {
            throw new Error("移除匹配点之后的文本失败");
          }
        }
      }
      replaceRangeSingleLine(para, start, end, repLines[0]);
      var prevFallback = para;
      for (var fi = 1; fi < repLines.length; fi++) {
        var lineValue = fi === repLines.length - 1 ? repLines[fi] + tailText : repLines[fi];
        prevFallback = insertAfterParagraph(prevFallback, lineValue);
      }
    }

    var meta = getMeta(scope && scope.fallbackTitle);
    var op = scope && scope.op;
    var rawArgs = scope && scope.args;

    if (!Api || typeof Api.GetDocument !== "function") {
      return { ok: false, result: null, error: "Api.GetDocument 不可用", meta: meta };
    }

    var doc = Api.GetDocument();
    if (!doc) {
      return { ok: false, result: null, error: "无法获取当前文档对象", meta: meta };
    }

    var total = doc.GetElementsCount();

    if (op === "read") {
      var readArgs = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
      if (!isPlainObject(readArgs)) {
        return { ok: false, result: null, error: "read 参数必须为对象", meta: meta };
      }

      var from = 0;
      if (readArgs.from !== undefined && readArgs.from !== null) {
        if (!isNonNegInt(readArgs.from)) {
          return { ok: false, result: null, error: "from 必须是非负整数", meta: meta };
        }
        from = readArgs.from;
      }

      var hasCount = readArgs.count !== undefined && readArgs.count !== null;
      if (hasCount && !isNonNegInt(readArgs.count)) {
        return { ok: false, result: null, error: "count 必须是非负整数", meta: meta };
      }

      if (total === 0) {
        if (from !== 0) {
          return { ok: false, result: null, error: "from 越界: 文档为空 (total=0), from=" + from, meta: meta };
        }
        return { ok: true, result: { total: 0, elements: [] }, error: null, meta: meta };
      }

      if (from >= total) {
        return {
          ok: false,
          result: null,
          error: "from 越界: 文档共 " + total + " 个元素 (合法范围 0.." + (total - 1) + "), from=" + from,
          meta: meta
        };
      }

      var end = hasCount ? Math.min(total, from + readArgs.count) : total;
      var elements = [];
      for (var ri = from; ri < end; ri++) {
        elements.push(readElement(doc, ri));
      }

      return { ok: true, result: { total: total, elements: elements }, error: null, meta: meta };
    }

    if (op === "insert") {
      if (!isPlainObject(rawArgs)) {
        return { ok: false, result: null, error: "insert 参数必须为对象", meta: meta };
      }
      if (typeof rawArgs.text !== "string") {
        return { ok: false, result: null, error: "text 必须是字符串", meta: meta };
      }
      if (rawArgs.end !== undefined && typeof rawArgs.end !== "boolean") {
        return { ok: false, result: null, error: "end 必须是布尔值", meta: meta };
      }

      var hasEnd = rawArgs.end === true;
      var hasIndex = rawArgs.index !== undefined && rawArgs.index !== null;
      var hasWhere = rawArgs.where !== undefined && rawArgs.where !== null;

      if (hasEnd && (hasIndex || hasWhere)) {
        return { ok: false, result: null, error: "end: true 不能与 index 或 where 同时使用", meta: meta };
      }

      if (!hasEnd) {
        if (!hasIndex || !isNonNegInt(rawArgs.index)) {
          return { ok: false, result: null, error: "insert 需要非负整数 index，或设置 end: true", meta: meta };
        }
        if (rawArgs.where !== "before" && rawArgs.where !== "after") {
          return { ok: false, result: null, error: "where 必须是 \"before\" 或 \"after\"", meta: meta };
        }
        if (total === 0 || rawArgs.index >= total) {
          return {
            ok: false,
            result: null,
            error: "index 越界: 文档共 " + total + " 个元素, index=" + rawArgs.index,
            meta: meta
          };
        }
      }

      var insertLines = splitTextLines(rawArgs.text);
      beginHistoryPoint(doc);

      if (hasEnd) {
        if (total > 0) {
          var lastEl = doc.GetElement(total - 1);
          if (lastEl && typeof lastEl.GetClassType === "function" && lastEl.GetClassType() === "paragraph") {
            var endAnchor = lastEl;
            for (var ei = 0; ei < insertLines.length; ei++) {
              endAnchor = insertAfterParagraph(endAnchor, insertLines[ei]);
            }
          } else {
            for (var ej = 0; ej < insertLines.length; ej++) {
              doc.Push(makeParagraph(insertLines[ej]));
            }
          }
        } else {
          for (var ek = 0; ek < insertLines.length; ek++) {
            doc.Push(makeParagraph(insertLines[ek]));
          }
        }
      } else {
        var targetEl = doc.GetElement(rawArgs.index);
        if (targetEl && typeof targetEl.GetClassType === "function" && targetEl.GetClassType() === "paragraph") {
          var anchor = targetEl;
          if (rawArgs.where === "after") {
            for (var ai = 0; ai < insertLines.length; ai++) {
              anchor = insertAfterParagraph(anchor, insertLines[ai]);
            }
          } else {
            anchor = insertBeforeParagraph(targetEl, insertLines[0]);
            for (var bi = 1; bi < insertLines.length; bi++) {
              anchor = insertAfterParagraph(anchor, insertLines[bi]);
            }
          }
        } else {
          var pos = rawArgs.where === "before" ? rawArgs.index : rawArgs.index + 1;
          for (var ti = 0; ti < insertLines.length; ti++) {
            var okAdd = doc.AddElement(pos + ti, makeParagraph(insertLines[ti]));
            if (okAdd === false) {
              throw new Error("在位置 " + (pos + ti) + " 插入段落失败");
            }
          }
        }
      }

      return { ok: true, result: { inserted: insertLines.length }, error: null, meta: meta };
    }

    if (op === "replace") {
      if (!isPlainObject(rawArgs)) {
        return { ok: false, result: null, error: "replace 参数必须为对象", meta: meta };
      }

      var hasFind = rawArgs.find !== undefined && rawArgs.find !== null;
      var hasReplace = rawArgs.replace !== undefined && rawArgs.replace !== null;
      var hasRepIndex = rawArgs.index !== undefined && rawArgs.index !== null;
      var hasRepText = rawArgs.text !== undefined && rawArgs.text !== null;
      var hasRepAll = rawArgs.all !== undefined && rawArgs.all !== null;

      if ((hasFind || hasReplace || hasRepAll) && (hasRepIndex || hasRepText)) {
        return { ok: false, result: null, error: "replace 不能同时使用 find/replace/all 和 index/text", meta: meta };
      }

      if (hasFind || hasReplace || hasRepAll) {
        if (typeof rawArgs.find !== "string" || rawArgs.find.length === 0) {
          return { ok: false, result: null, error: "find 必须是非空字符串", meta: meta };
        }
        if (rawArgs.find.indexOf("\n") !== -1 || rawArgs.find.indexOf("\r") !== -1) {
          return { ok: false, result: null, error: "find 不支持包含换行符", meta: meta };
        }
        if (typeof rawArgs.replace !== "string") {
          return { ok: false, result: null, error: "replace 必须是字符串", meta: meta };
        }
        if (rawArgs.all !== undefined && typeof rawArgs.all !== "boolean") {
          return { ok: false, result: null, error: "all 必须是布尔值", meta: meta };
        }

        var repMatches = searchBodyMatches(doc, rawArgs.find);
        if (repMatches.length === 0) {
          return { ok: false, result: null, error: "未找到匹配文本: " + rawArgs.find, meta: meta };
        }
        if (repMatches.length > 1 && rawArgs.all !== true) {
          return {
            ok: false,
            result: { count: repMatches.length },
            error: "找到 " + repMatches.length + " 处匹配，请传入 all: true 或提供更精确的查找文本",
            meta: meta
          };
        }

        var repCollected = collectMatchRecords(repMatches);
        var repLines = splitTextLines(rawArgs.replace);
        beginHistoryPoint(doc);

        for (var rg = 0; rg < repCollected.groupKeys.length; rg++) {
          var repList = repCollected.groups[repCollected.groupKeys[rg]];
          for (var rm = 0; rm < repList.length; rm++) {
            var rRec = repList[rm];
            if (repLines.length === 1) {
              replaceRangeSingleLine(rRec.para, rRec.start, rRec.end, repLines[0]);
            } else {
              replaceRangeMultiLine(rRec.para, rRec.start, rRec.end, repLines);
            }
          }
        }

        return { ok: true, result: { count: repCollected.total }, error: null, meta: meta };
      }

      if (hasRepIndex || hasRepText) {
        if (!isNonNegInt(rawArgs.index)) {
          return { ok: false, result: null, error: "index 必须是非负整数", meta: meta };
        }
        if (typeof rawArgs.text !== "string") {
          return { ok: false, result: null, error: "text 必须是字符串", meta: meta };
        }
        if (total === 0 || rawArgs.index >= total) {
          return {
            ok: false,
            result: null,
            error: "index 越界: 文档共 " + total + " 个元素, index=" + rawArgs.index,
            meta: meta
          };
        }
        var repEl = doc.GetElement(rawArgs.index);
        if (!repEl || typeof repEl.GetClassType !== "function" || repEl.GetClassType() !== "paragraph") {
          var repType = repEl && typeof repEl.GetClassType === "function" ? repEl.GetClassType() : "unknown";
          return {
            ok: false,
            result: null,
            error: "元素 #" + rawArgs.index + " 不是段落（类型为 " + repType + "），不支持按序号替换",
            meta: meta
          };
        }

        var idxLines = splitTextLines(rawArgs.text);
        beginHistoryPoint(doc);
        var firstRun = repEl.SetText(idxLines[0]);
        var savedTextPr = firstRun && typeof firstRun.GetTextPr === "function" ? firstRun.GetTextPr() : null;
        var prevIdxPara = repEl;
        for (var pi = 1; pi < idxLines.length; pi++) {
          prevIdxPara = insertAfterParagraph(prevIdxPara, idxLines[pi]);
          if (savedTextPr && typeof prevIdxPara.SetTextPr === "function") {
            prevIdxPara.SetTextPr(savedTextPr);
          }
        }

        return { ok: true, result: { count: 1 }, error: null, meta: meta };
      }

      return { ok: false, result: null, error: "replace 需要提供 {find, replace} 或 {index, text}", meta: meta };
    }

    if (op === "delete") {
      if (!isPlainObject(rawArgs)) {
        return { ok: false, result: null, error: "delete 参数必须为对象", meta: meta };
      }

      var hasDelFind = rawArgs.find !== undefined && rawArgs.find !== null;
      var hasDelAll = rawArgs.all !== undefined && rawArgs.all !== null;
      var hasDelIndex = rawArgs.index !== undefined && rawArgs.index !== null;
      var hasDelCount = rawArgs.count !== undefined && rawArgs.count !== null;

      if ((hasDelFind || hasDelAll) && (hasDelIndex || hasDelCount)) {
        return { ok: false, result: null, error: "delete 不能同时使用 find/all 和 index/count", meta: meta };
      }

      if (hasDelFind || hasDelAll) {
        if (typeof rawArgs.find !== "string" || rawArgs.find.length === 0) {
          return { ok: false, result: null, error: "find 必须是非空字符串", meta: meta };
        }
        if (rawArgs.find.indexOf("\n") !== -1 || rawArgs.find.indexOf("\r") !== -1) {
          return { ok: false, result: null, error: "find 不支持包含换行符", meta: meta };
        }
        if (rawArgs.all !== undefined && typeof rawArgs.all !== "boolean") {
          return { ok: false, result: null, error: "all 必须是布尔值", meta: meta };
        }

        var delMatches = searchBodyMatches(doc, rawArgs.find);
        if (delMatches.length === 0) {
          return { ok: false, result: null, error: "未找到匹配文本: " + rawArgs.find, meta: meta };
        }
        if (delMatches.length > 1 && rawArgs.all !== true) {
          return {
            ok: false,
            result: { count: delMatches.length },
            error: "找到 " + delMatches.length + " 处匹配，请传入 all: true 或提供更精确的查找文本",
            meta: meta
          };
        }

        var delCollected = collectMatchRecords(delMatches);
        beginHistoryPoint(doc);

        for (var dg = 0; dg < delCollected.groupKeys.length; dg++) {
          var delList = delCollected.groups[delCollected.groupKeys[dg]];
          for (var dm = 0; dm < delList.length; dm++) {
            var dRec = delList[dm];
            deleteRange(dRec.para, dRec.start, dRec.end);
          }
        }

        return { ok: true, result: { count: delCollected.total }, error: null, meta: meta };
      }

      if (hasDelIndex || hasDelCount) {
        if (!isNonNegInt(rawArgs.index)) {
          return { ok: false, result: null, error: "index 必须是非负整数", meta: meta };
        }
        var delCount = hasDelCount ? rawArgs.count : 1;
        if (!isPosInt(delCount)) {
          return { ok: false, result: null, error: "count 必须是正整数", meta: meta };
        }
        if (total === 0 || rawArgs.index >= total || rawArgs.index + delCount > total) {
          return {
            ok: false,
            result: null,
            error:
              "删除范围越界: 文档共 " +
              total +
              " 个元素, 请求删除 [" +
              rawArgs.index +
              ", " +
              (rawArgs.index + delCount - 1) +
              "]",
            meta: meta
          };
        }

        beginHistoryPoint(doc);
        for (var di = rawArgs.index + delCount - 1; di >= rawArgs.index; di--) {
          var removed = doc.RemoveElement(di);
          if (removed === false) {
            throw new Error("删除元素 #" + di + " 失败");
          }
        }

        return { ok: true, result: { count: delCount }, error: null, meta: meta };
      }

      return { ok: false, result: null, error: "delete 需要提供 {find, all?} 或 {index, count?}", meta: meta };
    }

    return { ok: false, result: null, error: "不支持的操作: " + String(op), meta: meta };
  }

  function safeJsonLiteral(value) {
    // ONLYOFFICE's IGc sandbox rejects command strings matching /\bimport\s*[(\s]/ even
    // inside JSON string literals. Escaping the 'i' preserves the exact decoded string.
    return JSON.stringify(value)
      .replace(/\bimport(?=\s|\()/g, "\\u0069mport")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function buildCommandCode(op, args, fallbackTitle) {
    var payload = {
      op: op,
      args: args === undefined ? {} : args,
      fallbackTitle: typeof fallbackTitle === "string" ? fallbackTitle : ""
    };
    return (
      "var __ooScope = " +
      safeJsonLiteral(payload) +
      "; var __ooExec = " +
      executeOp.toString() +
      "; (function () { try { return __ooExec(Api, __ooScope); } catch (e) { " +
      "return { ok: false, result: null, error: e && e.message ? e.message : String(e) }; } })();"
    );
  }

  function buildMetaCommandCode(fallbackTitle) {
    var payload = { fallbackTitle: typeof fallbackTitle === "string" ? fallbackTitle : "" };
    return (
      "var __ooScope = " +
      safeJsonLiteral(payload) +
      "; (function () { try { " +
      "var parseTitleFromPath = " +
      parseTitleFromPath.toString() +
      "; var __ooMeta = " +
      extractDocMeta.toString() +
      "; var host = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);" +
      "var desktop = host && host.AscDesktopEditor ? host.AscDesktopEditor : (typeof AscDesktopEditor !== 'undefined' ? AscDesktopEditor : null);" +
      "return __ooMeta({ desktopEditor: desktop, Api: Api, fallbackTitle: __ooScope.fallbackTitle });" +
      "} catch (e) { return { title: __ooScope.fallbackTitle || 'Untitled.docx', path: null }; } })();"
    );
  }

  return {
    normalizeNewlines: normalizeNewlines,
    splitLines: splitLines,
    parseTitleFromPath: parseTitleFromPath,
    extractDocMeta: extractDocMeta,
    executeOp: executeOp,
    buildCommandCode: buildCommandCode,
    buildMetaCommandCode: buildMetaCommandCode
  };
});
