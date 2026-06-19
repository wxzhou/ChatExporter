# ChatExporter

ChatExporter is a small collection of Tampermonkey userscripts for exporting web AI chat sessions to Obsidian-friendly Markdown.

The repository currently contains two Tampermonkey scripts and one local Codex-export core:

- `ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js` — adds an export button to ChatGPT pages and exports the currently opened conversation as Markdown. It prefers ChatGPT's conversation API when available, falls back to DOM parsing, auto-scrolls upward to load long chats, and attempts to include visible Canvas documents.
- `Gemini Export Current Chat to Markdown-0.9.user.js` — adds an export button to Gemini pages and exports the current chat as Markdown. It also exposes `window.exportAllGeminiChats()` for batch-style export of visible sidebar chats.
- `codex_session_exporter.js` — core parser/renderer for local Codex JSONL session logs. It exports only visible user/assistant message text, intentionally skips tool calls and tool outputs, and reads Codex thread names from `~/.codex/session_index.jsonl` when available.
- `exportcodex` — terminal UI for choosing Codex sessions with arrow keys and exporting them through `codex_session_exporter.js`.

## Output format

Exports are structured for Obsidian callouts:

```markdown
> [!question]+ User
> User prompt text...

> [!note]+ ChatGPT
> Assistant response text...
```

Gemini exports use `Gemini` as the assistant callout label. ChatGPT Canvas content, when detected, is exported as additional callouts.

Codex exports use `Codex` as the assistant callout label and include session metadata near the top:

```markdown
# Session title

- Exported from Codex
- Export time: ...
- Session ID: ...
- Workspace: ...
```

## Installation

1. Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/).
2. Open the `.user.js` file you want to use.
3. Copy the script into a new Tampermonkey userscript, or import it directly if your browser/userscript manager supports local file installation.
4. Visit the supported site:
   - ChatGPT: `https://chatgpt.com/*` or `https://chat.openai.com/*`
   - Gemini: `https://gemini.google.com/*`
5. Click the floating export button to download a `.md` file.

## Notes

- These scripts depend on the current web DOM/API structure of ChatGPT and Gemini, so selectors may need updates when the sites change.
- Long chats are auto-scrolled before export to give the page a chance to load older messages.
- Exported filenames are sanitized from the detected chat title.
- Codex JSONL exports can be run through `./exportcodex`. It lists the recent 20 unarchived sessions plus `more` and `exit`; `more` switches to all unarchived sessions. After each export it returns to the session list until `exit` is selected.

## Development

This project is intentionally lightweight: there is no build step and no package manager setup. Edit the userscript files directly, then reload/reinstall them in Tampermonkey for manual testing.

For a basic syntax check, run:

```bash
node --check "ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js"
node --check "Gemini Export Current Chat to Markdown-0.9.user.js"
node --check codex_session_exporter.js
node --check exportcodex
node tests/codex-session-exporter.test.js
```
