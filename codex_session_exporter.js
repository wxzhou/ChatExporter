#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_SESSIONS_ROOT = path.join(os.homedir(), '.codex', 'sessions');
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

function deriveTitle(messages, meta = {}) {
  const firstUser = (messages || []).find(m => m.role === 'user' && m.content);
  const base = firstUser
    ? firstUser.content.split('\n').find(Boolean) || firstUser.content
    : meta.id
      ? `Codex Session ${meta.id}`
      : DEFAULT_TITLE;

  return sanitizeFilename(base.replace(/^#+\s*/, ''), 80);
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

function readSessionFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  return parseCodexJsonlText(text);
}

function exportSessionFileToMarkdown(filePath, outputPath, options = {}) {
  const parsed = readSessionFile(filePath);
  const title = options.title || deriveTitle(parsed.messages, parsed.meta);
  const markdown = buildMarkdown(parsed.messages, title, parsed.meta, options);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, markdown, 'utf8');
  return {
    ...parsed,
    title,
    outputPath,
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
  console.log(`Usage:\n  node codex_session_exporter.js --session-id <uuid> --output <file.md>\n  node codex_session_exporter.js --input <session.jsonl> --output <file.md>\n\nExports only user/assistant visible text. Tool calls and tool outputs are ignored.`);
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
  normalizeText,
  sanitizeFilename,
  extractTextDeep,
  toCalloutBody,
  normalizeMessageSequence,
  parseCodexJsonlLines,
  parseCodexJsonlText,
  deriveTitle,
  buildMarkdown,
  findSessionFileById,
  readSessionFile,
  exportSessionFileToMarkdown,
  exportSessionIdToMarkdown,
};
