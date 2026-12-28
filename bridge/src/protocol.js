export class ProtocolError extends Error {
  constructor(status, message, result = null) {
    super(message);
    this.name = 'ProtocolError';
    this.status = status;
    this.result = result;
  }
}

const VALID_OPS = new Set(['read', 'insert', 'replace', 'delete']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function normalizeInt(value) {
  return value === 0 ? 0 : value;
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function normalizeDocPath(value) {
  return value.replace(/\\/g, '/').toLowerCase();
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

function assertAllowedKeys(obj, allowed, op) {
  for (const key of Object.keys(obj)) {
    if (obj[key] !== undefined && !allowed.has(key)) {
      throw new ProtocolError(400, `Unexpected argument "${key}" for op "${op}".`);
    }
  }
}

export function validateCommand(op, rawArgs) {
  if (typeof op !== 'string' || !VALID_OPS.has(op)) {
    throw new ProtocolError(
      400,
      `Invalid op "${String(op)}". Expected one of: read, insert, replace, delete.`,
    );
  }

  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (!isPlainObject(args)) {
    throw new ProtocolError(400, `args must be a JSON object for op "${op}".`);
  }

  if (op === 'read') {
    assertAllowedKeys(args, new Set(['from', 'count']), op);
    const out = {};
    if (hasOwn(args, 'from')) {
      if (!isNonNegativeInt(args.from)) {
        throw new ProtocolError(400, 'read.from must be a non-negative integer.');
      }
      out.from = normalizeInt(args.from);
    }
    if (hasOwn(args, 'count')) {
      if (!isNonNegativeInt(args.count)) {
        throw new ProtocolError(400, 'read.count must be a non-negative integer.');
      }
      out.count = normalizeInt(args.count);
    }
    return out;
  }

  if (op === 'insert') {
    assertAllowedKeys(args, new Set(['text', 'index', 'where', 'end']), op);
    if (typeof args.text !== 'string') {
      throw new ProtocolError(400, 'insert.text must be a string.');
    }
    const text = normalizeNewlines(args.text);
    const wantsEnd = hasOwn(args, 'end');
    const wantsIndex = hasOwn(args, 'index') || hasOwn(args, 'where');

    if (wantsEnd && wantsIndex) {
      throw new ProtocolError(400, 'insert cannot combine "end" with "index"/"where".');
    }
    if (wantsEnd) {
      if (args.end !== true) {
        throw new ProtocolError(400, 'insert.end must be true.');
      }
      return { text, end: true };
    }
    if (!hasOwn(args, 'index') || !isNonNegativeInt(args.index)) {
      throw new ProtocolError(
        400,
        'insert requires either end: true or a non-negative integer index with where ("before" or "after").',
      );
    }
    if (args.where !== 'before' && args.where !== 'after') {
      throw new ProtocolError(400, 'insert.where must be "before" or "after".');
    }
    return { text, index: normalizeInt(args.index), where: args.where };
  }

  if (op === 'replace') {
    assertAllowedKeys(args, new Set(['find', 'replace', 'all', 'index', 'text']), op);
    const hasFindMode = hasOwn(args, 'find') || hasOwn(args, 'replace') || hasOwn(args, 'all');
    const hasIndexMode = hasOwn(args, 'index') || hasOwn(args, 'text');

    if (hasFindMode && hasIndexMode) {
      throw new ProtocolError(
        400,
        'replace cannot mix find/replace/all mode with index/text mode.',
      );
    }
    if (hasFindMode) {
      if (typeof args.find !== 'string' || args.find.length === 0) {
        throw new ProtocolError(400, 'replace.find must be a non-empty string.');
      }
      if (typeof args.replace !== 'string') {
        throw new ProtocolError(400, 'replace.replace must be a string.');
      }
      const out = { find: args.find, replace: normalizeNewlines(args.replace) };
      if (hasOwn(args, 'all')) {
        if (typeof args.all !== 'boolean') {
          throw new ProtocolError(400, 'replace.all must be a boolean.');
        }
        out.all = args.all;
      }
      return out;
    }
    if (hasIndexMode) {
      if (!isNonNegativeInt(args.index)) {
        throw new ProtocolError(400, 'replace.index must be a non-negative integer.');
      }
      if (typeof args.text !== 'string') {
        throw new ProtocolError(400, 'replace.text must be a string.');
      }
      return { index: normalizeInt(args.index), text: normalizeNewlines(args.text) };
    }
    throw new ProtocolError(
      400,
      'replace requires either {find, replace, all?} or {index, text}.',
    );
  }

  if (op === 'delete') {
    assertAllowedKeys(args, new Set(['find', 'all', 'index', 'count']), op);
    const hasFindMode = hasOwn(args, 'find') || hasOwn(args, 'all');
    const hasIndexMode = hasOwn(args, 'index') || hasOwn(args, 'count');

    if (hasFindMode && hasIndexMode) {
      throw new ProtocolError(400, 'delete cannot mix find/all mode with index/count mode.');
    }
    if (hasFindMode) {
      if (typeof args.find !== 'string' || args.find.length === 0) {
        throw new ProtocolError(400, 'delete.find must be a non-empty string.');
      }
      const out = { find: args.find };
      if (hasOwn(args, 'all')) {
        if (typeof args.all !== 'boolean') {
          throw new ProtocolError(400, 'delete.all must be a boolean.');
        }
        out.all = args.all;
      }
      return out;
    }
    if (hasIndexMode) {
      if (!isNonNegativeInt(args.index)) {
        throw new ProtocolError(400, 'delete.index must be a non-negative integer.');
      }
      const out = { index: normalizeInt(args.index) };
      if (hasOwn(args, 'count')) {
        if (!isPositiveInt(args.count)) {
          throw new ProtocolError(400, 'delete.count must be a positive integer (>= 1).');
        }
        out.count = args.count;
      }
      return out;
    }
    throw new ProtocolError(400, 'delete requires either {find, all?} or {index, count?}.');
  }

  throw new ProtocolError(400, `Unsupported op "${op}".`);
}

export function formatDocList(docs) {
  const labels = docs.map((d) => (d.path ? `${d.title} (${d.path})` : d.title));
  const counts = new Map();
  for (const label of labels) {
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return docs
    .map((d, idx) => {
      const label = labels[idx];
      if (counts.get(label) > 1 && d.sessionId) {
        return `${label} [sessionId: ${d.sessionId}]`;
      }
      return label;
    })
    .join(', ');
}

export function matchDocument(docs, docQuery) {
  if (docs.length === 0) {
    throw new ProtocolError(404, 'No documents are currently open in ONLYOFFICE.');
  }

  if (docQuery === undefined || docQuery === null) {
    if (docs.length === 1) {
      return docs[0];
    }
    throw new ProtocolError(
      409,
      `Multiple documents are open; please specify a document name or full path. Open documents: ${formatDocList(docs)}`,
    );
  }

  if (typeof docQuery !== 'string' || docQuery.length === 0) {
    throw new ProtocolError(
      400,
      `Invalid document name. Open documents: ${formatDocList(docs)}`,
    );
  }

  // 1. Exact full-path match (case-insensitive, '/' and '\' equivalent)
  const normalizedPathQuery = normalizeDocPath(docQuery);
  const pathMatches = docs.filter(
    (d) => typeof d.path === 'string' && d.path.length > 0 && normalizeDocPath(d.path) === normalizedPathQuery,
  );
  if (pathMatches.length === 1) {
    return pathMatches[0];
  }
  if (pathMatches.length > 1) {
    throw new ProtocolError(
      409,
      `Ambiguous document path "${docQuery}" matched multiple open documents: ${formatDocList(pathMatches)}. Open documents: ${formatDocList(docs)}`,
    );
  }

  // 2. Exact filename match (case-insensitive)
  const needle = docQuery.toLowerCase();
  const exactMatches = docs.filter((d) => d.title.toLowerCase() === needle);
  if (exactMatches.length === 1) {
    return exactMatches[0];
  }
  if (exactMatches.length > 1) {
    throw new ProtocolError(
      409,
      `Ambiguous document "${docQuery}" matched multiple open documents: ${formatDocList(exactMatches)}. Open documents: ${formatDocList(docs)}`,
    );
  }

  // 3. Unique filename substring match (case-insensitive)
  const substringMatches = docs.filter((d) => d.title.toLowerCase().includes(needle));
  if (substringMatches.length === 1) {
    return substringMatches[0];
  }
  if (substringMatches.length > 1) {
    throw new ProtocolError(
      409,
      `Ambiguous document "${docQuery}" matched multiple open documents: ${formatDocList(substringMatches)}. Open documents: ${formatDocList(docs)}`,
    );
  }

  throw new ProtocolError(
    404,
    `Document "${docQuery}" is not open. Open documents: ${formatDocList(docs)}`,
  );
}
