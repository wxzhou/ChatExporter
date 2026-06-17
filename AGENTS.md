# AGENTS.md

Guidance for future agents working in this repository.

## Project scope

This repository contains two standalone Tampermonkey userscripts for exporting ChatGPT and Gemini web conversations to Obsidian-style Markdown callouts.

## Working rules

- Keep the project lightweight. Do not add a build system, bundler, or package manager unless explicitly requested.
- Preserve standalone `.user.js` compatibility: scripts should run directly in Tampermonkey without transpilation.
- Prefer small, targeted DOM-selector changes because both ChatGPT and Gemini pages change frequently.
- Keep exported Markdown Obsidian-friendly, with user prompts as `[!question]` callouts and assistant responses as `[!note]` callouts.
- Do not rename existing userscript files casually; browser/userscript-manager installs may depend on the filenames.
- If a source script is updated, keep its userscript metadata (`@name`, `@version`, `@match`, `@description`) consistent with the behavior.

## Verification

Before committing script changes, at minimum run syntax checks:

```bash
node --check "ChatGPT Export Conversation to Obsidian Markdown-0.3.0.user.js"
node --check "Gemini Export Current Chat to Markdown-0.9.user.js"
```

When behavior changes, also manually test in the target website through Tampermonkey and verify the downloaded Markdown in Obsidian.
