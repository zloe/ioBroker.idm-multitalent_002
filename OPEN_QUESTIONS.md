# Open questions / working notes

A living scratchpad for open threads on this project that don't belong in the user-facing
README or in a single commit message - things that would otherwise only exist in chat history
and get forgotten between sessions. Update this whenever something here gets resolved or a new
thread opens up; it is not meant to be exhaustive or polished, just current.

## Register identity leads

### Former `Waermepumpe.Ueberhoehung` (function 41, now merged into `MaximaleSpreizung`) / `Waermepumpe.VorverlegeZeit` (function 54) on S_H726100

History: both fields were `writable: true` with an estimated `min`/`max` on `S_H726100.json`
(inherited name and position from `idm701100.json`, where they were `writable: false` and otherwise
unverified on real hardware) - a **deliberate, temporary probe** (shipped 2.4.34), not a confirmed
fix: extensive byte-finder/read-verify testing on Klaus' own real S_H726100 (Dec 2026) never found a
clean read-side match for either field at its long-declared offset, so the idea was to write a test
value using each field's long-standing function id and watch the real control panel for any
reaction instead. Function 41 is now resolved (below); function 54 is still open.

New lead (2026-12-25, cross-referencing `lib/datablocks/sources/idm712-datatype.txt`): on
`idm711100.json`/`idm712100.json`, the *same* function ids (41, 54) are assigned to completely
different, read-only fields instead - `MaximaleSpreizung` ("max Spreizung") and
`Betriebsstundenausgleich` respectively - both grouped in the same data block (6) as other
Sole-Spreizung monitoring fields (`min. Solewarnung`, `min. Solealarm`, `min Soletemp`), nothing to
do with "Stromsperrung" at all. This fits the read-side test finding nothing: if S_H726100's real
meaning at these ids is also `MaximaleSpreizung`/`Betriebsstundenausgleich` rather than the
idm701100-inherited `Ueberhoehung`/`VorverlegeZeit` labels, a write probe looking for a settable
"Stromsperrung" compensation value would naturally never find a match, because the real field
is a read-only accumulator/measurement instead.

Second new lead (2026-12-25, from checking whether function id correlates with a field's
position within its block): across the "clean" firmwares (`idm711100`/`idm712100`/`idm750100`),
function id rises monotonically with byte offset in every single block, no exceptions - strong
evidence the ids were originally assigned as a single running register list, walked through in
order to build the blocks. `idm701100`/`S_H726100` mostly follow that too, *except* in block `06`,
where exactly three fields - `Waermepumpe.FreigabeKunde` (36), and our two suspects `Ueberhoehung`
(41)/`VorverlegeZeit` (54) - are moved as a group to the END of the block, after function id 60,
instead of sitting in their expected mid-block position (where idm711100/idm712100 have them,
between ids 40 and 44, and between 44 and 60). This isn't the same kind of exception as the
`S_H726100`/`EVR752101` sensor blocks (0C/0D), where NEW high-numbered (200+) fields simply got
inserted in front of the old low-numbered ones as the firmware grew - 36/41/54 are old, low
numbers, deliberately relocated within the same block on idm701100/S_H726100 specifically. That
these are exactly the same three fields (and nothing else in that block) adds a second,
independent reason to suspect they were handled specially - consistent with their meaning on
idm701100 genuinely differing from the rest of that generation's register list.

**Panel write-probe result (2026-12-28, Klaus, on real S_H726100 hardware):**

- **Function 41**: wrote value `3` via the adapter's `Waermepumpe.Ueberhoehung` state. Real
  control panel's **"Max Spreizung VL/RL"** setting changed to **3K** (Klaus recalls it was 10K
  before; he's set it back). **This confirms function 41 is `MaximaleSpreizung`, not
  `Ueberhoehung`** - matching idm711100/idm712100's own labelling exactly, not the
  idm701100-inherited name. The read-side mismatch (stable, implausible "30" at the declared
  block/offset) is a *separate* problem: writing addresses purely by function id, with no block
  involved at all (`create_set_value_message`), while reading is a wholly independent block+offset
  decode - confirming the write identity says nothing about whether the current read position is
  also correct, and here it clearly isn't (ioBroker's read-back still shows the unrelated 30
  regardless of what's written). Where the real, panel-confirmed 0-10 "Überhöhung" setting (if it
  is in fact still a real, distinct, separately-writable setting on S_H726100 at all) can be *read*
  back is still completely unknown.
- **Function 54**: wrote value `31` via `Waermepumpe.VorverlegeZeit`. **No observable effect found
  anywhere on the panel** - inconclusive. Could mean function 54 isn't `VorverlegeZeit` either
  (`Betriebsstundenausgleich`, an accumulator, wouldn't be expected to react visibly to a write
  anyway, which would fit), or that the value was out of range/rejected, or simply that the right
  panel screen wasn't checked. Still open.

**Resolved and merged in 2.4.39.** Klaus noticed the obvious follow-up question: we already had a
*separate*, independently read-verify-confirmed `Waermepumpe.MaximaleSpreizung` entry in
`S_H726100.json`/`idm701100.json` (block `04`, offset 23, confirmed 2026-12-25) - with no `function`
id of its own (`-1`), because nobody had found what wrote it. That's the other half of the exact
same real register: block `04` was the correct *read* position, function 41 is the correct *write*
id - two independent address spaces (see `lib/datablocks/README.md`) that had been reverse-engineered
separately and never connected. Fixed by merging them into the one block-04 entry
(`function: 41, writable: true`) and demoting the old, now-known-wrong block-06 entry (which does
read something real and stable - observed value 30 - just not this) back to unidentified
(`statename: "", field: "ueberHoehung_unconfirmed", function: -1`). Applied to both `S_H726100.json`
(real hardware) and `idm701100.json` (same family, same function id, not independently confirmed
there). See the 2.4.39 changelog entry in `README.md`/`io-package.json` - this is a breaking change
for anyone with scripts/VIS referencing the old `Waermepumpe.Ueberhoehung` state.

Still open:
- **Real `min`/`max` for `Waermepumpe.MaximaleSpreizung`**: not set (Klaus: "nein, bitte als offenen
  Punkt festhalten ... generell die min max werte kann ich am display/panel mal ermitteln") - he can
  read the real panel-enforced range off the display/panel when he gets to it. Currently unbounded
  (no `min`/`max` keys at all - same pattern used elsewhere in these files for writable fields with
  an unconfirmed range).
- **What's actually at the old block-06 offset** (the now-unidentified `ueberHoehung_unconfirmed`
  field, stable real value 30): unknown. A fresh byte-finder target.
- **Function 54 / `Waermepumpe.VorverlegeZeit`**: still unresolved, no equivalent pre-existing
  duplicate found for it (checked - no second `Betriebsstundenausgleich`-named entry exists yet in
  S_H726100/idm701100). Klaus's write test (value 31) produced no observable panel reaction -
  inconclusive. Three ways to make progress:
  1. Try a different, more plausible test value/range if `Betriebsstundenausgleich`'s real
     constraints are known or guessable (an hours counter might reject most writes outright).
  2. Look for behaviour consistent with `Betriebsstundenausgleich` instead - does the byte at its
     current read offset track/accumulate on its own rather than only changing in response to a
     write?
  3. Check whether `Waermepumpe.FreigabeKunde` (36) - the third field moved alongside 41/54 in the
     block-06 reordering - behaves as expected on S_H726100; if it doesn't either, that would
     strengthen the idea that all three were relocated/reassigned together for a reason, not by
     chance.

**New lead (2027-01-01, from Klaus' own panel readout - see "Panel-Ablesung 1.1.2027" under Source
documents below):**

- **Function 54 / `Waermepumpe.VorverlegeZeit` - likely read-side match found.** The panel's real,
  current "Vorverlegezeit" value is **30 min** (Fachmann-Ebene Wärmepumpe, Seite 3) - and that is
  *exactly* the stable real value (30) that the old, now-unidentified block-06 field
  (`ueberHoehung_unconfirmed`, demoted in 2.4.39 once it turned out not to be `Überhöhung`) has
  always read. This is the same pattern that solved function 41/`MaximaleSpreizung`: a write-side
  function id with no confirmed read position, plus a stable-but-unexplained block value that
  turns out to be its counterpart. **Not yet confirmed** - the coincidence is compelling (and 30
  min is a far more plausible "Vorverlegezeit" than a stable-but-arbitrary accumulator reading), but
  nobody has yet checked whether writing function 54 actually moves *this specific block-06 field's
  own read-back* (as opposed to just glancing at the physical panel, which is what the 2026-12-28
  test checked). **Next step**: have Klaus write a distinct, memorable test value to
  `Waermepumpe.VorverlegeZeit` again and check two things afterwards, not just the panel: (1) does
  the block-06 field's own ioBroker state change to match, and (2) does the physical panel's
  "Vorverlegezeit" field change too (30 min is a very checkable, human-meaningful value, unlike
  `Betriebsstundenausgleich` would be). If both move together, this is resolved the same way
  function 41 was - merge block-06's read position into the `VorverlegeZeit`/function-54 entry.
- **Überhöhung's real current value is now known: 2 K** (same panel page, right under
  Vorverlegezeit) - still not located in any data block (the block-06 position turned out to be
  something else, per above), but now there's a concrete value to match against in a future
  byte-finder scan, instead of searching blind.
- **`MaximaleSpreizung`'s real current value is 10 K** (Fachmann-Ebene Wärmepumpe, Seite 1) -
  confirms Klaus did revert his 2026-12-28 test value (3 K) back successfully. The panel screen
  only shows the live value, not an editable range, so the real `min`/`max` is **still open** -
  would need Klaus to actually enter edit mode on that field and see what range the panel itself
  enforces, which this readout didn't capture.

Next step: the function-54 write-test-plus-read-back described above is now the single most
promising lead; waiting on Klaus for that, and separately for the real `MaximaleSpreizung` min/max
(entering edit mode on the panel, not just reading the current value).

## Source documents

### Panel-Ablesung 1.1.2027 (Klaus, Fotos vom Bedienteil, 21:17-21:24)

Volle Anlagedaten/Einstellungen von Klaus' eigenem S_H726100 (Programmversion "TERRA 13 06 01"),
festgehalten als Referenz für künftige Datenblock-Identifikation - nicht alles davon ist bereits
mit einem `lib/datablocks`-Feld verknüpft, aber die konkreten Werte helfen beim Abgleich, sobald ein
Feld per Byte-Finder gefunden wird.

**Anlagedaten:** Inbetriebnahme 23.12.2004; hydraulisches Schema "Hygienik mit
Schichttrennplatte, Anlage ohne Zusatzspeicher"; Kältemittel R 407 C; WP-Typ Direktverdampfung
(TERRA D-HGL), HGL-Ventil eingebaut.

**Hauptmenü (Momentaufnahme 21:53):** HK A 21,0 °C (Raumfühler), HK B 0,0 °C (kein Raumfühler),
Außen 3 °C, Speicher (Fühler 6) 44 °C, Wärmepumpe aus, VL/RL 29/27 °C, ext. Kontakt offen.

**Heizkreis A (Benutzerebene):** Dauer-Nennbetrieb; Konstanttemperatur 30 °C; Frostschutz ein;
Kennlinie 4; Raumtemperatur Tag/Nacht 21 °C/18 °C; Vorlauf Soll/Ist (Momentaufnahme) 27 °C/21 °C;
Raumeinfluss ein, Anteil 100 %.

**Allgemeine Einstellungen:** Sommer-Winter-Umschaltung 18 °C; Wärmepumpe freigegeben; Laufzeit
Zirkulation 1 min; automatische WP-Zuschaltung nach 15 min; davon betroffen HK A ja, HK B/C/D nein.

**Fachmann-Ebene Wärmepumpe:**
- Seite 1: Schaltdifferenz 4 K; Maximaltemperatur 57 °C; max. Spreizung VL/RL **10 K** (siehe oben -
  bestätigt `MaximaleSpreizung`/Funktion 41, Revert nach dem 2026-12-28-Test erfolgreich); minimale
  Laufzeit 10 min; minimale Stehzeit 10 min.
- Seite 2: Sole-/Grundwasseraustrittstemperatur Warnung bei −15 °C, Alarm bei −18 °C; Kältemittel
  R 407 C.
- Seite 3: bei Strom-Sperrzeiten **Vorverlegezeit 30 min** (siehe oben - neuer Lead für Funktion 54),
  **Überhöhung 2 K** (siehe oben - reale Position weiterhin unbekannt); Minimaldrehzahl
  Heizkreispumpe 9995 von 10000 (praktisch immer volle Drehzahl); Minimaldrehzahl Ladepumpe 2800;
  HGL ja, gewünschte Temperatur 57,0 °C.
- → Damit ist die Vorverlegezeit fachlich erklärt: vor einer Strom-Sperrzeit wird 30 min früher mit
  2 K Überhöhung geladen. Es sind aktuell keine Sperrzeiten definiert, sie wirkt also derzeit nicht.

**Fachmann-Ebene Heizkreise:** HK A (Fußboden mit Mischer) min. VL 18 °C / max. VL 45 °C; HK B
(Heizkörper ohne Mischer) min. VL 8 °C / max. VL 50 °C.

**Raumtemperatureinfluss:** HK A vom Raumgerät, wirkt auf HK A; HK B kein Raumfühler, kein Einfluss.

**Fühler-Offset (nur ganze Grad):** Offs 1-4: 0; Offs 5 (VL HK A): −1; Offs 6-9: 0; Offs 10
(Raumgerät HK A): −2; Offs 11: 0; Offset Bediengerät: 0.

**PID-Regelung:** Proportionalteil 20, Integralteil 35, Differentialteil 10, Nachstellzeit 180,
Vorhaltezeit 30, Deviation 100, min. Drehzahl 2500, PID-out (Momentaufnahme) 8000 - vermutlich
Drehzahlregelung einer Triac-Pumpe, welcher ist nicht beschriftet.

**Fühlereingänge (Typenschild):** 1 Außentemperatur, 2 WP-Vorlauf, 3 WP-Rücklauf, 4
Sole-/Grundwasseraustritt, 5 Vorlauf HK A, 6 Speichertemperatur, 7 Warmwasser-Zapftemperatur, 8
HGL-Temperatur, 9 Vorlauf HK B, 10 Raumgerät HK A, 11 Raumgerät HK B, 12 externer Kontakt.

**Regelungsausgänge (Typenschild):** Triac 1 Plattentauscherpumpe Hygienik, Triac 2 Ladepumpe,
Triac 3 Pumpe HK A; Relais 1 Sole-/Grundwasserpumpe, 2 WP-Kompressor, 3 Mischer HK A auf, 4 Mischer
HK A zu, 5 Wärmeerzeuger Stufe 2, 6 Pumpe HK B, 7 Mischer HK B auf, 8 Mischer HK B zu, 9 Kühlventil,
10 HGL-Ventil auf, 11 HGL-Ventil zu, 12 Zirkulationspumpe, 13 Störmeldeausgang.

**Aus Log-Daten abgeleitetes Schaltverhalten Pumpe HK A (24.12.2026-1.1.2027, Klaus):** steht so
nicht im Menü, passt aber zu allen 17 beobachteten Schaltvorgängen - Pumpe aus bei Raum ≥ Nenn +
~0,5 K (wieder ein erst bei Raum < Nenn); Frostschutz erzwingt Pumpe ein bei Außen ≤ 0 °C
unabhängig vom Raum, diese Zwangsfreigabe endet erst bei Außen ≥ 6 °C, danach entscheidet wieder
der Raumeinfluss - Folge: nach Ende des Frostschutzes bleibt die Pumpe aus, bis der IDM-Raumfühler
unter die Nenn fällt (am 31.12./1.1. deshalb 21 h aus).

### makki's `idm712-datatype.txt` (KNX-User-Forum)

Uploaded by Klaus 2026-12-25 after I'd mistakenly claimed we were still waiting on it - we
already had it, and it had already been fully incorporated. Confirmed by cross-checking every one
of its 120 rows against `idm712100.json`: each matches an existing named field there by function
id, name, description and size, with zero mismatches. **Nothing further to extract from it** for
idm711100/idm712100's still-unidentified fields (13 each) - those simply aren't covered by this
particular document. Archived at `lib/datablocks/sources/idm712-datatype.txt` (re-encoded from the
original cp1252 upload to UTF-8, content otherwise unchanged) for future cross-referencing - this
is how the Ueberhoehung/VorverlegeZeit lead above was found.

## Still-unidentified fields (no `statename` / `function: -1`)

As of 2.4.38, fields with no `statename` or `function: -1` per `lib/datablocks/*.json`:

| Firmware    | Unidentified | Total |
|-------------|--------------|-------|
| S_H726100   | 38           | 182   |
| EVR752101   | 20           | 163   |
| idm701100   | 19           | 128   |
| idm722100   | 17           | 121   |
| idm711100   | 13           | 133   |
| idm712100   | 13           | 133   |
| idm750100   | 11           | 154   |

Closing these needs either testers with that specific hardware (byte-finder/write-learn/
read-verify sessions, like the ones that built up S_H726100's own coverage), or an authoritative
source document like makki's (above) covering the missing ids specifically - no other known
candidate source document right now.

## Confirmation coverage (S_H726100, Klaus' own firmware)

49 of 144 identified fields (~34%) now carry a persisted `confirmed`/`reviewed` marker (the
`confirmed` key in `lib/datablocks/S_H726100.json`, backfilled in 2.4.37 from
`lib/datablocks/confirmed/S_H726100.json` plus ongoing read-verify/write-learn sessions since).
Growing this further is just a matter of continued day-to-day use of read-verify mode - no
specific blocker.

## Official ioBroker repository submission - punch list

**2027-01-01: decisions made, rename implemented in this repo (v3.0.0).** Klaus decided: version
3.0.0 (not 2.5.0); new name `idm-multitalent` / `iobroker.idm-multitalent` (dropping the `-002`
suffix entirely from the package name, not just hyphenating it - display title stays
"iDM Multitalent.002" so the model-variant info isn't lost to users); history adapter mix among
users unknown, so the migration section documents both the universal Alias-ID approach and the
sql-specific raw-database approach. All done in v3.0.0: `package.json`/`io-package.json` renamed
(name, title casing, icon, repository/homepage/bugs URLs, `common.adminUI.config: "materialize"`
replacing the deprecated `common.materialize` flag), icon file renamed, internal class name and
adapter-identity string in `main.js` renamed, `admin/index_m.html`'s internal diagnostic-tool
strings renamed, `package-lock.json` regenerated, README updated (badges, install instructions, a
new "Renaming / migration from idm-multitalent_002" section, changelog entry) - full test suite
(426 unit + 47 package-consistency tests) and eslint both pass clean after the rename.

**2027-01-01, later the same day - done:**
- ~~Rename the GitHub repo~~ - done, `zloe/ioBroker.idm-multitalent` confirmed live (old URL
  redirects automatically, verified via `raw.githubusercontent.com` from this sandbox).
- ~~Publish the new npm package~~ - done, but **not via the automated CI path**: the
  `test-and-release.yml` deploy job is wired for npm's Trusted Publisher (OIDC), which can only be
  configured against an *existing* npm package - since this was the very first publish of
  `iobroker.idm-multitalent`, CI's publish step failed with `ENEEDAUTH` (no classic token
  configured, nothing to authorize over OIDC yet for a package that doesn't exist). Fixed by
  installing Node.js on Klaus's machine (wasn't there before - all npm/test work had only ever run
  in CI until now) and running `npm login && npm publish` manually, once. Confirmed live on the
  npm registry: `iobroker.idm-multitalent@3.0.0`, `dist-tags.latest` = `3.0.0`.
- ~~Install/migrate Klaus's own instance~~ - done, installed via Admin's "From NPM" tab using the
  bare adapter name `idm-multitalent` (the field wants the plain `common.name`-style name, not the
  full npm spec with `iobroker.` prefix/`@version` - that's what "not a valid adapter name" meant
  the first time). Old `idm-multitalent_002.0` instance was stopped (not deleted) before starting
  the new one, to avoid two instances polling the same physical heat pump/RS422 converter at once.

**2027-01-01, still later the same day - also done:**
- ~~npm Trusted Publisher~~ - set up and **validated**: 3.0.1 published via CI through it
  successfully (no more manual `npm login && npm publish` needed for future releases), and npm
  provenance is now attached to the published version (the checker's `[E2008]`/`E254`-era
  "not signed with provenance" finding is gone).
- ~~Bluefox as npm co-owner~~ - `npm owner add bluefox iobroker.idm-multitalent` hit
  `EOWNERMUTATE`/"already has a pending invite" at first (the invite had apparently already gone
  out), and the live checker then confirmed it: **Bluefox accepted, now shows as collaborator on
  npm** (`[E251]`/`[E2001]` gone).
- ~~Run the repochecker against the repo~~ - done both ways: first against a local checkout via a
  custom harness built around `@iobroker/repochecker`'s own check modules (this sandbox can't reach
  `api.github.com`, needed for the real CLI's first step), which caught and fixed the 3.0.1 items
  below; then, once 3.0.1 was actually live, for real via the hosted
  https://adapter-check.iobroker.in/ - came back clean except for one external infra hiccup
  (`[E999]`, a 404 from `repo.iobroker.live` on the checker's own servers, unrelated to this repo)
  and the expected "not yet in the repository" warning. Findings fixed in 3.0.1 (see that commit):
  news history trimmed to versions that exist under the new package name, `axios` moved to
  `dependencies`, `lib/write-learn.js`'s sleep default removed (dead code once the one real call
  site got `this.delay()`).
- ~~Open the actual submission PR~~ - **done: PR #7681** against `ioBroker/ioBroker.repositories`
  (`ioBroker:master` <- `zloe:add-idm-multitalent`), adding the `idm-multitalent` entry (`meta`/
  `icon` URLs pointing at the renamed repo's `main` branch, type `climate-control`) to
  `sources-dist.json`, correctly alphabetically placed between `idm-modbus` and `iec104`. First PR
  from this account to that repo, so GitHub is holding the workflow checks for manual maintainer
  approval ("3 workflow approvals pending") - normal for a first-time external contributor, not an
  error; nothing to do but wait for a maintainer to approve the run and review.

**Still open:**
- **Deprecate the old npm package**:
  `npm deprecate iobroker.idm-multitalent_002 "renamed to iobroker.idm-multitalent - see https://github.com/zloe/ioBroker.idm-multitalent for migration instructions"`
  - can be run from the same now-working local npm login.
- **Announce the rename** to existing users via the ioBroker forum thread and the mailing list
  (same one used for the Sentry opt-in announcement) - matters most for anyone who installed via
  GitHub URL rather than npm, since those don't get any automatic update/news notification at all
  (see the "renamed from idm-multitalent_002" discussion above) and, without pinning a tag, would
  silently land on 3.0.0 next time they reinstall from the bare repo URL.
- **Watch PR #7681** for the maintainer's workflow approval, the repository's own CI-run repochecker
  result, and any review comments; respond/fix as needed. Historically ioBroker also likes to see
  some real-world usage/feedback before promoting an adapter from the "latest"/beta listing to
  "stable", so getting into "latest" first is the realistic near-term goal, not "stable"
  immediately.

Below is the research this was based on, kept for reference.

Decided back when 2.2.2 was first prepared for submission; revisited 2026-10 and 2026-12.
**2027-01-01: re-researched from scratch** - installed `@iobroker/repochecker` (the actual tool
behind https://adapter-check.iobroker.in/ and the repository PR review, current npm version
5.24.5) and read its rule source directly (network access to `api.github.com` is blocked from
this sandbox, so it couldn't be *run* against the repo here - `raw.githubusercontent.com` and
`codeload.github.com` work fine though, and reading the rule modules directly gave exact, current
answers instead of going off memory/old forum posts). Two big corrections to what was assumed
before:

- **jsonConfig is NOT required.** `common.adminUI.config: "materialize"` is a fully valid,
  non-deprecated value (`M1000_IOPackageJson.js`, the `E1029` check) - only the *old* boolean
  `common.materialize: true` flag is deprecated (warning `W1078`, not an error) in favour of the
  new `common.adminUI.config` property name. **The whole jsonConfig/React rewrite of
  `admin/index_m.html` can stay deferred indefinitely** - it was never actually a submission
  blocker, just an outdated assumption. The only real action item is a one-line io-package.json
  change (see below).
- **`gulpfile.js` is optional, not a blocker either** - `M5000_Code.js` only ever raises a
  warning/suggestion about it (`W5013`/`S5031`), tied specifically to React-based jsonConfig admin
  UIs. Since we're not doing that migration, this can also stay deferred indefinitely with zero
  risk to submission.

### Confirmed still required

- **Package rename**: `idm-multitalent_002` -> `idm-multitalent-002` (hyphen instead of
  underscore) is still a real, current blocker - confirmed by reading `M4000_Repository.js`
  directly: `[E4021] Adapter name should use "-" instead of "_"` fires specifically for an adapter
  *not yet* in the latest repository whose name contains `_` (already-accepted adapters with an
  underscore are grandfathered in and never re-checked against this rule - it only bites new
  submissions, which is exactly what we are). So yes, this is still the one unavoidable blocker,
  same conclusion as before, just now confirmed against the actual current rule rather than a
  remembered decision from September.
- **`common.adminUI.config: "materialize"`**: add this (and drop the old `common.materialize:
  true` boolean once it's there) - trivial, five-minute io-package.json edit, no HTML/UI changes
  needed at all.
- **Translations**: already more than sufficient - the checker only *requires* `en`/`de`
  (`config.js`'s `requiredLanguages`); everything else (`ru`, `pt`, `nl`, `fr`, `it`, `es`, `pl`,
  `uk`, `zh-cn`) is merely in the *allowed* list. Our `io-package.json` news/titleLang/desc already
  cover all 11, `admin/words.js` covers 10 (missing `uk`) - both comfortably clear the actual bar.
  Nothing to do here.
- **eslint-config migration**: done (flat config, `eslint.config.mjs`, in place since before
  2.4.23).
- **LICENSE file, `.gitignore`, `package-lock.json`, `common.tier`, `common.licenseInformation`,
  `common.keywords`, `package.json` "files" allowlist**: all already present/correct - spot-checked
  directly against the relevant rule modules, nothing further needed.
- **Final live check recommended before the actual submission PR**: this sandbox can't reach
  `api.github.com` (network policy), so the checker couldn't be run *live* against the GitHub repo
  from here - only its rule source was read. Before opening the submission PR, run it for real
  either via the hosted checker (paste the repo URL at https://adapter-check.iobroker.in/) or via
  `npx @iobroker/repochecker <repo-url>` from Klaus's own machine (normal internet access, so no
  issue there) - cheap, and it's the authoritative final word, including anything this read-through
  missed.

### The rename itself - what actually needs to change

- `package.json`: `"name"` -> `iobroker.idm-multitalent-002`, `"repository.url"`/`"homepage"`/
  `"bugs.url"` -> the renamed GitHub repo's URL.
- `io-package.json`: `common.name` -> `idm-multitalent-002` (must match the npm package's suffix
  exactly); `common.adminUI.config` added per above while we're in there anyway.
- **GitHub repo**: rename (not recreate) `zloe/ioBroker.idm-multitalent_002` ->
  `zloe/ioBroker.idm-multitalent-002` in GitHub's own repo settings - GitHub automatically
  redirects the old URL (git clone/fetch/push, web links, issues) to the new one indefinitely, so
  existing clones/bookmarks keep working. Far simpler and safer than creating a fresh repo and
  losing stars/issues/history.
- **npm**: the *new* name is a brand-new, separate npm package (npm has no rename primitive) -
  first publish under `iobroker.idm-multitalent-002` happens as part of the next release. The
  *old* package (`iobroker.idm-multitalent_002`, currently at 2.4.49, confirmed still live on npm)
  should get `npm deprecate iobroker.idm-multitalent_002 "renamed to iobroker.idm-multitalent-002 -
  see its README for migration instructions"` once the new one is out, so anyone who later runs
  `npm install iobroker.idm-multitalent_002` gets a clear warning instead of silently installing a
  dead end. The deprecation message is the one lever we have to reach installs that don't go
  through our own announcement email.
- **Existing instances do NOT follow the rename automatically** - to ioBroker, this is simply a
  brand-new adapter with no relationship to the old one. Every existing user has to install the
  new adapter fresh and manually recreate their instance's config (TCP IP/port, poll/reconnect
  interval, custom data blocks dir, the Sentry opt-in) - same few fields as today's settings tab,
  so not a big ask - then remove the old instance. Object IDs change too: anything that referenced
  `idm-multitalent_002.0.*` (VIS bindings, scripts, other adapters' configs) needs updating to
  `idm-multitalent-002.0.*`. This is the actual user-facing cost of the rename, and exactly why
  Klaus wants an offered migration path rather than just a README note.

### Version number for the rename release: 2.5.0 vs 3.0.0 - Klaus to decide

Both are defensible:
- **3.0.0** signals "breaking change" most clearly in SemVer terms - and a rename that forces every
  user to manually reinstall and migrate genuinely is a breaking change for them, even though no
  adapter *logic* changed. Continuing the existing version count (rather than resetting to 1.0.0
  under the new npm package) keeps the "this is the same project, just renamed" story intact for
  anyone comparing changelogs.
- **2.5.0** undersells the disruption a little, but is also a reasonable choice if the rename is
  framed as "administrative" rather than a functional break - nothing about how the adapter
  *works* changes, only its name/identity.

Recommendation if Klaus wants one: 3.0.0 - the version number is one of the clearest signals
available to existing users (and to the changelog/news entry) that this particular update needs
their attention and manual action, unlike every ordinary patch release so far.

### Offering a migration path (Klaus: "eine migration samt sql history kann man mitanbieten")

Three layers, roughly in order of how much we can actually automate for users ourselves:

1. **Object/instance config migration - nothing to build, just document.** The settings tab has
   exactly six fields (TCP IP/port, poll/reconnect interval, custom data blocks dir, Sentry
   opt-in) - a short "how to move to the renamed adapter" README/migration-doc section listing
   them side by side is probably all that's needed; there's no real tooling gap here.
2. **History - the safe, universal default: ioBroker's own Alias-ID feature.** Works the same way
   regardless of which history adapter a user has (sql, influxdb, or history) - point the *new*
   adapter's states at the *old* ones via a `history`-instance "Alias ID" setting (not a plain
   Alias object's `common.alias.id`, but each history instance's own per-state Alias-ID option),
   so new readings keep landing in the same, unbroken time series under the old ID. Confirmed via
   forum precedent
   ([History (sql) zu neuem Datenpunkt "verschieben"](https://forum.iobroker.net/topic/62043/gel%C3%B6st-history-sql-zu-neuem-datenpunkt-verschieben))
   - the one gotcha mentioned there: logging must stay enabled on the *old* (alias-target) id only,
     not on both old and new simultaneously, or the history adapter logs duplicate/overlapping
     entries. Reversible, no database access needed, safest option to write up as the main
     recommended path for most users.
3. **SQL adapter - optional, more "permanent" alternative for technically confident users: a raw
   database rename**, physically re-pointing history rows from the old to the new id instead of
   going through the alias indirection forever. Community-documented recipe
   ([Umzug Daten SQL von altem auf neuen Datenpunkt](https://forum.iobroker.net/topic/26380/umzug-daten-sql-von-altem-auf-neuen-datenpunkt),
   post #3): back up the database first; look up both ids' numeric keys in the SQL adapter's own
   `datapoints` table; reconcile any overlapping timestamps if both were briefly logged in
   parallel; `UPDATE ts_number SET id = <new_id> WHERE id = <old_id>` (and the equivalent for
   `ts_string`/`ts_bool` if those types were used) to move the rows in one step; delete the
   now-empty old `datapoints` row; verify with `COUNT(*)`/`SELECT`. Exact SQL dialect varies by the
   sql adapter's backend (sqlite/MySQL/Postgres/MSSQL) - would need adapting per backend if we
   write this up as a ready-to-run script rather than a documented recipe. Only relevant to users
   on the "sql" adapter specifically (not influxdb/history), and we don't currently know whether
   any of Klaus's users use it - **ask Klaus**.
4. **`ioBroker.objectmigrator`** (found during this research, looked promising at first glance -
   bulk-copies object settings *and* history via alias linking + the history adapter's own
   read/write API, with a dry-run "Check" mode and a rollback log) - **not usable**: its own README
   states it is still in development, explicitly "not for production use yet", and isn't in the
   ioBroker repository (install from its `dev` branch only). Worth knowing it exists and keeping an
   eye on for a future, more mature release, but not something to point users at now.

**Still need Klaus's input on**: which history adapter(s) his actual users run (sql specifically,
or only influxdb/history, or an unknown mix) - decides whether the raw-SQL recipe is worth writing
up at all, versus just documenting the universal Alias-ID approach and calling it done.

## Other loose ends (status not confirmed by Klaus as of 2026-12-25)

- Atmel EEPROM chips (32-pin DIP, exact part number not yet known - corrected 2026-12-28, Klaus:
  "ein atmel, eeprom" - not a generic EPROM as earlier notes here assumed) pulled from the original
  installation's Bedienteil ("TERRA-MM 05 07 01") and Steuerung ("TERRA-IO2 05 07 01"). Klaus was
  planning to build his own Arduino/Raspberry-Pi-based reader (ready-made USB programmers run
  50EUR+) to read out the idm701100 firmware's actual register/function-id table directly - being
  EEPROM rather than UV-erase EPROM makes this easier (no special erase window/voltage to worry
  about, parallel read is just address lines + data bus per the datasheet). Status unknown - ask
  if this has progressed, and if the exact part number (e.g. AT28C256/AT28C010-class) has been
  read off the chip, since that decides the pinout for the reader. **2026-12-28: Klaus wants to
  hold off on further guessing for the still-open register-identity questions above (real
  `Waermepumpe.MaximaleSpreizung` min/max, where the old `Ueberhoehung`-block-06 position's stable
  "30" really comes from, `Waermepumpe.VorverlegeZeit`/function 54) until this EEPROM read-out
  happens - a real register/function-id table straight from the firmware could settle all of them
  at once, more reliably than further byte-finder/write-probe guessing.**
- Panel confirms the real `Waermepumpe.Ueberhoehung` setting genuinely exists and is editable
  there (0-10 range) - just not yet connected to any byte we read or write. Per the above, parked
  until the EEPROM read-out, rather than starting a fresh byte-finder search for it now.
- Two small follow-ups from testing the 2.4.40 `getHealth` feature against this same field, also
  parked until the EEPROM read-out (2026-12-29, Klaus: "wir lassen das mal bis wir den code der WP
  lesen können"): (1) the now-orphaned `Waermepumpe.Ueberhoehung` object (empty `statename` since
  2.4.39 - the adapter no longer creates/updates it at all) is just left in place for now, not
  actively deleted; (2) `fieldWriteRejected` findings currently rely on ioBroker core actually
  rejecting an out-of-range `setStateAsync` call (confirmed by unit test to work correctly on our
  side, but never confirmed against a real, currently-live field on real hardware - the field
  Klaus tried this on turned out to be the orphaned one above, so nothing could have fired).
  Switching to checking our own known min/max directly in `setIDMState()` (we already have it in
  `stateNameMap`), instead of depending on how core's rejection behaves, was discussed as the more
  robust fix - also parked for the same reason.
- Multi-block collection give-up warning ("multi-block collection for sensor gave up after 21
  re-ask(s), still missing ..."): Klaus saw this twice in one day's log (2026-12-30, 11:09 missing
  0C,0D; 14:09 missing 0B) and checked the surrounding week's logs with me (2026-12-31) - no
  occurrences on the other 6 days checked (25.-29., 31.12.), so not a daily/constant pattern, more
  likely transient line-quality variance on that one day. Since this give-up is confirmed harmless
  and self-healing (nothing lost, whole group simply re-read next turn), 2.4.41 downgraded its log
  level from `warn` to `info` so it no longer looks like a fault. Debug-level logging was NOT
  enabled on Klaus' instance when this happened, so we couldn't see the actual re-ask sequence
  (how many distinct partial replies arrived, whether a block appeared then vanished, etc.) - if
  it recurs and he wants to look at actually tuning `multiBlockMaxReasks`/the reask backoff
  (currently 20 re-asks, 900ms-4000ms adaptive delay - unchanged in 2.4.41), turning on debug
  logging for the instance beforehand would give us real data to decide from, rather than
  guessing.
- Email drafted to iDM directly (requesting official documentation/cooperation) - sent? Status
  unknown.
