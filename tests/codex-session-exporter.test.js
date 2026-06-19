#!/usr/bin/env node
'use strict';

const assert = require('assert');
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

console.log('codex-session-exporter regression tests passed');
