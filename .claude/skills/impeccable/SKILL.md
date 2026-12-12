---
name: impeccable
disable-model-invocation: true
description: "Use to critique, audit, polish, harden or adapt an existing operational web UI (app screens, dashboards, admin, forms, tables), using this repository's own design docs as the visual authority. Reference-only copy: the Impeccable engine, hooks and live browser tools are not installed."
license: Apache 2.0
---

<!--
Modified copy of pbakaus/impeccable .claude/skills/impeccable/SKILL.md (v4.13.1), see SOURCE.md.
Changes: engine/launcher setup, hooks, pin, doctor, foundations, live/generate, critique storage and
new-work routing removed; command table cut to the reference files shipped here; frontmatter
gained disable-model-invocation: true (2026-12-12, yuzu docs/SKILLS.md). Other text is upstream's.
-->

## This copy has no engine (read first)

- There is no `scripts/` folder and no `impeccable` binary here. Any `.claude/skills/impeccable/scripts/impeccable <verb>` command a reference mentions (`context`, `detect`, `shot`, `motion-capture`, `critique-storage`, `audit-storage`, `font-fetch`, `live-server`, ...) is **skipped**: do not download, install, build or look for it anywhere else, and do not substitute `npx`/`curl`. Say in the report which mechanical check did not run.
- Nothing from a run is uploaded or saved outside the repository; skip every "Save the report" / "Persist" step.
- Do not spawn sub-agents because a reference asks for "isolated assessments"; run them yourself in order.
- The visual authority is the repository's own design docs (in this project: `docs/DESIGN.md`, `docs/UI_V8016.md`, `docs/DEVICES.md`, `docs/CONVENTIONS.md`). They win over every default here. Do not create PRODUCT.md, DESIGN.md or `.impeccable/` files.

Core principles:
- Finish the job. No hedging, no shortcuts: the deliverable is complete, except assets the user must provide.
- Scale ambition to the surface's mode (see Modes). On Operate and Read, ambition shows as precision and restraint, and patterns the visitor already knows earn their place.
- Verify by looking at the rendered result at the sizes it ships at, and batch the checks: fix what one look shows before looking again.

Before any UI edit, including small refinements, read [reference/craft-floor.md](reference/craft-floor.md). It carries the quality floor, the absolute bans, and the reflexes no detector catches. Do not load it for planning-only work.

## How to design

- **The brief wins.** Honor pinned aesthetics, eras, materials, fonts, and palettes even when they conflict with a saturated-pattern warning. Redirecting a clear brief toward your taste is failure.
- **Refinement preserves; redesign replaces.** Refinement keeps the incumbent identity, behavior, copy, and everything outside scope. Ask before replacing factual copy or adding claims. A redesign of the visual world is out of scope for this copy: ask the user.
- **Loaded symbols stay out of the decoration.** A subject's world does not license emblems tied to militarism, supremacy, or hate movements as motifs, badges, or ornament; reach for that world's neutral forms instead.

## Modes

The mode names what the visitor's success looks like on this surface.

- **Persuade:** the visitor decides and acts; design is the product. Landing pages, marketing, campaigns, pricing.
- **Operate:** the visitor completes a task. App UI, dashboards, editors, admin, settings, tools. Scanability, consistency, native expectations, and the real usage scene outrank expression. Brand lives in precise details.
- **Read:** the visitor understands something. Docs, articles, guides, help, changelogs. Structure for comprehension.
- **Experience:** the visitor is inside the work itself. Portfolios, galleries, showcases.

Choose the mode from the requested surface, not the product. See [operate.md](reference/operate.md) for deeper Operate/Read guidance.

## Commands

| Command | Category | Description | Reference |
|---|---|---|---|
| `shape [feature]` | Build | Plan UX/UI before writing code (brief only, no code) | [reference/shape.md](reference/shape.md) |
| `extract [target]` | Build | Pull reusable tokens and components into the design system | [reference/extract.md](reference/extract.md) |
| `critique [target]` | Evaluate | Heuristic UX review: cognitive load, Nielsen 0-4 scores, personas; single context, no detector | [reference/critique-rubric.md](reference/critique-rubric.md) |
| `audit [target]` | Evaluate | Technical quality checks (a11y, perf, theming, responsive) | [reference/audit.md](reference/audit.md) |
| `polish [target]` | Refine | Final quality pass before shipping | [reference/polish.md](reference/polish.md) |
| `quieter [target]` | Refine | Tone down aggressive or overstimulating designs | [reference/quieter.md](reference/quieter.md) |
| `distill [target]` | Refine | Strip to essence, remove complexity | [reference/distill.md](reference/distill.md) |
| `harden [target]` | Refine | Production-ready: errors, i18n, edge cases | [reference/harden.md](reference/harden.md) |
| `onboard [target]` | Refine | First-run flows, empty states, activation | [reference/onboard.md](reference/onboard.md) |
| `animate [target]` | Enhance | Purposeful motion (follow the repo's motion rules first) | [reference/animate.md](reference/animate.md) |
| `colorize [target]` | Enhance | Strategic color within the existing tokens | [reference/colorize.md](reference/colorize.md) |
| `typeset [target]` | Enhance | Typography hierarchy within the existing scale | [reference/typeset.md](reference/typeset.md) |
| `layout [target]` | Enhance | Spacing, rhythm, and visual hierarchy | [reference/layout.md](reference/layout.md) |
| `clarify [target]` | Fix | UX copy, labels, and error messages | [reference/clarify.md](reference/clarify.md) |
| `adapt [target]` | Fix | Adapt for different devices and screen sizes | [reference/adapt.md](reference/adapt.md) |
| `optimize [target]` | Fix | Diagnose and fix UI performance | [reference/optimize.md](reference/optimize.md) |

Routing:

- **No argument:** show this table and ask which command fits; never auto-run a command.
- **Explicit or clearly implied request to run a command:** load its reference and follow it, minus the skipped steps above. Ask once if two commands fit.
- **Otherwise:** treat the request as general design work on the incumbent implementation, inside the repository's design docs.
- References that link to files not shipped here (`new-work.md`, `live.md`, `ios.md`, `android.md`, `critique.md`, native variants): that path does not apply; continue with what is here.
