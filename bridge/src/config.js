import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 17890;
export const DEFAULT_POLL_TIMEOUT_MS = 25_000;
export const DEFAULT_SESSION_TIMEOUT_MS = 40_000;
export const DEFAULT_CMD_TIMEOUT_MS = 20_000;
export const DEFAULT_SWEEP_INTERVAL_MS = 5_000;
export const DEFAULT_STARTUP_WAIT_MS = 6_000;
export const MAX_BODY_BYTES = 16 * 1024 * 1024;
export const TOKEN_HEADER = 'x-oo-token';

export function getDefaultTokenPath() {
  const localAppData =
    process.env.LOCALAPPDATA ||
    (process.platform === 'win32'
      ? path.join(os.homedir(), 'AppData', 'Local')
      : path.join(os.homedir(), '.local', 'share'));
  return path.join(localAppData, 'oo-bridge', 'token');
}

export function resolvePort(overridePort) {
  const raw = overridePort !== undefined ? overridePort : process.env.OO_BRIDGE_PORT;
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_PORT;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid port: ${raw}`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0 || num > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return num;
}

export function resolveStartupWaitMs(overrideMs) {
  const raw = overrideMs !== undefined ? overrideMs : process.env.OO_BRIDGE_STARTUP_WAIT_MS;
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_STARTUP_WAIT_MS;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid startup wait ms: ${raw}`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw new Error(`Invalid startup wait ms: ${raw}`);
  }
  return num;
}

export function resolveTokenPath(overridePath) {
  if (overridePath) {
    return path.resolve(overridePath);
  }
  if (process.env.OO_BRIDGE_TOKEN_FILE) {
    return path.resolve(process.env.OO_BRIDGE_TOKEN_FILE);
  }
  return getDefaultTokenPath();
}

export function normalizeTokenText(raw) {
  return raw.replace(/^\uFEFF/, '').trim();
}

export function readTokenFile(tokenPath) {
  const raw = fs.readFileSync(tokenPath, 'utf8');
  const token = normalizeTokenText(raw);
  if (!token) {
    throw new Error(`Token file exists but is empty: ${tokenPath}`);
  }
  return token;
}

export function ensureTokenFile(tokenPath) {
  try {
    return readTokenFile(tokenPath);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  }

  const dir = path.dirname(tokenPath);
  fs.mkdirSync(dir, { recursive: true });
  const generated = crypto.randomBytes(32).toString('hex');
  const tmpPath = path.join(
    dir,
    `.token.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );

  try {
    fs.writeFileSync(tmpPath, generated, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      fs.linkSync(tmpPath, tokenPath);
      return generated;
    } catch (err) {
      if (err.code === 'EEXIST') {
        return readTokenFile(tokenPath);
      }
      if (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'ENOTSUP' || err.code === 'ENOSYS') {
        try {
          fs.writeFileSync(tokenPath, generated, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
          return generated;
        } catch (wxErr) {
          if (wxErr.code === 'EEXIST') {
            return readTokenFile(tokenPath);
          }
          throw wxErr;
        }
      }
      throw err;
    }
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures if the temp file was never created or already removed.
    }
  }
}

export function isValidToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
