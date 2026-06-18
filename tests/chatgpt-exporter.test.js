#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, 'ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function makeElementStub() {
  return {
    style: {},
    appendChild() {},
    addEventListener() {},
    remove() {},
    click() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

const documentStub = {
  readyState: 'loading',
  title: 'ChatGPT',
  body: makeElementStub(),
  documentElement: makeElementStub(),
  scrollingElement: makeElementStub(),
  addEventListener() {},
  createElement() { return makeElementStub(); },
  getElementById() { return null; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
};

const context = {
  console,
  setTimeout() {},
  clearTimeout() {},
  Blob: function Blob() {},
  URL: { createObjectURL() { return 'blob:test'; }, revokeObjectURL() {} },
  Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
  window: { addEventListener() {}, dispatchEvent() {}, getComputedStyle() { return {}; } },
  document: documentStub,
  location: { pathname: '/c/test-conversation', href: 'https://chatgpt.com/c/test-conversation' },
  Event: function Event() {},
};
context.window.window = context.window;
context.window.document = documentStub;
context.window.location = context.location;
context.window.Node = context.Node;
context.window.Event = context.Event;
context.window.URL = context.URL;
context.window.Blob = context.Blob;
context.window.setTimeout = context.setTimeout;
context.window.clearTimeout = context.clearTimeout;
context.globalThis = context.window;
vm.createContext(context);
vm.runInContext(source, context, { filename: scriptPath });

const core = context.window.ChatGPTObsidianExporter;
assert(core, 'userscript should expose window.ChatGPTObsidianExporter for regression tests and manual verification');
assert.strictEqual(typeof core.parseMessagesFromConversationPayload, 'function');
assert.strictEqual(typeof core.buildMarkdownFromMessages, 'function');
assert.strictEqual(typeof core.collectExportMarkdown, 'function');
assert.strictEqual(typeof core.isPlausiblyCompleteMessageSequence, 'function');
assert.strictEqual(typeof core.mergeMessageSnapshots, 'function');
assert.strictEqual(typeof core.nextDomCollectionStableRounds, 'function');

function msg(id, role, content, create_time, parent) {
  return [id, {
    parent,
    message: {
      id,
      author: { role },
      create_time,
      status: 'finished_successfully',
      content: { parts: [content] },
      metadata: {},
    }
  }];
}

(function fallsBackToSortedMappingWhenCurrentChainIsIncomplete() {
  const payload = {
    current_node: 'a2',
    mapping: Object.fromEntries([
      msg('u1', 'user', 'first user prompt', 1, null),
      msg('a1', 'assistant', 'first assistant answer', 2, 'u1'),
      // Simulate a long-chat/partial-chain condition: current branch parent links
      // are available only for the tail, but the payload still contains older nodes.
      msg('u2', 'user', 'second user prompt', 3, null),
      msg('a2', 'assistant', 'second assistant answer', 4, 'u2'),
    ]),
  };

  const messages = JSON.parse(JSON.stringify(core.parseMessagesFromConversationPayload(payload)));
  assert.deepStrictEqual(messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepStrictEqual(messages.map(m => m.content), [
    'first user prompt',
    'first assistant answer',
    'second user prompt',
    'second assistant answer',
  ]);
})();

(function mergesAdjacentSameRoleMessagesBeforeRenderingCallouts() {
  const markdown = core.buildMarkdownFromMessages([
    { role: 'user', content: 'Question' },
    { role: 'assistant', content: 'Short assistant preface.' },
    { role: 'assistant', content: 'Long assistant answer.\n\n## Heading in answer\n\nTail paragraph.' },
  ], 'Test Chat');

  const assistantCallouts = (markdown.match(/^> \[!note\]\+ ChatGPT/gm) || []).length;
  assert.strictEqual(assistantCallouts, 1, markdown);
  assert(markdown.includes('> Short assistant preface.\n> \n> Long assistant answer.'), markdown);
  assert(markdown.includes('> ## Heading in answer'), markdown);
  assert(!markdown.split('\n').some(line => line.trim() && !line.startsWith('>') && !line.startsWith('# ') && !line.startsWith('- Export')), markdown);
})();


(function rendersCalloutsSafelyForObsidianMathComparisons() {
  const markdown = core.buildMarkdownFromMessages([
    {
      role: 'assistant',
      content: [
        '如果有 x<y，且不存在 z 使得',
        '',
        'x<z<y',
        '',
        '内联代码应保留：`Array<T>`。',
        '',
        '```js',
        'const html = "<div>";',
        '```',
      ].join('\n'),
    },
  ], 'Raw Angle Test');

  assert(markdown.includes('> 如果有 x&lt;y，且不存在 z 使得'), markdown);
  assert(markdown.includes('> x&lt;z&lt;y'), markdown);
  assert(markdown.includes('> 内联代码应保留：`Array<T>`。'), markdown);
  assert(markdown.includes('> const html = "<div>";'), markdown);
  assert(!markdown.split('\n').some(line => line === '>'), markdown);
})();


(function stopsDomCollectionAfterBottomAndStableMessages() {
  let stable = 0;
  stable = core.nextDomCollectionStableRounds('', '3|||first|||last', { atBottom: false }, stable);
  assert.strictEqual(stable, 0);
  stable = core.nextDomCollectionStableRounds('3|||first|||last', '3|||first|||last', { atBottom: true }, stable);
  assert.strictEqual(stable, 1);
  stable = core.nextDomCollectionStableRounds('3|||first|||last', '3|||first|||last', { atBottom: true }, stable);
  assert.strictEqual(stable, 2);
  stable = core.nextDomCollectionStableRounds('3|||first|||last', '4|||first|||new-last', { atBottom: true }, stable);
  assert.strictEqual(stable, 0);
})();


(function detectsApiResultStartingWithAssistantAsIncomplete() {
  assert.strictEqual(core.isPlausiblyCompleteMessageSequence([
    { role: 'assistant', content: 'orphan answer' },
    { role: 'user', content: 'follow-up' },
    { role: 'assistant', content: 'reply' },
  ]), false);
  assert.strictEqual(core.isPlausiblyCompleteMessageSequence([
    { role: 'user', content: 'first prompt' },
    { role: 'assistant', content: 'first answer' },
  ]), true);
})();


(function keepsUserMessagesWithNonFinishedStatus() {
  const payload = {
    current_node: 'a1',
    mapping: Object.fromEntries([
      msg('u1', 'user', 'initial prompt that should not be dropped', 1, null),
      msg('a1', 'assistant', 'answer to initial prompt', 2, 'u1'),
    ]),
  };
  payload.mapping.u1.message.status = 'submitted';
  const messages = JSON.parse(JSON.stringify(core.parseMessagesFromConversationPayload(payload)));
  assert.deepStrictEqual(messages.map(m => m.role), ['user', 'assistant']);
  assert.deepStrictEqual(messages.map(m => m.content), [
    'initial prompt that should not be dropped',
    'answer to initial prompt',
  ]);
})();


(function usesDomFallbackWithoutRestoringToBottomBeforeParsing() {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert(source.includes('await autoLoadFullConversation(setStatus, { restoreView: false });'));
  assert(source.includes('Parsing from the loaded top of the conversation'));
})();


(function mergesVirtualizedDomSnapshotsWithOverlap() {
  let acc = [];
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
  ]);
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
  ]);
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' },
    { role: 'assistant', content: 'a3' },
  ]);
  const plain = JSON.parse(JSON.stringify(acc));
  assert.deepStrictEqual(plain.map(m => m.role + ':' + m.content), [
    'user:u1', 'assistant:a1', 'user:u2', 'assistant:a2', 'user:u3', 'assistant:a3'
  ]);
})();


(function sortsAndDedupesVirtualizedSnapshotsByOrderKey() {
  let acc = [];
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'user', content: 'u3', orderKey: 30 },
    { role: 'assistant', content: 'a3', orderKey: 31 },
  ]);
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'user', content: 'u1', orderKey: 10 },
    { role: 'assistant', content: 'a1', orderKey: 11 },
    { role: 'user', content: 'u3', orderKey: 30 },
  ]);
  acc = core.mergeMessageSnapshots(acc, [
    { role: 'user', content: 'u2', orderKey: 20 },
    { role: 'assistant', content: 'a2', orderKey: 21 },
    { role: 'assistant', content: 'a3', orderKey: 31 },
  ]);
  const plain = JSON.parse(JSON.stringify(acc));
  assert.deepStrictEqual(plain.map(m => m.role + ':' + m.content), [
    'user:u1', 'assistant:a1', 'user:u2', 'assistant:a2', 'user:u3', 'assistant:a3'
  ]);
})();

console.log('chatgpt-exporter regression tests passed');
