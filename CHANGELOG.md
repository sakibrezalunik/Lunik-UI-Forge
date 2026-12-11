# Changelog

Notable changes to Lunik UI Forge are recorded here. The project follows
[Semantic Versioning](https://semver.org/). Dates are omitted for unreleased
work; entries describe capabilities that exist in this repository and are
covered by the test suite, not announced metrics.

## [0.2.0] — Unreleased

Release preparation for the first installable public package.

### Added

- **npm CLI entry points.** `lunik-ui-forge` (`tools/visual-verify.js`),
  `lunik-ui-approve` (`tools/approve-baseline.js`) and `lunik-ui-serve`
  (`tools/serve.js`) can be invoked directly after a local or global install,
  and `npx lunik-ui-forge` resolves the verifier.
- **Supported public export.** `import { skill } from 'lunik-ui-forge/skill'`
  exposes the machine-readable adapter contract. Package internals are not
  exported.
- **Seventeen browser checks**, including text and non-text contrast, focus
  visibility, headings, landmarks, document metadata, keyboard semantics,
  target size, accessible names, labels, links, overlap/overflow, console and
  network errors, expected elements, configured interactions and visual
  comparison.
- **Responsive and accessibility fixtures.** Each check has a failing fixture;
  the two bundled dashboards are measured at desktop, tablet and mobile
  viewports, and the accessibility suites cover focus, contrast, headings,
  landmarks, metadata, keyboard semantics and WCAG 2.5.8 target size.
- **Shared design tokens.** One generated `knowledge/tokens.css` is used by both
  examples, with a unit test that rejects drift and re-declared tokens.
- **Reporting formats.** Self-contained interactive HTML, JSON, Markdown, JUnit
  XML and SARIF 2.1.0, selected with `--report` and redirected with `--out`.
- **Visual baseline safety.** Human approval requires a run id, an exact
  SHA-256 and `--confirm`; the verifier never writes baselines. Approval uses an
  exclusive lock, a journal, staged hashing, atomic replacement, rollback and an
  append-only manifest with tamper and browser-build detection.
- **CI coverage.** Ubuntu unit tests on Node 20.11.0, 22.x and 24.x, a Ubuntu
  browser/example job, and a Windows unit-and-browser job, with token checks in
  every job.

### Changed

- Package version is `0.2.0`; the skill manifest reports the same version.
- The package ships `CHANGELOG.md` and keeps tests, review evidence, CI
  configuration and generated artifacts out of the tarball.
- CI failure uploads now exist for all three job types. The Ubuntu unit matrix
  uploads preserved diagnostics under a per-leg artifact name, and all three
  uploads enable hidden files so the dot-prefixed `tests/.tmp-test/` evidence is
  not silently dropped.
- README installation now documents the npm and `npx` workflow alongside the
  clone-and-run workflow, and the test totals match the current suite.

### Fixed

- Cross-platform checkout issues: CRLF-tolerant workflow tests, LF-pinned CLI
  shebangs, and a report title that no longer depends on the checkout directory
  name.
- Approval lock contention and interrupted-approval recovery are covered by
  regression tests on Linux and Windows.
- CI failures now preserve diagnostics instead of discarding them with the
  runner, and hidden diagnostic files are included in uploaded artifacts.

### Compatibility

- Node.js **20.11.0 or newer**.
- Verified locally on Node 20.11.0, 22.21.1 and 24.21.0 on Windows; the hosted
  workflow covers Ubuntu Node 20.11.0, 22.x and 24.x plus Windows Node 22.x.
- Chromium through Playwright, or an installed Chrome/Edge channel. No macOS
  runner is configured.

### Known limitations

No visual baselines ship, so a fresh checkout reports six missing-baseline
failures by design. The visual check covers the first viewport before
interaction only. Contrast, focus and keyboard heuristics cannot see every
rendered state and default to warning severity. External links are not fetched,
and the Claude Code adapter is documented but was not executed in this
environment.

## [0.1.0] — Initial repository release

The first implementation of the toolkit: the verification engine, two example
dashboards, shared design knowledge, and the human-approved visual baseline
workflow.
