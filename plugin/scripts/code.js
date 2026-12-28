(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root && root.Asc && root.Asc.plugin && root.OOBridgeOps) {
    api.attachToPlugin(root);
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  var DEFAULT_BRIDGE_URL = "http://127.0.0.1:17890";
  var POLL_TIMEOUT_MS = 35000;
  var REQUEST_TIMEOUT_MS = 10000;
  var META_CHECK_INTERVAL_MS = 5000;
  var BACKOFF_MS = [1000, 2000, 4000, 5000];

  function createSessionId(cryptoObj) {
    if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
      return cryptoObj.randomUUID();
    }
    if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
      var bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = "";
      for (var i = 0; i < bytes.length; i++) {
        hex += (bytes[i] + 0x100).toString(16).substring(1);
      }
      return (
        hex.slice(0, 8) +
        "-" +
        hex.slice(8, 12) +
        "-" +
        hex.slice(12, 16) +
        "-" +
        hex.slice(16, 20) +
        "-" +
        hex.slice(20)
      );
    }
    return "oo-" + Date.now().toString(16) + "-" + Math.random().toString(16).slice(2);
  }

  function createBridgeClient(options) {
    var baseUrl = (options.baseUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
    var token = options.token;
    var fetchImpl = options.fetchImpl;
    var getMeta = options.getMeta;
    var runCommand = options.runCommand;
    var logger = options.logger || console;
    var setTimer = options.setTimeoutImpl || setTimeout;
    var clearTimer = options.clearTimeoutImpl || clearTimeout;
    var setIntervalFn = options.setIntervalImpl || setInterval;
    var clearIntervalFn = options.clearIntervalImpl || clearInterval;
    var backoffSchedule = options.backoffMs || BACKOFF_MS;
    var pollTimeoutMs = options.pollTimeoutMs || POLL_TIMEOUT_MS;
    var requestTimeoutMs = options.requestTimeoutMs || REQUEST_TIMEOUT_MS;
    var metaCheckIntervalMs = options.metaCheckIntervalMs || META_CHECK_INTERVAL_MS;
    var sessionId = options.sessionId || createSessionId(options.cryptoImpl);

    var stopped = false;
    var started = false;
    var registered = false;
    var lastMeta = null;
    var activeAbort = null;
    var retryTimer = null;
    var metaTimer = null;
    var backoffIndex = 0;

    function metaChanged(nextMeta) {
      if (!nextMeta) {
        return false;
      }
      if (!lastMeta) {
        return true;
      }
      return lastMeta.title !== nextMeta.title || lastMeta.path !== nextMeta.path;
    }

    function nextBackoffDelay() {
      var idx = Math.min(backoffIndex, backoffSchedule.length - 1);
      backoffIndex = Math.min(backoffIndex + 1, backoffSchedule.length - 1);
      return backoffSchedule[idx];
    }

    function sleep(ms) {
      return new Promise(function (resolve) {
        if (stopped) {
          resolve();
          return;
        }
        retryTimer = setTimer(function () {
          retryTimer = null;
          resolve();
        }, ms);
      });
    }

    async function requestJson(method, path, body, timeoutMs, trackAbort) {
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timerId = null;
      if (controller) {
        if (trackAbort) {
          activeAbort = controller;
        }
        timerId = setTimer(function () {
          controller.abort();
        }, timeoutMs);
      }

      var headers = {
        "X-OO-Token": token
      };
      var fetchInit = {
        method: method,
        headers: headers,
        cache: "no-store"
      };
      if (controller) {
        fetchInit.signal = controller.signal;
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        fetchInit.body = JSON.stringify(body);
      }

      try {
        return await fetchImpl(baseUrl + path, fetchInit);
      } finally {
        if (timerId !== null) {
          clearTimer(timerId);
        }
        if (trackAbort && activeAbort === controller) {
          activeAbort = null;
        }
      }
    }

    async function register(explicitMeta) {
      var meta = explicitMeta || (await getMeta(true));
      var payload = {
        sessionId: sessionId,
        title: meta.title,
        path: meta.path === undefined ? null : meta.path
      };
      var res = await requestJson("POST", "/plugin/register", payload, requestTimeoutMs, false);
      if (!res.ok) {
        throw new Error("register failed with HTTP " + res.status);
      }
      registered = true;
      lastMeta = { title: payload.title, path: payload.path };
      return payload;
    }

    async function syncMetaIfChanged(candidateMeta) {
      if (stopped || !registered) {
        return false;
      }
      var meta = candidateMeta || (await getMeta(false));
      if (!meta || !metaChanged(meta)) {
        return false;
      }
      try {
        await register(meta);
        return true;
      } catch (err) {
        if (logger && typeof logger.warn === "function") {
          logger.warn("[oo-bridge] re-register on rename failed:", err && err.message ? err.message : err);
        }
        return false;
      }
    }

    async function sendResult(id, ok, result, error) {
      var payload = {
        sessionId: sessionId,
        id: id,
        ok: !!ok,
        result: result === undefined ? null : result,
        error: error === undefined ? null : error
      };
      var res = await requestJson("POST", "/plugin/result", payload, requestTimeoutMs, false);
      if (res.status === 404) {
        registered = false;
        return false;
      }
      if (!res.ok) {
        throw new Error("result failed with HTTP " + res.status);
      }
      return true;
    }

    async function handleCommand(cmd) {
      if (!cmd || typeof cmd.id !== "string" || cmd.id.length === 0 || typeof cmd.op !== "string") {
        throw new Error("invalid command payload from bridge");
      }

      var response;
      try {
        response = await runCommand(cmd.op, cmd.args);
      } catch (err) {
        response = {
          ok: false,
          result: null,
          error: err && err.message ? err.message : String(err)
        };
      }

      if (response && response.meta && metaChanged(response.meta)) {
        var nextMeta = response.meta;
        var hasKnownPath = !!(lastMeta && lastMeta.path);
        var incomingPathMissing = nextMeta.path === null || nextMeta.path === undefined;
        if (hasKnownPath && incomingPathMissing) {
          // Inside executeCommand, AscDesktopEditor is stubbed as {}, so Api.GetFullName()
          // may omit the directory path. Re-read iframe metadata before downgrading path to null.
          if (nextMeta.title === lastMeta.title) {
            nextMeta = null;
          } else {
            var iframeMeta = await getMeta(false);
            if (iframeMeta && iframeMeta.path) {
              nextMeta = iframeMeta;
            }
          }
        }
        if (nextMeta && metaChanged(nextMeta)) {
          await syncMetaIfChanged(nextMeta);
        }
      }

      var ok = !!(response && response.ok);
      var result = response && response.result !== undefined ? response.result : null;
      var error = response && response.error !== undefined ? response.error : null;

      try {
        await sendResult(cmd.id, ok, result, error);
      } catch (err2) {
        await sleep(500);
        if (!stopped) {
          await sendResult(cmd.id, ok, result, error);
        }
      }
    }

    async function loop() {
      while (!stopped) {
        try {
          if (!registered) {
            await register();
            backoffIndex = 0;
          }

          var res = null;
          try {
            res = await requestJson(
              "GET",
              "/plugin/poll?sessionId=" + encodeURIComponent(sessionId),
              undefined,
              pollTimeoutMs,
              true
            );
          } catch (pollErr) {
            if (stopped) {
              break;
            }
            if (pollErr && pollErr.name === "AbortError") {
              await sleep(200);
              continue;
            }
            throw pollErr;
          }

          if (stopped) {
            break;
          }

          if (res.status === 204) {
            backoffIndex = 0;
            continue;
          }

          if (res.status === 404) {
            registered = false;
            backoffIndex = 0;
            continue;
          }

          if (res.status === 200) {
            backoffIndex = 0;
            var cmd = await res.json();
            await handleCommand(cmd);
            continue;
          }

          throw new Error("poll failed with HTTP " + res.status);
        } catch (err) {
          if (stopped) {
            break;
          }
          registered = false;
          var delay = nextBackoffDelay();
          if (logger && typeof logger.warn === "function") {
            logger.warn("[oo-bridge] connection error, retrying in " + delay + "ms:", err && err.message ? err.message : err);
          }
          await sleep(delay);
        }
      }
    }

    function start() {
      if (started) {
        syncMetaIfChanged().catch(function () {});
        return;
      }
      if (!token || typeof token !== "string") {
        if (logger && typeof logger.error === "function") {
          logger.error("[oo-bridge] Missing bridge token (window.OO_BRIDGE_TOKEN). Run install.ps1 to generate token.js.");
        }
        return;
      }
      started = true;
      stopped = false;
      if (metaCheckIntervalMs > 0) {
        metaTimer = setIntervalFn(function () {
          syncMetaIfChanged().catch(function () {});
        }, metaCheckIntervalMs);
      }
      loop();
    }

    function stop() {
      stopped = true;
      if (retryTimer !== null) {
        clearTimer(retryTimer);
        retryTimer = null;
      }
      if (metaTimer !== null) {
        clearIntervalFn(metaTimer);
        metaTimer = null;
      }
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
    }

    return {
      sessionId: sessionId,
      start: start,
      stop: stop,
      register: register,
      syncMetaIfChanged: syncMetaIfChanged,
      getLastMeta: function () {
        return lastMeta;
      }
    };
  }

  function attachToPlugin(win) {
    var plugin = win.Asc.plugin;
    var ops = win.OOBridgeOps;
    var client = null;
    var execQueue = Promise.resolve();

    function getFallbackTitle() {
      if (plugin.info && typeof plugin.info.documentTitle === "string" && plugin.info.documentTitle.length > 0) {
        return plugin.info.documentTitle;
      }
      return "Untitled.docx";
    }

    function executeEditorCode(code) {
      // ONLYOFFICE stores a single onCallCommandCallback slot on Asc.plugin, so
      // serialize calls to prevent concurrent invocations from overwriting callbacks.
      var task = execQueue.then(function () {
        return new Promise(function (resolve) {
          // Always set recalculate = true so ONLYOFFICE balances its VBd batch counter
          // (LDd increments VBd, FDd decrements and repaints when recalculate is true).
          plugin.info = plugin.info || {};
          plugin.info.recalculate = true;
          plugin.executeCommand("command", code, function (retValue) {
            resolve(retValue);
          });
        });
      });
      execQueue = task.then(
        function () {},
        function () {}
      );
      return task;
    }

    function getDesktopEditorCandidates() {
      var list = [];
      try {
        // In ONLYOFFICE Desktop Editors 10.0.0, AscDesktopEditor state is per-frame:
        // the plugin iframe sees LocalFileGetSaved() === false and LocalFileGetSourcePath() === "",
        // whereas win.parent.AscDesktopEditor holds the real opened file path.
        if (win.parent && win.parent !== win && win.parent.AscDesktopEditor) {
          list.push(win.parent.AscDesktopEditor);
        }
      } catch (_err) {
        // Ignore cross-origin frame access errors and fall back to the current frame.
      }
      if (win.AscDesktopEditor) {
        list.push(win.AscDesktopEditor);
      }
      return list;
    }

    async function getMeta(allowEditorQuery) {
      var fallbackTitle = getFallbackTitle();
      var candidates = getDesktopEditorCandidates();
      var bestMeta = null;

      for (var i = 0; i < candidates.length; i++) {
        var meta = ops.extractDocMeta({
          desktopEditor: candidates[i],
          Api: null,
          fallbackTitle: fallbackTitle
        });
        if (meta.path) {
          return meta;
        }
        if (!bestMeta) {
          bestMeta = meta;
        }
      }

      if (!bestMeta) {
        bestMeta = ops.extractDocMeta({
          desktopEditor: null,
          Api: null,
          fallbackTitle: fallbackTitle
        });
      }

      if (!allowEditorQuery || typeof plugin.executeCommand !== "function") {
        return bestMeta;
      }

      var ret = await executeEditorCode(ops.buildMetaCommandCode(fallbackTitle));
      if (ret && typeof ret === "object" && typeof ret.title === "string") {
        return {
          title: ret.title,
          path: ret.path === undefined ? null : ret.path
        };
      }
      return bestMeta;
    }

    async function runCommand(op, args) {
      var code = ops.buildCommandCode(op, args, getFallbackTitle());
      var ret = await executeEditorCode(code);
      if (ret === undefined || ret === null) {
        return {
          ok: false,
          result: null,
          error: "编辑器未返回执行结果"
        };
      }
      if (typeof ret === "object" && ret.onlyoffice_id_error_message) {
        return {
          ok: false,
          result: null,
          error: String(ret.onlyoffice_id_error_message)
        };
      }
      return ret;
    }

    function ensureClient() {
      if (!client) {
        client = createBridgeClient({
          baseUrl: win.OO_BRIDGE_URL || DEFAULT_BRIDGE_URL,
          token: win.OO_BRIDGE_TOKEN,
          fetchImpl: win.fetch.bind(win),
          cryptoImpl: win.crypto || null,
          getMeta: getMeta,
          runCommand: runCommand,
          logger: win.console || console
        });
      }
      return client;
    }

    plugin.init = function () {
      if (plugin.info && plugin.info.editorType && plugin.info.editorType !== "word") {
        return;
      }
      if (plugin.info && plugin.info.editorSubType === "pdf") {
        return;
      }
      ensureClient().start();
    };

    plugin.button = function () {
      // Background plugin: never close on button events unless explicitly stopped from the menu.
    };

    if (typeof win.addEventListener === "function") {
      win.addEventListener("beforeunload", function () {
        if (client) {
          client.stop();
        }
      });
    }
  }

  return {
    DEFAULT_BRIDGE_URL: DEFAULT_BRIDGE_URL,
    createSessionId: createSessionId,
    createBridgeClient: createBridgeClient,
    attachToPlugin: attachToPlugin
  };
});
