// ==UserScript==
// @name         Gemini Export Current Chat to Markdown
// @namespace    http://tampermonkey.net/
// @version      0.9
// @description  Export current Gemini chat to Markdown in Obsidian callout format
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function sanitizeFileName(name) {
    return (name || 'gemini-chat')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/\n+/g, ' ')
      .trim()
      .slice(0, 120);
  }

  function downloadText(filename, text) {
    var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function getScrollableElements() {
    return Array.from(document.querySelectorAll('*')).filter(function (el) {
      try {
        var style = getComputedStyle(el);
        var overflowY = style.overflowY;
        var canScroll = overflowY === 'auto' || overflowY === 'scroll';
        return canScroll && el.scrollHeight > el.clientHeight + 100;
      } catch (e) {
        return false;
      }
    });
  }

  function findBestConversationScroller() {
    var candidates = getScrollableElements();

    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.querySelector('p.query-text-line') && el.querySelector('div.markdown.markdown-main-panel')) {
        return el;
      }
    }

    return document.scrollingElement || document.documentElement || document.body;
  }

  async function autoScrollConversation() {
    var scroller = findBestConversationScroller();

    var stableRounds = 0;
    var lastUserCount = 0;
    var lastAiCount = 0;
    var lastFirstUserText = '';
    var lastFirstAiText = '';

    for (var round = 0; round < 80; round++) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(1500);

      scroller.scrollTop = 80;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(500);

      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await sleep(1500);

      var userNodes = Array.from(document.querySelectorAll('p.query-text-line'));
      var aiNodes = Array.from(document.querySelectorAll('div.markdown.markdown-main-panel'));

      var firstUserText = ((userNodes[0] && (userNodes[0].innerText || userNodes[0].textContent)) || '').trim();
      var firstAiText = ((aiNodes[0] && (aiNodes[0].innerText || aiNodes[0].textContent)) || '').trim().slice(0, 200);

      var userCount = userNodes.length;
      var aiCount = aiNodes.length;

      var unchanged =
        userCount === lastUserCount &&
        aiCount === lastAiCount &&
        firstUserText === lastFirstUserText &&
        firstAiText === lastFirstAiText;

      if (unchanged) {
        stableRounds += 1;
      } else {
        stableRounds = 0;
        lastUserCount = userCount;
        lastAiCount = aiCount;
        lastFirstUserText = firstUserText;
        lastFirstAiText = firstAiText;
      }

      if (stableRounds >= 4) {
        break;
      }
    }

    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    await sleep(400);
  }

  function getTextPreserveBasicFormatting(node, indent) {
    indent = indent || '';
    if (!node) return '';

    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent || '';
    }

    var tag = (node.tagName || '').toLowerCase();

    if (tag === 'br') return '\n';

    if (tag === 'code' && (!node.parentElement || node.parentElement.tagName.toLowerCase() !== 'pre')) {
      return '`' + (node.textContent || '').trim() + '`';
    }

    if (tag === 'pre') {
      var code = node.innerText || node.textContent || '';
      return '\n```text\n' + code.trimEnd() + '\n```\n';
    }

    if (tag === 'b' || tag === 'strong') {
      return '**' + Array.from(node.childNodes).map(function (n) {
        return getTextPreserveBasicFormatting(n, indent);
      }).join('') + '**';
    }

    if (tag === 'i' || tag === 'em') {
      return '*' + Array.from(node.childNodes).map(function (n) {
        return getTextPreserveBasicFormatting(n, indent);
      }).join('') + '*';
    }

    if (tag === 'h1') return '\n# ' + node.innerText.trim() + '\n\n';
    if (tag === 'h2') return '\n## ' + node.innerText.trim() + '\n\n';
    if (tag === 'h3') return '\n### ' + node.innerText.trim() + '\n\n';
    if (tag === 'h4') return '\n#### ' + node.innerText.trim() + '\n\n';
    if (tag === 'h5') return '\n##### ' + node.innerText.trim() + '\n\n';
    if (tag === 'h6') return '\n###### ' + node.innerText.trim() + '\n\n';

    if (tag === 'hr') return '\n---\n\n';

    if (tag === 'li') {
      var liContent = Array.from(node.childNodes).map(function (n) {
        return getTextPreserveBasicFormatting(n, indent + '  ');
      }).join('').trim();
      return indent + '- ' + liContent + '\n';
    }

    if (tag === 'ul' || tag === 'ol') {
      return '\n' + Array.from(node.children).map(function (li) {
        return getTextPreserveBasicFormatting(li, indent);
      }).join('') + '\n';
    }

    if (tag === 'p') {
      var pContent = Array.from(node.childNodes).map(function (n) {
        return getTextPreserveBasicFormatting(n, indent);
      }).join('').trim();
      return pContent ? pContent + '\n\n' : '';
    }

    return Array.from(node.childNodes).map(function (n) {
      return getTextPreserveBasicFormatting(n, indent);
    }).join('');
  }

  function normalizeMarkdown(text) {
    var cleaned = (text || '')
      .replace(/\u00A0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return cleaned ? cleaned + '\n' : '';
  }

  function quoteAsCalloutBody(text) {
    var cleaned = normalizeMarkdown(text).trim();
    if (!cleaned) return '';

    return cleaned
      .split('\n')
      .map(function (line) {
        return line.trim() ? '> ' + line : '>';
      })
      .join('\n');
  }

  function extractConversation() {
  // 按页面实际顺序抓取“用户段落”和“Gemini回答块”
  var nodes = Array.from(
    document.querySelectorAll('p.query-text-line, div.markdown.markdown-main-panel')
  );

  var results = [];
  var pendingUserParagraphs = [];

  function flushPendingUser() {
    if (!pendingUserParagraphs.length) return;

    var userText = pendingUserParagraphs
      .map(function (t) { return (t || '').trim(); })
      .filter(Boolean)
      .join('\n\n')
      .trim();

    if (userText) {
      results.push({
        role: 'user',
        content: userText
      });
    }

    pendingUserParagraphs = [];
  }

  nodes.forEach(function (node) {
    var isUser = node.matches('p.query-text-line');
    var isAssistant = node.matches('div.markdown.markdown-main-panel');

    if (isUser) {
      var text = (node.innerText || node.textContent || '').trim();
      if (text) {
        // 连续的多个 query-text-line 视为同一个用户消息的多个自然段
        pendingUserParagraphs.push(text);
      }
      return;
    }

    if (isAssistant) {
      // 一旦遇到 Gemini 回答，先把前面累计的用户自然段合并输出
      flushPendingUser();

      var aiText = normalizeMarkdown(getTextPreserveBasicFormatting(node));
      if (aiText.trim()) {
        results.push({
          role: 'assistant',
          content: aiText
        });
      }
    }
  });

  // 处理“最后一个问题后面还没回答”的情况
  flushPendingUser();

  return results;
}

  function getChatTitle() {
    // 1. 优先找左侧当前选中的会话标题
    var selected = document.querySelector('[aria-current="true"]');

    if (selected) {
      var text = (selected.innerText || '').trim();
      if (text && text.length < 200) return text;
    }

    // 2. 尝试找 conversation-title
    var titles = Array.from(document.querySelectorAll('*'))
      .map(function (el) {
        return (el.className || '').toString().includes('conversation-title') ? el : null;
      })
      .filter(Boolean);

    if (titles.length) {
      var text2 = (titles[0].innerText || '').trim();
      if (text2) return text2;
    }

    // 3. 尝试匹配 URL 对应的左侧会话
    var currentPath = location.pathname;

    var links = Array.from(document.querySelectorAll('a[href]')).map(function (a) {
      var pathname = '';
      try {
        pathname = new URL(a.href, location.origin).pathname;
      } catch (e) {}

      return {
        text: (a.textContent || '').trim(),
        pathname: pathname
      };
    });

    var matched = links.filter(function (x) {
      return x.pathname === currentPath;
    });

    if (matched.length && matched[0].text) {
      return matched[0].text;
    }

    // 4. fallback：document.title
    var t = (document.title || '')
      .replace(/\s*-\s*Gemini.*$/i, '')
      .replace(/^Google\s+Gemini\s*$/i, '')
      .trim();

    if (t) return t;

    return 'gemini-chat';
  }

  function buildCalloutBlock(role, content) {
    var body = quoteAsCalloutBody(content);

    if (role === 'user') {
      return '> [!question]+ User\n' + body;
    }

    // 注意：每个 > [!note]+ 前面都加一个空行；并且保持 Gemini，不改成 ChatGPT
    return '\n> [!note]+ Gemini\n' + body;
  }

  function buildMarkdown(title, url, messages) {
    var md = '# ' + title + '\n\n';
    md += '- URL: ' + url + '\n';
    md += '- Exported: ' + new Date().toISOString() + '\n';

    messages.forEach(function (msg) {
      md += '\n' + buildCalloutBlock(msg.role, msg.content).trimEnd() + '\n';
    });

    return normalizeMarkdown(md).replace(/\n{3,}/g, '\n\n');
  }

  async function exportCurrentChat() {
    var btn = document.getElementById('tm-gemini-export-btn');

    try {
      if (btn) btn.textContent = '导出中...';

      await autoScrollConversation();

      var title = getChatTitle();
      var messages = extractConversation();

      if (!messages.length) {
        alert('没有抓到对话内容。');
        if (btn) btn.textContent = '导出MD';
        return;
      }

      var md = buildMarkdown(title, location.href, messages);
      downloadText(sanitizeFileName(title) + '.md', md);

      if (btn) btn.textContent = '导出完成';
      setTimeout(function () {
        var b = document.getElementById('tm-gemini-export-btn');
        if (b) b.textContent = '导出MD';
      }, 1200);
    } catch (e) {
      console.error('[Gemini Export] Failed:', e);
      alert('导出失败：' + String(e));
      if (btn) btn.textContent = '导出MD';
    }
  }

  function addExportButton() {
    if (!document.body) return;
    if (document.getElementById('tm-gemini-export-btn')) return;

    var btn = document.createElement('button');
    btn.id = 'tm-gemini-export-btn';
    btn.textContent = '导出MD';
    btn.type = 'button';
    btn.style.position = 'fixed';
    btn.style.right = '20px';
    btn.style.bottom = '20px';
    btn.style.zIndex = '2147483647';
    btn.style.padding = '10px 14px';
    btn.style.borderRadius = '10px';
    btn.style.border = '1px solid #ccc';
    btn.style.background = '#fff';
    btn.style.color = '#111';
    btn.style.cursor = 'pointer';
    btn.style.boxShadow = '0 2px 10px rgba(0,0,0,0.15)';
    btn.style.fontSize = '14px';
    btn.addEventListener('click', exportCurrentChat);

    document.body.appendChild(btn);
  }

  function init() {
    addExportButton();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.addEventListener('load', init);
  setTimeout(init, 1000);
  setTimeout(init, 3000);
  setInterval(init, 3000);

  async function exportAllChats() {
    console.log('扫描侧栏会话...');

    var links = Array.from(document.querySelectorAll('a[href]'))
      .filter(function (a) {
        try {
          return new URL(a.href).pathname.startsWith('/app/');
        } catch (e) {
          return false;
        }
      });

    // 去重
    var seen = {};
    links = links.filter(function (a) {
      var path = new URL(a.href).pathname;
      if (seen[path]) return false;
      seen[path] = true;
      return true;
    });

    console.log('发现会话:', links.length);

    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var title = (link.textContent || '').trim();

      console.log('切换到:', title);

      link.click();
      await sleep(4000);

      await autoScrollConversation();

      var chatTitle = getChatTitle();
      var messages = extractConversation();

      if (messages.length) {
        var md = buildMarkdown(
          chatTitle,
          location.href,
          messages
        );

        downloadText(
          sanitizeFileName(chatTitle) + '.md',
          md
        );
      }

      await sleep(2000);
    }

    console.log('全部导出完成');
  }

  window.exportAllGeminiChats = exportAllChats;
})();