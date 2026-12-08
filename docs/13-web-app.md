# The web application

`apps/web` — the operational UI for the blood bank.

## What it is

A Next.js 16 application (App Router, React 19, Tailwind CSS v4) covering the
blood bank's workflow end to end: donors, donations, laboratory, inventory,
requests and cold chain. It reads from and writes through the Haemos API —
modules M2 (donor & donation), M3 (testing & components) and M4 (inventory &
cold chain). Requests and issue are M6 and not built; their screens say so.

```bash
npm run dev          # the API on :3001 (embedded PGlite) and the web app on :3000
```

No database server and no login are needed. The development API keeps its
data in `apps/api/.data/` (git-ignored); delete that folder to start empty.

It replaces the two empty Vite shells (`apps/web-internal` and
`apps/web-hospital`) that Section 1 scaffolded. Those held an `App.tsx`, an API
client and a stylesheet between them, and no screens. They are removed; their
one piece of real work, the keyboard-wedge barcode scanner, is ported to
`src/lib/hooks/use-barcode-scanner.ts` and wired app-wide by `ScanFinder` (see
"Scan anything to open it" below).

**The hospital portal is deferred, not cancelled.** When it arrives it must
still be a separate deployable that cannot import internal code — the
separation in ADR-0003 and architecture §5.1 is a trust boundary, not a folder
convention. Building one app first is a sequencing decision.

## Where the data comes from

Every read goes through `src/lib/data/gateway.ts`, and every one is a request
to the API (`HAEMOS_API_URL`, default `http://127.0.0.1:3001/api/v1`). Nothing
there decides anything the API decides: release blockers, eligibility findings
and refusals arrive in words from the server. What the gateway adds is display
only — an expiry band measured against the server's time, a blood group written
the way the badge draws it.

Every write goes through `src/lib/data/actions.ts`: one server action per act,
each calling the API. The API checks the permission, re-evaluates every gate
inside its transaction, and the database checks again.

There is **no demo data**. The in-memory demo store that stood in for the API
was deleted, not migrated, when M2–M4 arrived; every figure on screen is a
record the API returned. An empty register says it is empty.

**Who is acting.** Login is built last (module M1), so the band at the top of
every screen is a `DEV IDENTITY` switcher: choose a seeded development role and
the web app sends it to the API as `X-Dev-Role`. It is not a login and grants
nothing — the API's permission checks, separation-of-duties rules and
row-level security all run as that role, so a refusal in development is a real
refusal. Switch role to act as a second person (verify what a colleague
recorded, release what you did not prepare). The API refuses the stub in
production; see `apps/api/src/dev/dev-authentication.ts`.

**Requests are M6.** `/requests` and `/requests/[requestNumber]` say that
requests, crossmatch, reservation and issue are not built. A scanned request
number opens a page saying the number is valid but has no record here — not a
404, which would read as "no such request".

## Layout

```
src/
  app/                        routes (server components throughout)
    page.tsx                  overview: stock, queues, alerts
    donors/                   register, consent, screening, deferrals; record a donation
    donations/                collections; [din] holds the test panel and component preparation
    lab/                      results awaiting verification, then the release queue
    inventory/                unit list; [unitNumber] holds the release gate, label and unit acts
    inventory/receive/        consignments from suppliers; [id] receives units into quarantine
    requests/                 M6 placeholders — requests and issue are not built
    cold-chain/               devices and readings; excursions/[id] holds dispositions and closure
  components/
    shell/                    the icon rail, top bar and mobile drawer
    ui/                       shadcn/ui primitives + the KineticGrid background
    domain/                   blood-bank components (see below)
    actions/                  ActionForm and one form per act (see "How an act is made")
    records/                  small display helpers for API records (result outcome, states)
    dev/                      the DEV IDENTITY band and role switcher
    layout/                   page furniture
  lib/
    domain/                   PURE rules. No I/O, no React, no clock.
    data/                     api.ts (HTTP), gateway.ts (reads), actions.ts (writes),
                              options.ts (form choices), clock.ts
    expiry-horizon.ts         stock by expiry week, for the overview chart
    scan-destination.ts       which screen a scanned identifier opens
    presentation.ts           domain value -> tone
    format.ts                 dates, temperatures, volumes
```

## The domain layer is the point

`src/lib/domain` holds the rules, as pure functions. No I/O, no React, no clock
— enforced by a lint rule, for the same reason the API's domain layer has one.

| Module             | What it decides                                     |
| ------------------ | --------------------------------------------------- |
| `release-gate.ts`  | Whether a unit's record may become `available`      |
| `issue-gate.ts`    | Whether this unit may go to this patient, right now |
| `compatibility.ts` | Which groups are worth considering — **advisory**   |
| `eligibility.ts`   | Donor findings for an assessor — **advisory**       |
| `expiry.ts`        | Shelf life and expiry bands                         |
| `identifiers.ts`   | Formats, MOD 37-2 check characters, scan validation |
| `blockers.ts`      | The shape every refusal takes, and grouping them    |

Two things follow from this that are worth stating explicitly.

**Every function takes `now`.** Nothing in `src/lib/domain` reads the clock.
`src/lib/data/clock.ts` is the only place a clock is read, and it is a _server_
read. A workstation with a wrong clock must not be able to make an expired unit
look issuable. It also means every band boundary is testable without mocking
time.

**Provenance branches exactly once.** `unitReleaseBlockers` contains a single
`switch` on `origin`. An in-house unit must produce one blocker per mandatory
test by _name_, because a gate phrased as "nothing in this result set is
reactive" answers "nothing" for an empty set — which is an untested unit
passing silently. The issue gate has no provenance field at all, and a test
asserts that it does not, so adding one is a visible change rather than a
quiet drift. See ADR-0009 and probe PROV-5.

### The screens show the server's gate, not this one

Since M3, the release gate on a unit's screen is the API's — the blockers
`app.unit_release_blockers` returned, worded by the API — not
`release-gate.ts`. A gate computed in two places can disagree, and the one on
screen must be the one that decides. The client still fails a bad scan in
milliseconds (`identifiers.ts`), which is a convenience, not a control: the
server and the database check again.

`release-gate.ts`, `issue-gate.ts` and `compatibility.ts` are no longer
imported by any screen; only their tests use them. The release gate is now
duplicated by the database's, and should be deleted rather than kept in step.
The issue gate and compatibility rules are the specification M6 will be
tested against; whether they stay as web code after M6 is that module's call.

## Clinical state is never carried by colour alone

This is a hard rule in this app, and it comes from a measurement rather than a
preference.

The state palette was validated against both surfaces with the data-viz
validator:

| Check                    | Result                                  |
| ------------------------ | --------------------------------------- |
| Contrast vs surface      | **PASS** — all three clear 3:1          |
| Normal-vision separation | **PASS** — worst pair ΔE 27.6           |
| Deuteranopia separation  | **FAIL** — cleared ↔ blocked **ΔE 4.1** |

That last row is the finding. To a reader with the commonest form of colour
blindness — roughly one man in twelve, and some of them work in laboratories —
"cleared" green and "blocked" red are very nearly the same colour. A red/green
dot would tell them nothing about whether a unit may be issued.

So:

- `StateBadge` is the only component permitted to render a state colour.
- Its `children` prop is **required**. There is no way to construct it without
  a word, and each tone carries a distinct icon shape as well. Colour is the
  third redundant channel.
- `Badge` deliberately has no `success` / `danger` variant, so nobody reaches
  for `<Badge variant="danger">` and ships an invisible refusal.
- Tests in `state-badge.test.tsx` fail if the label becomes optional, the icon
  is dropped, or two tones share an icon.

For the same reason, blood groups are **not** colour-coded: eight categorical
hues cannot be made distinguishable to a colour-blind reader, and a misread
group is the start of a wrong-blood-in-patient event. The glyph is the
identity. Stock bars use one hue, because identity already lives in the row
label.

### Graphite, with a cyan accent — and not crimson

The chrome is near-neutral graphite (`--background #0e0e10`, cards `#161618`,
one `surface` utility for every panel) so that the only saturated colour on a
screen is information: the state badges and the chart marks. The brand cyan is
used sparingly — focus, the active section, the first chart series.

A blood bank's most important visual signal is "this unit is blocked, do not
issue". If the chrome were crimson, a red refusal would disappear into it. Red
is reserved for one meaning.

The state palette was re-validated against the graphite card surface: contrast
still clears 3:1 for all three states, and the cleared↔blocked deuteranopia
figure is unchanged at ΔE 4.1 — which is why the icon-and-word rule above does
not move.

**One contained exception: the overview hero.** The illustration at the top of
the overview is a blood bag, and it keeps its own colours — red blood, a red
heart, a pink arm — because George chose that picture for exactly that reason.
The heading's first line, "Donate blood", is crimson to match it. The exception
is confined to the hero and does not weaken the rule's purpose: nothing in the
hero is a state, a badge, a count or a number, and it sits above the working
area rather than among it, so a red refusal in a card below still has red to
itself among the cards. `BloodHero palette="light"` renders the same picture in cyan and
violet with no red at all, if the exception is ever withdrawn. Everything else
that is decoration — the shooting star, the rail, the glows — stays cyan.

## The shell

`components/shell/app-shell.tsx`. A 72px icon rail, collapsed by default, that
expands to 264px with names and counts. The open/close control is a handle of
its own — a round cyan button on the rail's edge, on the rule that continues
the top bar's border — visible in both states, with a chevron that turns to
say which way it will go. (It replaced a ChatGPT-style control where the logo
turned into the toggle on hover, which proved too well hidden.) The logo is
only a link home. `[` toggles from anywhere outside a text field. The choice
is kept in the `haemos_sidebar` cookie, read by the layout on the server, so
the page renders in the right state without a flash. Below `lg` the rail
becomes a drawer.

Sections sit in groups (`SECTION_GROUPS` in `sections.ts`): Overview alone;
**Unit journey** — donors, donations, laboratory, inventory, requests, in the
order a unit travels; and **Monitoring** — cold chain. Expanded, each group is
named; collapsed, a short rule separates them at the same height, so the icons
do not move when the rail opens. Every icon sits on a tile, so the rail reads
as a set of controls rather than loose glyphs, and the journey's tiles are
joined by a line.

The open section is marked simply: semibold text, its tile in the accent cyan,
and `aria-current="page"`. Nothing at the rail's edge.

Motion, all decoration and all off under reduced motion: a light travels down
the rail's edge; each section icon has one small movement (`motion` in
`sections.ts` — tilt, bob or pop) that plays on hover or focus, and once every
ten seconds as a wave down the rail, top to bottom, 120 ms apart. A pulse runs
down the journey line in step with that wave, reaching each icon as it moves.
Two nested wrappers carry the two triggers so a hover composes with the wave
rather than cutting it off; the keyframes are in `globals.css`.

Collapsed, red-cell stock is one tile — a blood bag (`BloodBagIcon`, drawn on
lucide's grid; lucide has none) — with a neutral badge counting the groups
below minimum, marked by the notch. Hover or keyboard focus opens a card
beside it with a column per group; a tap goes straight to the red-cell
inventory. The card is `aria-hidden`: the tile's own text reads every group's
holding, and "below the minimum of N" in words, to a screen reader.

The counts are wayfinding: uncoloured, read at page load, and each says what
it counts in a tooltip and to a screen reader. Red-cell stock is single-hue
bars wherever it is drawn; a group below its minimum holding is marked by a
downward notch — shape, never colour — everywhere it appears.
`app-shell.test.tsx` covers the toggle (one button, not the logo), the cookie,
`[` outside fields, the active marking, the groups and the journey's order,
the stock tile's spoken summary, and the wave's order.

## The overview

A shift-start dashboard. Everything on it comes through the gateway, and
nothing on it acts — each panel links to the screen where the work is done.

- **The hero** (`components/landing/blood-hero.tsx`). "Donate blood, save a
  life" and the donation illustration, drawn by a WebGL 2 particle field
  (`particle-field.ts`, no library), on the page rather than in a card. The
  canvas reaches past the hero on every side and fades out toward its edges,
  so scattered particles thin away instead of meeting a cut, and any that
  drift down pass under the cards. The picture condenses out of a wide,
  turning cloud; the heading condenses onto its own glyphs; then it keeps
  moving — a shallow 3D relief (the heart stands forward, the floor sits back)
  that sways and turns toward the pointer, the blood's surface, light along
  the line from the wrist to the bag (the way a donation flows), the heart
  beating. The pointer's wake follows the portfolio field's model: a trail of
  wide marks (60–160 px, widening as they fade over 1.1 s) whose gradient
  throws each particle aside by its own amount, in its own direction, and out
  of focus — so the picture scatters and spreads, then pours back. A click
  sends a ring outward; scrolling smears it. The `<h1>` is named "Donate
  blood, save a life" for a screen reader. It holds the date line
  and the way into the work, and **no figure**: every number is in the cards
  below it, and a test fails if a digit appears in it beyond the date line it
  is given. The heading is a real `<h1>` whose ink turns transparent while the
  particles draw over it; the canvas is `aria-hidden`. It falls back to the
  still picture without WebGL 2 or on a software renderer (SwiftShader,
  llvmpipe — about a frame a second at this density), draws one settled frame
  under reduced motion, and stops while the tab is hidden or the hero is
  scrolled away. Its colour exception is explained under "Graphite" above.
- **Hero assets** (`public/hero/`) were cut offline from the supplied landing
  page image: the illustration's box was cropped from the 1080×692 source,
  median-filtered, doubled with Lanczos, and separated from its backdrop by a
  flood fill from the border through near-white and pale blue, plus any
  enclosed pocket of pale _blue_ larger than 150 px (inside the tube's U,
  behind the doctor) — white pockets are the label and the port, and stay.
  `blood-donation-regions.png` tags each pixel (R: body, heart, blood, tube,
  port, floor) with a parameter (G: depth below the blood's surface; distance
  along the tube, wrist 0 to bag 255) so the shader can move each region on
  its own. Sampling is a jittered grid, not random draws: random points clump
  and leave holes, which reads as blur.
- **The shooting star** (`components/ui/shooting-stars.tsx`). The rail's
  travelling light, brought to the cards: one star runs along one card's edge
  — across the top and down the right — fades, rests, and moves to another
  card in view, never the one it just left. It is a single SVG moved between
  cards, so two cards can never be lit at once by construction. Cyan,
  `aria-hidden`, off under reduced motion. A card opts out with
  `data-no-star`.

- **Stock by expiry** (`ExpiryHorizonChart`, fed by `lib/expiry-horizon.ts`).
  Issuable units by the week they expire, above the axis, split by provenance;
  units held back (quarantine, preparation, reserved) mirrored below on the
  SAME scale — a second axis would invent a relationship the data lacks.
  Units expiring past the drawn weeks and units past expiry but still on the
  shelf are counted and shown in words, never folded into a week. Curves are
  monotone cubic, so they never overshoot a data point. Arrow keys move the
  crosshair; a table view shows every number.
- **Series colours**, validated on `#161618`: cyan `#18cef2` and violet
  `#9887ef` — CVD ΔE 11.8, normal ΔE 19.9, both above 3:1, neither near a
  state colour. Cyan sits above the validator's lightness band on purpose:
  darkening it into the band collapsed the CVD separation to 5.6. Aqua was
  rejected for sitting 12.1 ΔE from "cleared" green. Held-back stock is grey.
- **Red cells by group** (`GroupColumns`): one hue, a hairline at the minimum
  holding, the figure always above both bar and line.
- **Cold chain** (`TemperatureRangeBar`): the acceptable range lit on a track
  and a needle at the reading, so how far out of range is visible. Whether it
  is in range is still said by a `StateBadge`; the bar never changes colour.
- The unit label illustration is decoration. Its barcode is drawn from the
  unit number's characters and is not a scannable encoding.
- **Requests** show "Arrives with M6" rather than a count. A zero there would
  read as "no patient is waiting", which this build has no way to know.

## How a refusal is shown

`GatePanel` renders `SafetyBlocker[]`. Each blocker shows its reason **and** its
required action, because the type has no optional fields and someone reads this
with a patient waiting. Two deliberate choices:

- While the gate is blocked, the guarded action is **absent, not disabled**. A
  disabled button invites someone to look for the way to enable it; an absent
  one sends them to the list of what to fix.
- There is no collapsed "3 problems" summary. The actions are the content.

**Identical refusals are shown once, not hidden.** A request's candidate list
used to render one issue gate per unit, so eleven unreserved units produced
eleven copies of the same two refusals. A wall of identical red teaches the
reader to stop reading red, and the one refusal that differs is the one they
skim past. `groupByIdenticalBlockers` (in `lib/domain/blockers.ts`) gives each
_distinct_ refusal one panel and lists every unit it applies to above it.
Units merge only when their blockers match word for word — code, reason and
required action, in order — because a reason can be specific to its unit, and
showing one unit another's reason would be worse than the repetition. Every
reason and action stays on screen. Issuable units are never grouped: each has
its own action, which issues that unit and no other.

## How an act is made

Every act — register a donor, record a result, release a unit, record a
reading — is an `ActionForm` (`components/actions/action-form.tsx`) posting to
one server action in `lib/data/actions.ts`, which posts to the API.

- **Shown only to someone who may do it.** A form renders when the acting role
  holds the permission (`can(me, '…')`, from the API's `/me`). Where separation
  of duties applies and the screen knows the answer, it says so instead of
  offering the act: the person who recorded a result sees "You recorded this;
  someone else verifies it", and the requester of a discard is not offered its
  approval. This is courtesy, not control — the API and the database refuse
  regardless (SOD-1, SOD-3, SOD-6).
- **The guarded act sits inside the gate.** Release renders in `GatePanel`'s
  `action` slot, so it is absent while the gate is blocked. When the record is
  clear but THIS person may not release it (they prepared the unit, recorded
  or verified its evidence, or received its consignment), the server's
  act-blockers are shown in its place, in words.
- **Once, however often it is pressed.** Each form carries an idempotency key
  minted in the browser after hydration (a key rendered on the server would be
  shared by every tab). A double-click, or a retry after a dropped connection,
  replays the first answer instead of acting twice. A new key is minted after
  each success, because the next submission is a new act.
- **The outcome in words.** Success is a `role="status"` line. A refusal is a
  `role="alert"` block: the API's message, every finding with its required
  action, the field each problem belongs to, the error code — and, where the
  refusal points at other records (possible duplicate donors), each one as a
  link opening in a new tab so the half-filled form survives the check.
- **When the record moves on, the form goes.** Completing a collection removes
  the completion form; verifying a result replaces Verify with the verifier's
  name. The re-rendered record is the confirmation.
- **Labels are printed by the server and scanned back.** "Print label" returns
  the label exactly as the API issued it, shown for printing; "Verify label"
  takes a barcode reader's input and the API compares it with the record. A
  wrong bag fails there, in words, naming both numbers.

Store choices (`lib/data/options.ts`) offer only devices of the right kind, in
range now, whose range sits inside the product's storage envelope — the same
rule the API applies, so a person is not offered a store the server will
refuse. It is a convenience: the API and the database check again.

## Scan anything to open it

`ScanFinderProvider`, mounted once around the app, wires
`use-barcode-scanner.ts` to every screen; the search box at the top of the
rail and the floating button bottom-right both open it. A keyboard-wedge scan
on any screen opens what was scanned: a unit label opens
the unit, a donor card the donor, a request number the request, and a donation
number lists that donation's units. Ctrl K (or `/`) opens the same lookup for
a typed value, with free text offered as a donor or inventory search.

What it refuses, and why:

- **A failed check character opens nothing.** Every value goes through
  `resolveScan`. A misread unit label is refused in words, and it is _not_
  offered as a search either — a substring search on a misread number is a
  second way to land on the wrong unit.
- **A value that fits two identifier kinds opens nothing.** `identifyScan`
  returns the first pattern that matches; `resolveScan` refuses on more than
  one. `LOC-D-000001` is both a location label and a donor card. No prefix in
  use today collides; the check is there so a future one cannot.
- **A valid identifier with no screen says so.** A patient wristband scans
  correctly but has no screen in this build, so the lookup names where to go
  instead rather than dropping the reader on the nearest list page.
- **A scan meant for a field stays in the field.** Inside
  `[data-scan-scope="local"]` the screen-wide listener stands down. Any future
  scan target — the issue window above all — must carry that attribute, or a
  scan of the unit being checked would navigate away from the patient.

`scan-finder.test.tsx` drives real wedge bursts at the component and asserts
each of these. A successful scan also sends a ripple through the background
grid from the scan control (`SCAN_ACCEPTED_EVENT`); that is decoration, and
the navigation is the confirmation.

## Motion

All motion is decoration and all of it stops under `prefers-reduced-motion`:
the grid paints once and never animates, the hero's particles are drawn once,
settled, the shooting star and the rail's pulse never start, and the page
transition and dialog animations are removed. The page transition (`app/template.tsx`) is 180 ms —
long enough to register as a change of screen, short enough that nobody waits
for it. Numbers are never animated: a count-up shows wrong figures on the way
to the right one, and on a stock or blocker count that is a false reading.

## Testing

Vitest, with jsdom for component tests.

```bash
npm run test --workspace @haemos/web     # 294 tests
```

The web tests cover the domain rules, the components and scan routing. The
writes themselves are tested where they are decided — in the API's tests
(`apps/api/tests`) and the database probes (`npm run db:verify`).

The walk through the real UI is automated in `e2e/walkthrough.spec.ts`
(`npm run e2e --workspace @haemos/web`): register a donor, screen, collect,
record and verify the panel as two people, prepare, print and scan the label,
release as a third, take the fridge out of range and back, disposition the
unit and close the excursion, then count the fridge and reconcile the count
as someone who did not count. Every role switch goes through the DEV
IDENTITY band. It starts its own API on a database emptied before each run
(`e2e/serve-api.mjs`, port 3101) and its own web server built into
`.next-e2e` (port 3100, via `HAEMOS_NEXT_DIST_DIR`), so it runs beside
`npm run dev` without touching its data.

**Added after M4:** the forward trace on the donation page (donor → donation
→ panel → each bag → where it is now, ending at the blood bank until M6), the
donor-reaction register, consent withdrawal, supplier suspension, the
overview's "use first" and wastage panels, and stock counts (`/inventory/counts`,
a scan station inside `data-scan-scope="local"`).

The domain tests are **violation attempts**, not demonstrations. Each one tries
to get an unsafe unit released or issued and asserts the specific refusal — a
test asserting only `blockers.length > 0` would pass while the gate blocked for
an unrelated reason, which is how a real gate rots.

Worth knowing about two of them:

- `compatibility.test.ts` writes the expected group sets out **in full** rather
  than computing them, so a reviewer with a transfusion textbook can check them
  line by line. It also asserts that the red cell and plasma rules are exact
  inverses on ABO, which is the single easiest mistake to make in this domain.
- `issue-gate.test.ts` names each safety invariant (SI-2, SI-4, SI-5, SI-6,
  SI-7) in its describe blocks, so each one traces to a test.

## Known gaps

- **No requests or issue.** Module M6. The screens say so; nothing is shown
  that does not exist.
- **No authentication.** Deferred deliberately (M1, built last). The DEV
  IDENTITY band acts as a seeded role; the API's real permission and
  separation-of-duties checks run against it, and the stub cannot start in
  production.
- **Not built in M2–M4, and not on screen:** collection sessions, transfers
  between facilities, splitting and pooling, look-back.
- **The browser walk-through has not run in CI yet.** It runs locally on Edge
  (`npm run e2e --workspace @haemos/web`); the CI job installs Chromium and
  is new.
- **MOD 37-2 is unvalidated** against ICCBBA's test vectors, which are not
  public. It round-trips and catches transpositions. Validate before printing a
  label that leaves the building. Tracked as OD-02.
- **No hospital portal.** See above — deferred, and still a separate deployable
  when it comes.
- **Dark mode only.** A bench runs under dim light and a bright surface at 3am
  is its own hazard. The token set is structured so a light mode can be
  _selected_ rather than flipped automatically.
