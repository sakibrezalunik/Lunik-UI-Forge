# Verification

What each check actually inspects, what it can prove, and what it cannot. Read
the limitations column before trusting a green run.

## How a run works

For every page × viewport:

1. A fresh browser context is created at that viewport size, with
   `deviceScaleFactor: 1`, `locale: en-US`, `timezoneId: UTC`, the configured
   colour scheme, and `reducedMotion: reduce`.
2. The page loads over real HTTP from the built-in static server.
3. Motion is frozen with an injected stylesheet so nothing animates mid-audit.
4. One initial screenshot is captured **before** any check or interaction can
   mutate the page.
5. Checks run in the report order `console`, `network`, `overflow`, accessible
   names (`a11yNames`), `labels`, `contrast`, `links`, `elements`, `visual`,
   `interactions`. The visual check compares the already-captured screenshot
   against the approved baseline. The first two checks are pure functions over
   collected browser events, so their verdicts are finalised **after**
   interactions run: an error or failed request raised by a scripted flow is
   reported instead of being missed. Only the timing changes — the order in the
   report stays the same and each check is reported once.
6. Interactions run last, each from a fresh load.
7. The post-interaction observation window closes, and only then are `console`
   and `network` finalised — see [network](#network) for the exact policy and
   its limits.

A navigation failure aborts the whole page/viewport and produces a single
`navigation` result with status `inconclusive`.

## The checks

| Check | What it inspects | Default severity |
| --- | --- | --- |
| `console` | `console.error` calls and uncaught exceptions | error |
| `network` | Failed requests and responses with status ≥ 400 | error |
| `overflow` | Document width versus viewport width, plus the offending elements | error |
| `a11yNames` | The Chromium accessibility tree: controls and images with no name | error |
| `labels` | Form controls without an associated label; `label[for]` with no target | error |
| `contrast` | Declared text colour against the resolved background | warning |
| `nonTextContrast` | Control boundaries and fills against WCAG 1.4.11’s 3:1 minimum | warning |
| `focusVisible` | The indicator produced by keyboard focus, walking the real Tab order | warning |
| `links` | Broken same-origin links, unresolved `#fragment`s, placeholder links | error |
| `elements` | Configured selectors are present, visible, and contain expected text | error |
| `targetSize` | Rendered pointer targets against WCAG 2.5.8’s 24 × 24 px minimum | warning |
| `headings` | Heading presence, emptiness, ARIA levels, and outline order | warning |
| `landmarks` | Main landmark count, repeated landmark names, misplaced banner/contentinfo | warning |
| `documentMeta` | Page title and document language | warning |
| `keyboardSemantics` | Keyboard reachability, roles, hidden focusable content, Label in Name | warning |
| `interactions` | Scripted flows reach the expected DOM state | error |
| `visual` | Pixel diff against the approved baseline | error |

### console

Captures `console.error` and uncaught exceptions across the whole run: page load
**and** the configured interactions. `console.warn` and `log` are ignored on
purpose — they are too noisy to gate a build.

### network

Reports requests that failed outright and responses with a 4xx/5xx status, for
the whole run including requests made by interactions. `checks.network.ignore`
holds URL substrings to skip (favicon probes by default); it applies to failed,
cancelled and pending requests alike.

**What counts as a completed response.** A request stops waiting for an answer
as soon as its **response** arrives — the status is what the check judges. It is
not required that the page read the body: Chromium never emits
`requestfinished` for a fetch whose body is left unconsumed, so requiring that
event would leave a perfectly healthy request pending forever. The evidence
reports how many responses arrived without a finish event
(`counts.responsesWithoutFinishEvent`). A request that failed *before* any
response is a different state and is never described as a successful response.

**The observation policy.** Console and network are evaluated after interactions
run, but a request started by the last step may still be in flight — and an
interaction that debounces, awaits an animation frame, or queues a task starts
its request *after* the step returns. Evaluating immediately would report “all
requests succeeded” for a request that is about to 404.

So, when interactions are configured, the runner observes the network under two
separate budgets (`checks.network.observationWindowMs`, default 1000 ms, and
`checks.network.pendingTimeoutMs`, default 2000 ms):

1. **Observation window** — a fixed wait after the last interaction step. Every
   request initiated inside it is in scope, including ones dispatched by a
   timer, a debounce or an animation frame.
2. **Pending timeout** — a second budget for requests that started inside the
   window to receive a response. The drain stops as soon as nothing in-scope is
   waiting.

The window is never extended because requests keep arriving: the cost of a run
is bounded and predictable (`observationWindowMs + pendingTimeoutMs` worst case
per page/viewport, only when interactions are configured).

**The limitation, stated plainly.** Bounded observation is not monitoring.
A request initiated after the observation window closes is *outside the
observation scope*: it is not waited for, and it is not evidence that nothing
happened. Requests that do start after the window are counted in
`counts.outsideObservationWindow` and named in the message, but a request that
starts after the check has finished (or after the page closes) is not seen at
all. A green network result means “no failure among the requests that were
observed”, never “this page makes no failing requests”.

The verdict model keeps every state apart:

| Observation | Result |
| --- | --- |
| 4xx/5xx response, or a transport failure other than cancellation | `fail` |
| Response received (status inspected, body consumed or not) | counted as completed |
| Request cancelled before any response (`net::ERR_ABORTED`) | `pass`, with the count in the message and the URLs plus reason in evidence — “not evaluated”, never a silent success |
| Request invalidated by a document navigation | reported as cancelled with `reason: "navigation"`, never as a success |
| Request still pending when both budgets are spent | `inconclusive` (exit 3) — running out of time is not a pass |
| Request matching `checks.network.ignore` | excluded from the wait and the verdict, counted under `counts.ignored` |
| Request initiated after the window | outside the observation scope, disclosed and not counted |

Identical findings (same kind, URL and detail) are reported once, and each
request contributes at most one finding even when redirect hops or repeated
lifecycle events arrive.

**Cancellation and navigation.** Requests are tracked against the document that
issued them. When a frame swaps documents — a harness reload between
interactions, `location.reload()`, a link to another page — unanswered requests
from the previous document are resolved as cancelled with the reason
`navigation`. Chromium emits neither `requestfinished` nor `requestfailed` for
them, so without this they would sit in the pending set until the hard timeout.
A same-document navigation (`history.pushState`, a `#hash` change) does *not*
count as a new document, and a genuine transport failure reported for a request
already marked cancelled replaces the cancellation — observed evidence wins over
a speculative one.

**Long-lived connections.** A connection that never answers (an event stream, a
long poll, a websocket-style keepalive) has no verdict, so a non-ignored one
reaches the hard timeout and makes the check `inconclusive` (exit 3). If it is
expected to stay open, add it to `checks.network.ignore`; an ignored request
then neither blocks the wait nor forces exit 3, and does not hide failures from
other URLs.

### overflow

Compares `documentElement.scrollWidth` against `innerWidth`. When it overflows,
it lists the elements whose right (or left) edge passes the viewport, sorted by
how far they extend, with a CSS-ish selector path.

The failing fixture proves this catches the intended case. Real-world causes
worth knowing:

- A fixed-width panel or an image larger than the viewport.
- A grid or flex child without `min-width: 0`, which refuses to shrink below
  its content.
- **An absolutely positioned element inside a scrolling table.** If the scroll
  container is not `position: relative`, a `visually-hidden` label inside a cell
  anchors to the viewport and widens the page. This exact bug was found in this
  repository's own cybersecurity example during development.

### a11yNames

Reads the real accessibility tree over the DevTools protocol and reports
interactive roles (button, link, textbox, checkbox, tab, …) and images whose
computed name is empty. Each finding includes a snippet of the offending
`outerHTML`.

If the tree cannot be read, the result is `inconclusive`, never a pass.

### labels

Checks every `input`, `select`, and `textarea` (excluding hidden/submit/button/
reset/image) for an accessible association: `aria-label`, resolving
`aria-labelledby`, `title`, a wrapping `<label>`, or `label[for]`. Also reports
`label[for]` values that point at no element.

### contrast

Computes WCAG 2.2 AA ratios from declared colours: 4.5:1 for normal text, 3:1
for large text (≥24px, or ≥18.66px bold). The background is resolved by walking
ancestors and compositing any semi-transparent layers over white.

**Cannot measure:**

- Text over background images or gradients (counted as `unverifiable`).
- `opacity` applied to an ancestor.
- Whether a passing ratio is actually comfortable to read.

Because of these gaps the default severity is `warning`, and every result states
how many elements could not be measured.

### links

Resolves in-page `#fragment` links against the DOM, fetches same-origin and
relative links over HTTP, and flags `href="#"` or empty links as placeholders.
External hosts are counted but not fetched: a remote outage is not a defect in
this project, and verification should not depend on the public internet.

### elements

Checks the `expect.selectors` from the page config: present, visible, and — when
`text` is given — containing the expected substring. This catches "the app did
not boot", which a screenshot can miss when an empty page looks plausible.

### targetSize

Measures every interactive target’s **rendered box in CSS pixels** at the
current viewport and applies WCAG 2.2 Success Criterion 2.5.8 (Target Size
(Minimum), AA). Default severity is `warning`.

Candidates are `a[href]`, `button`, `input` (except hidden), `select`, `textarea`,
`summary`, the interactive ARIA roles, and `[tabindex]` other than `-1`.

A target passes if it is at least `minSize` × `minSize`. Otherwise:

| Situation | Outcome |
| --- | --- |
| A 24px-diameter circle centred on the target intersects no other target | **exempt** — the spacing exception |
| The target is an inline box inside a text flow, its height bounded by the line-height | **exempt** — the inline exception |
| Neither applies | **violation** — reported with size, nearest target, and distance |
| Two targets partially overlap | **violation**, named as overlapping |
| A small control sits inside a larger target | **violation**, flagged `nested` |

Deliberate boundaries:

- A target alone on a page is exempt by spacing even when it is smaller than
  24px. That is the criterion’s own logic, not a pass on size.
- Touching is not intersecting: a circle exactly tangent to a neighbouring target
  does not fail.
- A checkbox or radio inside a `label` is measured as the label, because that is
  the area the user actually clicks.
- `display: none`, `visibility: hidden`, `[inert]`, zero-size boxes, `disabled`,
  and `aria-disabled="true"` are not targets and are counted separately.
- The criterion’s “essential” and “user agent control” exceptions cannot be
  inferred from the DOM. Exclude those controls with
  `checks.targetSize.ignore` instead of weakening the thresholds.
- Each configured viewport is measured independently, so a control that grows or
  shrinks across breakpoints is judged at its real size.
- A passing run means no measured target broke the rule at the configured
  viewports. It is not a claim of WCAG conformance.

### nonTextContrast

Measures what identifies a component — its border or its fill — against the
adjacent background, per WCAG 2.2 SC 1.4.11 (Non-text Contrast, AA). Default
severity is `warning`.

Every measurement lands in exactly one bucket, and only `fail` is a finding:

| Bucket | Meaning |
| --- | --- |
| `pass` | The better of the painted border and the painted fill reaches 3:1 |
| `fail` | Neither reaches 3:1, with the ratio, the winning paint and the alternatives recorded |
| `manual` | A gradient, image, translucent ancestor or unsupported colour syntax makes the ratio unmeasurable |
| `notApplicable` | Disabled controls, text-only controls, and fields with neither border nor fill |

Deliberate boundaries:

- **Either boundary or fill may pass.** Testing only the border would fail a
  borderless button whose dark fill already distinguishes it.
- A translucent paint is composited over the resolved ancestor background before
  measuring; an unparseable ancestor background becomes `manual`, never a guess.
- Disabled controls are exempt, as the criterion states, and are reported as
  `notApplicable` rather than silently skipped.
- Repeated identical findings (fifteen ghost buttons in a table) collapse into one
  entry with an `occurrences` count; the raw element count stays in `counts`.
- Icons are measured as graphical objects when their fill is what conveys meaning.

Both bundled examples are measured at desktop, tablet and mobile width. Phase 34
found 19 boundaries below 3:1 (Northwind 6, Sentinel 13 per viewport), all traced
to `color.border-strong`. The token was corrected in
`knowledge/design-tokens.json` and re-measured:

| Theme | Boundary | Previous | New | Worst adjacent surface |
| --- | --- | --- | --- | --- |
| light | `border-strong` | `#98a2b3` — 2.36:1 on `bg` | `#7f8899` | 3.15:1 on `surface-muted` |
| dark | `border-strong` | `#4d5a6d` — 2.54:1 on `surface` | `#62738c` | 3.36:1 on `surface-muted` |

The check runs on the rendered page in whatever theme the page declares, and both
examples are measured at all three viewports in the theme each ships.
`tests/unit/design-tokens.test.js` fails if a token change drops the boundary
below 3:1 on `bg`, `surface` or `surface-muted` in either generated theme, and
`tests/browser/example-contrast.test.js` re-measures both pages at all three
viewports.

Neither example ships a theme switch. Flipping `data-theme` is therefore a
diagnostic of the shared token set, not a supported mode, and the measurement is
reported as such. With styles settled, the generated control boundaries clear
3:1 in both themes, but each example's own rail, status and severity colours have
no counterpart in the other theme: Northwind's alternate dark render leaves 19
text and 1 non-text finding (chart fill, plan tags, chart-axis text), and
Sentinel's alternate light render leaves 4–14 text findings (severity and state
pills, muted text). Those surfaces are deliberately single-theme; making the
alternate render conformant would be a theme redesign, not a contrast fix. Note
that Chromium can return stale child colours for one frame after `data-theme`
changes, so any such measurement must wait for a style flush before reading.

### focusVisible

Presses Tab through the page and inspects the element that actually receives
focus, so `:focus-visible` is exercised the way a keyboard user exercises it. A
`focus()` call would not prove the same thing.

| Mechanism | Meaning |
| --- | --- |
| `outline` | A painted outline with a non-zero width and non-transparent colour |
| `box-shadow` | At least one visible shadow layer (a fully transparent shadow does not count) |
| `paint` | Background, text, or border differs from the unfocused baseline |
| `none` | Nothing changed — reported as a 2.4.7 defect |

Enforced: 2.4.7 Focus Visible (AA). An indicator that is fully covered by an
overlay, or cut away entirely by an `overflow: hidden` ancestor, is a 2.4.11
Focus Not Obscured (Minimum, AA) defect instead. The check does **not** walk the
remaining 2.4.11 exception cases, which need a human.

Advisory only (2.4.13, AAA): an outline thinner than `minIndicatorThickness`, an
indicator below `minIndicatorContrast` against the adjacent colour, and an
indicator that comes from `:focus` rather than `:focus-visible`.

Limits: the walk stops after `maxElements` tab stops (40 by default) so a huge
page cannot hang the run. An indicator drawn inside a canvas, an SVG overlay or a
pseudo-element is not visible to `getComputedStyle` and is reported as `none`
with the usual remediation; treat that as a prompt to look, not as proof.

### headings

Reads the rendered heading structure. The split between defects and
recommendations is the point of the check:

| Finding | Class | Criterion |
| --- | --- | --- |
| Empty heading (no text, label, or image alt) | defect | 1.3.1 (A) |
| `role="heading"` with no usable `aria-level` | defect | 1.3.1 (A) |
| No level-1 heading on a page with headings | defect | 1.3.1 / 2.4.1 (A) |
| Skipped level (`h2` → `h4`) | recommendation | 1.3.1 guidance |
| More than one `h1` | recommendation | 1.3.1 guidance |
| Outline starts below `h1` | recommendation | 1.3.1 guidance |

Skipped levels and multiple `h1`s are explicitly *not* WCAG failures, so they are
reported as advisories and never fail the run. Large bold elements that look like
headings but are not marked up are listed separately, capped at five, and
described as low confidence.

### landmarks

| Finding | Class | Criterion |
| --- | --- | --- |
| No main landmark | defect | 1.3.1 / 2.4.1 (A) |
| More than one main landmark | defect | 1.3.1 (A) |
| Repeated landmarks sharing a name, or any of them unnamed | defect | 1.3.1 (A) |
| Explicit `banner`/`contentinfo` nested inside sectioning content | defect | 1.3.1 (A) |
| Main nested inside a sectioning element | recommendation | 1.3.1 guidance |

Repeated regions with *distinct* names pass; the check does not flag the second
`nav` merely for existing. `header`/`footer` only become banner/contentinfo at the
page level, which is why the nesting rule reports a role that silently does not
apply.

### documentMeta

Defects: a missing or empty `<title>` (2.4.2, A) and a missing or empty `lang`
(3.1.1, A). Advisories: a title that looks like a placeholder, a `lang` tag that
is not a plausible BCP-47 subtag, a missing charset declaration, and a missing
viewport declaration. Whether the declared language actually matches the content
is not verifiable automatically and is stated as such in the evidence.

### keyboardSemantics

| Finding | Class | Criterion |
| --- | --- | --- |
| Invalid ARIA role | defect | 4.1.2 (A) |
| Interactive role with no tab stop | defect | 2.1.1 / 4.1.2 (A) |
| `onclick` on a non-interactive element with no role | defect | 2.1.1 (A) |
| Focusable element inside `aria-hidden="true"` | defect | 1.3.1 / 4.1.2 (A) |
| Accessible name that does not contain the visible label | defect | 2.5.3 (A) |
| `aria-label` and `aria-labelledby` both present | recommendation | 4.1.2 guidance |

Scope is split so the same element is not reported twice: accessible names belong
to `a11yNames`, link targets to `links`, label association to `labels`, and focus
visibility to `focusVisible`. This check can see inline handlers only; a listener
attached with `addEventListener` is disclosed as manual review, as is whether a
custom widget implements Enter/Space.

### interactions

Replays the configured step sequences. Each interaction reloads first so state
cannot leak between flows. Failures name the step index and the expectation that
was not met.

### visual

Compares the screenshot against `baselines/<page>/<viewport>.png`.

- No baseline → **fail**, with the exact approval command in the remediation.
- Baseline present but not in the manifest, or with a mismatched SHA-256 →
  **inconclusive**. Someone edited it outside the approval workflow.
- Manifest entry without a valid SHA-256 fingerprint → the run is refused as a
  configuration error (exit 2) before any page is opened. Integrity fails closed:
  an entry that could omit its hash could vouch for an image the tool never saw.
- Baseline recorded on a different browser version → **inconclusive**. Rendering
  differs between builds, so the comparison is not trustworthy.
- Size change → fail. Layout or scrollbar behaviour changed.
- Pixel difference above `maxDiffRatio` → fail, with a diff image.

## Visual baseline contract

A baseline is a screenshot someone looked at and approved. It is worth being
precise about how little that promises, because "the visual check is green" is
easily read as "the interface is correct", and it does not mean that.

### What is captured

Every visual check compares exactly one image per page and viewport, produced
under these conditions:

| Property | Contract |
| --- | --- |
| Desktop viewport | 1440 × 900 |
| Tablet viewport | 834 × 1112 |
| Mobile viewport | 390 × 844 |
| Capture mode | First viewport only |
| Interaction state | Pre-interaction (captured before any scripted flow runs) |
| Motion | Frozen — `reducedMotion: reduce` plus an injected no-animation sheet |
| Browser | Chromium (the version is recorded in the manifest entry) |
| Full-page captures | Excluded |
| Below-the-fold content | Excluded |
| Interactive states | Excluded |
| Keyboard-focus screenshots | Excluded |
| Scroll-dependent states | Excluded |
| Determinism | Two independent runs produce byte-identical PNGs (`tests/browser/screenshot-determinism.test.js`) |

### What a baseline therefore represents

A baseline represents **only the configured first-viewport appearance at the
specified viewport, browser and capture conditions**. It does not represent the
complete page, the layout at any other width, any interactive state reached by a
scripted or human flow, any keyboard-focus state, or anything below the fold at
the captured viewport.

Consequences worth stating plainly:

- **A passing visual check is not proof of UI correctness.** It proves that one
  screenshot at one size still matches an image a human approved. The other
  checks in this tool (`overflow`, `contrast`, `labels`, `a11yNames`, `links`,
  `elements`, `interactions`, `console`, `network`) cover different failures, and
  the responsive behaviour of a page is covered by the browser test suite
  (`tests/browser/responsive-layout.test.js`), not by baselines.
- **Content below the fold is not covered.** On the example dashboards the mobile
  alert queue, the SaaS accounts table and both footers sit outside a first
  viewport capture entirely. A regression there can be invisible to a baseline.
- **Hover, focus, disabled, empty and post-interaction states are not covered.**
  The empty-state blocks, active filter chips and acknowledged alert rows never
  appear in a baseline image.
- **Scrolling changes what is on screen and is not captured.** A horizontally
  scrollable table is photographed at its scroll position of 0 only.

Extending visual coverage to full-page captures or interaction and
keyboard-focus states is a **future capability decision**, not something the
current implementation does. Until such a mode exists and is documented here,
no baseline may be described as covering them.

### State coverage today

The examples implement six of the seven states a reviewer usually asks about.
None of them is pixel-compared; each is covered by a behavioural assertion, which
is what the current architecture supports without a parallel screenshot system.

| State | Northwind | Sentinel | Covered by |
| --- | --- | --- | --- |
| Default | yes | yes | Baseline screenshot (once approved) |
| Hover | yes | yes | Browser tests assert computed styles; no screenshot |
| Keyboard focus | yes | yes | `focusVisible` Tab walk + `focus-visible.test.js` |
| Disabled | yes | yes | `interactions` + `keyboard-semantics`; exempt from 1.4.11 |
| Selected | yes | yes | `interactions` asserts `aria-pressed` / row state |
| Empty | yes | yes | `interactions` asserts the empty-state block appears |
| Loading | no | no | Not implemented by either example — nothing to capture |
| Error | no | no | Not implemented by either example — nothing to capture |

A state screenshot would need its own capture, naming and approval rules, and
baselines for states that depend on timing or data are exactly the kind of
unstable comparison this gate avoids. That is a capability decision for a later
phase, not a silent addition.

### Approval is a separate, human action

- `tools/visual-verify.js` **never** writes to `baselines/`. It only reads.
- A missing or unapproved baseline is reported as a **failure**, never silently
  accepted, skipped, or downgraded to a warning.
- Approving is the one command that writes there (`tools/approve-baseline.js`),
  and it is deliberately two steps. Run it **without** `--confirm` first: the dry
  run prints the run id, the candidate path, its SHA-256, the hash of the
  baseline it would replace, and — when a comparison is possible — writes a diff
  image into `reports/<run-id>/approval/` and prints that path.
- The approval has to name the candidate it approves: `--run <run-id>`,
  `--approve-hash <sha256>` and `--confirm` together. A hash that does not match
  the candidate this invocation read is refused and nothing is written, so a
  command line copied from an earlier run cannot approve a newer capture by
  accident. One invocation approves one page at one viewport; there is no bulk
  mode.
- A human must look at the captured screenshot before approving. The tool can
  tell you the pixels match; it cannot tell you the pixels are right. Tying the
  approval to a hash makes the *wrong* image harder to approve by accident — it
  does not prove anyone looked at the right one.
- **Demonstration baselines are deliberately not shipped.** A baseline is tied
  to the browser build that produced it: the manifest records that version and a
  different build is reported as inconclusive. A bundled demo image would either
  mislead on another build or teach users to approve mismatches. The safest
  demonstration is the honest fresh-checkout state: capture, inspect, approve one
  page, and re-verify it.

### How an approval keeps its two files consistent

An approval replaces two separate files — `baselines/<page>/<viewport>.png` and
`baselines/manifest.json`. No filesystem makes two replacements atomic together,
so the tool does not pretend it does. It serializes the work and makes it
recoverable instead:

1. **A lock**, `baselines/.approval.lock`, created with an exclusive create. It
   is taken *before* the manifest or baseline is read for the final decision, and
   held until the approval has committed or finished rolling back. A second
   approval waits up to 15 seconds (override with `LUNIK_APPROVAL_LOCK_TIMEOUT_MS`)
   and then exits 3 naming the owning PID and host. A lock is reclaimed
   automatically only when it is provably abandoned: same host, and the recorded
   PID no longer exists. A lock from another machine is never reclaimed, because
   its PID cannot be checked here. Nothing deletes a lock that might still be in
   use. A create that fails with a transient busy-name error (`EPERM`, `EACCES`
   or `EBUSY`, which Windows can report while a just-released lock entry is
   being removed) is treated as contention and retried within the same timeout;
   it is never permission to steal the lock. `ENOENT`, `EISDIR` and similar path
   errors still fail immediately.
2. **A journal**, `baselines/.approval-journal.json`, written before the first
   replacement. It records the candidate hash, the staged file, the previous
   baseline and archive hashes, the manifest's exact previous text and its own
   stage.
3. **Staged bytes.** The candidate is copied into `baselines/<page>/` and the
   *staged copy* is hashed; those verified bytes are what get renamed over the
   baseline, so a source file that changes mid-approval cannot slip through.
4. **Per-file atomic replacement.** Each file is written to a uniquely named
   temporary file in its own directory, flushed, and renamed over the
   destination — on POSIX `rename(2)`, on Windows `MoveFileEx` with
   replace-existing. Each replacement is atomic; the *pair* is not, which is why
   the journal exists.
5. **Verified rollback.** A failure after the baseline is replaced restores the
   previous image from its archive and the manifest from its recorded text, then
   re-hashes both. If that cannot be done, the error names the exact paths,
   expected and observed hashes, keeps the journal, and says that manual
   recovery is required — it never reports a state it cannot verify.
6. **Startup recovery.** Every approval first resolves an unfinished journal:
   roll back if the two files disagree, keep the approval if both already
   describe it, refuse and explain if the journal is unreadable. Recovery is
   idempotent, so a second attempt cannot damage a recovered approval.

One consequence worth knowing: if an approval fails and the rollback also fails,
`baselines/` holds a baseline whose bytes are newer than its manifest record.
Verification reports that state as **inconclusive**, never a pass. Do not approve
anything else until the reported hash mismatch is resolved.

### Durability boundary

The guarantees above are about *process* failure on a live filesystem, not about
power loss:

- **Atomic per-file replacement.** Writing to a uniquely named temporary file in
  the destination directory, flushing it, and renaming it over the destination
  means a reader sees the old file or the new file, never a partially written
  one — under the documented filesystem assumptions (`rename(2)` on POSIX,
  `MoveFileEx` with replace-existing on Windows).
- **Process termination.** The journal is written before the first replacement
  and kept until the transaction commits, so a process killed between the two
  replacements leaves enough state for the next run to roll back or finish.
- **Power loss or an operating-system crash is not covered.** The containing
  directory is not synced after the rename on this platform, so the rename — and
  possibly the journal write that precedes it — may not have reached stable
  storage when power is lost. Flushing the temporary file guarantees its
  contents, not the persistence of the rename or of the directory entry. An
  approval is therefore not power-loss-proof, and the transaction must not be
  relied on to survive a machine crash at an arbitrary instant.

## Reports

```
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

`reports/latest.html`, `reports/latest.json` and `reports/latest.md` are copies
of the most recent run, rendered for their own location so their relative image
links resolve. `reports/` is gitignored.

Each result carries: `pageId`, `pageUrl`, `viewport`, `viewportSize`, `check`,
`title`, `severity`, `status` (`pass` | `fail` | `warning` | `inconclusive` |
`skipped`), `message`, `evidence`, `remediation`, `artifacts`, `durationMs`.

## Report formats

`report.json` and `report.md` are always written. Three additional formats are
selected with `--report <html|junit|sarif|all|none>`; the flag is repeatable and
accepts a comma-separated list. `html` is the default. `--out <dir>` redirects
the selected formats to another directory. An unknown format is a usage error
(exit `2`) raised before a config is loaded or a browser is launched; nothing is
verified and nothing is written.

The generators are consumers of the in-memory report. They do not re-run a
check, do not read a previous report, and do not change `schemaVersion`.

### HTML report

One file, inline CSS and JavaScript, images as sibling files. It opens from disk
with no server and no network access, but it is not a single-file archive: share
the run directory. Content is rendered into the document, so findings are
readable with JavaScript disabled; filters, zoom and the theme toggle are
progressive enhancements. Comparison tabs are radio inputs and therefore work
from the keyboard and without scripting.

Sections: run identity (tool, browser, Node, platform, colour scheme), result and
counts, visual comparison summary, accessibility findings, viewports, one
comparison per page × viewport, findings with affected elements, measurement
evidence, remediation, and a compact list of passing checks.

Untrusted content is escaped once, at the point of interpolation; no string from
a page, a check or a configuration is concatenated into markup unescaped. The
absolute project root is rewritten to `.` in displayed evidence, and only
artifact paths that resolve to an existing file become image sources. A missing
image is reported as missing rather than rendered as a broken `<img>`.

### Expected and actual images

The report can only show an expected image when one was approved. It reads
`baselines/manifest.json`, requires the recorded SHA-256 to match the file, copies
that one image into `reports/<run-id>/assets/expected/<page>/<viewport>.png`, and
links it relatively. A mismatch, a missing file, or no entry is shown as an
explicit state (`No approved baseline` or `Comparison not usable`) and no expected
image is displayed. Baselines are never created, approved, replaced or deleted by
report generation.

Comparison views:

- **Side by side**: expected and actual at the same width, each in a scrollable
  box with zoom controls (25–400%). Aspect ratios are preserved by CSS.
- **Overlay**: the actual image drawn over the expected one with an opacity
  slider. Offered only when both images have identical dimensions; a size
  mismatch is stated instead of overlaying unrelated pixels.
- **Difference**: the pixelmatch diff image produced by the visual check, or a
  statement that no diff image exists.

Metrics are taken verbatim from the visual result's evidence: `totalPixels`,
`diffPixels`, `diffRatio`, `maxDiffRatio` (tolerance), plus the pixel colour
threshold recorded in the approval and the image dimensions when the check
reported a size mismatch. Nothing is computed for display that the check did not
compute; unsupported values are omitted rather than shown as zero.

A difference is a measurement of rendering. It is not a judgement that a change
is a defect, and it says nothing about accessibility or semantics. Font
rasterisation, anti-aliasing, text reflow, scrollbars and animation can change
pixels without a regression. Baselines are tied to the browser build that
produced them, which is why a browser-version mismatch is `inconclusive` rather
than a comparison.

### JUnit XML

One `<testsuite>` per page, one `<testcase>` per check × viewport.

| Verification status | JUnit element |
| --- | --- |
| `pass` | `<testcase>` |
| `fail` | `<failure type="failure">` |
| `warning` | `<testcase>` with `<system-out>` — `<failure type="warning">` only under `--strict` |
| `inconclusive` | `<error type="inconclusive">` |
| `skipped` | `<skipped>` |

The document declares one XML 1.0 encoding, escapes `& < > " '`, drops control
characters XML cannot represent, sums durations, and carries the run's real start
time as its only timestamp. Repeated generation from the same report produces
byte-identical XML.

### SARIF 2.1.0

One `run`, one rule per check that appears in the report, one result per
non-passing or skipped result.

| Verification status | `level` | `kind` |
| --- | --- | --- |
| `fail` (error severity) | `error` | `fail` |
| `warning` | `warning` | `fail` |
| `inconclusive` | `note` | `review` |
| `skipped` | `none` | `notApplicable` |

Warnings never become errors, including in a strict run: `--strict` changes the
run verdict, not the severity of the finding. Passing checks are omitted from
`results` but their rules remain documented.

Source locations are conservative. A `physicalLocation` is emitted only when the
page URL is a loopback URL, in which case its path is the artifact URI; no
`region` is ever written, because the checks interrogate a live DOM and do not
know a line or column. Element selectors from the check's evidence become
`logicalLocations` with `kind: "element"`. Artifacts are project-relative URIs;
absolute paths are not emitted. WCAG references come from `evidence.wcag` when a
check reports them, otherwise from a documented per-check mapping
(`properties.wcag`, plus `wcag-*` tags and a `helpUri` where one applies). The
mapping states which success criteria a check relates to; it is not a conformance
claim.

No SARIF validator is installed in this repository and none is added, so schema
conformance was checked structurally rather than by an external validator.

## Determinism

Screenshots are stabilised by: fixed locale and timezone, forced colour scheme,
reduced-motion emulation, animations disabled at capture, caret hidden, a
`deviceScaleFactor` of 1, and `Cache-Control: no-store` on served files.

They are **not** portable across machines. Font rasterisation, hinting, and GPU
compositing differ between operating systems and browser builds. Generate and
verify baselines in the same class of environment, and expect to re-approve after
a browser upgrade.
