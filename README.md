# ChatExporter

Export AI conversations to Obsidian-friendly Markdown.

ChatExporter has two parts:

1. **Tampermonkey userscripts** for exporting chats from the ChatGPT and Gemini web apps.
2. **`exportcodex`**, a terminal UI for exporting local Codex sessions without hunting for JSONL files by hand.

All exporters format conversations as Obsidian callouts, with user prompts as questions and assistant replies as notes.

## Contents

| File | Purpose |
| --- | --- |
| `ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js` | Tampermonkey script for ChatGPT conversations. |
| `Gemini Export Current Chat to Markdown-0.9.user.js` | Tampermonkey script for Gemini conversations. |
| `exportcodex` | Interactive terminal picker for local Codex sessions. |
| `codex_session_exporter.js` | Core Codex JSONL parser and Markdown renderer used by `exportcodex`. |

## Output format

```markdown
# Conversation title

- Exported from ChatGPT
- Export time: ...

> [!question]+ User
> User prompt...

> [!note]+ ChatGPT
> Assistant response...
```

Codex exports use `Codex` as the assistant label and include Codex session metadata.

## Install Tampermonkey scripts

Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/), then import or paste one of the `.user.js` files.

Supported sites:

- ChatGPT: `https://chatgpt.com/*`, `https://chat.openai.com/*`
- Gemini: `https://gemini.google.com/*`

After installation, open a conversation and use the floating export button to download Markdown.

## Install exportcodex

`exportcodex` is a local terminal tool. It requires:

- Node.js
- `sqlite3`
- local Codex data under `~/.codex`

On macOS or Linux, run:

```bash
./install_exportcodex.sh
```

The installer checks for `node` and `sqlite3`, installs missing dependencies with Homebrew when available, and symlinks `exportcodex` into a directory on your `PATH`.

If Homebrew is not installed on macOS, either install Homebrew first or allow the script to install it:

```bash
./install_exportcodex.sh --install-homebrew
```

You can also choose an install directory:

```bash
./install_exportcodex.sh --prefix "$HOME/.local/bin"
```

After installation, run:


```bash
exportcodex
```

The TUI lists recent Codex sessions, supports arrow-key navigation, and exports the selected session to a Markdown file. It exports visible user/assistant text only; tool calls and tool outputs are intentionally omitted.

If you have not installed it globally, run it from the repository:

```bash
./exportcodex
```

## Development

This project is intentionally lightweight: no build step, no bundler, no package manager setup.

Run checks:

```bash
node --check "ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js"
node --check "Gemini Export Current Chat to Markdown-0.9.user.js"
node --check codex_session_exporter.js
node --check exportcodex
node tests/chatgpt-exporter.test.js
node tests/codex-session-exporter.test.js
bash tests/install-exportcodex.test.sh
```

## License

MIT
