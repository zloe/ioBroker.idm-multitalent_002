# Data block definitions

One JSON file per supported control firmware version. The adapter matches the version string
the heat pump reports right after connecting (e.g. `idm701100`, `EVR752101`) against each
file's own `"version"` field - the filename itself is not significant, it's just for humans
browsing this directory.

## Adding a not-yet-supported version

A new file here is built from a raw scan of the real control, not guessed from the protocol
alone - see the main README's [Unsupported or not fully working
firmware?](../../README.md#unsupported-or-not-fully-working-firmware) section for the short,
no-code steps to produce that scan report and the firmware version string, then open a GitHub
issue with both. If you'd rather write the file yourself, the scan report's raw per-block bytes
plus the shape described below are exactly what you need to fill in a `definition` array like the
example's.

## Overriding without an adapter update

The adapter instance setting **"Custom data blocks directory"** (`native.dataBlocksDir`) can
point at a directory of your own files with the same shape. A file there whose `"version"`
matches one of the bundled files REPLACES that bundled definition entirely (it is not merged
field-by-field); versions with no matching custom file are unaffected, and a not-yet-supported
version can be added the same way. A file that fails validation, or two files in that directory
claiming the same version, are both rejected with a warning in the adapter's log - the bundled
definition (if any) is kept in that case rather than guessing which one to use.

## File shape

```json
{
    "version": "idm701100",
    "sensorBlocks": ["07", "09", "0A", "0B"],
    "settingsBlocks": ["03", "04", "05", "06", "08"],
    "speed": 100,
    "data_blocks": [
        {
            "block_number": "03",
            "wireLength": 28,
            "definition": [
                { "statename": "Heizkreis-A.Betriebsart", "field": "betrieb_A", "description": "Betriebsart HK A", "length": 2, "factor": 1, "writable": true, "function": 11, "min": 0, "max": 5 }
            ]
        }
    ]
}
```

* `version` - matched against what the heat pump reports; must be unique among the files being
  loaded together (see above)
* `sensorBlocks` / `settingsBlocks` - which of this version's data blocks are polled as
  fast-changing sensor data vs. slower-changing settings data. Also used by write-learn mode
  (`lib/write-learn.js`): any change inside a `sensorBlocks` block is treated the same as a
  `volatile` field (see below) and excluded from collision detection entirely, except for the one
  field actually under test (if that field itself happens to live in a sensor block) - live
  telemetry is expected to keep changing on its own regardless of any write, so comparing it
  before/after a test write would otherwise produce constant false "collisions".
* `speed` - percentage of normal polling speed this control can keep up with (100 = normal;
  some versions need to be polled more slowly)
* `data_blocks` - one entry per block number:
  * `wireLength` - optional. This block's reply length in bytes, as actually observed on the
    wire (which can be a few bytes longer than its documented fields account for - the extra
    bytes are simply ignored, they just have to be skipped correctly). **Only add this once you
    have verified it against real hardware traffic.** An explicit, hand-verified `wireLength`
    here still isn't trusted outright, though - the adapter always confirms it once against the
    actual connected hardware before relying on it (one matching live read is enough, since a
    verified value already starts a step ahead of a block with none); without one, the adapter
    measures and confirms it for itself entirely from ordinary traffic at runtime instead, needing
    two consecutive matching reads since it has nothing to start from (see the main README's
    "wireLength learning" section) - either way, once every block in a firmware's sensor or
    settings group has a confirmed length, that whole group is requested together in one combined
    multi-block request instead of one block at a time, and if a combined reply ever turns out to
    be misread, the whole group's confirmed lengths (this one included) are forgotten and
    re-confirmed from scratch rather than continuing to trust a value that just proved wrong.
    Leaving this out just means it takes one extra confirming read to kick in after every restart,
    not that it never will.
  * `definition` - array of fields:
    * `statename` - the ioBroker state created for this field (empty for padding/unused positions).
      Also left empty for a field whose byte position turned out to be wrong - live-tested and
      found to never actually reflect what its name claimed (see e.g. the retired
      `Heizkreis-B/C/D.RaumeinflussAuf` positions in `S_H726100.json`, each left in place with
      `function: -1` and a `description` explaining what it used to be, rather than deleted
      outright, so the file keeps a record of why that byte offset is unused)
    * `field` - internal field name (only used for debugging/comments)
    * `function` - the register id the multitalent control uses to identify this value when
      WRITING it: the write message addresses a register purely by this id, with no block number
      in it at all, so it must be unique across the WHOLE file, not just within one data block
      (checked by validation - a collision has previously caused a write meant for one field to
      land on another, see the 1.2.7 changelog entry). `-1` marks a position that hasn't been
      identified yet (or is padding) and is exempt from this check - several such positions may
      share `-1`
    * `length` - 1 or 2 bytes on the wire
    * `factor` - raw value is divided/multiplied by this to get/set the real-world value
    * `writable` - whether the adapter subscribes to this state and sends changes back to the heat pump
    * `locked` - optional, boolean, only meaningful alongside `"writable": false` (validation
      rejects `locked: true` on a field also marked `writable: true` - that combination makes no
      sense). Plain `"writable": false` with no `locked` flag is the ordinary case and means "not
      currently modeled as writable here", which usually just reflects that nobody has confirmed
      the field accepts a write on real hardware yet - it says nothing about whether the hardware
      itself would refuse one. `locked: true` is the opposite situation: the field genuinely IS
      writable on the real hardware, but the adapter deliberately does not expose it as writable
      anyway, to rule out an accidental write nobody asked for. This is purely documentary - it
      changes nothing about the adapter's behavior, which is still decided entirely by `writable` -
      it exists so the two cases aren't confused with each other when reading or auditing a
      definition file. See `lockedReason` below, and the main README's changelog for the
      `Heizkreis-*.Schnellabsenkung` fields (the first case this was introduced for).
    * `lockedReason` - optional, string. A short note on why a `locked: true` field is deliberately
      not exposed as writable; only meaningful together with `locked: true`.
    * `min` / `max` - optional. When present, a write outside this range is rejected (logged,
      never sent to the heat pump, and the displayed value is reverted) instead of being
      forwarded. **Only add these once you are sure of the correct value for your hardware** -
      this is sent to a live heat pump, and a wrong guess is enforced just as strictly as a
      correct one.
    * `volatile` - optional, boolean. Marks a field whose value can legitimately change on its
      own, independent of anything write-learn mode does, simply because the heat pump is live
      and running - normal polling/state-creation treats it exactly like any other field, this
      flag only matters to write-learn mode's own before/after comparison (`lib/write-learn.js`),
      which ignores any change to a `volatile` field entirely so normal background drift during a
      test is never mistaken for a collision. First used for the clock block (`Zeit.*`, see
      below) - Klaus, 2026-12-12, after the very first live write-learn test on real hardware
      turned up `Zeit.Monat`/`Zeit.Jahr` as unrelated "changes" alongside the field actually under
      test: "die Zeit Werte sollten wir ignorieren beim Änderungsvergleich, die sind bestätigt und
      haben für unsere Tests keine Bedeutung".
    * `states` - optional, object mapping each known raw numeric value (as a string key, e.g.
      `"0"`) to its display text (e.g. `"aus"`). Becomes the ioBroker object's `common.states` -
      admin/visualization then shows (and, for a writable field, lets you pick from) the text
      instead of the bare number, while the value actually stored and sent to the heat pump is
      still the plain number either way; a value with no matching key just displays as the raw
      number, exactly as before this field existed. Purely cosmetic - add it only once the
      field's numeric meaning is already confirmed with confidence (see "Known operating-mode
      enumerations" below for where that confidence came from); a wrong label can't damage the
      hardware, but is still misleading to read. Klaus, 2026-12-14: "können wir die states in
      iobroker so machen, dass die zahlen zwar im hintergrund sind ... aber der richtige 'text'
      angezeigt wird (eine art enum)".

## Known operating-mode enumerations

The protocol itself was reverse-engineered (RS422 sniffing, no official iDM documentation
exists) - see the main README's Developer manual section for sources. The following ranges are
the only ones that could be sourced with confidence, from comments already in the codebase, and
are pre-filled in the bundled files. As of 2.4.24, every one of them is also wired in as an actual
`states` mapping (see "File shape" above), so ioBroker's admin/visualization UI shows the German
text below directly instead of the bare number - except the still-unconfirmed raw value `3` for
`Mischervorhanden`, and raw values `1`/`2` of `RaumeinflussAuf` further below, which remain exactly
that: unconfirmed, and therefore left out of `states` on purpose rather than guessed:

* Betriebsart Heizkreis (fields `betrieb_A` / `betrieb_B` / `Betrieb_C` / `Betrieb_D`): 0 =
  Automatik-Betrieb (nach Uhrenprogramm), 1 = Dauer-Nennbetrieb, 2 = Dauer-Sparbetrieb, 3 = aus,
  4 = Konstanttemperaturbetrieb, 5 = Kühlen
* Betriebsart Warmwasser (field `betrieb_WW`): 0 = nach Ladeprogramm, 1 = dauernd ein, 2 =
  dauernd aus
* Heizkreisart (fields `fb_A` / `fb_B` / `FB_C` / `FB_D`): 0 = Heizkoerper, 1 = Fussboden
* Mischervorhanden (fields `A_misch` / `B_misch` / `C_misch` / `D_misch`): 0 = kein Mischer, 1 =
  Mischer, 3 = Mischer (meaning unconfirmed)
* Funktion externer Kontakt (field `telkontakt`): 0 = Betriebsartumschaltung (auf
  Dauernennbetrieb und Freigabe Speicherladung), 1 = direkte WP Steuerung, 2 =
  Rundsteuerempfaenger
* Raumeinfluss (fields `einfluss_A`/`einfluss_B`/`Einfluss_C`/`Einfluss_D`, statename
  `Raumeinfluss` per Heizkreis - the on/off toggle itself, not `RaumeinflussVon`/`RaumeinflussAuf`
  below): 0 = aus, 1 = ein. Klaus, 2026-12-25.
* Raumeinfluss von (fields `RaumeinflussVon` per Heizkreis): 0 = vom Bediengeraet, 1 = vom
  Raumgeraet, 2 = kein Raumfuehler - resolved from four live data points on Klaus' S_H726100
  (panel photos cross-checked against the ioBroker object values at the same moment, December
  2026): Heizkreis-A showed "vom Raumgeraet" at raw 1, Heizkreis-B and -D both showed "kein
  Raumfuehler" at raw 2 (consistent with each other), and Heizkreis-C showed "vom Bediengeraet"
  at raw 0 - no contradiction across any of the four.
* Raumeinfluss auf (fields `einflAauf`/`einflBauf`/`einflCauf`/`einflDauf`, statename
  `RaumeinflussAuf` per Heizkreis - which circuit(s) that circuit's own room-sensor reading is
  applied to; options are "kein Einfluss" / "Heizkreis A" / "Heizkreis B" / "Heizkreis A und B"
  for the A/B pair, "kein Einfluss" / "Heizkreis C" / "Heizkreis D" / "Heizkreis C und D" for the
  C/D pair): **partially** resolved as of 2026-12-23 - 0 = the circuit's own name (confirmed only
  for Heizkreis-A, set to "Einfluss auf: Heizkreis A", reading raw 0), 3 = kein Einfluss (confirmed
  independently on Heizkreis-B, -C and -D, each set to "kein Einfluss" on the real panel, all
  reading raw 3 - consistent with each other and with those same three circuits' already-confirmed
  "kein Raumfuehler" `RaumeinflussVon` value, i.e. no physical room sensor assigned to any of
  them). This corrects an earlier (December 2026) note here claiming every live data point so far
  read raw 0 regardless of the panel's text - that observation did not hold up once Klaus checked
  B/C/D specifically against "kein Einfluss" and got 3, not 0, each time. Klaus' own strong
  suspicion for the remaining two options - 1 = the paired partner circuit ("Heizkreis B"/"Heizkreis
  D"), 2 = both circuits together ("Heizkreis A und B"/"Heizkreis C und D") - fits the pattern (0
  and 3 are now both confirmed, so only the middle two remain), but has no live data point behind
  it yet, so `states` only maps 0 and 3 for now; 1 and 2 show as the bare number until a panel set
  to the paired circuit or the combined option is read back and confirms (or corrects) the guess.
  Still `writable: false` until that's done.

Every other writable field in most bundled versions intentionally has no `min`/`max` set, because
no verified hardware range is available.

## Estimated ranges (S_H726100)

`S_H726100.json` additionally has `min`/`max` set on every writable field that isn't already
covered by a known enumeration above - the values above (still hardware-confirmed), plus one more
category below. Unlike those, these are **not** confirmed against the actual control - nobody has
verified them on real hardware for every field, they are plausible ranges (typical setpoint
ranges for this kind of heat pump, e.g. domestic hot water 5-75°C, heating circuit flow
limits 10-90°C, percentages 0-100) with a deliberate margin so a legitimate value is never
rejected, chosen only to catch a value that is obviously wrong (a typo, a unit mix-up, a stray
digit) rather than to enforce the hardware's real limits precisely. If one of them turns out to
be wrong for your installation - too tight (a legitimate value gets rejected) or too loose - use
the **"Custom data blocks directory"** setting (see above) with your own `S_H726100.json`
containing the corrected `min`/`max` for that field; it fully replaces the bundled file, and the
adapter logs which one (bundled or custom) it actually used for the connected version once
connected, so you can confirm your override took effect.
