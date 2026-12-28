import crypto from 'node:crypto';
import http from 'node:http';
import {
  DEFAULT_CMD_TIMEOUT_MS,
  DEFAULT_HOST,
  DEFAULT_POLL_TIMEOUT_MS,
  DEFAULT_SESSION_TIMEOUT_MS,
  DEFAULT_SWEEP_INTERVAL_MS,
  MAX_BODY_BYTES,
  TOKEN_HEADER,
  ensureTokenFile,
  isValidToken,
  resolvePort,
  resolveTokenPath,
} from './config.js';
import { ProtocolError, matchDocument, validateCommand } from './protocol.js';

const MAX_ABANDONED_COMMANDS = 100;
const ABANDONED_COMMAND_TTL_MS = 5 * 60_000;

function isAllowedOrigin(origin) {
  return (
    origin === 'null' ||
    origin === 'file://' ||
    (typeof origin === 'string' && origin.startsWith('file:///'))
  );
}

function isPrivateNetworkRequest(req) {
  return String(req.headers['access-control-request-private-network'] || '').trim().toLowerCase() === 'true';
}

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) {
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-OO-Token');
  res.setHeader('Access-Control-Max-Age', '600');
  if (isPrivateNetworkRequest(req)) {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function sendJson(res, status, payload, extraHeaders = null) {
  if (res.writableEnded || res.destroyed) {
    return false;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  };
  if (extraHeaders) {
    Object.assign(headers, extraHeaders);
  }
  res.writeHead(status, headers);
  res.end(body);
  return true;
}

function sendNoContent(res, extraHeaders = null) {
  if (res.writableEnded || res.destroyed) {
    return false;
  }
  const headers = {
    'Cache-Control': 'no-store',
  };
  if (extraHeaders) {
    Object.assign(headers, extraHeaders);
  }
  res.writeHead(204, headers);
  res.end();
  return true;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.pause();
        fail(new ProtocolError(413, `Request body exceeds ${MAX_BODY_BYTES} bytes.`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.length === 0) {
        reject(new ProtocolError(400, 'Request body must be a JSON object.'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        reject(new ProtocolError(400, 'Invalid JSON request body.'));
        return;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new ProtocolError(400, 'Request body must be a JSON object.'));
        return;
      }
      resolve(parsed);
    });

    req.once('close', () => {
      if (!req.complete) {
        fail(new ProtocolError(400, 'Client disconnected before sending complete request body.'));
      }
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

export function createBridgeServer(options = {}) {
  const host = DEFAULT_HOST;
  const configuredPort = resolvePort(options.port);
  const tokenPath = resolveTokenPath(options.tokenPath);
  let token;
  if (options.token !== undefined) {
    if (typeof options.token !== 'string' || options.token.trim().length === 0) {
      throw new Error('Bridge token must be a non-empty string.');
    }
    token = options.token;
  } else {
    token = ensureTokenFile(tokenPath);
  }
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const sessionTimeoutMs = options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
  const cmdTimeoutMs = options.cmdTimeoutMs ?? DEFAULT_CMD_TIMEOUT_MS;
  const sweepIntervalMs =
    options.sweepIntervalMs ?? Math.min(DEFAULT_SWEEP_INTERVAL_MS, Math.max(50, Math.floor(sessionTimeoutMs / 4)));
  const onLateResult = typeof options.onLateResult === 'function' ? options.onLateResult : null;

  let expectedHost = `${host}:${configuredPort}`;
  let actualPort = configuredPort;
  let startedAt = Date.now();

  /** @type {Map<string, {
   *   sessionId: string,
   *   title: string,
   *   path: string | null,
   *   lastSeen: number,
   *   queue: Array<object>,
   *   inFlight: Map<string, object>,
   *   abandonedInFlight: Map<string, object>,
   *   activePoll: { res: http.ServerResponse, timer: NodeJS.Timeout, finished: boolean } | null
   * }>} */
  const sessions = new Map();

  function uptimeHeaders() {
    return {
      'X-OO-Bridge-Uptime-Ms': String(Math.max(0, Date.now() - startedAt)),
    };
  }

  function recordAbandoned(session, cmd, reason) {
    if (!cmd.dispatched) {
      return;
    }
    const now = Date.now();
    for (const [id, entry] of session.abandonedInFlight) {
      if (now - entry.abandonedAt > ABANDONED_COMMAND_TTL_MS) {
        session.abandonedInFlight.delete(id);
      }
    }
    while (session.abandonedInFlight.size >= MAX_ABANDONED_COMMANDS) {
      const oldestKey = session.abandonedInFlight.keys().next().value;
      if (oldestKey === undefined) break;
      session.abandonedInFlight.delete(oldestKey);
    }
    session.abandonedInFlight.set(cmd.id, {
      id: cmd.id,
      op: cmd.op,
      dispatchedAt: cmd.dispatchedAt,
      abandonedAt: now,
      reason,
    });
  }

  function finishCommand(cmd, status, payload, { abandonReason = null } = {}) {
    if (cmd.settled) {
      return;
    }
    cmd.settled = true;
    clearTimeout(cmd.timer);
    const session = cmd.session;
    if (session) {
      const qIdx = session.queue.indexOf(cmd);
      if (qIdx !== -1) {
        session.queue.splice(qIdx, 1);
      }
      const wasInFlight = session.inFlight.delete(cmd.id);
      if (wasInFlight && abandonReason) {
        recordAbandoned(session, cmd, abandonReason);
      }
    }
    if (cmd.onCleanup) {
      cmd.onCleanup();
    }
    sendJson(cmd.res, status, payload);
    if (session && sessions.has(session.sessionId) && session.inFlight.size === 0) {
      dispatchNextCommand(session);
    }
  }

  function commandOutcomeMeta(cmd) {
    return {
      dispatched: Boolean(cmd.dispatched),
      maybeExecuted: Boolean(cmd.dispatched),
      commandId: cmd.id,
    };
  }

  function closePollWaiter(session, respond204) {
    const waiter = session.activePoll;
    if (!waiter || waiter.finished) {
      return;
    }
    waiter.finished = true;
    clearTimeout(waiter.timer);
    session.activePoll = null;
    if (respond204) {
      session.lastSeen = Date.now();
      sendNoContent(waiter.res);
    }
  }

  function evictSession(session, reason) {
    sessions.delete(session.sessionId);
    closePollWaiter(session, true);
    const pending = [...session.queue, ...session.inFlight.values()];
    for (const cmd of pending) {
      if (cmd.abandonedByClient) {
        clearTimeout(cmd.timer);
        session.inFlight.delete(cmd.id);
        continue;
      }
      const detail = cmd.dispatched
        ? `${reason} Command was already dispatched to the plugin and may still execute or have already modified the document.`
        : `${reason} Command was never sent to the plugin and did not execute.`;
      finishCommand(
        cmd,
        502,
        {
          ok: false,
          result: commandOutcomeMeta(cmd),
          error: detail,
        },
        { abandonReason: cmd.dispatched ? 'session_evicted' : null },
      );
    }
    session.inFlight.clear();
  }

  function sweepExpiredSessions() {
    const now = Date.now();
    for (const session of [...sessions.values()]) {
      if (session.activePoll === null && now - session.lastSeen > sessionTimeoutMs) {
        evictSession(
          session,
          `Document session "${session.title}" expired after ${sessionTimeoutMs}ms without polling.`,
        );
      }
      for (const [id, entry] of session.abandonedInFlight) {
        if (now - entry.abandonedAt > ABANDONED_COMMAND_TTL_MS) {
          session.abandonedInFlight.delete(id);
        }
      }
    }
  }

  function getDocSummaries() {
    return [...sessions.values()].map((s) => ({
      sessionId: s.sessionId,
      title: s.title,
      path: s.path,
    }));
  }

  function tryDispatchQueuedCommand(session, res) {
    if (session.inFlight.size > 0) {
      return false;
    }
    while (session.queue.length > 0) {
      const cmd = session.queue.shift();
      if (cmd.settled) {
        continue;
      }
      const sent = sendJson(res, 200, {
        id: cmd.id,
        op: cmd.op,
        args: cmd.args,
      });
      if (sent) {
        cmd.dispatched = true;
        cmd.dispatchedAt = Date.now();
        session.inFlight.set(cmd.id, cmd);
        session.lastSeen = cmd.dispatchedAt;
        return true;
      }
      session.queue.unshift(cmd);
      return false;
    }
    return false;
  }

  function dispatchNextCommand(session) {
    if (session.inFlight.size > 0 || session.queue.length === 0) {
      return;
    }
    const waiter = session.activePoll;
    if (!waiter || waiter.finished) {
      return;
    }
    waiter.finished = true;
    clearTimeout(waiter.timer);
    session.activePoll = null;
    tryDispatchQueuedCommand(session, waiter.res);
  }

  async function handleRequest(req, res) {
    // Reject DNS rebinding / non-loopback Host headers on every request, including OPTIONS.
    if (req.headers.host !== expectedHost) {
      sendJson(res, 403, { error: 'Forbidden: invalid Host header.' });
      return;
    }

    const origin = req.headers.origin;
    if (origin !== undefined && !isAllowedOrigin(origin)) {
      sendJson(res, 403, { error: 'Forbidden: Origin is not allowed.' });
      return;
    }

    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      sendNoContent(res);
      return;
    }

    const providedToken = req.headers[TOKEN_HEADER];
    if (!isValidToken(providedToken, token)) {
      sendJson(res, 401, { error: 'Unauthorized: missing or invalid X-OO-Token.' });
      return;
    }

    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      sendJson(res, 400, { error: 'Invalid request URL.' });
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${expectedHost}`);
    } catch {
      sendJson(res, 400, { error: 'Invalid request URL.' });
      return;
    }

    const pathname = url.pathname;

    try {
      if (req.method === 'POST' && pathname === '/plugin/register') {
        const body = await readJsonBody(req);
        if (typeof body.sessionId !== 'string' || body.sessionId.trim().length === 0) {
          throw new ProtocolError(400, 'sessionId must be a non-empty string.');
        }
        if (typeof body.title !== 'string' || body.title.trim().length === 0) {
          throw new ProtocolError(400, 'title must be a non-empty string.');
        }
        if (body.path !== undefined && body.path !== null && typeof body.path !== 'string') {
          throw new ProtocolError(400, 'path must be a string or null.');
        }

        const sessionId = body.sessionId;
        const title = body.title;
        const docPath =
          typeof body.path === 'string' && body.path.trim().length === 0 ? null : body.path ?? null;
        const now = Date.now();

        let session = sessions.get(sessionId);
        if (session) {
          session.title = title;
          session.path = docPath;
          session.lastSeen = now;
        } else {
          session = {
            sessionId,
            title,
            path: docPath,
            lastSeen: now,
            queue: [],
            inFlight: new Map(),
            abandonedInFlight: new Map(),
            activePoll: null,
          };
          sessions.set(sessionId, session);
        }

        sendJson(res, 200, { ok: true, sessionId, title, path: docPath });
        return;
      }

      if (req.method === 'GET' && pathname === '/plugin/poll') {
        sweepExpiredSessions();
        const sessionId = url.searchParams.get('sessionId');
        if (!sessionId || sessionId.trim().length === 0) {
          throw new ProtocolError(400, 'Missing or empty sessionId query parameter.');
        }
        const session = sessions.get(sessionId);
        if (!session) {
          sendJson(res, 404, { error: `Unknown or expired sessionId: ${sessionId}` });
          return;
        }

        session.lastSeen = Date.now();

        // Replace any stale hanging poll for the same session cleanly.
        if (session.activePoll) {
          closePollWaiter(session, true);
        }

        // Dispatch immediately only when no previous command is still in-flight.
        if (tryDispatchQueuedCommand(session, res)) {
          return;
        }

        const waiter = {
          res,
          timer: null,
          finished: false,
        };
        session.activePoll = waiter;

        const onClose = () => {
          if (waiter.finished) {
            return;
          }
          waiter.finished = true;
          clearTimeout(waiter.timer);
          if (session.activePoll === waiter) {
            session.activePoll = null;
          }
        };

        res.once('close', onClose);
        req.once('close', () => {
          if (!res.writableEnded) {
            onClose();
          }
        });

        waiter.timer = setTimeout(() => {
          if (waiter.finished) {
            return;
          }
          waiter.finished = true;
          if (session.activePoll === waiter) {
            session.activePoll = null;
          }
          session.lastSeen = Date.now();
          sendNoContent(res);
        }, pollTimeoutMs);
        waiter.timer.unref?.();
        return;
      }

      if (req.method === 'POST' && pathname === '/plugin/result') {
        sweepExpiredSessions();
        const body = await readJsonBody(req);
        if (typeof body.sessionId !== 'string' || body.sessionId.trim().length === 0) {
          throw new ProtocolError(400, 'sessionId must be a non-empty string.');
        }
        if (typeof body.id !== 'string' || body.id.trim().length === 0) {
          throw new ProtocolError(400, 'id must be a non-empty string.');
        }
        if (typeof body.ok !== 'boolean') {
          throw new ProtocolError(400, 'ok must be a boolean.');
        }

        const session = sessions.get(body.sessionId);
        if (!session) {
          sendJson(res, 404, { error: `Unknown or expired sessionId: ${body.sessionId}` });
          return;
        }

        const cmd = session.inFlight.get(body.id);
        if (!cmd) {
          const abandoned = session.abandonedInFlight.get(body.id);
          if (abandoned) {
            session.abandonedInFlight.delete(body.id);
            if (onLateResult) {
              onLateResult({
                sessionId: session.sessionId,
                title: session.title,
                path: session.path,
                id: abandoned.id,
                op: abandoned.op,
                reason: abandoned.reason,
                ok: body.ok,
                error: typeof body.error === 'string' && body.error.length > 0 ? body.error : null,
              });
            }
          }
          sendJson(res, 200, { ok: true, ignored: true });
          return;
        }

        if (cmd.abandonedByClient) {
          clearTimeout(cmd.timer);
          session.inFlight.delete(cmd.id);
          if (onLateResult) {
            onLateResult({
              sessionId: session.sessionId,
              title: session.title,
              path: session.path,
              id: cmd.id,
              op: cmd.op,
              reason: 'client_disconnected',
              ok: body.ok,
              error: typeof body.error === 'string' && body.error.length > 0 ? body.error : null,
            });
          }
          if (sessions.has(session.sessionId) && session.inFlight.size === 0) {
            dispatchNextCommand(session);
          }
          sendJson(res, 200, { ok: true, ignored: true });
          return;
        }

        const payload = body.ok
          ? {
              ok: true,
              result: body.result === undefined ? null : body.result,
              error: null,
            }
          : {
              ok: false,
              result: body.result === undefined ? null : body.result,
              error:
                typeof body.error === 'string' && body.error.length > 0
                  ? body.error
                  : 'Plugin reported an error.',
            };

        finishCommand(cmd, 200, payload);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/docs') {
        sweepExpiredSessions();
        sendJson(res, 200, getDocSummaries(), uptimeHeaders());
        return;
      }

      if (req.method === 'POST' && pathname === '/cmd') {
        sweepExpiredSessions();
        const body = await readJsonBody(req);
        const args = validateCommand(body.op, body.args);
        const target = matchDocument(getDocSummaries(), body.doc);
        const session = sessions.get(target.sessionId);
        if (!session) {
          throw new ProtocolError(404, `Document "${target.title}" disconnected.`);
        }

        const id = crypto.randomUUID();
        const cmd = {
          id,
          op: body.op,
          args,
          session,
          res,
          settled: false,
          dispatched: false,
          dispatchedAt: null,
          timer: null,
          onCleanup: null,
        };

        const onClientClose = () => {
          if (!res.writableEnded && !cmd.settled) {
            cmd.settled = true;
            clearTimeout(cmd.timer);
            const qIdx = session.queue.indexOf(cmd);
            if (qIdx !== -1) {
              session.queue.splice(qIdx, 1);
            }
            // Keep an already-dispatched command in inFlight until /plugin/result arrives
            // (or cmdTimeoutMs elapses) so strict single-command serialization is preserved.
            if (cmd.dispatched) {
              const releaseTimer = setTimeout(() => {
                if (session.inFlight.get(cmd.id) === cmd) {
                  session.inFlight.delete(cmd.id);
                  recordAbandoned(session, cmd, 'client_disconnected');
                  if (sessions.has(session.sessionId) && session.inFlight.size === 0) {
                    dispatchNextCommand(session);
                  }
                }
              }, cmdTimeoutMs);
              releaseTimer.unref?.();
              cmd.timer = releaseTimer;
              cmd.abandonedByClient = true;
            }
          }
        };

        cmd.onCleanup = () => {
          res.removeListener('close', onClientClose);
        };
        res.once('close', onClientClose);

        cmd.timer = setTimeout(() => {
          if (cmd.dispatched) {
            finishCommand(
              cmd,
              504,
              {
                ok: false,
                result: commandOutcomeMeta(cmd),
                error: `Command timed out after ${cmdTimeoutMs}ms after being dispatched to plugin (op: ${cmd.op}, doc: ${session.title}). It may still execute or have already modified the document; read the document before retrying.`,
              },
              { abandonReason: 'timeout' },
            );
          } else {
            finishCommand(cmd, 504, {
              ok: false,
              result: commandOutcomeMeta(cmd),
              error: `Command timed out in queue after ${cmdTimeoutMs}ms before being sent to plugin (op: ${cmd.op}, doc: ${session.title}). The document was not modified by this command.`,
            });
          }
        }, cmdTimeoutMs);
        cmd.timer.unref?.();

        session.queue.push(cmd);
        dispatchNextCommand(session);
        return;
      }

      sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof ProtocolError) {
        if (err.status === 413) {
          res.setHeader('Connection', 'close');
          res.once('finish', () => {
            if (!req.destroyed) {
              req.destroy();
            }
          });
        }
        const extra = pathname === '/docs' || pathname === '/cmd' ? uptimeHeaders() : null;
        if (pathname === '/cmd') {
          sendJson(
            res,
            err.status,
            {
              ok: false,
              result: err.result,
              error: err.message,
            },
            extra,
          );
        } else {
          sendJson(res, err.status, { error: err.message }, extra);
        }
        return;
      }
      sendJson(res, 500, { error: err?.message || 'Internal server error.' });
    }
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      sendJson(res, 500, { error: err?.message || 'Internal server error.' });
    });
  });

  let sweepTimer = null;

  async function start() {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        actualPort = typeof addr === 'object' && addr ? addr.port : configuredPort;
        expectedHost = `${host}:${actualPort}`;
        startedAt = Date.now();
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(configuredPort, host);
    });

    sweepTimer = setInterval(sweepExpiredSessions, sweepIntervalMs);
    sweepTimer.unref?.();

    return {
      host,
      port: actualPort,
      url: `http://${host}:${actualPort}`,
      tokenPath,
    };
  }

  async function stop() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    for (const session of [...sessions.values()]) {
      evictSession(session, 'Bridge server is shutting down.');
    }
    if (!server.listening) {
      return;
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return {
    server,
    start,
    stop,
    getAddress: () => ({ host, port: actualPort, url: `http://${host}:${actualPort}`, tokenPath }),
    getSessionCount: () => sessions.size,
  };
}
