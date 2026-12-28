import { BridgeClientError, callBridge } from './client.js';
import { DEFAULT_HOST, resolvePort, resolveTokenPath } from './config.js';
import { createBridgeServer } from './server.js';

const USAGE = `Usage:
  oo docs
  oo read [filename|path] [--from N] [--count N]
  oo insert [filename|path] (--after N | --before N | --end) (--text T | --stdin)
  oo replace [filename|path] (--find T --with T [--all] | --index N --text T)
  oo delete [filename|path] (--find T [--all] | --index N [--count N])
  oo serve
`;

function parseStrictInt(raw, flagName, minValue) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid value for ${flagName}: "${raw}". Expected an integer >= ${minValue}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new Error(`Invalid value for ${flagName}: "${raw}". Expected an integer >= ${minValue}.`);
  }
  return value;
}

function parseFlags(argv, valueFlags, boolFlags) {
  const positionals = [];
  const values = new Map();
  const flags = new Set();
  let endOfOptions = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!endOfOptions && token === '--') {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions && token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const name = eqIdx === -1 ? token : token.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

      if (boolFlags.has(name)) {
        if (inlineVal !== undefined) {
          throw new Error(`Flag ${name} does not accept a value.`);
        }
        flags.add(name);
        continue;
      }

      if (valueFlags.has(name)) {
        if (values.has(name)) {
          throw new Error(`Duplicate flag: ${name}`);
        }
        let val = inlineVal;
        if (val === undefined) {
          if (i + 1 >= argv.length) {
            throw new Error(`Missing value for flag ${name}.`);
          }
          i += 1;
          val = argv[i];
        }
        values.set(name, val);
        continue;
      }

      throw new Error(`Unknown flag: ${name}`);
    }

    if (!endOfOptions && (token === '-h' || token === '--help')) {
      flags.add('--help');
      continue;
    }

    if (!endOfOptions && token.startsWith('-') && token.length > 1) {
      throw new Error(`Unknown flag: ${token}`);
    }

    positionals.push(token);
  }

  return { positionals, values, flags };
}

function extractOptionalDoc(positionals) {
  if (positionals.length > 1) {
    throw new Error(`Too many positional arguments: ${positionals.join(' ')}`);
  }
  return positionals.length === 1 ? positionals[0] : null;
}

function readStdinUtf8() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      let text = Buffer.concat(chunks).toString('utf8');
      text = text.replace(/^\uFEFF/, '');
      text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      if (text.endsWith('\n')) {
        text = text.slice(0, -1);
      }
      resolve(text);
    });
    process.stdin.once('error', reject);
  });
}

function writeJsonStdout(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function writeError(err) {
  const msg = err?.message || String(err);
  if (err instanceof BridgeClientError && err.result !== null && err.result !== undefined) {
    process.stderr.write(`Error: ${msg}\n${JSON.stringify(err.result)}\n`);
    return;
  }
  process.stderr.write(`Error: ${msg}\n`);
}

async function runServe() {
  const port = resolvePort();
  const tokenPath = resolveTokenPath();
  const bridge = createBridgeServer({
    port,
    tokenPath,
    onLateResult: (info) => {
      const outcome = info.ok ? 'ok' : `error: ${info.error || 'unknown'}`;
      process.stderr.write(
        `[oo-bridge] late result for abandoned command ${info.id} (op: ${info.op}, doc: ${info.title}, reason: ${info.reason}, outcome: ${outcome})\n`,
      );
    },
  });
  const addr = await bridge.start();
  process.stderr.write(`oo-bridge listening on ${addr.url} (token file: ${addr.tokenPath})\n`);

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    bridge.stop().finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  // Keep process alive until signal terminates it.
  await new Promise(() => {});
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    process.stdout.write(USAGE);
    return;
  }

  const command = argv[0];
  const rest = argv.slice(1);

  if (command === 'serve') {
    const parsed = parseFlags(rest, new Set(), new Set(['--help']));
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    if (parsed.positionals.length > 0) {
      throw new Error(`Unexpected arguments for "serve": ${parsed.positionals.join(' ')}`);
    }
    await runServe();
    return;
  }

  if (command === 'docs') {
    const parsed = parseFlags(rest, new Set(), new Set(['--help']));
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    if (parsed.positionals.length > 0) {
      throw new Error(`Unexpected arguments for "docs": ${parsed.positionals.join(' ')}`);
    }
    const docs = await callBridge({ method: 'GET', reqPath: '/docs' });
    writeJsonStdout(docs);
    return;
  }

  if (command === 'read') {
    const parsed = parseFlags(rest, new Set(['--from', '--count']), new Set(['--help']));
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    const doc = extractOptionalDoc(parsed.positionals);
    const args = {};
    if (parsed.values.has('--from')) {
      args.from = parseStrictInt(parsed.values.get('--from'), '--from', 0);
    }
    if (parsed.values.has('--count')) {
      args.count = parseStrictInt(parsed.values.get('--count'), '--count', 0);
    }
    const res = await callBridge({
      method: 'POST',
      reqPath: '/cmd',
      body: { doc, op: 'read', args },
    });
    if (!res || res.ok !== true) {
      throw new BridgeClientError(res?.error || 'Read operation failed.', {
        result: res?.result ?? null,
      });
    }
    writeJsonStdout(res.result);
    return;
  }

  if (command === 'insert') {
    const parsed = parseFlags(
      rest,
      new Set(['--after', '--before', '--text']),
      new Set(['--end', '--stdin', '--help']),
    );
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    const doc = extractOptionalDoc(parsed.positionals);

    const targetModes = [
      parsed.values.has('--after'),
      parsed.values.has('--before'),
      parsed.flags.has('--end'),
    ].filter(Boolean).length;
    if (targetModes !== 1) {
      throw new Error('insert requires exactly one of: --after N, --before N, --end.');
    }

    const textModes = [parsed.values.has('--text'), parsed.flags.has('--stdin')].filter(Boolean).length;
    if (textModes !== 1) {
      throw new Error('insert requires exactly one of: --text T, --stdin.');
    }

    const text = parsed.flags.has('--stdin') ? await readStdinUtf8() : parsed.values.get('--text');
    const args = { text };
    if (parsed.flags.has('--end')) {
      args.end = true;
    } else if (parsed.values.has('--after')) {
      args.index = parseStrictInt(parsed.values.get('--after'), '--after', 0);
      args.where = 'after';
    } else {
      args.index = parseStrictInt(parsed.values.get('--before'), '--before', 0);
      args.where = 'before';
    }

    const res = await callBridge({
      method: 'POST',
      reqPath: '/cmd',
      body: { doc, op: 'insert', args },
    });
    if (!res || res.ok !== true) {
      throw new BridgeClientError(res?.error || 'Insert operation failed.', {
        result: res?.result ?? null,
      });
    }
    writeJsonStdout(res.result);
    return;
  }

  if (command === 'replace') {
    const parsed = parseFlags(
      rest,
      new Set(['--find', '--with', '--index', '--text']),
      new Set(['--all', '--help']),
    );
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    const doc = extractOptionalDoc(parsed.positionals);

    const hasFindMode =
      parsed.values.has('--find') || parsed.values.has('--with') || parsed.flags.has('--all');
    const hasIndexMode = parsed.values.has('--index') || parsed.values.has('--text');

    if (hasFindMode && hasIndexMode) {
      throw new Error('replace cannot mix --find/--with/--all with --index/--text.');
    }

    let args;
    if (hasFindMode) {
      if (!parsed.values.has('--find')) {
        throw new Error('replace requires --find T when using search mode.');
      }
      if (!parsed.values.has('--with')) {
        throw new Error('replace requires --with T when using --find.');
      }
      const find = parsed.values.get('--find');
      if (find.length === 0) {
        throw new Error('--find must be a non-empty string.');
      }
      args = { find, replace: parsed.values.get('--with') };
      if (parsed.flags.has('--all')) {
        args.all = true;
      }
    } else if (hasIndexMode) {
      if (!parsed.values.has('--index') || !parsed.values.has('--text')) {
        throw new Error('replace requires both --index N and --text T.');
      }
      args = {
        index: parseStrictInt(parsed.values.get('--index'), '--index', 0),
        text: parsed.values.get('--text'),
      };
    } else {
      throw new Error('replace requires either (--find T --with T [--all]) or (--index N --text T).');
    }

    const res = await callBridge({
      method: 'POST',
      reqPath: '/cmd',
      body: { doc, op: 'replace', args },
    });
    if (!res || res.ok !== true) {
      throw new BridgeClientError(res?.error || 'Replace operation failed.', {
        result: res?.result ?? null,
      });
    }
    writeJsonStdout(res.result);
    return;
  }

  if (command === 'delete') {
    const parsed = parseFlags(
      rest,
      new Set(['--find', '--index', '--count']),
      new Set(['--all', '--help']),
    );
    if (parsed.flags.has('--help')) {
      process.stdout.write(USAGE);
      return;
    }
    const doc = extractOptionalDoc(parsed.positionals);

    const hasFindMode = parsed.values.has('--find') || parsed.flags.has('--all');
    const hasIndexMode = parsed.values.has('--index') || parsed.values.has('--count');

    if (hasFindMode && hasIndexMode) {
      throw new Error('delete cannot mix --find/--all with --index/--count.');
    }

    let args;
    if (hasFindMode) {
      if (!parsed.values.has('--find')) {
        throw new Error('delete requires --find T when using search mode.');
      }
      const find = parsed.values.get('--find');
      if (find.length === 0) {
        throw new Error('--find must be a non-empty string.');
      }
      args = { find };
      if (parsed.flags.has('--all')) {
        args.all = true;
      }
    } else if (hasIndexMode) {
      if (!parsed.values.has('--index')) {
        throw new Error('delete requires --index N when using index mode.');
      }
      args = {
        index: parseStrictInt(parsed.values.get('--index'), '--index', 0),
      };
      if (parsed.values.has('--count')) {
        args.count = parseStrictInt(parsed.values.get('--count'), '--count', 1);
      }
    } else {
      throw new Error('delete requires either (--find T [--all]) or (--index N [--count N]).');
    }

    const res = await callBridge({
      method: 'POST',
      reqPath: '/cmd',
      body: { doc, op: 'delete', args },
    });
    if (!res || res.ok !== true) {
      throw new BridgeClientError(res?.error || 'Delete operation failed.', {
        result: res?.result ?? null,
      });
    }
    writeJsonStdout(res.result);
    return;
  }

  throw new Error(`Unknown command: "${command}".\n\n${USAGE}`);
}

export function runCli(argv) {
  main(argv).catch((err) => {
    writeError(err);
    process.exitCode = 1;
  });
}

export { DEFAULT_HOST };
