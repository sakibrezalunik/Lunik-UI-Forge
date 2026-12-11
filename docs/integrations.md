# Integrations

## The adapter contract

An AI coding platform needs to provide four things to use Lunik UI. Nothing else
is required, and no plugin API is assumed.

| Responsibility | What it means | Where it comes from |
| --- | --- | --- |
| Discovery | Know the skill exists and when it applies | `skills/lunik-ui/SKILL.md` frontmatter |
| Instruction delivery | Give the agent the workflow and references | `SKILL.md` + `knowledge/*` |
| Command execution | Allow `node tools/*.js` in the project | `skills/lunik-ui.js` → `commands` |
| Result interpretation | Read exit codes and `reports/latest.json` | `docs/verification.md` |

`skills/lunik-ui.js` is the machine-readable contract: name, version, file
paths, commands, guarantees, prohibitions, stopping conditions. Import it rather
than duplicating those strings in each adapter. The package exposes it as
`lunik-ui-forge/skill`:

```js
import { skill, brief, loadInstructions } from 'lunik-ui-forge/skill';
```

## Claude Code

The original target. Setup is described in
[`skills/lunik-ui/claude-code.md`](../skills/lunik-ui/claude-code.md).

**Verified status: not executed against Claude Code in this environment** —
Claude Code was not installed where this repository was built. The layout
follows the documented `SKILL.md` convention, but you should confirm it on your
machine rather than assume it works.

## CI (GitHub Actions)

`.github/workflows/ci.yml` is the maintained workflow. It runs on pushes and pull
requests targeting `main`:

| Job | What it does |
| --- | --- |
| `unit` | `npm ci` then `npm test`, on Node 20.11.0 (the declared minimum), 22.x and 24.x, on `ubuntu-latest` |
| `browser` | installs Playwright's Chromium with `--with-deps`, runs `npm run test:browser`, verifies both example applications with `tests/ci.config.json`, then re-runs `--plan` on the shipped default |
| `windows` | `windows-latest`, Node 22.x: installs Chromium without `--with-deps`, runs `npm test` and `npm run test:browser`, and uploads failure diagnostics from `reports/`, `artifacts/ci-failure/` and `tests/.tmp-test/` |

The two configurations do different jobs:

- **`lunik.config.json`** is the shipped default. Visual comparison is enabled,
  so a fresh checkout reports six failures for want of an approved baseline.
  That is the designed first run, not a CI candidate.
- **`tests/ci.config.json`** is identical except `checks.visual.enabled: false`.
  Every other check keeps its severity, so console, network, overflow, accessible
  names, labels, text contrast, non-text contrast, focus visibility, headings,
  landmarks, document metadata, keyboard semantics, links, expected elements and
  interactions are all still enforced. Verification reports `96 passed, 6 skipped` and exits `0`.
  `tests/unit/ci-config.test.js` fails if the two configurations drift apart.

CI never creates or approves a baseline. Pointing a workflow at the default
config would make every build red by design — which is why the safe config
exists rather than a relaxed set of checks.

Notes:

- Do not commit baselines generated on a developer's machine and compare them on
  a Linux runner unless you accept font-rendering differences. Either generate
  baselines inside the same container image, or keep the visual check at
  `warning` severity there. A baseline approved on a different browser build is
  reported `inconclusive`, not compared.
- `--strict` turns warnings into failures. Use it only if you have reviewed
  every warning currently reported.
- Upload `reports/`, `artifacts/ci-failure/` and the `tests/.tmp-test/` fallback
  when a run fails; the screenshots, diffs and preserved fixtures are the useful
  part. The maintained workflow does this with `if: failure()`, keeps the files
  for seven days, and enables `include-hidden-files` so dot-prefixed paths are
  not silently dropped. An empty upload warns instead of passing silently.

## Verifying an app you are already running

Point a page at a live URL instead of a served path:

```json
{ "id": "local-app", "url": "http://127.0.0.1:5173/" }
```

The built-in static server is not started when every page uses `url`. Everything
else — viewports, checks, baselines — works the same.

## Other platforms

Porting is a thin wrapper around the contract above. Practical guidance:

1. **Do not copy the knowledge files into your prompt.** Reference them; they are
   long and the agent should read the relevant one.
2. **Keep the baseline prohibition.** If the platform can run arbitrary shell
   commands, remove `tools/approve-baseline.js` from the allowed set — an agent
   that approves its own visual baselines has removed the only human check in the
   loop.
3. **Map the exit codes.** `3` means "could not verify" and must not be rendered
   as success.
4. **Prefer `reports/latest.json`** over scraping the terminal output.

## What this is not

- Not a UI component library. There is no runtime to install.
- Not a hosted service. Nothing is uploaded anywhere.
- Not a design generator. The examples are reference implementations, not output
  of an image model.
