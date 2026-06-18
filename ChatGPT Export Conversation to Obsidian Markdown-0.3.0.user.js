// ==UserScript==
// @name         ChatGPT Export Conversation to Obsidian Markdown
// @namespace    http://tampermonkey.net/
// @version      0.3.9
// @description  Export the currently opened ChatGPT conversation to Obsidian-friendly Markdown, auto-scroll upward to load long chats, and include visible canvas docs when possible.
// @author       OpenAI
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /******************************************************************
   * Config
   ******************************************************************/
  const CONFIG = {
    buttonId: 'tm-export-markdown-btn',
    panelId: 'tm-export-markdown-panel',
    autoScrollStepPx: 1400,
    autoScrollDelayMs: 800,
    autoScrollStableRounds: 5,
    maxAutoScrollRounds: 160,
    filenameMaxLen: 120,
    apiRetryCount: 1,
    apiRetryDelayMs: 900,
    apiTimeoutMs: 12000,
    debug: false,
  };

  function log(...args) {
    if (CONFIG.debug) console.log('[TM Export]', ...args);
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function getConversationIdFromUrl() {
    const m = location.pathname.match(/\/(?:c|chat)\/([^/?#]+)/);
    return m ? m[1] : '';
  }

  function sanitizeFilename(name) {
    return (name || 'chatgpt-conversation')
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, CONFIG.filenameMaxLen);
  }

  function downloadText(filename, text) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /******************************************************************
   * Title detection
   ******************************************************************/
  function getConversationTitle() {
    // 1) Prefer current selected item in the left sidebar
    const sidebarSelectors = [
      'nav a[aria-current="page"]',
      'aside a[aria-current="page"]',
      'a[aria-current="page"]',
      'nav a[href*="/c/"][class*="current"]',
      'aside a[href*="/c/"][class*="current"]',
    ];

    for (const selector of sidebarSelectors) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const text = (el.innerText || el.textContent || '').trim();
      if (text && text.length < 200) {
        return text;
      }
    }

    // 2) Fallback: link whose href matches current path
    const currentPath = location.pathname;
    const links = Array.from(document.querySelectorAll('a[href]'));

    for (const el of links) {
      const href = el.getAttribute('href') || '';
      if (!href) continue;

      if (
        (href === currentPath || href.endsWith(currentPath)) &&
        (href.includes('/c/') || href.includes('/chat/'))
      ) {
        const text = (el.innerText || el.textContent || '').trim();
        if (text && text.length < 200) {
          return text;
        }
      }
    }

    // 3) Fallback: page title
    const pageTitle = (document.title || '')
      .replace(/\s*[-|｜]\s*ChatGPT\s*$/i, '')
      .trim();

    if (pageTitle && !/^chatgpt$/i.test(pageTitle) && pageTitle.length < 200) {
      return pageTitle;
    }

    // 4) Fallback: conversation id from URL
    const m = location.pathname.match(/\/(?:c|chat)\/([^/?#]+)/);
    if (m) return `chatgpt-conversation-${m[1]}`;

    return 'chatgpt-conversation';
  }

  /******************************************************************
   * DOM helpers
   ******************************************************************/
  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 10 && rect.height > 10;
  }

  function normalizeText(text) {
    return String(text || '')
      .replace(/\u00A0/g, ' ')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function getTextPreserveLines(el) {
    if (!el) return '';
    return normalizeText(el.innerText || el.textContent || '');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /******************************************************************
   * Markdown conversion
   ******************************************************************/
  function tableToMarkdown(table) {
    const rows = Array.from(table.querySelectorAll('tr'));
    if (!rows.length) return '';

    const matrix = rows.map(tr =>
      Array.from(tr.children).map(td =>
        normalizeText(td.innerText || td.textContent || '').replace(/\n/g, '<br>')
      )
    );

    const maxCols = Math.max(...matrix.map(r => r.length), 0);
    const normalized = matrix.map(r => {
      const row = r.slice();
      while (row.length < maxCols) row.push('');
      return row;
    });

    if (!normalized.length) return '';

    const header = normalized[0];
    const sep = header.map(() => '---');

    const lines = [];
    lines.push(`| ${header.join(' | ')} |`);
    lines.push(`| ${sep.join(' | ')} |`);
    for (let i = 1; i < normalized.length; i++) {
      lines.push(`| ${normalized[i].join(' | ')} |`);
    }

    return '\n\n' + lines.join('\n') + '\n\n';
  }

  function nodeToMarkdown(node, indent = '') {
    if (!node) return '';

    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || '';
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const tag = node.tagName.toLowerCase();
    const style = window.getComputedStyle(node);

    if (style.display === 'none' || style.visibility === 'hidden') {
      return '';
    }

    // Skip obvious UI controls
    if (
      node.matches?.('button, svg, textarea, input, select') ||
      node.getAttribute('role') === 'button' ||
      /copy|edit|retry|regenerate|share/i.test(node.getAttribute('aria-label') || '')
    ) {
      return '';
    }

    if (tag === 'pre') {
      const codeEl = node.querySelector('code');
      const code = codeEl ? codeEl.innerText : node.innerText;
      const langClass =
        codeEl?.className
          ?.split(/\s+/)
          .find(c => c.startsWith('language-'))
          ?.replace('language-', '') || '';
      return `\n\n\`\`\`${langClass}\n${String(code || '').replace(/\n$/, '')}\n\`\`\`\n\n`;
    }

    if (tag === 'code') {
      if (node.closest('pre')) return '';
      return '`' + (node.textContent || '') + '`';
    }

    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n---\n\n';

    if (tag === 'p') {
      const content = Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('');
      return content.trim() ? `\n\n${content.trim()}\n\n` : '';
    }

    if (tag === 'strong' || tag === 'b') {
      return `**${Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('')}**`;
    }

    if (tag === 'em' || tag === 'i') {
      return `*${Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('')}*`;
    }

    if (tag === 'a') {
      const href = node.getAttribute('href') || '';
      const text = Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('').trim() || href;
      return href ? `[${text}](${href})` : text;
    }

    if (tag === 'img') {
      const alt = node.getAttribute('alt') || 'image';
      const src = node.getAttribute('src') || '';
      return src ? `![${alt}](${src})` : `![${alt}]()`;
    }

    if (tag === 'ul') {
      let out = '\n';
      for (const li of Array.from(node.children).filter(el => el.tagName?.toLowerCase() === 'li')) {
        const liText = nodeToMarkdown(li, indent + '  ').trim();
        out += `${indent}- ${liText}\n`;
      }
      return out + '\n';
    }

    if (tag === 'ol') {
      let out = '\n';
      let i = 1;
      for (const li of Array.from(node.children).filter(el => el.tagName?.toLowerCase() === 'li')) {
        const liText = nodeToMarkdown(li, indent + '   ').trim();
        out += `${indent}${i}. ${liText}\n`;
        i++;
      }
      return out + '\n';
    }

    if (tag === 'li') {
      return Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('').trim();
    }

    if (tag === 'blockquote') {
      const text = Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('');
      return '\n' + text.split('\n').map(line => line.trim() ? `> ${line}` : '>').join('\n') + '\n\n';
    }

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const content = Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('').trim();
      return `\n\n${'#'.repeat(level)} ${content}\n\n`;
    }

    if (tag === 'table') {
      return tableToMarkdown(node);
    }

    return Array.from(node.childNodes).map(child => nodeToMarkdown(child, indent)).join('');
  }

  /******************************************************************
   * Scroll / load all messages
   ******************************************************************/
  function getScrollableContainer() {
    const roots = [
      document.scrollingElement,
      document.documentElement,
      document.body,
      document.querySelector('main'),
      document.querySelector('[role="main"]'),
      ...Array.from(document.querySelectorAll('main, [role="main"], [class*="scroll"], [class*="overflow"], div')),
    ].filter(Boolean);

    const unique = Array.from(new Set(roots));
    let best = null;
    let bestScore = -Infinity;

    for (const el of unique) {
      const delta = (el.scrollHeight || 0) - (el.clientHeight || 0);
      if (delta < 80) continue;

      let rect = { width: window.innerWidth, height: window.innerHeight };
      try {
        rect = el.getBoundingClientRect();
      } catch (e) {}

      const style = window.getComputedStyle(el);
      const overflowBonus = /(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`) ? 2000 : 0;
      const roleBonus = el.matches?.('main, [role="main"]') ? 1500 : 0;
      const messageBonus = el.querySelector?.('[data-message-author-role], [data-testid^="conversation-turn-"]') ? 5000 : 0;
      const viewportBonus = rect.height > window.innerHeight * 0.45 && rect.width > window.innerWidth * 0.45 ? 1000 : 0;
      const score = delta + overflowBonus + roleBonus + messageBonus + viewportBonus;

      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }

    return best || document.scrollingElement || document.documentElement || document.body;
  }

  function getConversationDomSignature() {
    const roleNodes = Array.from(document.querySelectorAll('[data-message-author-role]'));
    const turnNodes = Array.from(document.querySelectorAll('[data-testid^="conversation-turn-"]'));
    const firstRole = roleNodes[0]?.getAttribute('data-message-author-role') || '';
    const firstText = normalizeText(roleNodes[0]?.innerText || roleNodes[0]?.textContent || '').slice(0, 160);
    return [roleNodes.length, turnNodes.length, firstRole, firstText].join('|||');
  }

  async function autoLoadFullConversation(setStatus, options = {}) {
    const restoreView = options.restoreView !== false;
    const scroller = getScrollableContainer();
    if (!scroller) return;

    let previousSignature = '';
    let previousTop = -1;
    let stableRounds = 0;

    scroller.scrollTop = scroller.scrollHeight;
    await sleep(500);

    for (let round = 1; round <= CONFIG.maxAutoScrollRounds; round++) {
      setStatus(`Loading full conversation... (${round}/${CONFIG.maxAutoScrollRounds})`);

      const beforeTop = scroller.scrollTop;
      scroller.scrollTop = Math.max(0, beforeTop - CONFIG.autoScrollStepPx);
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      window.dispatchEvent(new Event('scroll'));

      // ChatGPT often virtualizes long conversations. Nudge all plausible
      // scroll surfaces upward too, so we do not depend on one guessed container.
      for (const el of Array.from(document.querySelectorAll('main, [role="main"], [class*="scroll"], [class*="overflow"], div'))) {
        try {
          if ((el.scrollHeight || 0) - (el.clientHeight || 0) > 80) {
            el.scrollTop = Math.max(0, el.scrollTop - CONFIG.autoScrollStepPx);
            el.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
        } catch (e) {}
      }

      await sleep(CONFIG.autoScrollDelayMs);

      const topNow = scroller.scrollTop;
      const signature = getConversationDomSignature();
      const unchanged = signature === previousSignature && Math.abs(topNow - previousTop) < 4;
      if (unchanged) stableRounds++;
      else stableRounds = 0;

      previousSignature = signature;
      previousTop = topNow;

      log({ round, topNow, stableRounds, signature });

      if (stableRounds >= CONFIG.autoScrollStableRounds && topNow === 0) {
        break;
      }
    }

    if (restoreView) {
      setStatus('Restoring view...');
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(300);
    } else {
      setStatus('Parsing from the loaded top of the conversation...');
      await sleep(300);
    }
  }

  function scrollAllConversationSurfaces(delta) {
    const changed = [];
    const primary = getScrollableContainer();
    const candidates = [
      primary,
      document.scrollingElement,
      document.documentElement,
      document.body,
      ...Array.from(document.querySelectorAll('main, [role="main"], [class*="scroll"], [class*="overflow"], div')),
    ].filter(Boolean);
    let primaryMoved = false;

    for (const el of Array.from(new Set(candidates))) {
      try {
        const maxTop = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
        if (maxTop < 80) continue;
        const before = el.scrollTop || 0;
        const after = Math.max(0, Math.min(maxTop, before + delta));
        if (Math.abs(after - before) < 2) continue;
        el.scrollTop = after;
        el.dispatchEvent(new Event('scroll', { bubbles: true }));
        changed.push({ el, before, after, maxTop });
        if (el === primary) primaryMoved = true;
      } catch (e) {}
    }

    window.dispatchEvent(new Event('scroll'));
    return {
      changed,
      primaryMoved,
      primaryAtBottom: getScrollPosition(primary).atBottom,
    };
  }

  function getScrollPosition(el) {
    if (!el) return { top: 0, maxTop: 0, atBottom: true };

    const maxTop = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
    let top = Number(el.scrollTop || 0);

    if (el === document.scrollingElement || el === document.documentElement || el === document.body) {
      top = Math.max(
        top,
        Number(window.scrollY || window.pageYOffset || 0),
        Number(document.documentElement?.scrollTop || 0),
        Number(document.body?.scrollTop || 0)
      );
    }

    return {
      top,
      maxTop,
      atBottom: maxTop <= 8 || top >= maxTop - 8,
    };
  }

  function getPrimaryScrollState() {
    return getScrollPosition(getScrollableContainer());
  }

  function nextDomCollectionStableRounds(previousKey, currentKey, scrollState, stableRounds) {
    const noNewMessages = Boolean(currentKey) && currentKey === previousKey;
    const reachedBottom = Boolean(scrollState?.atBottom);
    return noNewMessages && reachedBottom ? stableRounds + 1 : 0;
  }

  async function collectDomMessagesAcrossScroll(setStatus) {
    let collected = [];
    let stableRounds = 0;
    let previousCollectedKey = '';
    let previousScrollReachedEnd = false;

    for (let round = 1; round <= CONFIG.maxAutoScrollRounds; round++) {
      setStatus(`Collecting loaded conversation windows... (${round}/${CONFIG.maxAutoScrollRounds})`);

      const snapshot = extractCurrentDomMessages();
      collected = mergeMessageSnapshots(collected, snapshot);

      const currentCollectedKey = [
        collected.length,
        messageKey(collected[0] || {}),
        messageKey(collected[collected.length - 1] || {}),
      ].join('|||');

      const scrollState = getPrimaryScrollState();
      stableRounds = nextDomCollectionStableRounds(
        previousCollectedKey,
        currentCollectedKey,
        { atBottom: scrollState.atBottom || previousScrollReachedEnd },
        stableRounds
      );
      previousCollectedKey = currentCollectedKey;

      if (stableRounds >= CONFIG.autoScrollStableRounds) {
        break;
      }

      const scrollResult = scrollAllConversationSurfaces(CONFIG.autoScrollStepPx);
      previousScrollReachedEnd = Boolean(scrollResult.primaryAtBottom || !scrollResult.primaryMoved);
      await sleep(CONFIG.autoScrollDelayMs);
    }

    // Capture the final viewport after the last downward scroll.
    collected = mergeMessageSnapshots(collected, extractCurrentDomMessages());
    return dedupeMessages(collected).filter(m => m.content && m.content.trim());
  }

  /******************************************************************
   * Message extraction
   ******************************************************************/
  function extractTextDeep(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
      return value.map(v => extractTextDeep(v)).filter(Boolean).join('\n');
    }
    if (typeof value === 'object') {
      // Common response blocks in newer ChatGPT payloads.
      if (typeof value.text === 'string') return value.text;
      if (typeof value.content === 'string') return value.content;
      if (typeof value.body === 'string') return value.body;
      if (typeof value.value === 'string') return value.value;
      if (value.parts) return extractTextDeep(value.parts);
      if (value.items) return extractTextDeep(value.items);
      if (value.children) return extractTextDeep(value.children);

      // Fallback: recursively scan plain object fields so we don't miss
      // assistant payload shapes like { content: [{ text: "..." }] }.
      const segments = [];
      for (const [k, v] of Object.entries(value)) {
        if (k === 'metadata' || k === 'annotations' || k === 'citations') continue;
        const nested = extractTextDeep(v);
        if (nested) segments.push(nested);
      }
      return segments.join('\n');
    }
    return '';
  }

  function extractApiMessageContent(message) {
    if (!message) return '';
    const content = message.content || {};
    let text = '';

    if (Array.isArray(content.parts)) {
      text = extractTextDeep(content.parts);
    } else if (content.text != null) {
      text = extractTextDeep(content.text);
    } else if (content.result != null) {
      text = extractTextDeep(content.result);
    } else {
      text = extractTextDeep(content);
    }

    text = normalizeText(text);

    // Remove accidental duplication from deep recursive extraction.
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    const compact = [];
    for (const line of lines) {
      if (compact.length && compact[compact.length - 1] === line) continue;
      compact.push(line);
    }

    return normalizeText(compact.join('\n'));
  }

  function shouldIncludeConversationMessage(message) {
    if (!message) return false;

    const role = message?.author?.role;
    if (role !== 'user' && role !== 'assistant') {
      return false;
    }

    // User messages can have statuses such as "submitted" in backend payloads,
    // especially near the beginning of older or long conversations. If they
    // contain text, keep them; otherwise the export may begin with the
    // assistant answer and look truncated.
    if (role === 'user') {
      return true;
    }

    const status = message?.status || '';
    if (
      status &&
      status !== 'finished_successfully' &&
      status !== 'finished'
    ) {
      return false;
    }

    const metadata = message.metadata || {};
    if (
      metadata.is_visually_hidden_from_conversation ||
      metadata.is_hidden ||
      metadata.hidden
    ) {
      return false;
    }

    return true;
  }

  function messageRowsFromMapping(mapping) {
    const rows = [];

    for (const [id, node] of Object.entries(mapping || {})) {
      const message = node?.message;
      if (!shouldIncludeConversationMessage(message)) continue;

      const content = extractApiMessageContent(message);
      if (!content) continue;

      rows.push({
        id,
        role: message.author.role,
        content,
        createTime: Number(message.create_time || 0),
      });
    }

    return rows;
  }

  function normalizeMessageSequence(messages) {
    const out = [];

    for (const m of messages || []) {
      if (!m?.content) continue;
      const content = normalizeText(m.content);
      if (!content) continue;

      const last = out[out.length - 1];
      if (last && last.role === m.role) {
        last.content = normalizeText(`${last.content}\n\n${content}`);
      } else {
        out.push({ role: m.role, content });
      }
    }

    return out;
  }

  function messageKey(message) {
    return `${message?.role || ''}|||${normalizeText(message?.content || '')}`;
  }

  function normalizeMessageForMerge(message) {
    const normalized = {
      role: message?.role,
      content: normalizeText(message?.content || ''),
    };
    const order = Number(message?.orderKey);
    if (Number.isFinite(order)) normalized.orderKey = order;
    return normalized;
  }

  function mergeMessageSnapshots(accumulated, snapshot) {
    const acc = (accumulated || [])
      .map(normalizeMessageForMerge)
      .filter(m => m.role && m.content);
    const next = (snapshot || [])
      .map(normalizeMessageForMerge)
      .filter(m => m.role && m.content);

    if (!acc.length) return next;
    if (!next.length) return acc;

    const combined = acc.concat(next);
    const hasOrderKeys = combined.some(m => Number.isFinite(m.orderKey));

    if (hasOrderKeys) {
      const byKey = new Map();
      for (const m of combined) {
        const key = Number.isFinite(m.orderKey)
          ? `order:${m.orderKey}`
          : `content:${messageKey(m)}`;
        const existing = byKey.get(key);
        if (!existing || m.content.length > existing.content.length) {
          byKey.set(key, m);
        }
      }

      return Array.from(byKey.values()).sort((a, b) => {
        const ao = Number.isFinite(a.orderKey) ? a.orderKey : Number.POSITIVE_INFINITY;
        const bo = Number.isFinite(b.orderKey) ? b.orderKey : Number.POSITIVE_INFINITY;
        if (ao !== bo) return ao - bo;
        return messageKey(a).localeCompare(messageKey(b));
      });
    }

    let overlap = 0;
    const maxOverlap = Math.min(acc.length, next.length);
    for (let size = maxOverlap; size >= 1; size--) {
      let same = true;
      for (let i = 0; i < size; i++) {
        if (messageKey(acc[acc.length - size + i]) !== messageKey(next[i])) {
          same = false;
          break;
        }
      }
      if (same) {
        overlap = size;
        break;
      }
    }

    return acc.concat(next.slice(overlap));
  }

  function extractCurrentDomMessages() {
    let domMessages = extractMessagesFromTurns();
    let rawNodes = [];

    if (!domMessages.length) {
      rawNodes = findMessageNodes();
      const messages = rawNodes.map((node, nodeIndex) => ({
        role: detectRole(node),
        content: extractMessageContent(node),
        orderKey: nodeIndex + 1,
      }));
      domMessages = dedupeMessages(messages).filter(m => m.content && m.content.trim());
    }

    return domMessages;
  }

  function isPlausiblyCompleteMessageSequence(messages) {
    const normalized = normalizeMessageSequence(messages);
    if (!normalized.length) return false;

    // A normal ChatGPT conversation branch starts with a user prompt. If the
    // backend API returns an assistant message first, it is usually a truncated
    // tail of a long conversation rather than a complete exportable session.
    if (normalized[0].role !== 'user') return false;

    return true;
  }

  function parseMessagesFromConversationPayload(payload) {
    const mapping = payload?.mapping;
    if (!mapping || typeof mapping !== 'object') return [];

    const allRows = messageRowsFromMapping(mapping);
    if (!allRows.length) return [];

    const byId = new Map(allRows.map(row => [row.id, row]));

    const orderedIds = [];
    const chainSeen = new Set();
    let cursor = payload?.current_node || '';

    // Follow only the currently selected branch in the conversation tree.
    while (cursor && mapping[cursor] && !chainSeen.has(cursor)) {
      chainSeen.add(cursor);
      orderedIds.push(cursor);
      cursor = mapping[cursor]?.parent || '';
    }

    orderedIds.reverse();

    const chainRows = orderedIds.map(id => byId.get(id)).filter(Boolean);
    const sortedRows = allRows
      .slice()
      .sort((a, b) => {
        const dt = a.createTime - b.createTime;
        if (dt) return dt;
        return String(a.id).localeCompare(String(b.id));
      });

    const chainUserCount = chainRows.filter(row => row.role === 'user').length;
    const sortedUserCount = sortedRows.filter(row => row.role === 'user').length;

    // ChatGPT sometimes returns a mapping that still contains older nodes while
    // current_node parent links only cover the visible tail of a very long chat.
    // In that case, following current_node loses the beginning of the session.
    // Prefer the selected branch when it looks complete; otherwise use the
    // create_time order so exported long sessions do not silently start midway.
    const chainLooksIncomplete =
      !chainRows.length ||
      chainUserCount < sortedUserCount ||
      (
        sortedRows.length - chainRows.length >= 4 &&
        chainRows.length < sortedRows.length * 0.8
      );

    const rows = chainLooksIncomplete ? sortedRows : chainRows;
    return normalizeMessageSequence(dedupeMessages(rows.map(row => ({
      role: row.role,
      content: row.content,
    }))));
  }

  async function fetchConversationMessagesFromApi(conversationId) {
    if (!conversationId) return [];

    let lastErr = null;
    for (let attempt = 0; attempt <= CONFIG.apiRetryCount; attempt++) {
      try {
        const url = `/backend-api/conversation/${encodeURIComponent(conversationId)}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), CONFIG.apiTimeoutMs);
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
          headers: {
            accept: 'application/json',
          },
        }).finally(() => clearTimeout(timeoutId));

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const payload = await res.json();
        const parsed = parseMessagesFromConversationPayload(payload);
        if (parsed.length) return parsed;
      } catch (err) {
        lastErr = err;
        log('API extraction failed', err);
      }

      if (attempt < CONFIG.apiRetryCount) {
        await sleep(CONFIG.apiRetryDelayMs);
      }
    }

    if (lastErr) {
      log('API extraction exhausted retries', lastErr);
    }
    return [];
  }

  function scoreMessageNode(node) {
    let score = 0;
    const text = (node.innerText || '').trim();
    if (text.length > 0) score += 2;
    if (node.querySelector('pre')) score += 2;
    if (node.querySelector('table')) score += 1;
    if (node.querySelector('img')) score += 1;
    return score;
  }

  function detectRole(node) {
    const attrText = [
      node.getAttribute('data-message-author-role'),
      node.getAttribute('data-testid'),
      node.getAttribute('aria-label'),
      typeof node.className === 'string' ? node.className : '',
    ].filter(Boolean).join(' ').toLowerCase();

    if (/\buser\b/.test(attrText)) return 'user';
    if (/\bassistant\b/.test(attrText)) return 'assistant';

    const whole = (node.outerHTML || '').toLowerCase();
    if (whole.includes('data-message-author-role="user"')) return 'user';
    if (whole.includes('data-message-author-role="assistant"')) return 'assistant';

    // fallback
    return 'assistant';
  }

  function findMessageNodes() {
    let nodes = Array.from(document.querySelectorAll('[data-message-author-role]'));

    if (nodes.length) {
      return nodes.filter(n => scoreMessageNode(n) > 0 && normalizeText(n.innerText || n.textContent || ''));
    }

    const main = document.querySelector('main') || document.body;
    const candidates = Array.from(main.querySelectorAll('article, section, div'));

    nodes = candidates.filter(n => {
      const text = (n.innerText || '').trim();
      if (text.length < 1) return false;
      if (n.querySelector(`${'#' + CONFIG.buttonId}`)) return false;
      const rect = n.getBoundingClientRect();
      return rect.width > 300 && rect.height > 40;
    });

    const filtered = nodes.filter(n => {
      if (n === main) return false;
      return !nodes.some(other => other !== n && other.contains(n) && scoreMessageNode(other) >= scoreMessageNode(n) + 2);
    });

    return filtered;
  }

  function extractMessageContent(node) {
    const preferred = node.querySelector(
      [
        '[class*="markdown"]',
        '[data-testid*="markdown"]',
        '.prose',
        'article',
      ].join(',')
    );

    const target = preferred || node;
    let md = nodeToMarkdown(target);
    md = normalizeText(md);
    md = md.replace(/\n{3,}/g, '\n\n').trim();

    return md;
  }


  function getTurnOrder(turn, fallbackIndex) {
    const attrs = [
      turn?.getAttribute?.('data-testid') || '',
      turn?.id || '',
      turn?.getAttribute?.('aria-label') || '',
    ].join(' ');
    const m = attrs.match(/conversation-turn-(\d+)|turn-(\d+)|(\d+)/i);
    if (m) return Number(m[1] || m[2] || m[3]);
    return fallbackIndex + 1;
  }

  function extractMessagesFromTurns() {
    const turnSelectors = [
      '[data-testid^="conversation-turn-"]',
      '[data-testid*="conversation-turn"]',
      'article[data-testid*="turn"]',
    ];
    const turns = Array.from(new Set(turnSelectors.flatMap(sel => Array.from(document.querySelectorAll(sel)))));
    if (!turns.length) return [];

    const out = [];

    turns.forEach((turn, turnIndex) => {
      const turnOrder = getTurnOrder(turn, turnIndex);
      const userNodes = Array.from(turn.querySelectorAll('[data-message-author-role="user"]'));
      const assistantNodes = Array.from(turn.querySelectorAll('[data-message-author-role="assistant"]'));

      userNodes.forEach((node, nodeIndex) => {
        const content = extractMessageContent(node);
        if (content) out.push({ role: 'user', content, orderKey: turnOrder * 10 + nodeIndex * 0.01 });
      });

      if (assistantNodes.length) {
        assistantNodes.forEach((node, nodeIndex) => {
          const content = extractMessageContent(node);
          if (content) out.push({ role: 'assistant', content, orderKey: turnOrder * 10 + 5 + nodeIndex * 0.01 });
        });
      } else {
        // Newer UI variants may omit role attributes on assistant blocks.
        const richBlocks = Array.from(turn.querySelectorAll(
          [
            '[class*="markdown"]',
            '[data-testid*="markdown"]',
            '.prose',
            'article',
          ].join(',')
        )).filter(el => !userNodes.some(u => u.contains(el)));

        if (richBlocks.length) {
          const best = richBlocks
            .map(el => ({ el, score: (el.innerText || '').trim().length }))
            .sort((a, b) => b.score - a.score)[0];
          const content = extractMessageContent(best.el);
          if (content) out.push({ role: 'assistant', content, orderKey: turnOrder * 10 + 5 });
        }
      }
    });

    return dedupeMessages(out).filter(m => m.content && m.content.trim());
  }

  function dedupeMessages(messages) {
    const out = [];
    let prevKey = '';

    for (const m of messages) {
      const key = `${m.role}|||${m.content}`;
      if (!m.content) continue;
      // Only remove accidental adjacent duplicates (common in DOM fallback).
      if (key === prevKey) continue;
      prevKey = key;
      out.push(m);
    }

    return out;
  }

  /******************************************************************
   * Canvas extraction
   ******************************************************************/
  function detectNearestHeading(el) {
    if (!el) return '';

    const containerCandidates = [
      el.closest('section'),
      el.closest('article'),
      el.closest('aside'),
      el.parentElement,
      el.parentElement?.parentElement,
    ].filter(Boolean);

    for (const c of containerCandidates) {
      const heading = c.querySelector('h1, h2, h3, [role="heading"]');
      if (heading) {
        const text = getTextPreserveLines(heading);
        if (text && text.length < 200) return text;
      }
    }

    return '';
  }

  function extractCodeFromMonaco(monacoEl) {
    if (!monacoEl) return '';
    const lines = Array.from(monacoEl.querySelectorAll('.view-lines .view-line'));
    if (!lines.length) return '';
    return normalizeText(lines.map(line => line.innerText || '').join('\n'));
  }

  function extractCodeFromCodeMirror(cmEl) {
    if (!cmEl) return '';
    const content = cmEl.querySelector('.cm-content');
    if (!content) return '';
    return getTextPreserveLines(content);
  }

  function guessCodeLanguage(container, title = '') {
    const text = [
      container?.className || '',
      container?.getAttribute?.('data-language') || '',
      title || '',
    ].join(' ').toLowerCase();

    const langs = ['python', 'javascript', 'typescript', 'json', 'html', 'css', 'bash', 'sql', 'r', 'java', 'cpp', 'markdown'];
    for (const lang of langs) {
      if (text.includes(lang)) return lang;
    }
    return '';
  }

  function extractCanvasDocuments() {
    const docs = [];
    const seen = new Set();

    const mainEl = document.querySelector('main');

    const containerSelectors = [
      'aside',
      '[role="complementary"]',
      '[data-testid*="canvas"]',
      '[data-testid*="artifact"]',
      '[class*="canvas"]',
      '[class*="artifact"]',
      '[class*="editor"]',
      '[class*="document"]',
      '[class*="pane"]',
    ];

    const candidateContainers = Array.from(
      new Set(containerSelectors.flatMap(sel => Array.from(document.querySelectorAll(sel))))
    ).filter(el => isVisible(el));

    for (const container of candidateContainers) {
      if (mainEl && container === mainEl) continue;

      // ProseMirror / rich text
      const prose = container.querySelector('.ProseMirror, [contenteditable="true"]');
      if (prose && isVisible(prose)) {
        const content = nodeToMarkdown(prose).trim() || getTextPreserveLines(prose);
        if (content && content.length > 80) {
          const title = detectNearestHeading(container) || detectNearestHeading(prose) || 'Canvas Document';
          const key = `doc|||${title}|||${content.slice(0, 500)}`;
          if (!seen.has(key)) {
            seen.add(key);
            docs.push({
              title,
              type: 'document',
              content,
            });
          }
        }
      }

      // textarea
      const textarea = container.querySelector('textarea');
      if (textarea && isVisible(textarea)) {
        const content = normalizeText(textarea.value || '');
        if (content && content.length > 80) {
          const title = detectNearestHeading(container) || 'Canvas Document';
          const key = `textarea|||${title}|||${content.slice(0, 500)}`;
          if (!seen.has(key)) {
            seen.add(key);
            docs.push({
              title,
              type: 'document',
              content,
            });
          }
        }
      }

      // Monaco
      const monaco = container.querySelector('.monaco-editor');
      if (monaco && isVisible(monaco)) {
        const content = extractCodeFromMonaco(monaco);
        if (content && content.length > 20) {
          const title = detectNearestHeading(container) || 'Canvas Code';
          const language = guessCodeLanguage(container, title);
          const key = `monaco|||${title}|||${content.slice(0, 500)}`;
          if (!seen.has(key)) {
            seen.add(key);
            docs.push({
              title,
              type: 'code',
              language,
              content,
            });
          }
        }
      }

      // CodeMirror
      const cm = container.querySelector('.cm-editor');
      if (cm && isVisible(cm)) {
        const content = extractCodeFromCodeMirror(cm);
        if (content && content.length > 20) {
          const title = detectNearestHeading(container) || 'Canvas Code';
          const language = guessCodeLanguage(container, title);
          const key = `codemirror|||${title}|||${content.slice(0, 500)}`;
          if (!seen.has(key)) {
            seen.add(key);
            docs.push({
              title,
              type: 'code',
              language,
              content,
            });
          }
        }
      }
    }

    return docs;
  }

  /******************************************************************
   * Obsidian callout formatting
   ******************************************************************/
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

        // Obsidian's callout parser is more reliable when blank body lines
        // remain explicit blockquote lines with a trailing space. A bare ">"
        // can render as a normal quote marker after raw-angle text such as
        // "x<z<y" in long mathematical answers.
        return renderedLine ? `> ${renderedLine}` : '> ';
      })
      .join('\n');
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

  function buildMarkdown(messages, title, canvasDocs = []) {
    const lines = [];
    lines.push(`# ${title}`);
    lines.push('');
    lines.push(`- Exported from ChatGPT`);
    lines.push(`- Export time: ${new Date().toLocaleString()}`);
    lines.push('');

    const normalizedMessages = normalizeMessageSequence(dedupeMessages(messages))
      .filter(m => m.content && m.content.trim());

    for (const msg of normalizedMessages) {
      const type = msg.role === 'user' ? 'question' : 'note';
      const label = msg.role === 'user' ? 'User' : 'ChatGPT';

      // "+" means expanded by default in Obsidian
      lines.push(`> [!${type}]+ ${label}`);
      lines.push(toCalloutBody(msg.content || ''));
      lines.push('');
    }

    if (canvasDocs.length) {
      lines.push('# Canvas Documents');
      lines.push('');

      canvasDocs.forEach((doc, i) => {
        const docTitle = doc.title || `Canvas Document ${i + 1}`;

        if (doc.type === 'code') {
          const codeBlock = [
            '```' + (doc.language || ''),
            String(doc.content || '').replace(/\n$/, ''),
            '```'
          ].join('\n');

          lines.push(`> [!example]+ ${docTitle}`);
          lines.push(toCalloutBody(codeBlock));
          lines.push('');
        } else {
          lines.push(`> [!abstract]+ ${docTitle}`);
          lines.push(toCalloutBody(doc.content || ''));
          lines.push('');
        }
      });
    }

    return lines.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  /******************************************************************
   * Main export
   ******************************************************************/
  async function collectExportMarkdown(setStatus = () => {}) {
    setStatus('Reading conversation data (API mode)...');
    const conversationId = getConversationIdFromUrl();
    let nonEmpty = [];
    let apiMessages = [];

    if (conversationId) {
      apiMessages = await fetchConversationMessagesFromApi(conversationId);
      if (isPlausiblyCompleteMessageSequence(apiMessages)) {
        nonEmpty = apiMessages;
      } else if (apiMessages.length) {
        setStatus('API returned a truncated-looking conversation, falling back to page parsing (DOM mode)...');
      }
    }

    if (!nonEmpty.length) {
      setStatus('API unavailable, falling back to page parsing (DOM mode)...');
      await autoLoadFullConversation(setStatus, { restoreView: false });

      setStatus('Parsing visible conversation while scrolling down...');
      let domMessages = await collectDomMessagesAcrossScroll(setStatus);

      nonEmpty = domMessages;

      if (!nonEmpty.length && apiMessages.length && isPlausiblyCompleteMessageSequence(apiMessages)) {
        nonEmpty = apiMessages;
      }
    }

    if (!nonEmpty.length) {
      throw new Error('Messages were found, but content extraction returned empty text.');
    }

    if (!isPlausiblyCompleteMessageSequence(nonEmpty)) {
      throw new Error('Export still starts with an assistant message after loading. This usually means ChatGPT did not load the beginning of this long conversation yet. Scroll to the top once, then retry export.');
    }

    setStatus('Parsing canvas documents...');
    const canvasDocs = extractCanvasDocuments();

    const title = getConversationTitle();
    const markdown = buildMarkdown(nonEmpty, title, canvasDocs);
    const safeName = sanitizeFilename(title);
    const filename = safeName + '.md';

    return {
      title,
      filename,
      markdown,
      messageCount: nonEmpty.length,
      canvasDocumentCount: canvasDocs.length,
    };
  }

  async function exportConversation(setStatus) {
    const result = await collectExportMarkdown(setStatus);

    setStatus('Downloading...');
    downloadText(result.filename, result.markdown);

    if (result.canvasDocumentCount) {
      setStatus(`Done: ${result.filename}\nCanvas documents exported: ${result.canvasDocumentCount}`);
    } else {
      setStatus(`Done: ${result.filename}\nNo visible canvas document detected.`);
    }
  }

  window.ChatGPTObsidianExporter = {
    parseMessagesFromConversationPayload,
    buildMarkdownFromMessages: (messages, title = 'ChatGPT Conversation', canvasDocs = []) =>
      buildMarkdown(messages, title, canvasDocs),
    collectExportMarkdown,
    isPlausiblyCompleteMessageSequence,
    mergeMessageSnapshots,
    normalizeMessageSequence,
    nextDomCollectionStableRounds,
    exportConversation,
  };

  /******************************************************************
   * UI
   ******************************************************************/
  function createButton() {
    if (document.getElementById(CONFIG.buttonId)) return;

    const panel = document.createElement('div');
    panel.id = CONFIG.panelId;
    panel.style.cssText = `
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 999999;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    `;

    const status = document.createElement('div');
    status.style.cssText = `
      max-width: 360px;
      background: rgba(20,20,20,0.88);
      color: #fff;
      padding: 8px 10px;
      border-radius: 10px;
      font-size: 12px;
      line-height: 1.35;
      box-shadow: 0 4px 18px rgba(0,0,0,0.25);
      display: none;
      white-space: pre-wrap;
    `;

    const btn = document.createElement('button');
    btn.id = CONFIG.buttonId;
    btn.textContent = 'Export Markdown';
    btn.style.cssText = `
      border: none;
      border-radius: 999px;
      padding: 10px 14px;
      font-size: 14px;
      cursor: pointer;
      background: #111;
      color: #fff;
      box-shadow: 0 4px 18px rgba(0,0,0,0.25);
    `;

    let busy = false;

    function setStatus(msg) {
      status.style.display = 'block';
      status.textContent = msg;
    }

    btn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      btn.disabled = true;
      btn.style.opacity = '0.7';

      try {
        await exportConversation(setStatus);
      } catch (err) {
        console.error(err);
        setStatus(`Export failed:\n${err.message}`);
      } finally {
        busy = false;
        btn.disabled = false;
        btn.style.opacity = '1';
      }
    });

    panel.appendChild(status);
    panel.appendChild(btn);
    document.body.appendChild(panel);
  }

  function init() {
    createButton();

    const observer = new MutationObserver(() => {
      if (!document.getElementById(CONFIG.buttonId)) {
        createButton();
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener('load', () => {
    setTimeout(init, 1200);
  });

  setTimeout(init, 2500);
})();
