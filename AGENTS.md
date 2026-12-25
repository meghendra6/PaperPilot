# AGENTS.md

This file guides coding agents and contributors working in the Paper Pilot repository.
It is the source of truth; [`CLAUDE.md`](./CLAUDE.md) points here rather than duplicating it.

## Project intent

Paper Pilot is a Zotero 7-11 plugin that turns the PDF reader into an AI-assisted paper workbench. The repo mixes reader-pane UI code, local CLI provider integration, paper-context/workspace generation, and structured prompt/parsing logic.

Reader and evidence-workspace AI runs shell out to a local CLI (Codex CLI, Claude Code or Antigravity CLI) that the user already installed and authenticated. Research Studio additionally has explicit loopback model providers in its project-bound host bridge. Keep that opt-in boundary separate from reader engines; local editing must not require a hosted service.

Default goal: make small, verifiable changes that keep the reader experience compact, paper-grounded, and honest about runtime limitations.

Read [`docs/architecture.md`](./docs/architecture.md) before changing engine, workspace, or reader-pane internals.

## Repository map

- `src/`
  - `index.ts`, `addon.ts`, `hooks.ts`: singleton bootstrap, `addon.data` mutable state, Zotero lifecycle wiring
  - `modules/readerPane.ts`, `readerActions.ts`: reader UI wiring and action flow
  - `modules/ai/`: `EngineMode` union, per-item mode overrides, provider registry, and the mode-dispatching `workspaceRun.ts` helpers
  - `modules/codex/`, `modules/claude/`, `modules/agy/`: one adapter per engine (`runner`, `controller`, `runState`, `poller`, `stopRun`); Codex carries the extra command/executable/model/status surface
  - `modules/context/`: retrieval, chunk indexing, and workspace artifact construction
  - `modules/workspace/`: workspace path building, writability probe, cleanup, and collection artifact bundles
  - `modules/researchWorkspace/`: project persistence, selection capture, verified evidence, project capabilities, and modeless-window UI
  - `modules/studio/`: project documents, sandboxed editors, reviewed AI proposals, local compilers, kernels, references, and project bundles
  - `modules/discovery/`: provider search, live evidence verification, ranking, and discovery prompt/parsing contracts
  - `modules/criticalRead/`: the seven-step reader-first Critical Read workflow
  - `modules/ui/`: reusable pane controls, transcript windowing, disclosure state, and popover behavior
  - `modules/components/`, `message/`, `note/`: rendered messages, note output, and reusable view helpers
  - `modules/tools/`: paper workspace content, bounded PDF reads, and text splitting
  - `modules/translation/`: response-language selection and translation prompt helpers
  - `modules/autoHighlight/`: exact local PDF matching and owned Zotero highlight creation
  - `modules/figureExplain/`: area-annotation figure/table explanation: caption locator, prompt, parser, and run workflow
  - `modules/researchBrief.ts`, `paperTools.ts`, `paperCompare.ts`, `relatedRecommendations.ts`: structured paper workflows
  - `modules/comprehensionCheck/`: Paper Mastery prompts, parser, and round/topic state
  - `modules/session/`: paper-scoped session history service, snapshot capture/apply, and the silent-turn filter that keeps tool JSON out of replayed chat
  - `modules/.../prompt*.ts`, `modules/context/promptPreviewBuilder.ts`: prompt assembly and output-shape guardrails
  - `modules/paperArtifact*.ts`: persistence/reuse of paper artifacts
  - `utils/`: shared helpers, including `prefs.ts` (`getPref`/`setPref`)
- `addon/`: Zotero addon bootstrap, `prefs.js` defaults, `preferences.xhtml` settings UI, locales, and the vendored OpenDataLoader JAR
- `packages/studio-editor/`: pinned DOCX editor and isolated PDF.js workspace
- `scripts/prepare-opendataloader.mjs`: vendors the OpenDataLoader runtime before start/build/release
- `scripts/zotero-plugin-cli.mjs`: development/build/release entrypoint
- `scripts/check-release-tag-version.mjs`: release guard that rejects a tag not matching `v${package.json.version}`
- `scripts/doctor.sh`: local setup/environment check
- `typings/`: Zotero and project-specific type shims, including the committed generated `prefs.d.ts`
- `test/`: Node-based regression tests for prompts, parsing, workflow logic, CLI integration, and artifact generation
- `docs/architecture.md`: how the pieces fit together and how a run actually executes
- `docs/manual-qa.md`: required real-Zotero runtime checklist
- `docs/prompt-contracts.md`: expected structured output shapes and prompt guardrails
- `docs/research-studio-spec.md`: Studio implementation contracts and format-specific verification limits
- `docs/academic-drafting.md`: reviewed DOCX manuscript workflow
- `README*.md`: user-facing product and setup docs in multiple languages

Local-only, not tracked: `.github/` except `workflows/` and `FUNDING.yml`, `docs/superpowers/`, `.worktrees/`, `reference/`, `build/`. Do not stage them and do not link to them from committed docs.

## Core command surface

- `npm install`: local development setup
- `npm ci`: clean reproducible install for verification or worktrees
- `npm test`: Node-based regression suite
- `npm run typecheck`: TypeScript typecheck for product source and Node tests (`addon/` remains excluded)
- `npm run build`: packages the Zotero add-on and vendors the OpenDataLoader runtime
- `npm run lint:check`: repository-wide read-only lint and formatting gate
- `npx eslint <paths>` / `npx prettier --check <paths>`: focused read-only checks while iterating
- `npm run lint:fix`: intentional repository-wide formatting and lint fixes

Development baseline: Node 22.18+, npm, Zotero 7-11, Java 11+ for OpenDataLoader extraction at runtime, and at least one local CLI if you want to exercise a real engine path.

Set `PAPERPILOT_CODEX_BIN` to an explicit Codex CLI executable to opt into the
CLI flag-ordering integration test. When unset, the test uses `codex` from
`PATH` and skips if the executable is unavailable.

## Working principles

- Prefer focused diffs over broad rewrites.
- Preserve paper-scoped behavior, compact reader-pane output, and clear separation between evidence and inference.
- Keep docs aligned with the codebase; do not describe roadmap ideas as shipped features.
- Prefer omission over fabrication when changing prompts, parsers, or paper summaries.
- Reuse existing patterns and utilities before introducing new abstractions.

## Change guidance by area

### Reader/UI changes

- Keep the Zotero reader pane usable on limited vertical space.
- Avoid introducing layouts that crowd chat history, controls, or workbench cards.
- If behavior is user-visible, update README/docs when the change affects setup, limitations, or workflows.
- Changes under `addon/` are not covered by `tsc`; review them carefully and prefer real Zotero validation when behavior or packaging changes.

### Prompt / structured-output changes

- Read `docs/prompt-contracts.md` before editing prompt or parser code.
- Preserve the required output shape for the touched workflow.
- Keep outputs compact and paper-grounded.
- Make unsupported or inferred content explicit rather than presenting it as a fact.
- Add or update focused regression tests whenever prompt contracts, parsing, or structured rendering changes.
- If a contract changes, update `docs/prompt-contracts.md` in the same PR.

### Provider / workspace / CLI changes

- Keep Codex CLI, Claude Code and Antigravity CLI behavior scoped to the active paper. Run state, mode overrides, pollers, and card state are keyed by `itemID` in `addon.data`; leaking state across papers is the most common regression here.
- Share workspace dispatch in `modules/ai/workspaceRun.ts` and the Claude and Antigravity chat lifecycle in `modules/ai/printController.ts`. Keep each engine’s command, protocol and state in its own adapter.
- Runs are file-based and polled, not streamed: the runner spawns a detached shell job that writes output, exit-code, and pid files, and the controller polls them every 800 ms. Preserve that contract when touching a runner or controller.
- Preserve workspace grounding behavior and compatibility fallbacks, including the `extractionMethod` distinction between `opendataloader-pdf` and `zotero-attachment-text`.
- A new workspace artifact is dead weight unless the prompt tells the engine to read it. Update the runner and the prompt together. All engines receive `CONTEXT_INDEX.md`. Codex always creates an empty `figures/`; figure explanation runs copy `figures/selected-region.png` for all three engines.
- If you touch OpenDataLoader or packaging flow, verify the build path still vendors the runtime correctly.
- Review changed `.mjs` files carefully and use targeted checks such as `node --check <file>` when relevant.

### Preference changes

Preferences are declared in three places that must stay in sync, or the setting silently does nothing:

1. `addon/prefs.js` — runtime default
2. `typings/prefs.d.ts` — generated by zotero-plugin-scaffold but committed
3. `addon/chrome/content/preferences.xhtml` — the settings UI

Read prefs through `utils/prefs.ts` (`getPref` / `setPref`), never `Zotero.Prefs` directly.

### Test changes

- Tests run on the Node test runner with `ts-node/register/transpile-only` and have no native Zotero runtime. They cover pure logic and bounded local process integration. The separate Python worker test requires `jupyter-client`, `ipykernel`, and `matplotlib`.
- To make new code testable, read Zotero globals lazily instead of importing them at module scope. Follow the `getGlobalZotero()` pattern in `modules/session/sessionHistoryRepository.ts`.
- Native panes, Zotero items, authenticated provider workloads and Word round trips belong in `docs/manual-qa.md`; mocked tests do not establish those runtime results.

### Docs changes

- Keep readiness claims conservative.
- Preserve the distinction between automated verification and real Zotero runtime QA.
- If shared product positioning or setup guidance changes, update translated README files that exist in-tree when the shared meaning changes.
- Keep the agent-doc split intact: `AGENTS.md` is canonical, `CLAUDE.md` stays a thin pointer plus Claude Code specifics, and `CONTRIBUTING.md` stays human-contributor oriented. Do not fork the same guidance into all three.
- Update `docs/architecture.md` when module boundaries, the run lifecycle, the workspace artifact set, or the persistence layers change.

## Verification expectations

Run the lightest set that proves the change, then report exactly what ran. Prefer read-only checks before auto-fixing commands.

- Baseline environment setup when dependencies are missing: `npm ci`
- Documentation-only changes: manual review of links, commands, and consistency
- Prompt/parser/workflow logic: `npm test` plus focused test updates
- Type-sensitive changes under `src/`, `test/`, or `typings/`: `npm run typecheck`
- Build/packaging changes: `npm run build`
- Lint/format validation: use `npm run lint:check` for the repository gate, or targeted `npx eslint <paths>` and `npx prettier --check <paths>` while iterating; run `npm run lint:fix` only when you intentionally want repository-wide writes/fixes
- Runtime-sensitive reader changes: use `docs/manual-qa.md` for Zotero checks when feasible

If you cannot run a relevant check, say so explicitly and explain why.

## Git hygiene

- Work on a focused branch.
- Do not mix unrelated workspace changes into the same commit or PR.
- If the main checkout is dirty, prefer a clean worktree or otherwise isolate your changes before editing.
- Before committing, inspect `git diff --stat` and `git status --short` to ensure only intended files are included.

## Pull request expectations

PRs should include:

- what changed and why
- files/areas touched
- verification performed
- any manual QA not performed yet
- screenshots or demo updates if the user-visible reader UI changed materially

## Avoid stale or generic guidance

Do not turn this file into a generic orchestration manifesto. Keep it repository-specific.
Avoid hardcoding volatile details such as temporary branches, one-off task plans, model marketing copy, or speculative future architecture.
