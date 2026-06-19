#!/usr/bin/env node
'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const exporter = require('../codex_session_exporter');

function line(type, payload, timestamp = '2026-06-19T00:00:00.000Z') {
  return JSON.stringify({ timestamp, type, payload });
}

(function parsesVisibleUserAndAssistantOnly() {
  const text = [
    line('session_meta', { id: 'session-1', cwd: '/tmp/work', originator: 'Codex Desktop', timestamp: '2026-06-19T00:00:00.000Z' }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\n\nInternal context that should not export.' }] }),
    line('event_msg', { type: 'user_message', message: '真实用户问题 x<y', images: [] }),
    line('response_item', { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"secret"}' }),
    line('response_item', { type: 'function_call_output', output: 'tool output should not export' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '第一段回答' }], phase: 'commentary' }),
    line('event_msg', { type: 'agent_message', message: 'duplicate visible assistant event' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '第二段回答' }], phase: 'final_answer' }),
  ].join('\n');

  const parsed = exporter.parseCodexJsonlText(text);
  assert.strictEqual(parsed.meta.id, 'session-1');
  assert.strictEqual(parsed.meta.cwd, '/tmp/work');
  assert.deepStrictEqual(parsed.messages.map(m => m.role), ['user', 'assistant']);
  assert.strictEqual(parsed.messages[0].content, '真实用户问题 x<y');
  assert.strictEqual(parsed.messages[1].content, '第一段回答\n\n第二段回答');
  assert(!parsed.messages.some(m => m.content.includes('tool output')));
  assert(!parsed.messages.some(m => m.content.includes('AGENTS.md')));
})();

(function buildsObsidianCalloutMarkdown() {
  const markdown = exporter.buildMarkdown([
    { role: 'user', content: '问题 x<y' },
    { role: 'assistant', content: '回答 x<z<y\n\n`Array<T>` 保持原样' },
  ], 'Test Codex', { id: 'session-1', cwd: '/tmp/work' }, { exportTime: '2026-06-19 08:00' });

  assert(markdown.startsWith('# Test Codex\n\n- Exported from Codex\n- Export time: 2026-06-19 08:00'));
  assert(markdown.includes('- Session ID: session-1'));
  assert(markdown.includes('> [!question]+ User'));
  assert(markdown.includes('> [!note]+ Codex'));
  assert(markdown.includes('> 问题 x&lt;y'));
  assert(markdown.includes('> 回答 x&lt;z&lt;y'));
  assert(markdown.includes('> `Array<T>` 保持原样'));
  assert(!markdown.includes('function_call'));
})();

(function derivesSafeTitleFromFirstUserMessage() {
  const title = exporter.deriveTitle([
    { role: 'user', content: '# A/B: C? D* E\nmore' },
  ], {});
  assert.strictEqual(title, 'A B C D E');
})();

(function prefersThreadNameFromSessionIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-session-exporter-'));
  const indexPath = path.join(dir, 'session_index.jsonl');
  fs.writeFileSync(indexPath, [
    JSON.stringify({ id: 'session-1', thread_name: '旧标题', updated_at: '2026-06-18T00:00:00Z' }),
    JSON.stringify({ id: 'session-1', thread_name: '评估正刊故事线', updated_at: '2026-06-19T00:00:00Z' }),
  ].join('\n'), 'utf8');

  const parsed = exporter.parseCodexJsonlText([
    line('session_meta', { id: 'session-1', cwd: '/tmp/work' }),
    line('event_msg', { type: 'user_message', message: '第一个很长的问题开头' }),
  ].join('\n'));
  exporter.applySessionIndexTitle(parsed, { sessionIndexPath: indexPath });

  assert.strictEqual(parsed.meta.title, '评估正刊故事线');
  assert.strictEqual(exporter.deriveTitle(parsed.messages, parsed.meta), '评估正刊故事线');
})();

(function writesTitleNamedMarkdownWhenOutputIsDirectory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-session-exporter-'));
  const inputPath = path.join(dir, 'rollout-session-1.jsonl');
  const indexPath = path.join(dir, 'session_index.jsonl');
  fs.writeFileSync(indexPath, JSON.stringify({
    id: 'session-1',
    thread_name: '评估正刊故事线',
    updated_at: '2026-06-19T00:00:00Z',
  }) + '\n', 'utf8');
  fs.writeFileSync(inputPath, [
    line('session_meta', { id: 'session-1', cwd: '/tmp/work' }),
    line('event_msg', { type: 'user_message', message: '第一个很长的问题开头' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '回答' }] }),
  ].join('\n'), 'utf8');

  const result = exporter.exportSessionFileToMarkdown(inputPath, dir, { sessionIndexPath: indexPath, exportTime: 'now' });

  assert.strictEqual(path.basename(result.outputPath), '评估正刊故事线.md');
  assert(fs.existsSync(result.outputPath));
  assert(fs.readFileSync(result.outputPath, 'utf8').startsWith('# 评估正刊故事线\n'));
})();

(function parsesSessionIndexAndBuildsRecentMenuItems() {
  const sessions = exporter.parseSessionIndexText([
    JSON.stringify({ id: 'a', thread_name: 'old title', updated_at: '2026-06-18T00:00:00Z' }),
    JSON.stringify({ id: 'a', thread_name: 'new title', updated_at: '2026-06-19T00:00:00Z' }),
    JSON.stringify({ id: 'b', thread_name: 'second', updated_at: '2026-06-17T00:00:00Z' }),
  ].join('\n'));
  assert.deepStrictEqual(sessions.map(s => `${s.id}:${s.title}`), ['a:new title', 'b:second']);
})();

(function filtersSqliteRowsToSidebarUserSessions() {
  assert.strictEqual(exporter.isSidebarSessionRow({
    id: 'real-user',
    source: 'vscode',
    thread_source: 'user',
    archived: 0,
  }, { includeArchived: false }), true);

  assert.strictEqual(exporter.isSidebarSessionRow({
    id: 'real-empty-source',
    source: 'vscode',
    thread_source: '',
    archived: 0,
  }, { includeArchived: false }), true);

  assert.strictEqual(exporter.isSidebarSessionRow({
    id: 'archived',
    source: 'vscode',
    thread_source: 'user',
    archived: 1,
  }, { includeArchived: false }), false);

  assert.strictEqual(exporter.isSidebarSessionRow({
    id: 'guardian',
    source: '{"subagent":{"other":"guardian"}}',
    thread_source: 'subagent',
    archived: 0,
  }, { includeArchived: false }), false);

  assert.strictEqual(exporter.isSidebarSessionRow({
    id: 'exec-probe',
    source: 'exec',
    thread_source: '',
    archived: 0,
  }, { includeArchived: false }), false);
})();

(function readsProjectlessThreadIdsFromGlobalState() {
  const ids = exporter.parseProjectlessThreadIds(JSON.stringify({
    'projectless-thread-ids': ['top-level', 123, '', null],
  }));
  assert(ids.has('top-level'));
  assert(ids.has('123'));
  assert(!ids.has(''));
})();

(function parsesSidebarStateFromGlobalState() {
  const state = exporter.parseCodexGlobalState(JSON.stringify({
    'projectless-thread-ids': ['solo'],
    'pinned-thread-ids': ['pinned-solo'],
    'pinned-project-ids': ['/repo/Pinned'],
    'project-order': ['/repo/Regular', '/repo/Pinned'],
  }));

  assert(state.projectlessThreadIds.has('solo'));
  assert.deepStrictEqual(state.pinnedThreadIds, ['pinned-solo']);
  assert.deepStrictEqual(state.pinnedProjectIds, ['/repo/Pinned']);
  assert.deepStrictEqual(state.projectOrder, ['/repo/Regular', '/repo/Pinned']);
})();

(function listCodexSessionsUsesFullTitleIndexDespiteRecentLimit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-session-exporter-'));
  const sqlitePath = path.join(dir, 'state.sqlite');
  const indexPath = path.join(dir, 'session_index.jsonl');

  childProcess.execFileSync('sqlite3', [sqlitePath, `
    create table threads (
      id text,
      title text,
      updated_at integer,
      updated_at_ms integer,
      archived integer,
      rollout_path text,
      cwd text,
      source text,
      thread_source text
    );
    insert into threads values
      ('recent', '这是一个很长的问题开头，不能作为好标题？', 200, 200000, 0, '', '/repo/A', 'vscode', 'user'),
      ('older', '旧 sqlite 长问题标题？', 100, 100000, 0, '', '/repo/A', 'vscode', 'user');
  `]);

  fs.writeFileSync(indexPath, [
    JSON.stringify({ id: 'recent', thread_name: '最近标题', updated_at: '2026-06-19T00:00:00Z' }),
    JSON.stringify({ id: 'older', thread_name: '人工整理旧标题', updated_at: '2026-06-18T00:00:00Z' }),
  ].join('\n'), 'utf8');

  const sessions = exporter.listCodexSessions({
    sqlitePath,
    sessionIndexPath: indexPath,
    globalStatePath: false,
    includeArchived: false,
    limit: 2,
  });

  assert.deepStrictEqual(sessions.map(s => `${s.id}:${s.titleSource}:${s.title}`), [
    'recent:index:最近标题',
    'older:index:人工整理旧标题',
  ]);
})();

(function tuiHelpersAvoidOverwritingExistingMarkdown() {
  const tui = require('../exportcodex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exportcodex-'));
  fs.writeFileSync(path.join(dir, '标题.md'), 'old', 'utf8');
  assert.strictEqual(path.basename(tui.uniqueMarkdownPath(dir, '标题')), '标题 (1).md');
  assert.strictEqual(tui.normalizeInputPath('/Users/zwx/Library/Mobile\\ Documents/iCloud\\~md\\~obsidian'), '/Users/zwx/Library/Mobile Documents/iCloud~md~obsidian');
  assert.strictEqual(tui.normalizeInputPath('~/Desktop/Test\\ Folder'), path.join(os.homedir(), 'Desktop/Test Folder'));
  assert.strictEqual(tui.resolveOutputTarget('/tmp/out.md', '标题').outputPath, '/tmp/out.md');
  assert.strictEqual(tui.resolveOutputTarget('/tmp/export-dir', '标题').outputPath, '/tmp/export-dir/标题.md');
  assert.strictEqual(tui.trimOneLine('a\n  b', 10), 'a b');
  assert.strictEqual(tui.projectTitle('/Users/zwx/Programming/ChatExporter'), 'ChatExporter');
  assert.strictEqual(tui.sessionDisplayTitle({ id: 'abc123456', title: '短标题', titleSource: 'sqlite' }), '短标题');
  assert.strictEqual(tui.sessionDisplayTitle({ id: 'abc123456', title: '这是一个很长很长的问题开头，它不是人工整理的标题而是用户第一句话？', titleSource: 'sqlite' }), '这是一个很长很长的问题开头，它不是人工整理的标题而是用户第一句话？');
  assert.strictEqual(tui.sessionDisplayTitle({ id: 'abc123456', title: '评估正刊故事线', titleSource: 'index' }), '评估正刊故事线');
  assert.strictEqual(tui.keyActionFromChunk(Buffer.from('\x1b[B')), 'down');
  assert.strictEqual(tui.keyActionFromChunk(Buffer.from('\x1b[A')), 'up');
  assert.strictEqual(tui.keyActionFromChunk(Buffer.from('\x1b[<65;10;10M')), 'down');
  assert.strictEqual(tui.keyActionFromChunk(Buffer.from('\x1b[<64;10;10M')), 'up');
  assert.deepStrictEqual(tui.keyActionsFromChunk(Buffer.from('\x1b[B\x1b[B')), ['down', 'down']);
})();

(function tuiStylesProjectsDimAndSessionsBold() {
  const tui = require('../exportcodex');
  const projectLine = tui.rowText({ kind: 'project', label: 'Project' }, 80);
  const sessionLine = tui.rowText({ kind: 'session', label: 'Session', topLevel: false }, 80);
  const topLevelLine = tui.rowText({ kind: 'session', label: 'Top', topLevel: true }, 80);

  assert(projectLine.includes('\x1b[2mProject\x1b[0m'));
  assert(!projectLine.includes('\x1b[1mProject'));
  assert(sessionLine.includes('\x1b[1mSession\x1b[0m'));
  assert(topLevelLine.includes('\x1b[1mTop\x1b[0m'));
})();

(function tuiMenuKeepsProjectlessSessionsTopLevelAndFiltersRows() {
  const tui = require('../exportcodex');
  const rows = tui.buildMenuItemsFromSessions('recent', [
    { id: 'p1', title: '项目会话 1', titleSource: 'index', cwd: '/repo/A', isProjectless: false },
    { id: 'solo', title: '非项目会话', titleSource: 'index', cwd: '/Users/zwx/Documents/Codex/2026-06-18/generated', isProjectless: true },
    { id: 'p2', title: '项目会话 2', titleSource: 'index', cwd: '/repo/A', isProjectless: false },
  ]);

  assert.deepStrictEqual(rows.slice(0, 5).map(row => `${row.kind}:${row.label}`), [
    'project:A',
    'session:项目会话 1',
    'session:非项目会话',
    'project:A',
    'session:项目会话 2',
  ]);
  assert.strictEqual(rows[1].topLevel, false);
  assert.strictEqual(rows[2].topLevel, true);
  assert.deepStrictEqual(rows.slice(-2).map(row => row.kind), ['more', 'exit']);
  const selectable = tui.selectableIndexes(rows);
  assert(selectable.length > 0);
  assert(selectable.every(index => rows[index].kind !== 'project' && rows[index].kind !== 'spacer'));
  const viewport = tui.computeViewport(rows, selectable[selectable.length - 1], 0, 12, '');
  assert(viewport.scrollTop > 0, 'viewport should scroll down to reveal selected bottom action');
  assert(viewport.showBottomEllipsis === false, 'selected final item should not have hidden rows below');
})();

(function moreMenuMatchesSidebarProjectGroupingOrder() {
  const tui = require('../exportcodex');
  const sessions = [
    { id: 'solo-new', title: '非项目新', titleSource: 'index', cwd: '/generated/new', isProjectless: true, updatedAtMs: 900 },
    { id: 'regular-new', title: '普通项目新', titleSource: 'index', cwd: '/repo/Regular', isProjectless: false, updatedAtMs: 800 },
    { id: 'stale-project', title: '旧归档残留项目', titleSource: 'index', cwd: '/repo/Stale', isProjectless: false, updatedAtMs: 700 },
    { id: 'pinned-project-session', title: '置顶项目会话', titleSource: 'index', cwd: '/repo/Pinned', isProjectless: false, updatedAtMs: 100 },
    { id: 'regular-old', title: '普通项目旧', titleSource: 'index', cwd: '/repo/Regular', isProjectless: false, updatedAtMs: 50 },
    { id: 'pinned-solo', title: '置顶非项目', titleSource: 'index', cwd: '/generated/pinned', isProjectless: true, updatedAtMs: 10 },
    { id: 'documents-codex', title: 'Documents Codex 非项目', titleSource: 'index', cwd: '/Users/zwx/Documents/Codex/2026-06-05/codex-prompt', isProjectless: false, updatedAtMs: 5 },
  ];

  const rows = tui.buildMenuItemsFromSessions('all', sessions, {
    pinnedProjectIds: ['/repo/Pinned'],
    pinnedThreadIds: ['pinned-solo'],
    projectOrder: ['/repo/Regular', '/repo/Pinned'],
  });

  assert.deepStrictEqual(rows.slice(0, 8).map(row => `${row.kind}:${row.label}`), [
    'project:Pinned',
    'session:置顶项目会话',
    'session:置顶非项目',
    'project:Regular',
    'session:普通项目新',
    'session:普通项目旧',
    'session:非项目新',
    'session:Documents Codex 非项目',
  ]);
  assert(!rows.some(row => row.label === '旧归档残留项目'));
})();

(function viewportKeepsProjectHeaderAboveSelectedSessionWhenPossible() {
  const tui = require('../exportcodex');
  const rows = [
    { kind: 'project', label: 'Project' },
    { kind: 'session', label: 'Session', topLevel: false },
    { kind: 'session', label: 'Second', topLevel: false },
    { kind: 'session', label: 'Third', topLevel: false },
  ];
  const viewport = tui.computeViewport(rows, 1, 1, 20, '');
  assert.strictEqual(viewport.scrollTop, 0);
  assert.strictEqual(viewport.visibleItems[0].kind, 'project');
})();

console.log('codex-session-exporter regression tests passed');
