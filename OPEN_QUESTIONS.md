# Open questions / working notes

A living scratchpad for open threads on this project that don't belong in the user-facing
README or in a single commit message - things that would otherwise only exist in chat history
and get forgotten between sessions. Update this whenever something here gets resolved or a new
thread opens up; it is not meant to be exhaustive or polished, just current.

## Register identity leads

### `Waermepumpe.Ueberhoehung` (function 41) / `Waermepumpe.VorverlegeZeit` (function 54) on S_H726100

Current state in `lib/datablocks/S_H726100.json`: both `writable: true` with an estimated
`min`/`max`, inherited (name and position) from `idm701100.json`, where they are `writable: false`
and otherwise unverified on real hardware.

The problem: extensive byte-finder/read-verify testing on Klaus' own real S_H726100 (Dec 2026)
never found a clean read-side match for either field at its long-declared offset. This led to the
current `writable: true` + placeholder `min`/`max` on S_H726100 being a **deliberate, temporary
probe** (shipped 2.4.34) rather than a confirmed fix: the idea was to write a test value using
each field's long-standing function id and watch the real control panel for any reaction, since
that's informative even without a read-side match. See `KNOWN_UNRESOLVED_DIFFERENCES` in
`lib/idm_datablocks.test.js` for the full detail. **Klaus has not yet reported back the result of
trying this at the panel.**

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

**Net effect: function 41 is resolved (write-side) - it's `MaximaleSpreizung`, confirmed on real
hardware, not a lead anymore.** Function 54/`VorverlegeZeit` is still unresolved. Two decisions
pending (not yet acted on, need Klaus's call since renaming a writable state id is a breaking
change for anyone already using it):
1. Rename `Waermepumpe.Ueberhoehung` (function 41) to something like `Waermepumpe.MaximaleSpreizung`
   in `S_H726100.json` (and probably `idm701100.json`) to match the confirmed real identity, and
   drop/rework the speculative `min`/`max`/`writable` probe accordingly - this is a real behaviour
   change, not just documentation, so it should get a version bump + changelog entry, unlike the
   doc-only commits so far.
2. Separately, work out where (if anywhere) the real 0-10-range Überhöhung setting is actually
   readable - a fresh, not-yet-started byte-finder search, since it's evidently not where we
   thought.

For function 54, still three ways to make progress:
1. Try a different, more plausible test value/range if `Betriebsstundenausgleich`'s real
   constraints are known or guessable (an hours counter might reject most writes outright).
2. Look for behaviour consistent with `Betriebsstundenausgleich` instead - does the byte at its
   current read offset track/accumulate on its own rather than only changing in response to a
   write?
3. Check whether `Waermepumpe.FreigabeKunde` (36) - the third field moved alongside 41/54 in the
   block-06 reordering - behaves as expected on S_H726100; if it doesn't either, that would
   strengthen the idea that all three were relocated/reassigned together for a reason, not by
   chance.

Next step: waiting on Klaus - whether to rename function 41 now (and if so, version bump it), and
whether/how to keep chasing function 54 and the real Überhöhung read position.

## Source documents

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

## Official ioBroker repository submission - still-open items

Decided back when 2.2.2 was first prepared for submission; revisited 2026-10 and 2026-12.

- **Package rename**: `idm-multitalent_002` -> `idm-multitalent-002` (hyphen instead of
  underscore). iobroker.dev's submission checker hard-blocks the underscore (error E4021).
  Decided September 2026, never actually carried out in `package.json`/`io-package.json` or on
  GitHub/npm - this is the hardest blocker since it touches the package identity itself.
- **Admin UI migration**: `admin/index_m.html` (hand-written Materialize) -> `jsonConfig`. Large,
  deliberately deferred - not started.
- **`gulpfile.js` -> `@iobroker/adapter-dev`**: deferred, not started.
- **eslint-config migration**: done (flat config, `eslint.config.mjs`, in place since before
  2.4.23).

## Other loose ends (status not confirmed by Klaus as of 2026-12-25)

- Atmel EEPROM chips (32-pin DIP, exact part number not yet known - corrected 2026-12-28, Klaus:
  "ein atmel, eeprom" - not a generic EPROM as earlier notes here assumed) pulled from the original
  installation's Bedienteil ("TERRA-MM 05 07 01") and Steuerung ("TERRA-IO2 05 07 01"). Klaus was
  planning to build his own Arduino/Raspberry-Pi-based reader (ready-made USB programmers run
  50EUR+) to read out the idm701100 firmware's actual register/function-id table directly - being
  EEPROM rather than UV-erase EPROM makes this easier (no special erase window/voltage to worry
  about, parallel read is just address lines + data bus per the datasheet). Status unknown - ask
  if this has progressed, and if the exact part number (e.g. AT28C256/AT28C010-class) has been
  read off the chip, since that decides the pinout for the reader.
- Email drafted to iDM directly (requesting official documentation/cooperation) - sent? Status
  unknown.
