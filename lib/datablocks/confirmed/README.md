# Confirmed datapoints

This is a different kind of record than the field definitions one level up
(`lib/datablocks/*.json`). Those describe *where a value lives on the wire* (byte offset,
length, factor) and are usually confirmed through a deliberate, one-off diagnostic (a live
differential scan, a write-learn test run). This folder instead tracks *which ioBroker states
someone is actually relying on day to day* - a field can be fully, correctly defined and still
have no entry here simply because nobody has told us they use it yet, and conversely a field
someone has been reading/writing from real automation scripts for months is about as confirmed
as real-world evidence gets, even without a formal write-learn run.

The two kinds of evidence complement each other and are both worth keeping: a write-learn
confirmation proves the byte mapping is correct in isolation (write a known delta, verify,
restore); a long-running script using a field in production proves the *whole path* - mapping,
decoding, and that the value actually means what its name says - has held up under real,
everyday conditions. Before adding a new write-learn preset or chasing a "why doesn't this
write anything" question (see e.g. the 2026-12-13 Heizkreis-C/D.Raumeinfluss investigation),
check here first - it can save testing something that is already known-good.

## File shape

One JSON file per firmware version, same filename convention as the parent folder (e.g.
`S_H726100.json` here corresponds to `../S_H726100.json`).

```json
{
    "version": "S_H726100",
    "datapoints": [
        {
            "statename": "Heizkreis-A.Betriebsart",
            "read": true,
            "write": true,
            "confirmedBy": "Klaus' eigene ioBroker-Skripte, produktiv im Einsatz",
            "confirmedAt": "2026-12-13"
        }
    ]
}
```

* `statename` - must match a `statename` in the corresponding `../<version>.json` definition
  file exactly (checked by `confirmed.test.js` in this folder, so a typo or a field that gets
  renamed/removed later fails the test suite instead of silently going stale).
* `read` / `write` - which direction(s) are actually confirmed. A sensor/status field normally
  only ever has `read: true`; `write: true` is only set when the value has actually been sent
  back to the heat pump (via a script, the adapter's own admin UI, or a formal write-learn run)
  and observed to take effect.
* `confirmedBy` - free text: who/what confirmed it and how (a person's own automation scripts in
  daily use, a specific write-learn test run, a live panel/ioBroker comparison, ...). Not
  machine-parsed, just enough context for later-us to judge how strong the evidence is.
* `confirmedAt` - the date this entry was added or last reconfirmed (`YYYY-MM-DD`).

Nothing in the adapter's runtime code reads these files - this is purely a documentation/testing
aid (project history, and input for deciding what a new write-learn preset still needs to
cover), not configuration.
