<p align="center">
  <img src="assets/branding/github-hero.png" alt="Lunik UI Forge — design the interface, prove it in the browser">
</p>

# Lunik UI Forge

**Browser-verified UI engineering for AI agents and developers.**

[![CI](https://github.com/sakibrezalunik/Lunik-UI-Forge/actions/workflows/ci.yml/badge.svg)](https://github.com/sakibrezalunik/Lunik-UI-Forge/actions/workflows/ci.yml)

`v0.2.0` · MIT · Node.js ≥ 20.11 · Chromium

Lunik UI Forge is a verification layer for interface work. It gives an AI agent
or a developer a repeatable way to go past “the screenshot looks fine”: render
the page in a real browser, run seventeen checks, capture a deterministic screenshot,
compare it with an approved baseline, and produce evidence for every verdict.

It is not a component library, a design generator, or a screenshot service. It is
the part that decides whether a UI still behaves — and still looks — the way a
human agreed it should.

> **v0.2.0.** The first npm-installable release of this toolkit. No visual
> baselines are shipped. On a fresh checkout `npm run verify` reports
> **96 passed and 6 failed**, and all six failures are the visual check waiting
> for a human-approved baseline. That is the designed first run, not a broken
> install. See [Baselines are a human decision](#baselines-are-a-human-decision).

**Contents:** [What it checks](#what-it-checks) · [Examples](#see-it-in-action) ·
[How a run works](#how-a-run-works) · [Install](#install) ·
[Baselines](#baselines-are-a-human-decision) · [Documentation](#documentation)

## What you get

- **Seventeen browser checks** with page, viewport, severity, evidence, a suggested
  fix, and artifact paths — not a single green/red line.
- **A real browser and a real origin.** Playwright Chromium loads every page over
  HTTP — from the built-in static server for local `path` pages, or from the URL
  you provide — at each configured viewport.
- **Screenshots and pixel diffs** produced under fixed locale, timezone, colour
  scheme, reduced-motion, and device-scale conditions.
- **A human-controlled baseline gate.** The verifier can read baselines; it can
  never write one. Approval is a separate command with a run id, a specific
  SHA-256, and `--confirm`.
- **Two complete example applications** — Northwind, a SaaS revenue dashboard,
  and Sentinel, a security operations console — both static and dependency-free.
- **No LLM calls, no telemetry, no API keys.** Verification is local and does not
  depend on the public internet.

## What it checks

| Check | What it catches |
| --- | --- |
| `console` | Uncaught exceptions and `console.error` during load and interactions |
| `network` | Failed requests and 4xx/5xx responses, with a bounded observation window |
| `overflow` | Horizontal page scroll, with the offending elements named |
| `a11yNames` | Controls and images with no accessible name, read from the real accessibility tree |
| `labels` | Form controls without an associated label, and `label[for]` pointing nowhere |
| `contrast` | WCAG 2.2 AA text contrast, plus an explicit “could not measure” count |
| `nonTextContrast` | Control boundaries and fills against WCAG 1.4.11’s 3:1, with a separate manual-review bucket |
| `focusVisible` | Whether keyboard focus produces a visible indicator, walking the real Tab order |
| `links` | Broken same-origin links, unresolved `#fragment`s, and placeholder links |
| `elements` | Expected selectors that are missing, hidden, or contain the wrong text |
| `targetSize` | Pointer targets under WCAG 2.5.8’s 24 × 24 px minimum, honouring the spacing and inline exceptions |
| `headings` | Missing or empty headings, ARIA headings without a level, and outline order |
| `landmarks` | Missing or duplicated main landmarks, unnamed repeated regions, misplaced banner/contentinfo |
| `documentMeta` | Page title and document language, with placeholder and BCP-47 checks as advice |
| `keyboardSemantics` | Unreachable role-based controls, click-only elements, invalid roles, hidden focusable content, Label in Name |
| `interactions` | Scripted flows that no longer reach the expected state |
| `visual` | A screenshot that differs from the approved baseline |

Every result carries the page, viewport, severity, status, evidence, remediation,
artifacts, and duration. Warnings stay warnings. A check that ran but could not
produce a trustworthy answer is `inconclusive` — never folded into a pass.

The six accessibility checks added in Phase 34 (`nonTextContrast`, `focusVisible`,
`headings`, `landmarks`, `documentMeta`, `keyboardSemantics`) also default to
**warning**. Each one separates what it measured from what it inferred: a control
over a gradient is reported as needing manual review rather than counted as a
pass or a failure, and a skipped heading level or a second `<h1>` is listed as a
recommendation without failing the run. A green result means “no structural
defect was measured here”, not “this page is WCAG conformant”.

`targetSize` ships as a **warning** at `24` px, not an error. The size rule is
mechanical, but the spacing and inline exceptions are judgement calls about how
a control is actually hit; a warning keeps the finding visible without pretending
the check is authoritative on every design. `--strict` makes warnings fatal when
a team is ready for that.

Phase 34 used `nonTextContrast` to find 19 control boundaries below 3:1 in the two
examples — every one traced to the shared `color.border-strong` token. Phase 35
corrected that token in the JSON source (light `#98a2b3` → `#7f8899`, dark
`#4d5a6d` → `#62738c`), regenerated `knowledge/tokens.css`, and locked the result
out with a token-level unit test that checks both generated themes and a browser
suite that re-measures both examples at three viewports in the theme each ships.
Both examples now report zero non-text-contrast findings, and `npm run verify` is
green apart from the six missing baselines it is designed to report.

## Shared design tokens

`knowledge/design-tokens.json` is the authoritative token source. Both example
applications link one generated stylesheet instead of each declaring their own
copy of the same palette, scale, and spacing:

```text
knowledge/design-tokens.json   authoritative: light + dark theme sets
        │  tools/generate-tokens.js
        ▼
knowledge/tokens.css           generated, committed, linked by both examples
```

```bash
npm run tokens          # regenerate knowledge/tokens.css
npm run tokens:check    # fail on drift, naming file, variable, expected and actual
```

Generation is deterministic and resolves its paths from the repository, not the
current directory, so `npm run tokens` produces byte-identical output anywhere.
`tokens:check` fails when the committed CSS is stale, when a variable is missing,
or when either example re-declares a token the generated file owns. CI runs it on
every push and pull request.

### Themes

The generated file carries two complete colour sets:

- `:root` — the light set, and therefore the default.
- `html[data-theme="dark"]` — the dark set.

Each example declares its identity explicitly: Northwind is
`<html data-theme="light">` and Sentinel is `<html data-theme="dark">`. There is
deliberately **no `prefers-color-scheme` rule**, so the host operating system
cannot change an application’s established appearance. Setting `data-theme` to
the other value switches the whole colour set, and `color-scheme` follows it.

What stays in each example’s own CSS is what is genuinely its own: Northwind’s
navigation rail, subtle surface, and accent-strong; Sentinel’s darker rail and
severity palette. Shared values are not duplicated, and a test fails if one is
added back.

One shared value carries an accessibility contract rather than only a look:
`--color-border-strong` draws input, button and chip outlines, so it must reach
WCAG 1.4.11’s 3:1 on every themed surface. `tests/unit/design-tokens.test.js`
enforces `border-strong` against `bg`, `surface` and `surface-muted` in both
themes, and also checks that the decorative `border` token stays below that
threshold so it is never silently promoted to a control outline. Because neither
example ships a theme switch, flipping `data-theme` is a token-parity
diagnostic, not a supported mode. Both generated sets are live and their control
boundaries clear 3:1, but each example's bespoke rail, status and severity
colours have no counterpart in the other theme: measured with settled styles,
Northwind's alternate dark render leaves 19 text and 1 non-text finding, and
Sentinel's alternate light render leaves 4–14 text findings. That is why the
shipped theme is what the example suites assert, and the alternate-theme
measurements are recorded in the Phase 35 report rather than presented as a
passing mode.

## See it in action

Both examples ship with the repository, their design rationale, and real
screenshots captured from the actual pages.

### Northwind — a SaaS revenue dashboard

![Northwind SaaS dashboard at 1440px width](assets/screenshots/northwind-dashboard-desktop.png)

*The full Northwind dashboard at 1440px width (1440 × 1770). Source:
[`examples/saas-dashboard/`](examples/saas-dashboard/).*

Northwind is a calm, light workspace for a growth team: a metric row, a revenue
trend, a filterable accounts table, an empty state, and an activity feed. The
sidebar becomes a horizontal navigation strip on narrow screens, the metric row
stacks, and the table scrolls inside its card rather than widening the page.

<p align="center">
  <img src="assets/screenshots/northwind-dashboard-mobile.png" width="260" alt="Northwind dashboard at 390px width">
</p>

*The same page at 390 × 900. The navigation, sample-data note, search, and metric
stack are visible; no card is cut off.*

Design decisions and accessibility notes:
[`examples/saas-dashboard/DESIGN.md`](examples/saas-dashboard/DESIGN.md).

### Sentinel — a security operations console

![Sentinel cybersecurity dashboard at 1440px width](assets/screenshots/sentinel-dashboard-desktop.png)

*The full Sentinel dashboard at 1440px width (1440 × 1490). Source:
[`examples/cybersecurity-dashboard/`](examples/cybersecurity-dashboard/).*

Sentinel is a dark, dense console for an analyst working a queue: a posture
banner, four operational metrics, severity filters, an alert table, a timeline,
and asset-health meters. Severity and state are always carried by text as well
as colour. The alert queue scrolls inside its card, with a labelled cue rather
than a hidden scrollbar.

<p align="center">
  <img src="assets/screenshots/sentinel-dashboard-mobile.png" width="260" alt="Sentinel dashboard at 390px width">
</p>

*The same page at 390 × 1230. Posture facts become label/value rows and the
metric row stacks without horizontal page scroll.*

Design decisions and accessibility notes:
[`examples/cybersecurity-dashboard/DESIGN.md`](examples/cybersecurity-dashboard/DESIGN.md).

## How a run works

1. **Load and validate `lunik.config.json`.** Pages, viewports, check settings,
   severities, and thresholds are merged over defaults. A bad value exits `2`
   before a browser opens.
2. **Create one fresh context per page × viewport.** Locale, timezone, colour
   scheme, reduced motion, and device scale are pinned so rendering does not
   depend on the host machine.
3. **Serve local pages over real HTTP.** The built-in static server refuses paths
   outside the project root and sets `Cache-Control: no-store`. A page configured
   with `url` is loaded directly from that origin instead.
4. **Capture the initial screenshot.** It is taken before any check or scripted
   interaction can mutate the page.
5. **Run the checks.** The visual check compares that already-captured image
   against the approved baseline. It only reads `baselines/`.
6. **Run the scripted interactions last.** Each flow starts from a fresh load.
   When interactions are configured, console and network are finalised after a
   bounded observation window so a request raised by the final step is not
   missed.
7. **Write the report and choose an exit code.** `report.json`, `report.md`, and
   the screenshots are written per run; the four exit codes are listed below.

![Verification workflow](assets/diagrams/workflow.png)

*The automated path is read-only. Only the human approval path writes to
`baselines/`.*

## Architecture

![Architecture overview](assets/diagrams/architecture.png)

The tool is plain ESM with no build step. `tools/visual-verify.js` and
`tools/approve-baseline.js` are the entry points; `tools/lib/runner.js`
orchestrates the browser run; `tools/lib/checks/` contains one module per check;
`tools/lib/report.js` writes the evidence; and the baseline gate is split across
`approval-transaction.js`, `approval-lock.js`, `baseline.js`, and `diff.js`.

Two decisions are worth knowing:

- **Checks run inside the page.** Accessible names come from Chromium’s
  accessibility tree; contrast, labels, and overflow are computed from the live
  DOM and computed styles. Auditing markup with a DOM emulator would disagree
  with what a user sees.
- **Playwright’s `toHaveScreenshot()` is deliberately not used.** Its
  `--update-snapshots` mode rewrites baselines in place, which is exactly the
  automatic approval this project forbids. The diff is owned here, so approval
  can stay a separate, explicit command.

More detail: [Architecture and decisions](docs/architecture.md).

## Install

Node.js **20.11 or newer** is required.

### Use it in your project

```bash
npm install --save-dev lunik-ui-forge
npx playwright install chromium
```

Add a `lunik.config.json` at your project root (see
[Configuration](docs/configuration.md)), then run the installed CLI from that
directory:

```bash
npx lunik-ui-forge --plan
npx lunik-ui-forge
npx lunik-ui-approve --page <id> --viewport <name>
npx lunik-ui-serve --port 4173
```

A global install exposes the same commands directly:

```bash
npm install -g lunik-ui-forge
lunik-ui-forge --plan
lunik-ui-approve --page <id> --viewport <name>
lunik-ui-serve --port 4173
```

If Chrome or Edge is already installed, skip the Chromium download and set
`{ "browser": { "channel": "chrome" } }` in `lunik.config.json`; `"msedge"`
also works. If the browser cannot launch, verification exits `3` with the
install command in the message; it never reports a pass without a browser.

### Work on this repository

```bash
git clone https://github.com/sakibrezalunik/Lunik-UI-Forge.git
cd Lunik-UI-Forge
npm install
npx playwright install chromium
```

The npm scripts and direct `node tools/...` commands below use the bundled
examples and configuration.

## Quick start

```bash
node tools/visual-verify.js --plan
npm run verify
npm run serve
```

`--plan` validates the configuration and writes nothing; it prints the effective
pages, viewports, checks, output locations, and the next command. `npm run verify`
audits both examples at three viewports, and `npm run serve` previews them at
`http://127.0.0.1:4173`. In your own project, use the `npx` commands from
[Install](#install) instead.

The first real verification exits `1` with **96 passed and 6 failed**. All six
are `visual` checks reporting *“No approved baseline”* for the two examples at
three viewports. Nothing else should fail. If another check fails, it is a real
finding — read `reports/latest.md`.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every required check passed. Warnings may still be present. |
| `1` | At least one check failed. Read the report. |
| `2` | Usage or configuration error. Nothing was verified. |
| `3` | Verification could not run: browser, environment, navigation, or an inconclusive check. |

Code `3` exists so “the browser never started” can never be mistaken for “we
checked and it is fine” in a script or CI job.

### Approve your first baseline

A baseline is a claim that a rendering is correct, so approval is deliberately
two steps and deliberately human.

1. Capture the page and viewport:

   ```bash
   node tools/visual-verify.js --page saas-dashboard --viewport desktop
   ```

2. Open the screenshot path printed in the report and look at it.

3. Dry-run the approval. This writes nothing; it prints the run id, candidate
   path, image size, and SHA-256:

   ```bash
   node tools/approve-baseline.js --page saas-dashboard --viewport desktop
   ```

4. Confirm exactly the bytes the dry run printed:

   ```bash
   node tools/approve-baseline.js --page saas-dashboard --viewport desktop --run "RUN_ID" --approve-hash "SHA256" --note "initial approved baseline" --confirm
   ```

Replace `RUN_ID` and `SHA256` with the values the dry run printed. The quotes keep
the placeholders literal in PowerShell and `cmd`; the tool rejects them until they
are replaced. This one-line form works in PowerShell, `cmd`, and bash. The
documentation also shows a bash-style line continuation (`\`); PowerShell uses a
backtick instead.

A hash that does not match the candidate is refused and nothing is written.
Approval is one page and one viewport per invocation; there is no bulk mode.

## CLI

### Verify

```bash
npx lunik-ui-forge --plan
npx lunik-ui-forge
npx lunik-ui-forge --root ../my-app
node tools/visual-verify.js --plan
node tools/visual-verify.js
node tools/visual-verify.js --page saas-dashboard --viewport mobile
node tools/visual-verify.js --strict
node tools/visual-verify.js --quiet
node tools/visual-verify.js --config path/to/other.config.json
node tools/visual-verify.js --root "C:/path with spaces/project"
node tools/visual-verify.js --report all
node tools/visual-verify.js --report html,sarif --out review/reports
```

`--strict` turns warnings into failures; `--quiet` prints only the final summary.
The forward-slash Windows path works in PowerShell, `cmd`, and Git Bash.

`--report` selects extra outputs: `html` (the default), `junit`, `sarif`, `all`,
or `none`. Formats are additive — `report.json` and `report.md` are always
written. `--out <dir>` writes the selected formats to a directory of your choice
instead of the run directory; files with the same names are replaced, nothing is
deleted, and a typo in a format name is a usage error rather than a silent
omission.

### Approve and preview

```bash
npx lunik-ui-approve --page saas-dashboard --viewport desktop
npx lunik-ui-serve --port 4173
node tools/approve-baseline.js --page saas-dashboard --viewport desktop
node tools/approve-baseline.js --page saas-dashboard --viewport desktop --run "RUN_ID" --approve-hash "SHA256" --confirm
node tools/serve.js --port 4173
```

### npm scripts

| Script | Command |
| --- | --- |
| `npm run verify` | `node tools/visual-verify.js` |
| `npm run verify:strict` | `node tools/visual-verify.js --strict` |
| `npm test` | Unit tests; one drives a real verification, so it needs Chromium |
| `npm run test:browser` | Browser/integration tests |
| `npm run test:all` | Both suites |
| `npm run approve-baseline` | `node tools/approve-baseline.js` (still needs its arguments) |
| `npm run serve` | `node tools/serve.js` |

All options and their validation rules are in
[Configuration § CLI flags](docs/configuration.md#cli-flags).

## Configuration

Everything is driven by `lunik.config.json` at the project root. A page is either
served from the project root with `path`, or already running elsewhere with
`url`.

```json
{
  "viewports": [
    { "name": "desktop", "width": 1440, "height": 900 },
    { "name": "mobile", "width": 390, "height": 844 }
  ],
  "pages": [
    {
      "id": "home",
      "path": "/index.html",
      "expect": { "selectors": ["h1", "nav"] },
      "interactions": [
        {
          "name": "empty state is reachable",
          "steps": [
            { "click": "[data-filter='churned']" },
            { "expectVisible": "[data-empty-state]" }
          ]
        }
      ]
    }
  ],
  "checks": {
    "contrast": { "enabled": true, "severity": "warning" },
    "visual": { "enabled": true, "maxDiffRatio": 0.001, "pixelThreshold": 0.1 }
  }
}
```

- `id` becomes a directory under `reports/` and `baselines/`, so it must match
  `^[a-z0-9][a-z0-9._-]*$`. Viewport names use the same rule.
- `path` starts with `/` and is served from the project root by the built-in
  static server. If your app is already running in dev mode, use `url` instead;
  `url` wins when both are present.
- `expect.selectors` tells `elements` what must be present and visible.
  `interactions` scripts flows that must keep working.
- `design` is documentation only. The verifier does not parse it.

Every field, threshold, and interaction step:
[Configuration](docs/configuration.md).

## Reports and evidence

```text
reports/<run-id>/
├── report.html                 interactive report (default)
├── report.json                 machine-readable, schemaVersion 1
├── report.md                   human-readable summary
├── junit.xml                   with --report junit or all
├── lunik.sarif                 with --report sarif or all
├── assets/expected/<page>/<viewport>.png   approved baseline, copied for comparison
├── screenshots/<page>/<viewport>.png
└── diffs/<page>/<viewport>.png     only when a comparison produced a diff
```

`reports/latest.html`, `latest.json` and `latest.md` point at the newest run.
`reports/` is disposable and git-ignored; `baselines/` is not.

A failed run is meant to be useful without rerunning it: the report names the
page, viewport, check, severity, observed evidence, a suggested fix, and the
artifact paths. Start with the HTML report.

### The HTML report

`report.html` is one local file with inline CSS and JavaScript. Its images are
sibling files, so copy the **run directory**, not the HTML file alone, if you
want to share it. It needs no server and no network access: open it from disk.

It shows the run's result, totals, accessibility findings, viewports, every
finding with its evidence and suggested fix, and one visual comparison per page
and viewport. Filters (status, check, page, and a text search) and image zoom are
progressive enhancements; every finding, and the side-by-side comparison, is in
the document without JavaScript. The comparison tabs are radio inputs, so they
work from the keyboard and without scripting.

All content is HTML-escaped, and absolute project paths are rewritten to `.`
before display, so a report can be attached to a ticket without publishing the
machine's directory layout.

### Expected versus actual

An "expected" image is shown only when `baselines/manifest.json` holds an
approval whose recorded SHA-256 still matches the file on disk. The baseline is
copied once into `reports/<run-id>/assets/expected/`, and the report offers:

- **Side by side** — expected and actual at the same rendered width, with zoom.
- **Overlay** — the actual image over the expected one, with an opacity slider.
- **Difference** — the diff image, the changed-pixel count and percentage, the
  configured tolerance and pixel threshold, and the image dimensions.

A pixel difference describes rendering, not correctness: reflow, font
rasterisation, anti-aliasing and scrollbars change pixels without a defect, and a
difference says nothing about accessibility or meaning. An overlay is only shown
when the two images have identical dimensions.

No approved baselines ship with this repository. On a fresh checkout the report
honestly shows the captured screenshot with **No approved baseline** and the
approval command, rather than inventing an expected image. Approving one is a
separate, human action; `tools/visual-verify.js` never writes to `baselines/`.

### JUnit and SARIF

`junit.xml` is mapped so CI cannot misread it: a `fail` is `<failure>`, an
`inconclusive` check is `<error>` (it is never a pass), a `skipped` check is
`<skipped>`, and a `warning` is a passing test with the warning in `<system-out>`
unless the run used `--strict`.

`lunik.sarif` is SARIF 2.1.0 with one rule per check. A `fail` is level `error`, a
warning-severity violation stays `warning`, `inconclusive` is `note` with kind
`review`, and `skipped` is `none`. Element selectors become logical locations;
no line or column is invented, and a source location is emitted only when the
page was served from this project. WCAG criteria come from each check's own
evidence where it reports them. Neither file claims a schema validation it did
not receive — see [Verification § Report formats](docs/verification.md#report-formats).

## Baselines are a human decision

`tools/visual-verify.js` **never writes** to `baselines/`. A missing or
unapproved baseline is a **failure**, not a skip and not a warning. Approving is
the only write path, and it requires all three of `--run`, `--approve-hash`, and
`--confirm`.

The approval records the image’s SHA-256, the run and candidate it came from,
what it replaced, and an append-only history in `baselines/manifest.json`. A
baseline edited by hand is detected and reported as `inconclusive` instead of
being trusted. A baseline recorded on a different browser build is also
`inconclusive`: rendering differs between builds, so the comparison is not
trustworthy.

The approval transaction takes an exclusive lock, writes a journal, stages and
hashes the candidate, replaces each file atomically, and verifies a rollback if
something fails. It is about process failure on a live filesystem, not power
loss; the exact durability boundary is documented in
[Verification § Durability boundary](docs/verification.md#durability-boundary).

### What a baseline covers

One baseline is one screenshot of the **first viewport**, captured before any
interaction, with motion frozen and locale, timezone, colour scheme, and device
scale pinned. It does **not** cover:

- content below the fold, or the full page;
- another viewport width;
- hover, focus, disabled, empty, or post-interaction states;
- a scrolled table position;
- whether the layout is actually good.

A green visual check means one image still matches an image a human approved.
It does not mean the interface is correct. The other sixteen checks cover
different failure modes; responsive behaviour is covered by the browser test
suite.

Capture is deterministic: motion is frozen, fonts are awaited, the browser
context pins locale, timezone, colour scheme and device scale, and the image is
taken before any check or interaction can mutate the page.
`tests/browser/screenshot-determinism.test.js` proves it by running the verifier
twice and comparing the SHA-256 of both screenshots. None of the seven
interactive states (hover, focus, disabled, selected, empty, loading, error) is
pixel-compared; each example implements default, hover, keyboard focus,
selected, disabled and empty states, which are exercised by
`interactions`/`focusVisible` assertions and by the browser suite, and neither
implements a loading or error state. Adding state screenshots would be a new
product capability, not a bug fix.

Demonstration baselines are deliberately not shipped, because a baseline is tied
to the browser build that produced it. The honest first-run state is the point.

## Project structure

```text
.github/                 CI workflow
assets/                  branding, screenshots, editable diagram sources
baselines/               approved screenshots + manifest (empty until you approve)
docs/                    getting started, configuration, verification, architecture…
examples/                Northwind (saas-dashboard) and Sentinel (cybersecurity-dashboard)
knowledge/               design principles, tokens, accessibility, layout, heuristics
skills/                  agent workflow + machine-readable manifest
tests/                   unit + browser tests, with pass and deliberately-failing fixtures
tools/                   visual-verify.js, approve-baseline.js, serve.js, lib/, lib/checks/
lunik.config.json        pages, viewports, check settings
```

## Testing

```bash
npm test
npm run test:browser
npm run test:all
```

`npm test` runs the unit suite; one of its tests drives a real verification, so
it needs Chromium as well. `npm run test:browser` runs the integration suite in
Chromium; `npm run test:all` runs both.

The suite is **304 unit tests and 160 browser tests (464 total), all
passing**. The browser suite includes fixtures that must fail, the
example dashboards’ interaction coverage, the full baseline-approval safety
model, one fixture per `targetSize` decision, focused fixtures for every
accessibility check (a suppressed focus ring, a ring that only appears for the
mouse, a clipped and an obscured ring, a borderless control identified by its
fill, a control over a gradient, valid and broken landmark structures, and
click-only or mislabelled controls), theme tests that load both examples at
desktop and mobile width under both host colour schemes, and a Phase 35
regression suite that re-measures both examples at all three viewports in the
theme each ships. A determinism test proves two independent verifier runs
capture byte-identical screenshots.

Both scripts go through `tests/run.js`, which discovers the files and passes
explicit paths to `node --test`. That keeps `npm test` working on the declared
minimum Node.js 20.11, where `node --test` has no glob support, and keeps it
identical on Windows and Linux.

### Continuous integration

`.github/workflows/ci.yml` runs the unit suite on Node 20.11.0, 22.x and 24.x on
Linux, then the browser suite and both example applications on Linux. One Windows
job runs both suites on Node 22.x, because rendering is the property that differs
per operating system; the Linux matrix already covers the Node version axis.

CI uses `tests/ci.config.json`: the default configuration with only the visual
check disabled, because no baselines are shipped and a pixel comparison on a
fresh checkout can only report “no approved baseline”. Every other check stays
enabled at its project severity, and no baseline is created or approved. A test
fails if that configuration drifts from `lunik.config.json`.

The workflow uploads diagnostics when a job fails. All three jobs keep
`reports/`, `artifacts/ci-failure/` and the `tests/.tmp-test/` fallback, include
hidden files so dot-prefixed evidence survives, and retain the artifact for
seven days. An empty upload is reported as a warning rather than passing
silently.

## Known limitations

- **No baselines are shipped.** Every visual check fails on a fresh checkout
  until a human approves that page and viewport, and baselines are only
  comparable on the class of machine and browser build that produced them.
- **Contrast cannot see everything.** Text over images or gradients and
  `opacity` chains are counted as unmeasurable, which is why contrast defaults
  to `warning` severity.
- **External links are not fetched.** Verification must not depend on the public
  internet. External hosts are counted, not requested.
- **Network observation is bounded, not monitoring.** A request that starts after
  the observation window is outside scope. A green network result means “no
  failure among the requests that were observed”.
- **The visual check is narrow by design.** Only the first viewport,
  pre-interaction, with no full-page, hover, focus, or below-the-fold coverage.
- **`targetSize` is a warning, not a conformance certificate.** It measures the
  rendered box of every interactive target at each configured viewport and
  applies 2.5.8’s 24 px rule, spacing exception, and inline exception. The
  criterion’s “essential” and “user agent control” exceptions cannot be inferred
  by a machine; exclude those deliberately with `checks.targetSize.ignore`. A
  passed run means no measured target violated the rule, not that the page is
  WCAG conformant.
- **The accessibility checks find structural defects, not conformance.**
  `focusVisible` presses Tab through the first `maxElements` stops (40 by
  default) and judges the computed indicator, so a ring drawn by a canvas or an
  SVG overlay is outside what it can see. `nonTextContrast` measures painted
  borders and fills; gradients and `opacity` chains are counted as unmeasurable.
  `keyboardSemantics` can see inline handlers, not `addEventListener`, and cannot
  tell whether a custom widget actually responds to Enter or Space. Every one of
  these defaults to `warning` for that reason.
- **Automated checks do not judge taste.** Hierarchy and appropriateness still
  need a human or the heuristics checklist.
- **The Claude Code adapter is documented, not executed.** Claude Code was not
  available in the environment where this was built.
- **No automatic baseline updates, auto-fix mode, or autonomous redesign loop.**

## Documentation

- [Getting started](docs/getting-started.md) — install, first run, first approval
- [Configuration](docs/configuration.md) — pages, viewports, checks, CLI flags
- [Verification](docs/verification.md) — what each check proves, and its limits
- [Architecture](docs/architecture.md) — module boundaries and decisions
- [Integrations](docs/integrations.md) — adapter contract and a CI example
- [Troubleshooting](docs/troubleshooting.md) — browser launch, config, baselines
- [Contributing](docs/contributing.md) — setup, adding a check, tests

## Contributing

Contributions are welcome. The project is plain ESM with no build step, so a
change is reviewable as the file that runs. For a new check, add a module under
`tools/lib/checks/`, register it in `tools/lib/runner.js`, give it a default in
`tools/lib/config.js`, and add a fixture that fails. Run `npm run test:all`
before opening a pull request. Details: [Contributing](docs/contributing.md).

## Licence and acknowledgements

MIT — see [LICENSE](LICENSE).

Runtime dependencies are `playwright` (Apache-2.0), `pngjs` (MIT), and
`pixelmatch` (ISC). The unit tests use `node:test`, the static server uses only
the Node standard library, and the browser tests reuse Playwright. Full license
notes: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The branding, diagrams, and both example dashboards are original work created
for this project. No third-party logos, stock imagery, or code from the
unverified inspiration links are included.
