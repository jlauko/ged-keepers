# Project: ged-keepers (Family Tree)

## What this app does
A self-hosted family-tree app. A `.ged` (GEDCOM) file is converted to JSON by
Python scripts, served by an Express backend, and rendered by a vis.js-based
frontend with evidence, attachments, clustering, migration events, and a
historical-events timeline.

## Layout
- `docs/` — the live frontend, served by **GitHub Pages**. `docs/index.html`
  is the whole app (one large `<script type="module">` plus `clusters.js`,
  `TourEngine.js`, `config.js`, `styles.css`, `evidence.css`). This is what
  family members use.
- `backend/` — the Express API. **`ServerV2-0.js` is the deployed file**
  (`npm start` → `node ServerV2-0.js`), hosted on Render at
  `https://ged-keepers.onrender.com`. `ServerV1-1.js` was a stale duplicate
  and has been deleted.
- `backend/users/<username>/` — all per-user data (see below).
- `frontend/` and the old `docs/family_tree.js` / `Entity.js` / `attachments.js`
  were unused scaffolding and have been removed.

## Auth & access (backend/ServerV2-0.js)
Real auth as of the Aug 2026 security pass. **Not a mock any more.** Multi-tenant.
- `POST /auth/login` `{ username, password }` — `username` is the tree
  (the `users/<name>/` folder). Returns a `viewer` or `admin` JWT signed with
  `JWT_SECRET`, 30-day expiry, `{ role, username }` in the claim.
- **Credentials** come from `backend/trees.json` (gitignored; a Render Secret
  File in prod): `{ "<tree>": { "viewHash": "<bcrypt>", "adminHash": "<bcrypt>" } }`.
  `authenticateTree()` bcrypt-compares. `TREES` / `TREE_NAMES` load once on boot.
  Manage with `node scripts/set-tree-password.js <tree> <view|admin>`.
- **Legacy fallback**: if `trees.json` has no entry for `ADMIN_USERNAME`
  (default `lauko`), the `VIEW_PASSWORD` / `ADMIN_PASSWORD` env vars still
  unlock that one tree (plaintext compare). This is what prod currently uses;
  drop the env vars once `trees.json` is uploaded.
- `requireView` guards every GET data route + `/download` + `/thumbnail` +
  `/api/geocode`. `requireAdmin` guards all writes (`PUT/DELETE nodeInfo`,
  `PUT edgeInfo`, `POST uploadAttachment`, `POST clusterInfo`, `DELETE delete`).
  Both reject a token whose `username` claim ≠ the route's `:username`.
- Tokens can also arrive as `?token=` (for `<img src>` / download links);
  the frontend has a `withToken()` helper.
- `isKnownTree(name)` = the tree has an entry in `TREES`. File routes also
  sanitize `:filename` with `safeFilename()`.
- Frontend: the splash screen takes the tree name + password (no code change
  needed for new trees). JWT in `localStorage` (`ft_auth` + `ft_tree`),
  re-verified on load. Corner button = log out. `isAdmin()` gates edit UI.
- **Add a tree**: `node scripts/new-tree.js <tree>` (scaffolds
  `users/<tree>/` with empty data + copies the pipeline scripts), import its
  `.ged`, then `set-tree-password.js <tree> view` + `admin`.

### Deploying to Render
Set in the Environment tab (never commit): `JWT_SECRET` (long random), the
four `R2_*` vars (see Attachments), and `MONGODB_URI` (see Node information —
include a database name in the path, e.g. `.../ged-keepers?...`, or it
silently connects to a db called `test`). For credentials, either upload
`backend/trees.json` as a Secret File (path `backend/trees.json`), or keep
using `VIEW_PASSWORD` + `ADMIN_PASSWORD` (+ optional `ADMIN_USERNAME`) for the
single `lauko` tree. Missing `JWT_SECRET` or `MONGODB_URI` → the process
exits on boot. No credentials at all → nobody can log in. Missing `R2_*` →
attachment routes 503.

### Local dev
`backend/.env` (gitignored) holds the same vars — see `backend/.env.example`.
`config.js` points the frontend at `localhost:4000` on localhost, the Render
URL otherwise. Run: `cd backend && npm start`, then
`cd docs && python -m http.server 8000`, open `localhost:8000/index.html`.
Bump the `?v=` on the `styles.css` / `config.js` links in `index.html` when
those files change, or browsers serve stale copies.

## Pipeline: .ged → JSON
`pip install -r requirements.txt` (root), then run
`backend/users/<username>/GED/FamilyTree.bat` (it `cd`s to its own folder,
prompts for the `.ged` name, and runs all four steps):
1. `family_tree5.py --ged <file>.ged [--out family.json]` → `family.json`
   (`ged4py`)
2. `GEDtoPersonalEventsV2.py --ged <file>.ged` → `personalHistoryEvents.json`
   (`python-gedcom`)
3. `birthLocationGroups.py` → `birthLocationGroups.json`
4. `DeathLocationGroups.py` → `DeathLocationGroups.json`
Steps 3–4 read `personalHistoryEvents.json` and share `location_groups.py`
(the state/country lists + `normalize_location`). All output names are
lowercase-first to match what the backend reads on Linux.

`birthLocationColors.json` is a **hand-maintained** palette (no script
produces it); the `.bat` just checks it exists. `HistoricalEvents.json` and
`offlineHistoricalEvents.json` are also hand-curated — `generatehistoricalevents.py`
writes `events_by_period.json`, which nothing currently consumes.

⚠️ Still rough: the two GEDCOM libraries aren't unified; `GEDtoPersonalEventsV2.py`
runs all its work at module top-level (no `main()`); `family_tree5.py` still
carries dead `set_color`/`format_label`/`dump_tree` helpers from when it
emitted HTML. Regenerating the JSON from the current `.ged` produces real
diffs. None of that output is committed (see "Data sensitivity").

### In-app GEDCOM import (Sep 2026)
`POST /importGedcom/:username/preview` (`requireAdmin`, multer memory upload,
50MB limit, `.ged` extension only) parses the upload with `gedcomImport.js`
(below), diffs it against the tree's current `TreeData` doc
(`backend/lib/diffTreeData.js` — added/removed/kept individual & family
counts, plus the *names* of anyone disappearing), archives the raw upload to
R2 at `users/<tree>/gedcom-imports/<timestamp>-<name>.ged` (best-effort, not
gated on R2 being configured), and returns `{ summary, data }` — nothing is
written yet. `POST /importGedcom/:username/confirm` takes that same `data`
payload back from the browser and calls `backend/lib/saveTreeData.js`, which
does the actual Mongo writes (shared with
`scripts/migrate-treedata-to-mongo.js`, so there's one write path for both).
Frontend: an admin-only "Import GEDCOM" item in the toolbar's Editor menu
(`docs/index.html` — `gedImportButton`/`gedImportModal`/`handleGedFileSelected`/
`confirmGedImport`) opens a file picker, shows the diff summary, and on
confirm reloads the page (reuses the normal `restoreSession` + `enterApp`
load path rather than patching the live vis.js network in place).

#### Known gap: a hand-edit to individuals/families doesn't survive a reimport
**Update (Nov 2026): mostly built.** Editing a person's name, sex, birth/death
date and place (phase A) and adding people/relationships (phase C: synthetic
`@S<n>@` / `@FS<n>@` ids laid over every import) are supported in-app and
*do* survive a reimport — see "Editing a person's core fields" and "Adding
people and relationships" below and `design/tree-editing.md`. What's described
here still applies to changing or removing a residence that came from Ancestry, and to editing a native family
directly (new residences and marriage dates are supported: see "Residences and marriages").

Originally: there was **no in-app way to edit an individual's core fields**
(name/birthdate/birthplace/etc.) or add a person directly — `individuals`/
`families` only ever get written by this import. If that data is ever
hand-edited some other way (a script, directly in Mongo), be aware:
`saveTreeData` is a **wholesale replace**, same as the old Python pipeline
was. A person who isn't in the next `.ged` re-export disappears; a field
hand-corrected on someone who *is* in it gets silently overwritten back to
whatever Ancestry still says, unless Ancestry was also fixed to match.

The fix for this — discussed at length but **deliberately deferred** to keep
the reimport-button plan scoped — is an overlay applied *after* the
wholesale replace instead of being clobbered by it:
- A new collection (e.g. `researchAdditions`) holding hand-added people/
  corrections, each synthetic person keyed in an id namespace that can't
  collide with Ancestry's (`@I310053455724@`-style) — e.g. `@S1@`, `@S2@`.
  `saveTreeData` would apply every entry in this collection on top of the
  freshly-parsed `.ged` data before writing `TreeData`.
- The same collection doubles as the "still needs to be entered into
  Ancestry" to-do list — it already has to carry name/dates/relationship/
  source to apply the overlay, which is the same information needed to fill
  in Ancestry's own "add a relative" form.
- **The remap problem**: when a hand-added person is later actually entered
  into Ancestry and shows up in a new export, Ancestry assigns them a brand
  new id with no relationship to the old synthetic one. Naively dropping the
  overlay entry at that point would orphan their MongoDB `NodeInfo`/
  `EdgeInfo` (bio, evidence, attachments) — same failure mode as the
  R2-orphaned-attachments bug, just triggered by an id swap instead of a
  failed save. The fix is to *resolve* rather than delete: match remaining
  overlay entries against newly-appeared native individuals by name +
  birth/death year (same technique already used and proven for the R2
  orphan-attachment recovery — see git history, Sep 2026), auto-remap
  confident matches (re-key the Mongo docs to the new id, retire the overlay
  entry), and surface anything ambiguous for a human decision instead of
  guessing.

Adding people is built (phase C, Nov 2026) — see the next sections.

### Editing a person's core fields (phase A, Nov 2026)
Full design: `design/tree-editing.md`. Ancestry stays the master; every in-app
correction is logged so it can be entered in Ancestry too, and survives the
next GEDCOM import until Ancestry catches up.
- **Log**: `backend/models/TreeEdit.js` — one document per change (`personId`,
  `field`, `baseValue` = what Ancestry had, `before`/`after`, `note`, `source`,
  `editor`, `status`: pending / entered / confirmed / conflict / superseded /
  reverted / dismissed). Lives in Mongo, not git.
- **Editable fields**: `name`, `sex`, `birthdate`, `birthplace`, `deathdate`,
  `deathplace` (dates go through the importer's `normalizeGedcomDate`).
  Rules/validation/reconciliation are pure functions in `backend/lib/treeEdits.js`;
  Mongo operations in `backend/lib/personEdits.js`.
- **Routes** (all `requireAdmin`): `PUT /person/:username/:personId`
  `{ changes, note, source, editor }` (writes `TreeData`, updates the person's
  `PersonalEvent` and the affected `LocationGroups`, logs); `GET /edits/:username
  ?status=open|pending|entered|conflict|confirmed|all&personId=`;
  `GET /edits/:username/export.csv` (the Ancestry to-do list);
  `PUT /edits/:username/:editId` `{ action: markEntered|markPending|keepAncestry|reapplyMine|revert }`.
- **Reimport**: `/importGedcom/.../preview` reports `summary.edits` (re-apply /
  confirmed / conflicts) without writing; `/confirm` applies the plan to the
  parsed data (`applyPlan`), saves, *then* updates the edit statuses. If Ancestry
  changed a field to a third value, Ancestry's value is kept and the edit is
  flagged `conflict` (resolve in the panel: Keep Ancestry's / Re-apply mine).
- **UI** (`docs/index.html`): "Edit Details" button (it also edits the short description, biography and key facts; there is no separate Edit Bio button; the Information Center buttons are
  the only entry points: the hidden `#nodeOptionsMenu` is never shown, because its
  `showNodeOptionsMenu` call is commented out and right-click opens the bio editor), the "Ancestry updates" item in the toolbar's Editor menu (list, actions, CSV export),
  a small "corrected" marker on edited fields (admins only; viewers just see
  the corrected value), and the import preview's "Corrections made in this app".
  The edit modal asks for the editor's name (remembered in `localStorage`
  `ft_editor`) because there is one admin login per tree. Research scripts can
  call the same routes with the admin token and `editor: "Claude research"`.
- Limits: map clusters and the timeline are built at load, so they catch up on
  the next page load; new residences and marriage dates are covered separately (below); families are not editable.
- **Audit trail (phase B)**: biography/summary/facts saves, attachment add /
  remove / rename / display-photo changes, file uploads and deletions, and
  node-info deletions are logged as `TreeEdit` entries with status `logged`
  (`backend/lib/auditLog.js`; hooks in the node-info, upload and delete routes;
  best-effort, never blocks a save). They need no Ancestry action, so they only
  show under the "Audit log" filter or a person's **History** button. Evidence
  (`EdgeInfo`) and cluster write-ups are not audited yet.

### Adding people and relationships (phase C, Nov 2026)
Design: `design/tree-editing.md` ("Phase C as built"). A new child / father /
mother / spouse is a synthetic person `@S<n>@` (flagged `synthetic: true`) plus a
synthetic family `@FS<n>@`, stored as two `TreeEdit` rows (`type: addPerson` /
`addRelationship`) whose open rows are the *overlay*. `lib/overlay.js` (pure)
strips and re-applies it; `lib/additions.js` does the Mongo work. A native family
is never edited. Every import lays the overlay back over the fresh data, and
matches each added person to the person Ancestry later exports (exact or
first+last name + same birth year, unique) — confident matches are re-keyed
(`NodeInfo`, `EdgeInfo`, log rows) onto the Ancestry id; ambiguous ones are
flagged (`conflict`) in Ancestry updates for a human to pick.
- `POST /additions/:username` `{ anchorId, relation, person, otherParentId, note, source, editor }`
  (`requireAdmin`); undo/remap/not-them through `PUT /edits/:username/:editId`
  (`revert`, `remapTo` + `nativeId`, `notThem`). Editing an added person goes
  through the same `PUT /person/...` route (it updates the addPerson row).
- UI: Add Relative button (Information Center); dashed outline + banner for admins; the new box
  appears in place (see "Changing who is in the tree, in place").
- Do not create `@S` ids by hand: always use the route, so the log and overlay
  stay in step.

### Residences and marriages (Nov 2026)
Design: `design/tree-editing.md` ("Residences and marriages"). New dated residences, and marriage dates (new, missing
or corrected), are `TreeEdit` rows `type: addResidence` / `addMarriage`, laid over the tree like added people.
Pure rules: `lib/lifeEvents.js` (`test/lifeEvents.test.js`); Mongo work: `lib/lifeEventOps.js`.
- `POST /lifeEvents/:username` `{ type: residence|marriage, personId, spouseId, date, place, address, source, note, editor }`
  (`requireAdmin`). A date with a four-digit year is required; a residence needs a place; a marriage needs the two to
  be linked as spouses. `POST /additions/...` (and `/link`) also accept `marriage: {date, place}` for a spouse.
- Applied to `individuals[id].residences` (flag `app: <editId>`) and to both people's `PersonalEvent` (same flag).
  A marriage entry hides the couple's other marriage events (kept in `payload.replaced`, restored by Undo).
- Import: confirmed when Ancestry has it; re-applied while Ancestry is unchanged; `conflict` when Ancestry's marriage
  record became something else (Keep Ancestry's / Re-apply mine). Follows added people to their Ancestry id.
  `gedcomImport.js` now keeps `families[id].marriages: [{date, place}]` (live data gains it at the next import;
  until then a corrected marriage records Ancestry's year and place only).
- UI: Edit Details has Marriages and Residences sections (Undo beside entries made here); Add Relative offers a
  marriage date for a spouse; rows show under Ancestry updates, the CSV and the import preview.
- A person with such entries cannot be deleted until they are undone; taking back an added person or link takes the
  entries with it. Not covered: editing or removing a residence that came from Ancestry; the location search list
  picks up new places only on the next page load.

### World events on the timeline (Nov 2026)
A slim strip of historical events (wars, the Depression, pandemics, inventions, migrations) runs along the bottom
of the canvas, just above the year labels, on the same year scale as the timeline lines. It is context only:
drawn in `beforeDrawing` (`drawHistoryStrip` in `docs/index.html`), so the people boxes and edges always sit on
top of it, in screen pixels so it keeps its size when zooming, and capped at three lanes (a fourth for major events).
- **Data**: `backend/users/<tree>/GED/HistoricalEvents.json`, served by the existing `GET /HistoricalEvents/:username`.
  Fields: `label`, `short` (name drawn on the strip; the tooltip shows the full `label`), `startYear`, `endYear`,
  `category` (War, Leader, Invention/Exploration, Economy, Disaster, Migration, Society), `importance` (1 always
  shown, 2 once zoomed in a little, 3 only zoomed in close), `region`, `description` (tooltip). General history only:
  the repo is public, so nothing about the family goes in it. **Edit `backend/scripts/build-historical-events.js`
  (the tables are authoritative; safe to re-run) and regenerate**, then commit the JSON.
- **Layout rules** are pure functions in `docs/historyEvents.js` (which events show at a zoom level, lane packing,
  stable lanes while panning), covered by `backend/test/historyEvents.test.js` (part of `npm test`).
- **UI**: a "World events" button on the toolbar (everyone sees it), on by default, remembered in
  `localStorage` `ft_history_events`; hovering an event shows a tooltip; it has a step in the guided tour.
- The older band code (`historytoggle`, never switched on, and the half-built personal-history bands) was removed.

**Lifetime view.** Resting the mouse on a person (or clicking, to pin them) puts a gold bar for their life above
the strip (dashed when living or no death is recorded; years prefixed "about" when the date is approximate), with a
large icon for birth (baby), arrival (Liberty), marriage (bells), each child (stork) and death (gravestone), captioned
with their age. Icons that would collide fan out sideways with a line to the true year. Events inside their life come
first, show one zoom level earlier and carry their age; outside it only major events remain, faded.
- Rules (pure, tested): `lifeFrom` / `ageNote` / `milestonesFor` / `spread` / `layout({ life })` in
  `docs/historyEvents.js` (ages are from calendar years, so can be out by one).
- Drawing in `index.html`: events and the faint band in `beforeDrawing`; the bar and icons in `afterDrawing`
  (`drawLifetimeLayer`), on a card over the tree, moved to the top if it would cover the person shown. Clicks and
  the Information Center hover are ignored on the card.
- Children come from `TreeData.children_of` and each child's current birth date (`childMilestones`), **not** from
  the stored `ChildBirth` life events: those are only rebuilt by a GEDCOM import (an in-app edit updates the edited
  person's events, not their parents'). Children with no birth year are counted on the bar and named on hover.
  **Marriages** likewise take the couple from `spouses_of` (`marriageMilestones`); the year comes from the
  stored `Marriage` events (the family records have not always carried a date), tied to the spouse by the matching year and
  place on the spouse's own events (name as fallback). A spouse with no dated marriage is only counted (a date can
  be entered in Edit Details). Arrival icons come from the stored events.
- **Residence row** under the bar (`residenceSegments` / `townOf`, drawn by `drawResidenceRow`): built from
  `individuals[id].residences` plus birth and death places. Consecutive records from one town make one segment,
  which runs to the next town's first record. The last one is solid only to its own last record, then **carried on
  faded and dashed** (`segment.carried`) to the death of someone who has died or to this year for the living; not
  when no death is recorded, nor from a birthplace alone. Blank = no record. Street
  addresses and ward numbers are skipped, "Syr"-style short forms folded in. A town name shows only when it fits;
  hovering lists the records. Shared years are split between towns.
- A **pinned person's life stays up** whatever the mouse is over (`lifetimeFocus`), until the pin is released or moved
  to someone else. With no person pinned (nothing, or a cluster), hover (`trackLifeHover`) decides: shows after
  250 ms on a box; stays while the mouse is on the card or strip; drops 1.2 s after leaving. The World events button
  hides it all. Touch screens: tap to pin.
- To try it locally: `.claude/launch.json` (in the `GED Keepers` folder, outside the repo) starts the test backend on
  :4000 and the docs on :8000; log in as `lauko` / `adminpw`. Browsers cache `index.html`, so open it with a
  throwaway query string (`index.html?fresh=1`) after edits.

### Research coverage view (Nov 2026)
A "Coverage" button on the toolbar (everyone sees it; off by default, remembered in
`localStorage` `ft_coverage`). It colours every box by what `NodeInfo` holds for that person and opens a panel
listing the **root person's** ancestors generation by generation, with a button to switch to a partner's side
(their ancestors are not part of the root's).
- Rules (pure, tested: `test/coverage.test.js`) are in `docs/coverage.js`: **Short Bio** = an attachment named
  exactly "Short Bio"; **Other material** = any other attachment, biography, key facts or short description;
  **Nothing yet** otherwise. An ancestor reachable twice counts once, in the nearer generation; "may be living" =
  born under 100 years ago with no death recorded.
- UI in `index.html` (`refreshCoverage`, `drawCoverageLayer`, `coverageGoTo`): picking a name pins and centres
  them, raising Generations first if they are off the canvas. Colour is always paired with a symbol. If the
  documents fail to load it says so (never "nobody has any"). The lifetime card is kept clear of the panel
  (`coverageInset`).
- The tree's root is identified by id (`updateTree` falls back to the name only if the id is unknown), so two
  people with the same name can each be the root.

### Phone layout (Nov 2026)
A viewing-only layout for phones: the tree fills the screen, search and a menu sit on top, and tapping someone
pulls up a card (peek / half / full; a side card in landscape). Desktops and tablets are unchanged.
- `docs/phone.js` (loaded in `<head>`) decides: a touch screen whose short side is at most 600px, or `?phone=1`;
  `?phone=0` forces the desktop layout. It then adds `html.phone` and the viewport tag. All styles are in
  `docs/phone.css`, scoped to `html.phone`. Rules (card sizes and snapping, opening view, page margins) are pure
  and tested in `test/phone.test.js`.
- The viewport tag deliberately has no `viewport-fit=cover` (an iPhone put the search bar under the clock, out
  of reach), and the top bar follows `visualViewport` (`barPlace`) in case the page is left nudged or zoomed.
- The card **is** `#rightPanel`; the search section and the action buttons are moved (not copied) into the top
  bar and the card's handle row, so their listeners stay. `displayPinIndicator` raises and lowers it.
- `index.html` checks `ON_PHONE`: `isAdmin()` is false (no editing, import, coverage or evidence panel), views
  leave room for the card (`phoneOffset`, `phoneKeepVisible`, `centerTree`), and the timeline sits above a peeking
  card and is hidden behind a bigger one.
- PDFs open in a built-in reader (`PhoneLayout.openPdf`, pdf.js, margins trimmed, "Larger" button, Back closes it),
  because many phone browsers would download them instead.
- The guided tour is not offered on phones; the menu carries a few lines of help.
- Try it: `index.html?phone=1`, or a phone-sized touch viewport. Not yet tried on real devices when written.

### Home person and links to a person (Dec 2026)
Two buttons under the Information Center actions, for editors and viewers alike (`#viewActions`; round icons at the
right of the card's handle on a phone). Rules (pure, tested: `test/startPerson.test.js`) are in `docs/startPerson.js`.
- **Set as Home**: the tree opens on that person and **Home** returns there. Kept per browser and tree in
  `localStorage` `ft_home_<tree>` (nothing on the server; other people are unaffected). Undone by *Reset* under
  Generations, by the phone menu's "Reset home", or by setting the usual person as home. A chosen person who is no
  longer in the tree falls back to the usual one; at the next opening the reader is told once and the choice dropped.
- **Copy Link**: `index.html#tree=<tree>&person=<id without @>`, no names, nothing sent to the web host. Opening it
  (after the usual login) draws the tree on that person with them pinned; Home is **not** changed. The hash is removed
  once followed. A link pasted into an open page works too (`hashchange`); a link for another tree asks for that
  tree's password and leaves the current session alone until then. A link to someone added in the app (`@S`) stops
  working when Ancestry's record replaces them.
- `homeRootNodeId` / `homeRootName` stay the tree's usual start and the person who cannot be deleted. Code that
  needs "where Home goes" uses `homePerson()`.

### Toolbar (Dec 2026)
One bar over the upper left of the tree (`#toolbar`): **World events** and **Coverage** (highlighted when on), then
**Editor** (admins only: a menu with *Ancestry updates* and *Import GEDCOM*), then Help and Log out as icons. The
buttons keep their old ids. `setEditorMenu` opens and closes the menu (it closes on a choice, an outside press or
Esc; presses in the tour bubble leave it). Tour steps for the menu items open it in `before` and close it in `after`.
Hidden as a whole on phones, whose own menu clicks the hidden buttons. The coverage panel and `#treeNotice` sit below it.

### Guided tour (the ? button)
`docs/TourEngine.js` + `startGuidedTour()` in `docs/index.html`. One full-page dimming
canvas with a spotlight on the step's target (element or person), a bubble, Skip/Esc/arrow
keys. Fail-safe by design: a step whose target is missing/hidden is skipped, any error ends
the tour, and `end()` removes everything it added. Steps for buttons that only appear
when someone is pinned use `before`/`after` hooks that toggle `body.tourReveal`
(`styles.css`); admin-only steps carry `adminOnly: true` and are left out for viewers.
When the layout changes, update the step selectors/text there. The import in `index.html`
carries a `?v=` so a deploy is not masked by a cached module.

### Linking two existing people (Nov 2026)
`POST /additions/:username/link` `{ anchorId, relation, otherId, otherParentId, note, source, editor }`
(`additions.linkExisting`): "otherId is the child / father / mother / spouse of anchorId".
One `addRelationship` row (`after.existing: true`, no `addPerson`), laid over imports
like any other added link and confirmed once Ancestry's export has it. Refused when
contradictory: themselves, already linked, ancestor/descendant loops, a second father or
mother, a recorded sex that does not fit. Undo = *Remove this link* in Ancestry updates.
UI: *Add Relative* → "Someone already in the tree" (name search). A person with such a
link cannot be deleted until it is removed.

### Deleting a person (Nov 2026)
`DELETE /person/:username/:personId` (`requireAdmin`; `lib/removals.js`, pure
hide/restore in `lib/overlay.js`). A person added in the app is simply taken back
(the addition's `revert`). A person from Ancestry is *hidden*, with their slot in
every family, and logged as a `TreeEdit` row `type: removePerson`
(`before` = their fields, `payload.snapshot` = what Restore needs). Ancestry updates
shows "Delete person" with *Mark deleted in Ancestry* / *Restore this person*
(`markEntered`/`markPending`/`revert` through `PUT /edits/...`). Every import
re-hides them (`planRemovals`/`applyRemovalsPlan`/`commitRemovals`, run before the
additions overlay) and is not counted as "new"; when Ancestry's export no longer has
the person the row becomes `confirmed`, and a person marked entered but still in the
export goes back to pending. Refused while people/links added in the app hang off the
person. NodeInfo/EdgeInfo are kept (restore brings them back). The tree's home root
cannot be deleted from the UI. Deleting someone who is still shown although a deletion is
already open (it was overwritten) deletes them again and marks the old row `superseded`.

**Routes that rewrite the saved tree take turns** (`lib/treeLock.js`, `oneAtATime`, per tree,
in memory: one server). Each reads the whole `TreeData` and writes it back, so overlapping
requests (two devices, quick clicks) can undo each other. Wrap any new such route.

On the page the box is greyed ("Deleting…", `#treeNotice`) while the request runs; then `docs/treeRemoval.js` (pure,
`test/treeRemoval.test.js`, must match `overlay.removePerson`) takes them out of the loaded data (an app-added
person refetches from the server, since links go with them) and the nearest relative is pinned.

### Changing who is in the tree, in place (Dec 2026)
Delete, Add Relative, linking, Restore, Remove this person / link and "Same person as" all redraw **without a
reload**. In `index.html`: requests that rewrite the saved tree are queued one at a time (`queueTreeChange`; they
rewrite it whole, so overlapping ones could lose a change); `loadTreeAgain` refetches the tree, life events and
place groups; `redrawInPlace` keeps zoom, view and every box already shown, and fits newcomers around them with
`docs/treeRedraw.js` (pure, `test/treeRedraw.test.js`): near whoever they connect to, never on top of another box,
and back in their old spot when it is free. Every fresh layout (`updateTree`) also runs `separate` from the same
file: the layout puts people in columns by birth year, so recorded dates such as a parent three years older than
the child would otherwise stack their boxes. Messages say when someone is not in the part of the tree shown (for
example a sibling of the starting person). If the starting person goes, the tree is laid out again around a relative,
placed where they were. A saved change that cannot be drawn falls back to a reload. GEDCOM import and closing the
checklist loader still reload.

### Loading a research checklist as pending edits (Nov 2026)
`POST /person/:username/bulk/preview` and `POST /person/:username/bulk`
(`requireAdmin`; `lib/bulkEdits.js`): takes `items: [{ key, personId, personName,
tier, changes: {field: value|null}, note, source }]`, previews each (apply / already
matches / not in the tree / invalid, plus "different person?" when the name at that id
does not match) and applies the chosen ones through the ordinary `applyPersonEdit`, so
they are logged as pending edits for Ancestry updates. UI: *Load checklist…* in the
Ancestry updates panel (tier A preselected, values editable). The checklist `.xlsx`
files are prose, so the JSON is curated from them (the build script read the workbooks
read-only) and lives next to them, **outside the repo** (it names real people);
dates must use the GEDCOM short forms (`ABT`, `BEF`, `AFT`, `BET x AND y`) or they are
stored as free text. Only name/sex/date/place corrections load; links, merges,
residences, military service and additions stay in the checklist.

### Information Center (Nov 2026)
Shows the highlights (dates, places) and, under them, the person's **Short Bio**
(the attachment whose display name is literally "Short Bio", see the upload notes) as a
large preview; `RenderNodeAttachments` fills `#shortBioSlot` and leaves the other
attachments in the Attachments panel. The panel is 5:2 against Attachments (it was 1:2). Layout: name and one-line summary, compact Born/Died lines, the Short Bio under a blue heading, then the biography and key facts in small type. The buttons are one row of five equal-size icon-over-label buttons; *Delete Individual* is the last, in red.
Clusters have no slot, so their attachments all stay in the list.

### Import progress (Dec 2026)
Both import steps show a bar with the step, percent and elapsed time (`importRequest` in `index.html`, rules in
`docs/importProgress.js`). Bytes sent and received are measured by the page (XMLHttpRequest); the server's steps come
from `GET /importGedcom/:username/progress/:id` (`lib/progress.js`, in memory) for a request carrying `?progress=<id>`.
`saveTreeData` writes life events in batches of 500 to report counts. While saving, the window cannot be closed and
leaving the page asks first. An older server just leaves the bar showing that work is going on.

`buildPersonalEvents` (in `gedcomImport.js`) looks people and families up in maps. Searching the whole file for each
person made reading an 8,000-person tree take about 15 seconds instead of under one; keep it that way. While the
server is reading, it cannot answer progress requests.

### Cluster write-ups: location groups, and coordinating them with reimports (Sep 2026)

The frontend's map-style clusters (`docs/clusters.js`) are drawn from
`birthLocationGroups`/`deathLocationGroups` (Mongo `LocationGroups`, one doc
per tree — see below), which bucket people by a normalized birth/death place
against a small hardcoded vocabulary (`EUROPEAN_COUNTRIES`, `US_STATES`, etc.
in `location_groups.py` / `gedcomImport.js`'s `normalizeLocation`) and drop
any group under `MIN_GROUP_SIZE = 3`. A cluster's biography/attachments are
stored in `NodeInfo`, keyed by the **plain group name** (e.g. `"Slovakia"`) —
confirmed empirically, not the `groupName_minBirthYear_maxBirthYear`
composite id `clusters.js` builds for its own DBSCAN spatial sub-split.

**That spatial sub-split (`Slovakia-A`, `Slovakia-B`, ...) is not durable and
must never be used as a storage key.** There is no `/clusters/:username`
backend route, so `Clusters.Get()`'s fetch always fails and falls through to
`Create()`, which recomputes the DBSCAN split live from whatever node x/y
positions the physics layout happens to have *this render* — unpersisted,
and not guaranteed stable even across two loads of identical data, let alone
across a reimport. The plain group name is the only stable identity a
cluster write-up can be filed under.

**Coordinating a location group's write-ups with what a reimport would
change** — two real risks, both handled by `backend/lib/diffLocationGroups.js`,
called from `/importGedcom/:username/preview` and rendered in the import
modal (`renderLocationGroupWarnings` in `docs/index.html`) before an admin
confirms:
1. *Orphaning* — a group that already carries a biography/attachments
   disappearing entirely, or dropping close to `MIN_GROUP_SIZE`, leaving
   that content in Mongo with nothing on the canvas pointing to it.
2. *Coverage gaps* — a write-up only covers part of the era its group
   actually spans. Tag a cluster write-up's attachment entry with
   `coverageStartYear`/`coverageEndYear` (an ad-hoc field — `NodeInfo` is
   `strict:false`, so this is safe) and the check compares that against the
   group's **full-membership** birth/death-year range, computed by
   `backend/lib/locationGroupYearRange.js` from `TreeData.individuals` +
   the group's own member list — not the number the info panel shows on
   hover, which (like the spatial split) comes from the same ephemeral
   per-render DBSCAN sub-cluster and isn't a stable ground truth either.
   Example: the `"Slovakia"` write-up is tagged `1850`–`1989` (what it
   actually discusses), but the full birth group spans `1756`–`1924` across
   all 449 members tree-wide — a real, currently-unaddressed gap the check
   correctly flags, not a bug.

When adding a new cluster write-up: upload via `POST /uploadAttachment`
same as any attachment (generate a thumbnail yourself — see Attachments
below, thumbnailing is client-side JS, not server-side), then set that
attachment's `coverageStartYear`/`coverageEndYear` via `PUT
/nodeInfo/:username/nodes/:nodeId` to the actual era the write-up's content
addresses (not the group's full range, unless the write-up truly covers all
of it) — an honest tag is what makes the coverage-gap check useful later.

### Node port — backend/gedcomImport.js
A from-scratch Node reimplementation of all four steps above (`importGedcom(gedText)`
→ `{ individuals, families, parentsOf, childrenOf, spousesOf, personalEvents,
birthLocationGroups, deathLocationGroups }`), built for an in-app "upload a
`.ged`, see a preview, confirm" import flow that doesn't require Python or a
local machine. Validated to **exact parity** against the real `LaukoFamilyTree.ged`
(8200 individuals, 2710 families) — every individual/family/parents_of/
children_of/residence field and every personalEvent matches the Python
pipeline's output byte-for-byte, with one known cosmetic residual: ~226/8200
people whose GEDCOM `NAME` is missing a given- or surname-half produce a
slightly different boundary-whitespace pattern in event *labels* (Marriage/
ChildBirth) than `python-gedcom`'s `get_name()` — never in `family.json`'s
own name fields, which match exactly. Not worth chasing further; see the
inline comments on `formatNameNoSuffix`.

One deliberate difference since Dec 2026: **every residence record is kept** (only exact repeats of date, place and
address are dropped). The Python pipeline keeps just the first of a run in one town, which hid newer records. The
migration map still makes one stop per stay.

The date normalizer (`normalizeGedcomDate`) reverse-engineers several
non-obvious `ged4py` quirks found by diffing against real data — worth
knowing if a *new* `.ged` export surfaces a date format that breaks parity:
- Full month names are phrase-wrapped in parens as unparseable ("March" →
  `(dd March yyyy)`) **except** "June" and "July", which parse normally.
  Non-English abbreviations (`Sept`, `Okt`, `Dez`, `Mai`) are also accepted.
- `ABT`/`BEF`/`AFT`/`CAL`/`EST`/`BET...AND` are spelled out in full
  (`ABOUT`/`BEFORE`/.../`BETWEEN...AND`).
- Day-Month-Year order is required for a "standard" date; month-first
  ("Sep 30 1897") is treated as an unparseable phrase.
- A single all-digit token of any length (a date typed with no separators,
  e.g. "01071917") is treated as a raw number, not validated as a sane year.
- `Death` events default a missing place to `""`; `Birth` events default to
  `null` — a genuine asymmetry between `python-gedcom`'s `get_birth_data()`/
  `get_death_data()`, not a bug.
- `MARR`/`DEAT` use the *last* matching record when a person/family has more
  than one (e.g. a placeholder `DATE DECEASED` after a real dated `DEAT`);
  a child's `BIRT` lookup for `ChildBirth` events merges *per field* across
  all their `BIRT` records rather than picking one whole record.

## Data model (backend/users/<username>/GED/family.json)
- `individuals`: dict keyed by GEDCOM id (e.g. `@I310053455724@`) →
  `{ name, birthdate, deathdate, birthplace, deathplace, sex, residences: [{date, place, address}] }`
  Dates are raw GEDCOM strings (e.g. `"19 MAY 1964"`), not ISO — keep this
  format, or add a parsed field alongside rather than replacing it.
- `families`: dict keyed by GEDCOM family id (e.g. `@F1@`) →
  `{ id, husb, wife, children: [...] }` (all individual ids)
- `parents_of`, `children_of`, `spouses_of`: precomputed lookup maps,
  regenerated wholesale by `family_tree5.py` — don't hand-edit in isolation.

## Node information — MongoDB Atlas (Sep 2026)
Per-person biography/evidence/attachment metadata used to live in
`backend/users/<username>/nodeinformation.json` (one JSON blob per tree,
whole-file overwrite on every save — the root cause of a bug where
concurrent/failed saves silently dropped other people's edits). It's now one
**MongoDB document per (tree, nodeId)** — `backend/models/NodeInfo.js`,
connected via `backend/db.js` (`MONGODB_URI` env var, required — missing it
exits on boot, same as `JWT_SECRET`). `backend/nodeRepo.js`'s
`getNodeInfo`/`updateNode`/`deleteNode`/`saveNodeInfo` are now async and talk
to Mongo instead of the filesystem; the route contracts (`GET/PUT
/nodeInfo/:username`, `PUT /nodeInfo/:username/nodes/:nodeId`, `DELETE
/nodeInfo/:username/:nodeId`) are unchanged, so the frontend didn't need to
change. `saveNodeInfo` (the whole-file `PUT`) still keeps replace semantics —
upserts everything in the payload, then deletes any doc for that tree that
isn't in it — but since edits to *different* nodes are now different
documents, two people editing different people no longer collide at all; only
concurrent edits to the *same* node still race (last-write-wins on that one
node, not the whole tree).
- Local dev: `backend/.env` needs `MONGODB_URI` (a `mongodb+srv://...` string
  from Atlas, **with a database name in the path**, e.g. `.../ged-keepers?...`
  — the connection defaults to a db literally called `test` otherwise).
  Render's Environment tab needs the same var before this will boot there.
  Atlas Network Access must allow `0.0.0.0/0` (Render has no static outbound
  IP on free/starter tiers).
- `backend/scripts/migrate-nodeinfo-to-mongo.js` — one-time (idempotent)
  loader from the old `nodeinformation.json` files into Mongo; already run
  for `lauko` (171 nodes). The old JSON files are a local-only historical
  snapshot (not in git) and are **no longer read by the app** — don't trust
  them as current.

## Edge (relationship evidence) information — MongoDB Atlas (Sep 2026)
`edgeinformation.json` moved the same way, right after node info — one
**MongoDB document per (tree, edgeId)** (`backend/models/EdgeInfo.js`), where
`edgeId` is the edge's own vis.js id (e.g. `@I..@-@I..@`). Each document *is*
a vis.js edge object (`from`/`to`/`evidence`/`confidence`/`color`/`width`/…,
`strict:false` so display fields pass through untouched) — `getEdgeInfo`
returns them as an array with `edgeId` mapped back to `id`, matching what
`edges.add(...)` expects.
- Unlike node info, the frontend's original save path
  (`saveEvidenceToBackend()`) always resent the **entire** ~1000-edge array
  from the client's local `edges.get()` snapshot on every single evidence
  edit — so migrating storage alone would still leave two people editing
  *different* relationships racing on stale client-side snapshots, unlike
  node info where per-node saves already existed. Fixed by adding a real
  per-edge route, `PUT /edgeInfo/:username/edges/:edgeId` →
  `nodeRepo.updateEdge()`, and a frontend `UpdateSingleEdge(edgeId, data)`
  (mirrors `UpdateIndividualNode`) that the two evidence add/edit/delete call
  sites (`saveEvidenceBtn` click handler, `deleteEvidence()`) now await, with
  a snapshot-and-rollback on failure — the same fire-and-forget bug class the
  attachment code had, fixed the same way. `saveEvidenceToBackend()` and the
  whole-array `PUT /edgeInfo/:username` route are kept (upsert-everything,
  delete-what's-missing, same replace semantics as `saveNodeInfo`) but are no
  longer on the hot path for a single evidence edit.
- `backend/scripts/migrate-edgeinfo-to-mongo.js` — one-time (idempotent)
  loader from `edgeinformation.json`; already run for `lauko` (1003 edges).
  Same caveat as node info: the old JSON file is a local-only snapshot (not in
  git), no longer read by the app.

## Other per-user files (backend/users/<username>/)
- `clusterInformation.json` — cluster metadata, via GET/POST `/clusterInfo`.
  Known bug: the GET reads `clusterinformation.json` (lowercased — breaks on
  Linux) and `POST /clusterInfo` writes to a module global that's undefined
  until a GET has run. No frontend code currently POSTs to it.
- `geoCache.json` — cache of Nominatim geocode lookups, query string →
  `{ lat, lon, usedQuery }`. Written by `/api/geocode`.
- `GED/HistoricalEvents.JSON`, `GED/personalHistoryEvents.json`,
  `GED/offlineHistoricalEvents.json` — timeline/event data.
- `GED/birthLocationGroups.json`, `GED/DeathLocationGroups.json`,
  `GED/birthLocationColors.json` — location clustering/coloring.
- **Only the general files are committed**: `HistoricalEvents.json`,
  `offlineHistoricalEvents.json`, `birthLocationColors.json` and the pipeline
  scripts. Everything with family data (`.ged`, `family.json`,
  `personalHistoryEvents.json`, location groups, the old node/edge JSON,
  `clusterInformation.json`, `geoCache.json`) was removed from git in Nov 2026
  and is ignored: it is on the owner's machine only, and the live copy is in
  MongoDB. Render therefore does not have these files (the `clusterInfo` route
  returns 404 there, as it already did because of the filename-case bug;
  `geoCache.json` is rebuilt on demand).

## Attachments — Cloudflare R2
Photos/documents (including historical 1920s Austro-Hungarian family papers)
live in a Cloudflare R2 bucket, key shape
`users/<tree>/{files,thumbnails}/<sanitized-name>`. `backend/r2Client.js` wraps
`@aws-sdk/client-s3` pointed at the R2 endpoint; env: `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`. If unset, `r2.configured`
is false and the attachment routes 503 (rest of the app still runs).
- Upload: `POST /uploadAttachment/:username` — multer **memory** storage →
  `PutObjectCommand`. image / pdf / mp4 / mov only, 25 MB, 2 files.
- Serve: `GET /download/:username/:filename` (Content-Disposition: attachment)
  and `GET /thumbnail/:username/:filename` — both `GetObjectCommand` streamed
  through the backend (not presigned URLs). `requireView` + a token (header or
  `?token=` for `<img src>`). No static file mount.
- Delete: `DELETE /delete/:username/:filename` — `DeleteObjectCommand` for the
  file + its thumbnail.
- The thumbnail's stored name isn't derivable from the artifact name (mix of
  `.png` and matching-extension), so the frontend reads it off `att.thumbUrl`
  (`lastPathSegment`), not by transforming `att.filename`.
- `backend/scripts/migrate-to-r2.js` — one-time upload of the local files
  (already run: 165 files + 170 thumbnails).
- The `backend/users/<tree>/{files,thumbnails}/` dirs on your disk are the
  local backup (gitignored, untracked). R2 is the live copy.
- **History was purged** (`git filter-repo` + force-push, Sep 2026):
  `backend/users/lauko/{files,thumbnails}/`, `backend/uploads/`, `frontend/`,
  `node_modules/`, `pdfs/`, and all three real `.env` files
  (`docs/.env`, `frontend/.env`, `backend/.env` — the leaked OpenAI/HF keys)
  are gone from every commit. Fresh clone `.git` is ~16 MB (was ~250 MB). Every
  commit hash changed; re-clone any other checkout. GitHub's reported repo
  size lags — it gc's server-side on its own schedule.

## Conventions for adding researched data
- To correct a person's name/sex/birth or death date/place, use
  `PUT /person/:username/:personId` (logged, survives reimports — see "Editing
  a person's core fields"), never a direct write to `TreeData`. Otherwise prefer
  an "evidence" entry against the existing GEDCOM id in MongoDB `NodeInfo`
  (person) or `EdgeInfo` (relationship). Relationships go through `POST /additions/...`,
  new residences and marriage dates through `POST /lifeEvents/:username`. A hand-edit to
  `TreeData` itself (a native family, an Ancestry residence) is silently overwritten by the next `.ged` reimport.
- Every researched fact should carry a source citation. There's no
  `sources[]` field on individuals yet — decide: add one to `TreeData`'s
  schema, or store citations as `NodeInfo`/`EdgeInfo` evidence entries.
- IDs: individuals `@I<number>@`, families `@F<number>@`. People added in the
  app get `@S<number>@` / `@FS<number>@` from `POST /additions/:username` (see
  "Adding people and relationships"); never invent them any other way.
- Store a found document/photo via `POST /uploadAttachment/:username`, not by
  writing a file directly.

## ⚠️ Data sensitivity — read before committing anything
- The repo is **public** (for GitHub Pages). **Never commit family data**: no
  `.ged`, no JSON built from one, no exports, screenshots, or documents that
  name relatives. `.gitignore` blocks the known paths; check `git status`
  before every commit and do not force-add past it.
- The family data lives in MongoDB (and R2 for attachments) behind the app
  login. Test fixtures should use invented people or long-dead ancestors only.
- Until Nov 2026 the data files were tracked in git. **History was rewritten on
  30 Nov 2026** (`git filter-repo` + force-push) to remove them from every commit;
  commit hashes from before that date are dead. Never push an older clone or an
  old branch: it would publish the data again. GitHub may still serve the old
  commits by their exact hash until GitHub Support clears them. Private backups of
  the old history sit outside the repo (`_backup_ged-keepers_2026-11-30`).
- Still public by design: `docs/index.html` names the default root person
  (`homeRootName` / `homeRootNodeId`).
- `.env` files (`docs/.env`, `frontend/.env`, `backend/.env`) held a live
  OpenAI key + HuggingFace token at one point. They're gitignored, removed
  from the working tree, and **purged from all history** (Sep 2026). Keys
  revoked (OpenAI: none on account; Mongo project deleted). HuggingFace token
  revocation may still be pending — check with the owner. Real values now
  live only in Render / local `.env`.

## Testing
Still no broad suite, but the edit/reconciliation feature has one:
- `cd backend && npm test` — unit tests (`node --test test/treeEdits.test.js`) for the pure
  validation/reconciliation code plus `test/integration.js`, which runs the
  whole edit → reimport → conflict flow against in-memory stand-ins for the
  Mongo models (`test/fakeModels.js`). Set `TEST_MONGODB_URI` to a throwaway
  database (name must contain "test") to run it against real Mongo instead.
- `node test/devServer.js "<path to .ged>"` — the real Express app on port 4000
  (the port `config.js` uses on localhost) over an in-memory database seeded
  from a `.ged`; serve `docs/` on :8000 and log in as tree `lauko` with
  `adminpw` (editor) or `viewpw` (viewer). Nothing is persisted. Useful because
  the Atlas cluster only admits Render's IPs, so a laptop can't reach it.
  `python test/api_smoke.py "<same .ged>"` drives its HTTP routes.
Other changes are verified by driving the running app in a browser and with
`curl`. A broader test suite is still wanted before automating writes from
research agents.
