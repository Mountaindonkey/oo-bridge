import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CMD_TIMEOUT_MS,
  DEFAULT_HOST,
  readTokenFile,
  resolvePort,
  resolveStartupWaitMs,
  resolveTokenPath,
} from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_ENTRY_PATH = path.resolve(__dirname, '..', 'bin', 'oo.js');
const START_LOCK_STALE_MS = 10_000;

export class BridgeClientError extends Error {
  constructor(message, { status = null, result = null } = {}) {
    super(message);
    this.name = 'BridgeClientError';
    this.status = status;
    this.result = result;
  }
}

function isConnectionRefused(err) {
  return err && err.code === 'ECONNREFUSED';
}

function isConnectionReset(err) {
  return err && err.code === 'ECONNRESET';
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function probeTcp(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (reachable) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readUptimeMs(headers) {
  const raw = headers && headers['x-oo-bridge-uptime-ms'];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function httpRequestJson({ host, port, method, reqPath, token, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      Host: `${host}:${port}`,
      'X-OO-Token': token,
      Accept: 'application/json',
    };
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = payload.length;
    }

    const req = http.request(
      {
        host,
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text.length > 0) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, json, raw: text });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new BridgeClientError(`Timed out waiting for bridge response after ${timeoutMs}ms.`));
    });

    req.once('error', reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

function tryAcquireStartLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const owner = `${process.pid}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(lockPath, owner, { encoding: 'utf8', flag: 'wx' });
      return {
        acquired: true,
        release: () => {
          try {
            const current = fs.readFileSync(lockPath, 'utf8');
            if (current === owner) {
              fs.unlinkSync(lockPath);
            }
          } catch {
            // Lock already removed or replaced.
          }
        },
      };
    } catch (err) {
      if (err.code !== 'EEXIST') {
        return { acquired: false, release: () => {} };
      }
      // Check whether the existing lock is stale (process exited or too old).
      try {
        const content = fs.readFileSync(lockPath, 'utf8').trim();
        const [pidStr, tsStr] = content.split(':');
        const pid = Number(pidStr);
        const ts = Number(tsStr);
        const ageMs = Number.isFinite(ts) ? Date.now() - ts : START_LOCK_STALE_MS + 1;
        if (ageMs > START_LOCK_STALE_MS || (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid))) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock disappeared or could not be read; let the caller wait for the bridge.
      }
      return { acquired: false, release: () => {} };
    }
  }

  return { acquired: false, release: () => {} };
}

function spawnBridgeBackground(port, tokenPath) {
  const childEnv = {
    ...process.env,
    OO_BRIDGE_PORT: String(port),
    OO_BRIDGE_TOKEN_FILE: tokenPath,
  };
  const state = {
    exited: false,
    exitCode: null,
    exitSignal: null,
    spawnError: null,
  };
  const child = spawn(process.execPath, [CLI_ENTRY_PATH, 'serve'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: childEnv,
  });

  const onError = (err) => {
    state.spawnError = err;
    state.exited = true;
  };
  const onExit = (code, signal) => {
    state.exited = true;
    state.exitCode = code;
    state.exitSignal = signal;
  };

  child.once('error', onError);
  child.once('exit', onExit);
  child.unref();

  return {
    state,
    detachListeners: () => {
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
    },
  };
}

async function waitForBridgeReady(host, port, tokenPath, spawnState = null, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tokenExists = fs.existsSync(tokenPath);
    if (tokenExists) {
      const reachable = await probeTcp(host, port, 250);
      if (reachable) {
        return;
      }
    }
    if (spawnState && spawnState.exited) {
      // One final check in case a concurrent bridge instance won the port right before this child exited.
      if (fs.existsSync(tokenPath) && (await probeTcp(host, port, 250))) {
        return;
      }
      const detail = spawnState.spawnError
        ? spawnState.spawnError.message
        : `exit code ${spawnState.exitCode ?? 'unknown'}${spawnState.exitSignal ? `, signal ${spawnState.exitSignal}` : ''}`;
      throw new BridgeClientError(
        `Bridge process exited before becoming ready at http://${host}:${port} (${detail}). Run "oo serve" to inspect errors.`,
      );
    }
    await sleep(75);
  }
  throw new BridgeClientError(
    `Failed to start bridge automatically at http://${host}:${port} within ${timeoutMs}ms. Check if the port is blocked or run "oo serve" to inspect errors.`,
  );
}

async function startBridgeAndWait(host, port, tokenPath) {
  const lockPath = `${tokenPath}.start.lock`;
  const lock = tryAcquireStartLock(lockPath);
  let spawned = null;

  try {
    if (lock.acquired) {
      // Re-check right after acquiring lock in case another process just brought it up.
      if (fs.existsSync(tokenPath) && (await probeTcp(host, port, 200))) {
        return;
      }
      spawned = spawnBridgeBackground(port, tokenPath);
    }
    await waitForBridgeReady(host, port, tokenPath, spawned ? spawned.state : null);
  } finally {
    if (spawned) {
      spawned.detachListeners();
    }
    lock.release();
  }
}

function throwFromResponse(response) {
  const message =
    (response.json && typeof response.json.error === 'string' && response.json.error) ||
    response.raw ||
    `Bridge returned HTTP ${response.status}.`;
  const result =
    response.json && Object.prototype.hasOwnProperty.call(response.json, 'result')
      ? response.json.result
      : null;
  throw new BridgeClientError(message, { status: response.status, result });
}

async function waitForStartupReconnectWindow({
  host,
  port,
  token,
  startupWaitMs,
  knownUptimeMs = null,
  requestTimeoutMs,
}) {
  if (startupWaitMs <= 0) {
    return null;
  }

  let probeRes = null;
  let uptimeMs = knownUptimeMs;
  if (uptimeMs === null) {
    probeRes = await httpRequestJson({
      host,
      port,
      method: 'GET',
      reqPath: '/docs',
      token,
      timeoutMs: Math.min(requestTimeoutMs, 5_000),
    });
    if (probeRes.status < 200 || probeRes.status >= 300) {
      throwFromResponse(probeRes);
    }
    uptimeMs = readUptimeMs(probeRes.headers);
  }

  const remainingMs =
    uptimeMs === null ? startupWaitMs : Math.max(0, Math.min(startupWaitMs, startupWaitMs - uptimeMs));
  if (remainingMs > 0) {
    await sleep(remainingMs);
    return null;
  }
  return probeRes;
}

export async function callBridge({
  method,
  reqPath,
  body,
  port,
  tokenPath,
  timeoutMs,
  startupWaitMs,
}) {
  const host = DEFAULT_HOST;
  const resolvedPort = resolvePort(port);
  if (resolvedPort < 1 || resolvedPort > 65535) {
    throw new BridgeClientError(`Invalid client port: ${resolvedPort}. Expected 1..65535.`);
  }
  const resolvedTokenPath = resolveTokenPath(tokenPath);
  const resolvedStartupWaitMs = resolveStartupWaitMs(startupWaitMs);
  const effectiveTimeout =
    timeoutMs ?? (reqPath === '/cmd' ? DEFAULT_CMD_TIMEOUT_MS + 5_000 : 5_000);

  const send = (activeToken) =>
    httpRequestJson({
      host,
      port: resolvedPort,
      method,
      reqPath,
      token: activeToken,
      body,
      timeoutMs: effectiveTimeout,
    });

  let token = null;
  let tokenMissing = false;
  try {
    token = readTokenFile(resolvedTokenPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      tokenMissing = true;
    } else {
      throw new BridgeClientError(err.message);
    }
  }

  let response;
  let didAutoStart = false;
  if (!tokenMissing) {
    try {
      response = await send(token);
    } catch (err) {
      if (isConnectionReset(err)) {
        throw new BridgeClientError(
          method === 'POST' && reqPath === '/cmd'
            ? 'Connection was reset by the bridge. The command may already have been sent; inspect the document before retrying.'
            : 'Connection was reset by the bridge. Retry the command.',
        );
      }
      if (!isConnectionRefused(err)) {
        throw err;
      }
      await startBridgeAndWait(host, resolvedPort, resolvedTokenPath);
      didAutoStart = true;
      token = readTokenFile(resolvedTokenPath);
    }
  } else {
    const reachable = await probeTcp(host, resolvedPort, 300);
    if (reachable) {
      throw new BridgeClientError(
        `Bridge is already running at http://${host}:${resolvedPort}, but token file was not found: ${resolvedTokenPath}. Run the plugin install script or restart the bridge.`,
      );
    }
    await startBridgeAndWait(host, resolvedPort, resolvedTokenPath);
    didAutoStart = true;
    token = readTokenFile(resolvedTokenPath);
  }

  if (didAutoStart) {
    const probeRes = await waitForStartupReconnectWindow({
      host,
      port: resolvedPort,
      token,
      startupWaitMs: resolvedStartupWaitMs,
      requestTimeoutMs: effectiveTimeout,
    });
    if (probeRes && method === 'GET' && reqPath === '/docs') {
      response = probeRes;
    } else {
      response = await send(token);
    }
  } else if (resolvedStartupWaitMs > 0) {
    // Handle concurrent calls arriving right after another CLI process started the bridge.
    const uptimeMs = readUptimeMs(response.headers);
    const isEmptyDocsDuringStartup =
      method === 'GET' &&
      reqPath === '/docs' &&
      response.status === 200 &&
      Array.isArray(response.json) &&
      response.json.length === 0 &&
      uptimeMs !== null &&
      uptimeMs < resolvedStartupWaitMs;
    const isNoDocsCmdDuringStartup =
      method === 'POST' &&
      reqPath === '/cmd' &&
      response.status === 404 &&
      uptimeMs !== null &&
      uptimeMs < resolvedStartupWaitMs;

    if (isEmptyDocsDuringStartup || isNoDocsCmdDuringStartup) {
      await waitForStartupReconnectWindow({
        host,
        port: resolvedPort,
        token,
        startupWaitMs: resolvedStartupWaitMs,
        knownUptimeMs: uptimeMs,
        requestTimeoutMs: effectiveTimeout,
      });
      response = await send(token);
    }
  }

  if (response.status >= 200 && response.status < 300) {
    return response.json;
  }

  throwFromResponse(response);
}
