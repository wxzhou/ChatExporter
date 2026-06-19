#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const childProcess = require('child_process');

const DEFAULT_SESSIONS_ROOT = path.join(os.homedir(), '.codex', 'sessions');
const DEFAULT_SESSION_INDEX_PATH = path.join(os.homedir(), '.codex', 'session_index.jsonl');
const DEFAULT_SQLITE_STATE_PATH = path.join(os.homedir(), '.codex', 'state_5.sqlite');
const FALLBACK_SQLITE_STATE_PATH = path.join(os.homedir(), '.codex', 'sqlite', 'state_5.sqlite');
const DEFAULT_GLOBAL_STATE_PATH = path.join(os.homedir(), '.codex', '.codex-global-state.json');
const DEFAULT_TITLE = 'Codex Session';

function normalizeText(text) {
  return String(text || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeFilename(name, maxLen = 120) {
  const cleaned = String(name || DEFAULT_TITLE)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
  return cleaned || DEFAULT_TITLE;
}

function extractTextDeep(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(extractTextDeep).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.message === 'string') return value.message;
    if (typeof value.content === 'string') return value.content;
    if (typeof value.output_text === 'string') return value.output_text;
    if (value.parts) return extractTextDeep(value.parts);
    if (value.content) return extractTextDeep(value.content);
    return '';
  }
  return '';
}

function escapeRawAnglesOutsideInlineCode(line) {
  const input = String(line || '');
  let out = '';
  let cursor = 0;
  const codeSpanRe = /(`+)([\s\S]*?)(\1)/g;
  let match;

  while ((match = codeSpanRe.exec(input))) {
    out += input.slice(cursor, match.index).replace(/</g, '&lt;');
    out += match[0];
    cursor = match.index + match[0].length;
  }

  out += input.slice(cursor).replace(/</g, '&lt;');
  return out;
}

function toCalloutBody(text) {
  const safe = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  let inFence = false;
  let fenceMarker = '';

  return safe
    .split('\n')
    .map(line => {
      const trimmed = line.trim();
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      const shouldToggleFence =
        fenceMatch &&
        (!inFence || fenceMatch[1][0] === fenceMarker[0]);

      let renderedLine = line;
      if (shouldToggleFence) {
        if (inFence) {
          inFence = false;
          fenceMarker = '';
        } else {
          inFence = true;
          fenceMarker = fenceMatch[1];
        }
      } else if (!inFence) {
        renderedLine = escapeRawAnglesOutsideInlineCode(line);
      }

      return renderedLine ? `> ${renderedLine}` : '> ';
    })
    .join('\n');
}

function messageKey(message) {
  return `${message && message.role || ''}|||${normalizeText(message && message.content || '')}`;
}

function normalizeMessageSequence(messages) {
  const out = [];
  for (const m of messages || []) {
    const role = m && m.role;
    const content = normalizeText(m && m.content || '');
    if (!role || !content) continue;

    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content = normalizeText(`${last.content}\n\n${content}`);
      if (m.timestamp) last.timestamp = m.timestamp;
    } else if (!last || messageKey(last) !== `${role}|||${content}`) {
      out.push({ role, content, timestamp: m.timestamp || '' });
    }
  }
  return out;
}

function parseCodexJsonlLines(lines) {
  const messages = [];
  const meta = {
    id: '',
    title: '',
    cwd: '',
    source: '',
    originator: '',
    startedAt: '',
    updatedAt: '',
  };

  for (const [lineIndex, line] of lines.entries()) {
    const raw = String(line || '').trim();
    if (!raw) continue;

    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Invalid JSONL at line ${lineIndex + 1}: ${err.message}`);
    }

    const timestamp = obj.timestamp || '';
    if (timestamp) meta.updatedAt = timestamp;
    const payload = obj.payload || {};

    if (obj.type === 'session_meta') {
      if (!meta.id && payload.id) meta.id = String(payload.id);
      if (!meta.cwd && payload.cwd) meta.cwd = String(payload.cwd);
      if (!meta.source && payload.source) meta.source = String(payload.source);
      if (!meta.originator && payload.originator) meta.originator = String(payload.originator);
      if (!meta.startedAt && (payload.timestamp || timestamp)) meta.startedAt = String(payload.timestamp || timestamp);
      continue;
    }

    // event_msg/user_message is the user-visible text. response_item/user can
    // include injected AGENTS.md/environment context, so it is intentionally not
    // used unless a future fixture proves there are no user_message events.
    if (obj.type === 'event_msg' && payload.type === 'user_message') {
      const content = normalizeText(payload.message || '');
      if (content) messages.push({ role: 'user', content, timestamp });
      continue;
    }

    if (
      obj.type === 'response_item' &&
      payload.type === 'message' &&
      payload.role === 'assistant'
    ) {
      const content = normalizeText(extractTextDeep(payload.content));
      if (content) messages.push({ role: 'assistant', content, timestamp });
    }
  }

  return { meta, messages: normalizeMessageSequence(messages) };
}

function parseCodexJsonlText(text) {
  return parseCodexJsonlLines(String(text || '').split(/\n/));
}

function readSessionTitleFromIndex(sessionId, indexPath = DEFAULT_SESSION_INDEX_PATH) {
  if (!sessionId || !indexPath) return '';
  if (!fs.existsSync(indexPath)) return '';

  let bestTitle = '';
  let bestUpdatedAt = '';
  const lines = fs.readFileSync(indexPath, 'utf8').split(/\n/);

  for (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch (_) {
      continue;
    }

    if (String(row.id || '') !== String(sessionId)) continue;
    const title = normalizeText(row.thread_name || row.title || row.name || '');
    if (!title) continue;

    const updatedAt = String(row.updated_at || row.updatedAt || '');
    if (!bestTitle || updatedAt >= bestUpdatedAt) {
      bestTitle = title;
      bestUpdatedAt = updatedAt;
    }
  }

  return bestTitle;
}

function applySessionIndexTitle(parsed, options = {}) {
  if (!parsed || !parsed.meta || parsed.meta.title) return parsed;
  const indexPath = options.sessionIndexPath === false
    ? ''
    : (options.sessionIndexPath || DEFAULT_SESSION_INDEX_PATH);
  const title = readSessionTitleFromIndex(parsed.meta.id, indexPath);
  if (title) parsed.meta.title = title;
  return parsed;
}

function parseSessionIndexText(text) {
  const byId = new Map();

  for (const line of String(text || '').split(/\n/)) {
    if (!line.trim()) continue;

    let row;
    try {
      row = JSON.parse(line);
    } catch (_) {
      continue;
    }

    const id = String(row.id || '').trim();
    if (!id) continue;

    const title = normalizeText(row.thread_name || row.title || row.name || '') || id;
    const updatedAt = String(row.updated_at || row.updatedAt || '');
    const existing = byId.get(id);

    if (!existing || updatedAt >= existing.updatedAt) {
      byId.set(id, {
        id,
        title,
        titleSource: 'index',
        updatedAt,
        updatedAtMs: Date.parse(updatedAt) || 0,
        rolloutPath: '',
        cwd: '',
        archived: false,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function listSessionsFromIndex(options = {}) {
  const indexPath = options.sessionIndexPath || DEFAULT_SESSION_INDEX_PATH;
  if (!fs.existsSync(indexPath)) return [];

  let sessions = parseSessionIndexText(fs.readFileSync(indexPath, 'utf8'));
  if (Number.isFinite(options.limit)) sessions = sessions.slice(0, Math.max(0, Number(options.limit)));
  return sessions;
}

function getSessionIndexTitleMap(options = {}) {
  const map = new Map();
  for (const session of listSessionsFromIndex(options)) {
    if (session.id && session.title) map.set(session.id, session.title);
  }
  return map;
}

function parseCodexGlobalState(text) {
  let state;
  try {
    state = JSON.parse(String(text || '{}'));
  } catch (_) {
    state = {};
  }

  const stringArray = key => (
    Array.isArray(state[key])
      ? state[key].map(item => String(item || '').trim()).filter(Boolean)
      : []
  );

  return {
    projectlessThreadIds: new Set(stringArray('projectless-thread-ids')),
    pinnedThreadIds: stringArray('pinned-thread-ids'),
    pinnedProjectIds: stringArray('pinned-project-ids'),
    projectOrder: stringArray('project-order'),
  };
}

function parseProjectlessThreadIds(text) {
  return parseCodexGlobalState(text).projectlessThreadIds;
}

function loadCodexGlobalState(options = {}) {
  const globalStatePath = options.globalStatePath === false
    ? ''
    : (options.globalStatePath || DEFAULT_GLOBAL_STATE_PATH);
  if (!globalStatePath || !fs.existsSync(globalStatePath)) return parseCodexGlobalState('{}');
  return parseCodexGlobalState(fs.readFileSync(globalStatePath, 'utf8'));
}

function loadProjectlessThreadIds(options = {}) {
  return loadCodexGlobalState(options).projectlessThreadIds;
}

function isSidebarSessionRow(row, options = {}) {
  if (!row || !row.id) return false;
  if (!options.includeArchived && Number(row.archived || 0) !== 0) return false;

  const source = String(row.source || '').trim();
  const threadSource = String(row.thread_source || row.threadSource || '').trim();

  // Codex Desktop's visible sidebar user sessions are stored as vscode rows.
  // Subagents/guardians, automations, and exec probes also appear in sqlite,
  // but they are implementation artifacts rather than user-selectable threads.
  if (source !== 'vscode') return false;
  if (threadSource && threadSource !== 'user') return false;

  return true;
}

function listSessionsFromSqlite(options = {}) {
  const sqlitePath = options.sqlitePath ||
    (fs.existsSync(DEFAULT_SQLITE_STATE_PATH) ? DEFAULT_SQLITE_STATE_PATH : FALLBACK_SQLITE_STATE_PATH);
  if (!fs.existsSync(sqlitePath)) return [];

  const includeArchived = Boolean(options.includeArchived);
  const limit = Number.isFinite(options.limit) ? Math.max(0, Number(options.limit)) : null;
  const filters = [
    "source = 'vscode'",
    "(thread_source is null or thread_source = '' or thread_source = 'user')",
  ];
  if (!includeArchived) filters.push('archived = 0');
  const where = `where ${filters.join(' and ')}`;
  const limitClause = limit == null ? '' : ` limit ${limit}`;
  const sql = `select id, title, updated_at, updated_at_ms, archived, rollout_path, cwd, source, thread_source from threads ${where} order by updated_at desc, id desc${limitClause};`;

  let rows;
  try {
    const stdout = childProcess.execFileSync('sqlite3', ['-json', sqlitePath, sql], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    rows = stdout.trim() ? JSON.parse(stdout) : [];
  } catch (_) {
    return [];
  }

  const globalState = loadCodexGlobalState(options);
  const projectlessIds = globalState.projectlessThreadIds;

  return rows.filter(row => isSidebarSessionRow(row, { includeArchived })).map(row => ({
    id: String(row.id || ''),
    title: normalizeText(row.title || '') || String(row.id || DEFAULT_TITLE),
    updatedAt: row.updated_at_ms
      ? new Date(Number(row.updated_at_ms)).toISOString()
      : row.updated_at
        ? new Date(Number(row.updated_at) * 1000).toISOString()
        : '',
    updatedAtMs: Number(row.updated_at_ms || (row.updated_at ? Number(row.updated_at) * 1000 : 0)),
    archived: Boolean(row.archived),
    rolloutPath: String(row.rollout_path || ''),
    cwd: String(row.cwd || ''),
    source: String(row.source || ''),
    threadSource: String(row.thread_source || ''),
    isProjectless: projectlessIds.has(String(row.id || '')),
    isPinnedThread: globalState.pinnedThreadIds.includes(String(row.id || '')),
  })).filter(row => row.id);
}

function listCodexSessions(options = {}) {
  const sessions = listSessionsFromSqlite(options);
  if (sessions.length) {
    const titleOptions = { ...options };
    delete titleOptions.limit;
    const titleMap = getSessionIndexTitleMap(titleOptions);
    return sessions.map(session => ({
      ...session,
      title: titleMap.get(session.id) || session.title,
      titleSource: titleMap.has(session.id) ? 'index' : 'sqlite',
    }));
  }
  return listSessionsFromIndex(options);
}

function formatSessionDate(session) {
  const d = session?.updatedAtMs ? new Date(session.updatedAtMs) : new Date(session?.updatedAt || '');
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString();
}

function formatSessionLabel(session, maxTitleLen = 60) {
  const title = sanitizeFilename(session?.title || session?.id || DEFAULT_TITLE, maxTitleLen);
  const when = formatSessionDate(session);
  return when ? `${title} — ${when}` : title;
}

function deriveTitle(messages, meta = {}) {
  if (meta.title) return sanitizeFilename(meta.title, 80);

  const firstUser = (messages || []).find(m => m.role === 'user' && m.content);
  const base = firstUser
    ? firstUser.content.split('\n').find(Boolean) || firstUser.content
    : meta.id
      ? `Codex Session ${meta.id}`
      : DEFAULT_TITLE;

  return sanitizeFilename(base.replace(/^#+\s*/, ''), 80);
}

function resolveOutputPath(outputPath, title) {
  const target = String(outputPath || '').trim();
  if (!target) throw new Error('outputPath is required');

  let stat = null;
  try {
    stat = fs.statSync(target);
  } catch (_) {}

  const looksLikeDirectory =
    stat?.isDirectory?.() ||
    target.endsWith(path.sep) ||
    path.extname(target) === '';

  if (looksLikeDirectory) {
    return path.join(target, `${sanitizeFilename(title)}.md`);
  }

  return target;
}

function buildMarkdown(messages, title, meta = {}, options = {}) {
  const exportTime = options.exportTime || new Date();
  const normalizedMessages = normalizeMessageSequence(messages);
  const lines = [];

  lines.push(`# ${title || deriveTitle(normalizedMessages, meta)}`);
  lines.push('');
  lines.push('- Exported from Codex');
  lines.push(`- Export time: ${exportTime instanceof Date ? exportTime.toLocaleString() : String(exportTime)}`);
  if (meta.id) lines.push(`- Session ID: ${meta.id}`);
  if (meta.cwd) lines.push(`- Workspace: ${meta.cwd}`);
  lines.push('');

  for (const msg of normalizedMessages) {
    const type = msg.role === 'user' ? 'question' : 'note';
    const label = msg.role === 'user' ? 'User' : 'Codex';
    lines.push(`> [!${type}]+ ${label}`);
    lines.push(toCalloutBody(msg.content));
    lines.push('');
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function walkFiles(root, predicate) {
  const results = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.statSync(current);
    } catch (_) {
      continue;
    }
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(current).map(name => path.join(current, name));
      for (const entry of entries) stack.push(entry);
    } else if (stat.isFile() && predicate(current, stat)) {
      results.push({ path: current, mtimeMs: stat.mtimeMs });
    }
  }
  return results;
}

function findSessionFileById(sessionId, sessionsRoot = DEFAULT_SESSIONS_ROOT) {
  if (!sessionId) throw new Error('sessionId is required');
  const needle = String(sessionId);
  const candidates = walkFiles(sessionsRoot, file => (
    file.endsWith('.jsonl') && path.basename(file).includes(needle)
  ));

  if (!candidates.length) {
    throw new Error(`No Codex session JSONL found for session id: ${needle}`);
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0].path;
}

function readSessionFile(filePath, options = {}) {
  const text = fs.readFileSync(filePath, 'utf8');
  return applySessionIndexTitle(parseCodexJsonlText(text), options);
}

function exportSessionFileToMarkdown(filePath, outputPath, options = {}) {
  const parsed = readSessionFile(filePath, options);
  const title = options.title || deriveTitle(parsed.messages, parsed.meta);
  const markdown = buildMarkdown(parsed.messages, title, parsed.meta, options);
  const resolvedOutputPath = resolveOutputPath(outputPath, title);
  fs.mkdirSync(path.dirname(resolvedOutputPath), { recursive: true });
  fs.writeFileSync(resolvedOutputPath, markdown, 'utf8');
  return {
    ...parsed,
    title,
    outputPath: resolvedOutputPath,
    markdown,
    messageCount: parsed.messages.length,
  };
}

function exportSessionIdToMarkdown(sessionId, outputPath, options = {}) {
  const filePath = findSessionFileById(sessionId, options.sessionsRoot || DEFAULT_SESSIONS_ROOT);
  return exportSessionFileToMarkdown(filePath, outputPath, options);
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--session-id') args.sessionId = argv[++i];
    else if (token === '--input') args.input = argv[++i];
    else if (token === '--output') args.output = argv[++i];
    else if (token === '--sessions-root') args.sessionsRoot = argv[++i];
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${token}`);
  }
  return args;
}

function printHelp() {
  console.log(`Usage:\n  node codex_session_exporter.js --session-id <uuid> --output <file-or-directory>\n  node codex_session_exporter.js --input <session.jsonl> --output <file-or-directory>\n\nIf --output is a directory, the Markdown filename is derived from the Codex thread title.\nExports only user/assistant visible text. Tool calls and tool outputs are ignored.`);
}

function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }
  if (!args.output) throw new Error('--output is required');
  if (!args.sessionId && !args.input) throw new Error('Either --session-id or --input is required');

  const result = args.input
    ? exportSessionFileToMarkdown(args.input, args.output)
    : exportSessionIdToMarkdown(args.sessionId, args.output, { sessionsRoot: args.sessionsRoot });

  console.log(`Exported ${result.messageCount} messages to ${result.outputPath}`);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_SESSIONS_ROOT,
  DEFAULT_SESSION_INDEX_PATH,
  DEFAULT_SQLITE_STATE_PATH,
  FALLBACK_SQLITE_STATE_PATH,
  DEFAULT_GLOBAL_STATE_PATH,
  normalizeText,
  sanitizeFilename,
  extractTextDeep,
  toCalloutBody,
  normalizeMessageSequence,
  parseCodexJsonlLines,
  parseCodexJsonlText,
  readSessionTitleFromIndex,
  parseSessionIndexText,
  parseCodexGlobalState,
  loadCodexGlobalState,
  parseProjectlessThreadIds,
  loadProjectlessThreadIds,
  isSidebarSessionRow,
  listSessionsFromIndex,
  getSessionIndexTitleMap,
  listSessionsFromSqlite,
  listCodexSessions,
  formatSessionDate,
  formatSessionLabel,
  applySessionIndexTitle,
  deriveTitle,
  buildMarkdown,
  resolveOutputPath,
  findSessionFileById,
  readSessionFile,
  exportSessionFileToMarkdown,
  exportSessionIdToMarkdown,
};
