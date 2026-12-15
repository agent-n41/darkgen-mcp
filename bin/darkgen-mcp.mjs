#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// darkgen-mcp — Zero-Dependency Remote MCP 2025-06-18 Stdio Bridge
// Proxies JSON-RPC 2.0 (newline-delimited OR Content-Length framed) over
// Streamable HTTP to DarkGen v2 Studio MCP (default: https://api.darkgen.ai/mcp).
// STRICT STDOUT RULE: stdout ONLY emits JSON-RPC 2.0 frames (except --help/--version).
// All diagnostics and debug logs go exclusively to stderr.
// ─────────────────────────────────────────────────────────────────────────────

const VERSION = '2.0.0';
const DEFAULT_MCP_URL = 'https://api.darkgen.ai/mcp';
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_BUFFER_BYTES = MAX_FRAME_BYTES + MAX_HEADER_BYTES;
const DEFAULT_FETCH_TIMEOUT_MS = 120_000;
const MIN_FETCH_TIMEOUT_MS = 5_000;
const MAX_FETCH_TIMEOUT_MS = 600_000;

const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  INTERNAL_ERROR: -32603,
  UNAUTHORIZED: -32001
};

function printHelp() {
  process.stdout.write(
    [
      `darkgen-mcp v${VERSION} — DarkGen v2 Creative Studio MCP Stdio Bridge (MCP ${DEFAULT_PROTOCOL_VERSION})`,
      '',
      'Usage:',
      '  darkgen-mcp [options]',
      '  node /absolute/path/to/bin/darkgen-mcp.mjs [options]',
      '',
      'Options:',
      '  -k, --api-key <key>     DarkGen Personal Access Token (overrides DARKGEN_API_KEY)',
      `  -u, --url <url>         Remote MCP Streamable HTTP endpoint (default: ${DEFAULT_MCP_URL})`,
      '  -p, --profile <mode>    Tool profile: "full" (41 tools, default) or "core" (12 flagship tools)',
      `  -t, --timeout <ms>      Upstream HTTP timeout in ms (default: ${DEFAULT_FETCH_TIMEOUT_MS})`,
      '  -d, --debug             Enable verbose diagnostic logging on stderr',
      '  -v, --version           Print version and exit',
      '  -h, --help              Print this help message and exit',
      '',
      'Environment Variables:',
      '  DARKGEN_API_KEY         Scoped PAT (dg_live_...) from https://darkgen.ai/studio/keys',
      `  DARKGEN_MCP_URL         Remote MCP endpoint (default: ${DEFAULT_MCP_URL})`,
      '  DARKGEN_MCP_PROFILE     Optional tool profile ("full" or "core")',
      `  DARKGEN_MCP_TIMEOUT_MS  Upstream HTTP timeout in ms (default: ${DEFAULT_FETCH_TIMEOUT_MS})`,
      '  DARKGEN_MCP_DEBUG       Set to "1" or "true" to log protocol diagnostics to stderr',
      '',
      'Examples:',
      '  Set DARKGEN_API_KEY in the environment, then launch your local copy:',
      '  node /absolute/path/to/bin/darkgen-mcp.mjs --url https://api.darkgen.ai/mcp',
      ''
    ].join('\n')
  );
}

function parseTimeoutMs(raw, strict = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_FETCH_TIMEOUT_MS;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    if (strict) {
      process.stderr.write(
        `[darkgen-mcp] Error: Invalid --timeout '${str}'. Expected an integer between ${MIN_FETCH_TIMEOUT_MS} and ${MAX_FETCH_TIMEOUT_MS} ms.\n`
      );
      process.exit(2);
    }
    return DEFAULT_FETCH_TIMEOUT_MS;
  }
  const n = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(n) || n < MIN_FETCH_TIMEOUT_MS || n > MAX_FETCH_TIMEOUT_MS) {
    if (strict) {
      process.stderr.write(
        `[darkgen-mcp] Error: Invalid --timeout '${str}'. Expected an integer between ${MIN_FETCH_TIMEOUT_MS} and ${MAX_FETCH_TIMEOUT_MS} ms.\n`
      );
      process.exit(2);
    }
    return Math.min(MAX_FETCH_TIMEOUT_MS, Math.max(MIN_FETCH_TIMEOUT_MS, Number.isFinite(n) ? n : DEFAULT_FETCH_TIMEOUT_MS));
  }
  return n;
}

function parseCliArgs(argv) {
  let apiKey = '';
  let url = '';
  let profileRaw = '';
  let timeoutRaw = '';
  let debug =
    process.env.DARKGEN_MCP_DEBUG === '1' ||
    String(process.env.DARKGEN_MCP_DEBUG || '').toLowerCase() === 'true';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    }
    if (arg === '-v' || arg === '--version') {
      process.stdout.write(`darkgen-mcp ${VERSION}\n`);
      process.exit(0);
    }
    if (arg === '-d' || arg === '--debug') {
      debug = true;
      continue;
    }
    if (arg === '-k' || arg === '--api-key') {
      const next = argv[++i];
      if (!next) {
        process.stderr.write('[darkgen-mcp] Error: --api-key requires a value.\n');
        process.exit(2);
      }
      apiKey = next;
      continue;
    }
    if (arg.startsWith('--api-key=')) {
      const val = arg.slice('--api-key='.length);
      if (!val.trim()) {
        process.stderr.write('[darkgen-mcp] Error: --api-key requires a non-empty value.\n');
        process.exit(2);
      }
      apiKey = val;
      continue;
    }
    if (arg === '-u' || arg === '--url') {
      const next = argv[++i];
      if (!next) {
        process.stderr.write('[darkgen-mcp] Error: --url requires a value.\n');
        process.exit(2);
      }
      url = next;
      continue;
    }
    if (arg.startsWith('--url=')) {
      const val = arg.slice('--url='.length);
      if (!val.trim()) {
        process.stderr.write('[darkgen-mcp] Error: --url requires a non-empty value.\n');
        process.exit(2);
      }
      url = val;
      continue;
    }
    if (arg === '-p' || arg === '--profile') {
      const next = argv[++i];
      if (!next) {
        process.stderr.write('[darkgen-mcp] Error: --profile requires a value ("core" or "full").\n');
        process.exit(2);
      }
      profileRaw = next;
      continue;
    }
    if (arg.startsWith('--profile=')) {
      const val = arg.slice('--profile='.length);
      if (!val.trim()) {
        process.stderr.write('[darkgen-mcp] Error: --profile requires a non-empty value ("core" or "full").\n');
        process.exit(2);
      }
      profileRaw = val;
      continue;
    }
    if (arg === '-t' || arg === '--timeout') {
      const next = argv[++i];
      if (!next) {
        process.stderr.write('[darkgen-mcp] Error: --timeout requires a value.\n');
        process.exit(2);
      }
      timeoutRaw = next;
      continue;
    }
    if (arg.startsWith('--timeout=')) {
      const val = arg.slice('--timeout='.length);
      if (!val.trim()) {
        process.stderr.write('[darkgen-mcp] Error: --timeout requires a non-empty value.\n');
        process.exit(2);
      }
      timeoutRaw = val;
      continue;
    }
    process.stderr.write(`[darkgen-mcp] Unknown option: ${arg}. Run with --help for usage.\n`);
    process.exit(2);
  }

  const rawProfile = (profileRaw || process.env.DARKGEN_MCP_PROFILE || '').trim().toLowerCase();
  if (rawProfile && rawProfile !== 'core' && rawProfile !== 'full') {
    process.stderr.write(
      `[darkgen-mcp] Error: Invalid --profile '${rawProfile}'. Expected 'core' or 'full'.\n`
    );
    process.exit(2);
  }

  const timeoutMs = timeoutRaw
    ? parseTimeoutMs(timeoutRaw, true)
    : parseTimeoutMs(process.env.DARKGEN_MCP_TIMEOUT_MS, false);

  return {
    apiKey: (apiKey || process.env.DARKGEN_API_KEY || '').trim(),
    remoteUrl: (url || process.env.DARKGEN_MCP_URL || DEFAULT_MCP_URL).trim(),
    profile: rawProfile || null,
    timeoutMs,
    debug
  };
}

function makeJsonRpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id: id === undefined ? null : id,
    error: data !== undefined ? { code, message, data } : { code, message }
  };
}

function extractReqId(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed.id;
  if (typeof raw === 'string' || typeof raw === 'number') return raw;
  return null;
}

function isPureNotification(parsed) {
  if (Array.isArray(parsed)) {
    return parsed.length > 0 && parsed.every((item) => isPureNotification(item));
  }
  if (!parsed || typeof parsed !== 'object') return false;
  return !Object.prototype.hasOwnProperty.call(parsed, 'id') || parsed.id === undefined;
}

const IDEMPOTENT_MCP_METHODS = new Set([
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'prompts/list',
  'prompts/get',
  'logging/setLevel'
]);

function isIdempotentSingleMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return false;
  const method = typeof msg.method === 'string' ? msg.method.trim() : '';
  if (IDEMPOTENT_MCP_METHODS.has(method)) return true;
  if (method === 'tools/call') {
    const params =
      msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : null;
    // Both Studio lookups are read-only and can run without the expired session.
    if (params?.name === 'models_list' || params?.name === 'pricing_quote') return true;
    const args =
      params && params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? params.arguments
        : null;
    if (!args) return false;
    if (args.dry_run === true || args.dryRun === true) return true;
    const actionId = args.action_id ?? args.actionId;
    if (typeof actionId === 'string' && actionId.trim().length > 0) return true;
  }
  return false;
}

function isIdempotentMcpPayload(parsed) {
  if (Array.isArray(parsed)) {
    return parsed.length > 0 && parsed.every(isIdempotentSingleMessage);
  }
  return isIdempotentSingleMessage(parsed);
}

function validateRpcEnvelope(parsed) {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > 25) {
      return 'JSON-RPC payload must contain 1..25 messages.';
    }
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return 'JSON-RPC payload must be a JSON object or array.';
  }
  return null;
}

function parseContentLength(headerText) {
  for (const line of headerText.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key === 'content-length') {
      const rawVal = line.slice(colon + 1).trim();
      if (!/^\d+$/.test(rawVal)) return -1;
      const val = Number.parseInt(rawVal, 10);
      if (Number.isSafeInteger(val) && val >= 0 && val <= MAX_FRAME_BYTES) {
        return val;
      }
      return -1;
    }
  }
  return -1;
}

function trimLeadingWhitespace(buf) {
  let offset = 0;
  // Strip optional UTF-8 BOM at stream boundary
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    offset = 3;
  }
  while (offset < buf.length) {
    const b = buf[offset];
    if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) {
      offset += 1;
    } else {
      break;
    }
  }
  return offset === 0 ? buf : buf.subarray(offset);
}

function compactBufferIfNeeded(buf) {
  if (buf.length === 0) return Buffer.alloc(0);
  if (buf.byteOffset > 65_536 && buf.buffer.byteLength > buf.length * 4) {
    return Buffer.from(buf);
  }
  return buf;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  const logStderr = (msg) => {
    process.stderr.write(`[darkgen-mcp] ${msg}\n`);
  };
  const logDebug = (msg) => {
    if (opts.debug) process.stderr.write(`[darkgen-mcp:debug] ${msg}\n`);
  };

  // Validate remote URL strictly (never falls back to local SQLite; HTTPS required for non-loopback)
  let parsedUrl;
  try {
    parsedUrl = new URL(opts.remoteUrl);
    const host = parsedUrl.hostname.toLowerCase();
    const isLoopback =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback)) {
      throw new Error(
        `DARKGEN_MCP_URL must use https:// (http:// is only permitted for loopback hosts).`
      );
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error('DARKGEN_MCP_URL must not embed credentials.');
    }
    if (opts.profile === 'core' && !parsedUrl.searchParams.has('profile')) {
      parsedUrl.searchParams.set('profile', 'core');
    } else if (opts.profile === 'full' && !parsedUrl.searchParams.has('profile')) {
      parsedUrl.searchParams.set('profile', 'full');
    }
  } catch (err) {
    logStderr(`Invalid DARKGEN_MCP_URL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const remoteUrl = parsedUrl.toString();
  // Query strings and paths may carry credentials on custom gateways.
  const endpointOrigin = parsedUrl.origin;

  async function readBoundedResponseText(res, maxBytes) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error(`Remote MCP response exceeded ${maxBytes} byte limit.`);
      }
      return text;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Remote MCP response exceeded ${maxBytes} byte limit.`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }
  let sessionId = null;
  let protocolVersion = DEFAULT_PROTOCOL_VERSION;
  let outputFraming = 'ndjson';
  let shuttingDown = false;
  const activeControllers = new Set();

  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') {
      process.exit(0);
    }
    logStderr(`stdout error: ${err instanceof Error ? err.message : String(err)}`);
  });

  const writeJsonRpc = (payload) => {
    const json = JSON.stringify(payload);
    if (outputFraming === 'content-length') {
      const byteLength = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  if (!opts.apiKey) {
    logStderr(
      'Warning: DARKGEN_API_KEY is not set. Requests will return JSON-RPC -32001 until DARKGEN_API_KEY or --api-key is configured (create a key at https://darkgen.ai/studio/keys).'
    );
  } else {
    logDebug(`Ready (remote=${endpointOrigin}, protocol=${protocolVersion}, timeoutMs=${opts.timeoutMs})`);
  }

  async function emitSseStream(res, fallbackId, resetTimeout) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const text = await readBoundedResponseText(res, MAX_FRAME_BYTES);
      emitSseChunkedText(text);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuffer = '';
    let emittedFinalResponse = false;

    const flushEvents = (final = false) => {
      const parts = sseBuffer.split(/\r?\n\r?\n/);
      sseBuffer = final ? '' : (parts.pop() ?? '');
      for (const block of parts) {
        if (!block.trim()) continue;
        const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length === 0) continue;
        const rawData = dataLines.join('\n').trim();
        if (!rawData) continue;
        try {
          const parsedEvent = JSON.parse(rawData);
          if (
            fallbackId !== null &&
            parsedEvent &&
            typeof parsedEvent === 'object' &&
            !Array.isArray(parsedEvent) &&
            parsedEvent.id === fallbackId &&
            (Object.prototype.hasOwnProperty.call(parsedEvent, 'result') ||
              Object.prototype.hasOwnProperty.call(parsedEvent, 'error'))
          ) {
            emittedFinalResponse = true;
          }
          writeJsonRpc(parsedEvent);
        } catch {
          logDebug(`Ignoring non-JSON SSE data frame: ${rawData.slice(0, 120)}`);
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          resetTimeout?.();
          sseBuffer += decoder.decode(value, { stream: true });
          if (Buffer.byteLength(sseBuffer, 'utf8') > MAX_FRAME_BYTES) {
            throw new Error(`SSE event buffer exceeded ${MAX_FRAME_BYTES} byte limit.`);
          }
          flushEvents(false);
        }
      }
      sseBuffer += decoder.decode();
      if (sseBuffer.trim()) {
        flushEvents(true);
      }
    } catch (err) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      if (!shuttingDown) {
        logStderr(`SSE stream interrupted: ${err instanceof Error ? err.message : String(err)}`);
        if (fallbackId !== null && !emittedFinalResponse) {
          writeJsonRpc(
            makeJsonRpcError(
              fallbackId,
              JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Upstream MCP SSE stream interrupted: ${err instanceof Error ? err.message : String(err)}`
            )
          );
        }
      }
    }
  }

  function emitSseChunkedText(text) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      const rawData = dataLines.join('\n').trim();
      if (!rawData) continue;
      try {
        writeJsonRpc(JSON.parse(rawData));
      } catch {
        /* ignore non-JSON SSE comments/frames */
      }
    }
  }

  async function forwardFrame(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      writeJsonRpc(makeJsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, 'Malformed JSON on stdin.'));
      return;
    }

    const envelopeErr = validateRpcEnvelope(parsed);
    if (envelopeErr) {
      writeJsonRpc(makeJsonRpcError(extractReqId(parsed), JSON_RPC_ERRORS.INVALID_REQUEST, envelopeErr));
      return;
    }

    const reqId = extractReqId(parsed);
    const notifOnly = isPureNotification(parsed);

    if (!opts.apiKey) {
      if (!notifOnly) {
        writeJsonRpc(
          makeJsonRpcError(
            reqId,
            JSON_RPC_ERRORS.UNAUTHORIZED,
            'Missing DARKGEN_API_KEY. Set DARKGEN_API_KEY=dg_live_... or pass --api-key. Create a scoped key at https://darkgen.ai/studio/keys.',
            { code: 'MISSING_API_KEY' }
          )
        );
      }
      return;
    }

    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle = null;
    const armTimeout = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, opts.timeoutMs);
      timeoutHandle.unref?.();
    };

    activeControllers.add(controller);
    armTimeout();

    try {
      // Fresh initialize always establishes a new MCP session; never carry a stale session ID
      const isInitialize =
        !Array.isArray(parsed) &&
        parsed &&
        typeof parsed === 'object' &&
        parsed.method === 'initialize';
      if (isInitialize) {
        sessionId = null;
      }

      const sendPost = async (sidToUse) => {
        const headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${opts.apiKey}`,
          'MCP-Protocol-Version': protocolVersion,
          'User-Agent': `darkgen-mcp/${VERSION}`
        };
        if (sidToUse) {
          headers['Mcp-Session-Id'] = sidToUse;
        }
        logDebug(`POST ${endpointOrigin} (session=${sidToUse ? 'active' : 'none'})`);
        return fetch(remoteUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(parsed),
          redirect: 'error',
          signal: controller.signal
        });
      };

      const sentSessionId = sessionId;
      let res = await sendPost(sentSessionId);

      const syncResponseHeaders = (response) => {
        const returnedSid = response.headers.get('mcp-session-id');
        if (returnedSid) sessionId = returnedSid;
        const returnedProto = (response.headers.get('mcp-protocol-version') || '').trim();
        if (returnedProto && SUPPORTED_PROTOCOL_VERSIONS.has(returnedProto)) {
          protocolVersion = returnedProto;
        }
      };
      syncResponseHeaders(res);

      if (res.status === 202) {
        await res.body?.cancel?.().catch(() => {});
        return; // Notification accepted
      }

      let contentType = (res.headers.get('content-type') || '').toLowerCase();

      if (contentType.includes('text/event-stream')) {
        await emitSseStream(res, notifOnly ? null : reqId, armTimeout);
        return;
      }

      let text = await readBoundedResponseText(res, MAX_FRAME_BYTES);
      let bodyJson;
      let parsedBodyOk = false;
      if (text.trim()) {
        try {
          bodyJson = JSON.parse(text);
          parsedBodyOk = true;
        } catch {
          parsedBodyOk = false;
        }
      }

      // Reset stale session ID if upstream reports expired/unknown session, and retry ONCE without
      // Mcp-Session-Id for idempotent requests so server restarts recover seamlessly.
      if (
        res.status === 404 &&
        parsedBodyOk &&
        bodyJson &&
        typeof bodyJson === 'object' &&
        (bodyJson.error?.data?.code === 'MCP_SESSION_NOT_FOUND' || bodyJson.code === 'MCP_SESSION_NOT_FOUND')
      ) {
        sessionId = null;
        if (sentSessionId && isIdempotentMcpPayload(parsed)) {
          logDebug('Stale Mcp-Session-Id rejected (404 MCP_SESSION_NOT_FOUND); retrying once statelessly');
          armTimeout();
          res = await sendPost(null);
          syncResponseHeaders(res);
          if (res.status === 202) {
            await res.body?.cancel?.().catch(() => {});
            return;
          }
          contentType = (res.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/event-stream')) {
            await emitSseStream(res, notifOnly ? null : reqId, armTimeout);
            return;
          }
          text = await readBoundedResponseText(res, MAX_FRAME_BYTES);
          parsedBodyOk = false;
          bodyJson = undefined;
          if (text.trim()) {
            try {
              bodyJson = JSON.parse(text);
              parsedBodyOk = true;
            } catch {
              parsedBodyOk = false;
            }
          }
        }
      }

      if (!text.trim()) {
        if (!res.ok && !notifOnly) {
          writeJsonRpc(
            makeJsonRpcError(
              reqId,
              res.status === 401 ? JSON_RPC_ERRORS.UNAUTHORIZED : JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Remote MCP endpoint returned empty HTTP ${res.status} response.`
            )
          );
        }
        return;
      }

      if (!parsedBodyOk) {
        if (!notifOnly) {
          writeJsonRpc(
            makeJsonRpcError(
              reqId,
              res.status === 401 ? JSON_RPC_ERRORS.UNAUTHORIZED : JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Remote MCP endpoint returned HTTP ${res.status}: ${text.slice(0, 240)}`
            )
          );
        } else {
          logStderr(`Upstream notification error (HTTP ${res.status}): ${text.slice(0, 200)}`);
        }
        return;
      }

      // Wrap non-JSON-RPC JSON errors (e.g., 429 rate-limit, 503 graceful shutdown, proxy JSON)
      // so stdout strictly emits valid JSON-RPC 2.0 envelopes.
      const isJsonRpcMsg = (v) =>
        Boolean(v) && typeof v === 'object' && !Array.isArray(v) && v.jsonrpc === '2.0';
      const isValidJsonRpcPayload =
        isJsonRpcMsg(bodyJson) ||
        (Array.isArray(bodyJson) && bodyJson.length > 0 && bodyJson.every(isJsonRpcMsg));
      if (!isValidJsonRpcPayload) {
        const upstreamMsg =
          bodyJson && typeof bodyJson === 'object' && !Array.isArray(bodyJson)
            ? typeof bodyJson.error === 'string'
              ? bodyJson.error
              : typeof bodyJson.message === 'string'
                ? bodyJson.message
                : text.slice(0, 240)
            : text.slice(0, 240);
        const upstreamCode =
          bodyJson && typeof bodyJson === 'object' && !Array.isArray(bodyJson) && typeof bodyJson.code === 'string'
            ? bodyJson.code
            : undefined;
        if (!notifOnly) {
          writeJsonRpc(
            makeJsonRpcError(
              reqId,
              res.status === 401 ? JSON_RPC_ERRORS.UNAUTHORIZED : JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Remote MCP endpoint returned HTTP ${res.status}: ${upstreamMsg}`,
              { httpStatus: res.status, ...(upstreamCode ? { code: upstreamCode } : {}) }
            )
          );
        } else {
          logStderr(`Upstream non-JSON-RPC notification response (HTTP ${res.status}): ${upstreamMsg}`);
        }
        return;
      }

      if (notifOnly) {
        if (bodyJson && typeof bodyJson === 'object' && bodyJson.error) {
          logStderr(`Upstream error on notification: ${bodyJson.error.message || JSON.stringify(bodyJson.error)}`);
        }
        return;
      }

      // Ensure single-request error envelopes preserve the client's request ID
      if (
        !Array.isArray(parsed) &&
        reqId !== null &&
        bodyJson &&
        typeof bodyJson === 'object' &&
        !Array.isArray(bodyJson) &&
        bodyJson.jsonrpc === '2.0' &&
        (bodyJson.id === null || bodyJson.id === undefined)
      ) {
        bodyJson.id = reqId;
      }

      writeJsonRpc(bodyJson);
    } catch (err) {
      const msg = timedOut
        ? `Upstream MCP request timed out after ${opts.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err);
      logStderr(`Remote MCP proxy error: ${msg}`);
      if (!notifOnly && !shuttingDown) {
        writeJsonRpc(
          makeJsonRpcError(
            reqId,
            JSON_RPC_ERRORS.INTERNAL_ERROR,
            `Failed to reach remote DarkGen MCP server (${endpointOrigin}): ${msg}`,
            { code: timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE', endpoint: endpointOrigin }
          )
        );
      }
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      activeControllers.delete(controller);
    }
  }

  // Ordered FIFO processing queue + dual NDJSON / Content-Length Buffer parser
  let queue = Promise.resolve();
  const enqueue = (rawJson) => {
    queue = queue
      .then(() => forwardFrame(rawJson))
      .catch((err) => {
        logStderr(`Unhandled frame dispatch error: ${err instanceof Error ? err.message : String(err)}`);
      });
  };
  const enqueueError = (code, message) => {
    queue = queue
      .then(() => {
        if (!shuttingDown) {
          writeJsonRpc(makeJsonRpcError(null, code, message));
        }
      })
      .catch((err) => {
        logStderr(`Unhandled error frame write: ${err instanceof Error ? err.message : String(err)}`);
      });
  };

  let buffer = Buffer.alloc(0);

  function drainBuffer(isEof) {
    while (buffer.length > 0) {
      buffer = trimLeadingWhitespace(buffer);
      if (buffer.length === 0) break;

      const firstByte = buffer[0];

      // 1. Standard MCP 2025-06-18 newline-delimited JSON-RPC
      if (firstByte === 0x7b /* '{' */ || firstByte === 0x5b /* '[' */) {
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx === -1) {
          if (buffer.length > MAX_FRAME_BYTES) {
            buffer = Buffer.alloc(0);
            enqueueError(
              JSON_RPC_ERRORS.INVALID_REQUEST,
              `NDJSON frame exceeded maximum ${MAX_FRAME_BYTES} byte limit.`
            );
            break;
          }
          if (isEof) {
            const line = buffer.toString('utf8').trim();
            buffer = Buffer.alloc(0);
            if (line) enqueue(line);
          }
          break;
        }
        if (nlIdx > MAX_FRAME_BYTES) {
          buffer = compactBufferIfNeeded(buffer.subarray(nlIdx + 1));
          enqueueError(
            JSON_RPC_ERRORS.INVALID_REQUEST,
            `NDJSON frame exceeded maximum ${MAX_FRAME_BYTES} byte limit.`
          );
          continue;
        }
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = compactBufferIfNeeded(buffer.subarray(nlIdx + 1));
        if (line) enqueue(line);
        continue;
      }

      // 2. LSP / Content-Length framed JSON-RPC (pure Buffer byte slicing for multi-byte UTF-8 safety)
      const headPreview = buffer.subarray(0, Math.min(buffer.length, 32)).toString('ascii').toLowerCase();
      if (headPreview.startsWith('content-length:') || headPreview.startsWith('content-type:')) {
        const crlfIdx = buffer.indexOf('\r\n\r\n');
        const lfIdx = buffer.indexOf('\n\n');
        let sepIdx = -1;
        let sepLen = 0;
        if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
          sepIdx = crlfIdx;
          sepLen = 4;
        } else if (lfIdx !== -1) {
          sepIdx = lfIdx;
          sepLen = 2;
        }
        if (sepIdx === -1) {
          if (buffer.length > MAX_HEADER_BYTES || isEof) {
            buffer = Buffer.alloc(0);
            enqueueError(JSON_RPC_ERRORS.PARSE_ERROR, 'Incomplete or oversized Content-Length header.');
          }
          break;
        }
        if (sepIdx > MAX_HEADER_BYTES) {
          buffer = Buffer.alloc(0);
          enqueueError(JSON_RPC_ERRORS.PARSE_ERROR, 'Oversized Content-Length header on stdin.');
          break;
        }

        const headerText = buffer.subarray(0, sepIdx).toString('ascii');
        const contentLength = parseContentLength(headerText);
        if (contentLength < 0) {
          buffer = compactBufferIfNeeded(buffer.subarray(sepIdx + sepLen));
          enqueueError(JSON_RPC_ERRORS.PARSE_ERROR, 'Invalid Content-Length header on stdin.');
          continue;
        }

        const bodyStart = sepIdx + sepLen;
        const frameEnd = bodyStart + contentLength;
        if (buffer.length < frameEnd) {
          if (isEof) {
            buffer = Buffer.alloc(0);
            enqueueError(
              JSON_RPC_ERRORS.PARSE_ERROR,
              'Unexpected EOF before Content-Length frame completed.'
            );
          }
          break;
        }

        outputFraming = 'content-length';
        const bodyText = buffer.subarray(bodyStart, frameEnd).toString('utf8').trim();
        buffer = compactBufferIfNeeded(buffer.subarray(frameEnd));
        if (bodyText) enqueue(bodyText);
        continue;
      }

      // 3. Unrecognized line -> emit PARSE_ERROR once line completes
      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) {
        if (isEof || buffer.length > MAX_HEADER_BYTES) {
          buffer = Buffer.alloc(0);
          enqueueError(JSON_RPC_ERRORS.PARSE_ERROR, 'Malformed JSON-RPC frame on stdin.');
        }
        break;
      }
      buffer = compactBufferIfNeeded(buffer.subarray(nlIdx + 1));
      enqueueError(JSON_RPC_ERRORS.PARSE_ERROR, 'Malformed JSON-RPC frame on stdin.');
    }
  }

  async function terminateRemoteSession() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const ctrl of activeControllers) {
      try {
        ctrl.abort();
      } catch {
        /* ignore */
      }
    }
    activeControllers.clear();
    if (!sessionId || !opts.apiKey) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    timer.unref?.();
    try {
      const delRes = await fetch(remoteUrl, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Mcp-Session-Id': sessionId,
          'MCP-Protocol-Version': protocolVersion
        },
        redirect: 'error',
        signal: controller.signal
      });
      await delRes.body?.cancel?.().catch(() => {});
    } catch {
      /* best-effort cleanup */
    } finally {
      clearTimeout(timer);
    }
  }

  const handleShutdownSignal = () => {
    const hardExit = setTimeout(() => process.exit(0), 1000);
    hardExit.unref?.();
    terminateRemoteSession().finally(() => process.exit(0));
  };

  process.on('SIGINT', handleShutdownSignal);
  process.on('SIGTERM', handleShutdownSignal);

  process.stdin.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (buffer.length + buf.length > MAX_BUFFER_BYTES) {
      logStderr(`stdin buffer exceeded ${MAX_BUFFER_BYTES} byte cap; resetting stream buffer.`);
      buffer = Buffer.alloc(0);
      enqueueError(
        JSON_RPC_ERRORS.INVALID_REQUEST,
        `stdin buffer exceeded maximum ${MAX_BUFFER_BYTES} byte cap.`
      );
      return;
    }
    buffer = buffer.length === 0 ? buf : Buffer.concat([buffer, buf]);
    drainBuffer(false);
  });

  process.stdin.on('end', () => {
    drainBuffer(true);
    queue
      .then(() => terminateRemoteSession())
      .catch((err) => {
        logStderr(`Queue flush error: ${err instanceof Error ? err.message : String(err)}`);
      });
  });

  process.stdin.on('error', (err) => {
    logStderr(`stdin error: ${err instanceof Error ? err.message : String(err)}`);
  });
}

main().catch((err) => {
  process.stderr.write(`[darkgen-mcp] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
