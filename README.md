![Logo](admin/idm-multitalent.png)

**Attention!** 
This is an open source adapter from an individual that is not related to the manufacturer, no warranty or guarantees! 

IDM agreed to the publishing of this work.

***You might loose warranty from the manufacturer!***
# ioBroker.idm-multitalent
[![NPM version](https://img.shields.io/npm/v/iobroker.idm-multitalent.svg)](https://www.npmjs.com/package/iobroker.idm-multitalent)
[![Downloads](https://img.shields.io/npm/dm/iobroker.idm-multitalent.svg)](https://www.npmjs.com/package/iobroker.idm-multitalent)
![Number of Installations](https://iobroker.live/badges/idm-multitalent-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/idm-multitalent-stable.svg)
[![NPM](https://nodei.co/npm/iobroker.idm-multitalent.png?downloads=true)](https://nodei.co/npm/iobroker.idm-multitalent/)

**Tests:** ![Test and Release](https://github.com/zloe/ioBroker.idm-multitalent/workflows/Test%20and%20Release/badge.svg)

> **Renamed from `idm-multitalent_002` / `iobroker.idm-multitalent_002` as of v3.0.0.** If you're
> running an existing instance under the old name, nothing breaks by itself, but it won't receive
> further updates - see [Renaming / migration](#renaming--migration-from-idm-multitalent_002) below
> for how to move to the renamed adapter, including your logged history.

This adapter uses Sentry libraries to automatically report exceptions and code errors to the
developers. See [Sentry error reporting and usage info](#sentry-error-reporting-and-usage-info)
below for exactly what is (and isn't) sent, and for the separate, off-by-default usage-info opt-in.

## idm-multitalent adapter for ioBroker
Read sensor data and read and write settings of a iDM heatpump with multitalent.002 control.

Currently following versions are supported (if your version is not listed, or doesn't fully work, see [Unsupported or not fully working firmware?](#unsupported-or-not-fully-working-firmware) below):
| SW Name | ID in firmware | status |
| :------ | :------------- | :----- |
| TERRA050701 | idm701 (idm701100) | supported, one installation |
| TERRA060910 | idm711 (idm711100) | supported, one installation |
| TERRA061001 | idm712 (idm712100) | supported, one installation |
| EVR-070110 | idm722 (idm722100) | supported, one installation |
| EVR-II071102 | idm750 (idm750100) | experimentally, no known installation, issues with data definitions |
| EVR-II100201 | EVR752 (EVR752101) | support in development currently, one experimental installation |
| TERRA130601 | S_H726 (S_H726100) | supported, one installation |

## Unsupported or not fully working firmware?

Adding (or fixing) support for a firmware version takes a short, read-only report from your own
control - no code or technical knowledge needed:

1. Install the adapter and add an instance (see [Installation](#installation)) even if your
   firmware isn't recognized yet - for an unknown version the adapter simply connects and polls
   nothing, which is harmless.
2. Once it shows as connected, open the instance's settings in ioBroker Admin and use the **"Scan
   data blocks"** tool there: leave the default range (`00`-`20`) and click **Scan**. This can take
   a minute or two - normal reading/writing pauses for the whole scan - and then downloads an HTML
   report with every block's raw, unprocessed reply.
3. Check the adapter's log for a line naming the exact firmware version your control reported (for
   example `idm601100`) - the report alone doesn't include it.
4. Open a [new issue on GitHub](https://github.com/zloe/ioBroker.idm-multitalent/issues/new)
   and attach the downloaded report together with that version string. That's normally everything
   needed to add or correct support for your model.

Sensor values are polled as fast as the protocol allows (at most once every 10s), settings values
much less often (once every 60s, plus right away after you change one yourself) - see
[Architecture](#architecture) below if you want the exact details, they're not needed to get
running. A value you change yourself is sent to the heat pump right away, but the state only shows
as acknowledged once it's actually been read back on the next turn, so it can take a few seconds to
visibly update.

## Validating data block definitions (write-learn mode)

Every writable value the adapter can send targets the heat pump by its "function" id - the real
register address on the wire, with no block number in it at all (see
[Architecture](#architecture) below). A data block definition can still be internally consistent
(every function id unique within its own file, which the adapter already checks on every build) and
yet have the WRONG id for some field - for example a copy-paste mistake made while adapting a
definition from one firmware version to another, where the field name was updated but the function
id underneath was accidentally left pointing at the previous firmware's register. Nothing in a plain
file-consistency check can catch that; only actually writing to the real register and observing
what changes can.

That is what **write-learn mode** does, available in the admin UI's own **"EXPERT MODE: write
test"** tab - split out from "Scan data blocks" (now its own "Data block scan (new firmware)" tab)
specifically because this one actually writes real values to the connected heat pump, where the
other two tabs ("Settings", "Data block scan") are purely read-only:

before testing anything, it first scans every known data block once to see which ones actually
respond on the connected firmware - non-responding blocks are then skipped on every re-read for the
rest of the run, rather than being asked after (and waited on to time out) for every single field.
Then, for a curated set of fields, one at a time, it

1. reads every (responding) data block as a baseline,
2. writes a small, deliberately safe test value for the one field being checked,
3. re-reads every data block again (not just the field's own block, since a write can land on any
   register) and compares the two,
4. and, whatever it finds, writes the original value back before moving on to the next field -
   individually, for each byte range that actually changed: if a changed range belongs to a
   DIFFERENT, already-documented field than the one being tested, it's restored through THAT
   field's own function id and its own previously-read value, not by blindly re-sending the tested
   field's old value (which could restore the wrong width or scale if the two fields differ).

For an already-writable field (nudged by a small delta from its live value rather than a list of
explicit test values), a `no-effect` result - nothing changed anywhere - triggers one automatic
retry with the OPPOSITE delta direction before it's trusted: a write that actually lands on the
wrong register can coincidentally leave that register's byte unchanged, if it already happened to
hold the value just written, which would otherwise hide a real miswiring behind an all-clear
`no-effect`. The same coincidence landing on two distinct values is far less likely than on one.

The result for each field is one of: **confirmed** (exactly the intended field changed, nothing
else), **no-effect** (nothing changed anywhere - this function id doesn't seem to do anything on
this firmware), **collision** (the write also changed one or more OTHER already-documented fields -
each one individually identified and restored through its own function id, as above - the tested id
is wired to the wrong register, but nothing is left wrong afterwards), **unknown-collision** (at
least one changed byte range belongs to no known, writable field at all - genuinely impossible to
auto-restore, since there is no function id to restore it through; everything else that CAN be
identified is still restored), or **restore-mismatch** (a restore write was attempted for a known
field, but a follow-up scan found something other than exactly the expected still-unrestorable
ranges - a real, unexpected failure). A **confirmed**/**no-effect** result needs no attention;
anything else should be checked manually before relying on that field. All results download as an
HTML report, the same way as a block scan's.

While a run is in progress, the admin page shows every field of the chosen preset right away, as a
table: each one already finished shows its real outcome (with the exact before/after values any
non-`confirmed` result changed, same as the downloaded report - not just the raw byte, since that
alone isn't enough to manually correct a wrong value back at the physical panel), the one currently
running is marked as such, and the rest are shown as still pending. This replaces what used to be a
single "Testing field X (12/32)..." status line with no way to see what had already been tested or
whether it had succeeded - the final HTML report still downloads once the whole run finishes, for
keeping or sharing, but it's no longer the only place any of this is visible.

Because this writes real values to real hardware, however briefly, it's gated behind typing the
exact confirmation text **"iDM"** (checked by the adapter itself, not just the browser) before a run
starts, and only the fields in the chosen preset are ever touched. Two presets so far, both relying
on the same safety property - circuits many installations (including the maintainer's own) don't
have physically connected, so there is no real heating/cooling behavior that could be disrupted even
if a field turned out to be wired wrong:

* `heizkreis-bcd-kuehlung` - every writable Heizkreis-B/C/D and Kuehlung-A/B field.
* `raumeinfluss-auf-bcd` - `Heizkreis-B/C/D.RaumeinflussAuf` specifically: these three were just
  corrected to the right BYTE position (see the 2.4.0 changelog entry above), but still `writable:
  false` because their WRITE path - a different addressing scheme, by function id rather than byte
  position - hasn't been confirmed yet. This preset is how that gets confirmed, without needing to
  first flip them writable on faith.

A run pauses normal polling/writing for its whole duration and resumes automatically once it
finishes, same as a block scan.

**The run stops and asks before continuing past a field that needs attention.** The moment a
field comes back as anything other than `confirmed`/`no-effect` - a `collision`, `unknown-
collision`, `restore-mismatch`, or an outright `error` - the admin page shows a clear banner naming
exactly that field, what happened, and how many fields are still untested, and the run itself
pauses right there: no further field is touched until you choose, in the admin UI, one of three
options. **"Test the next field anyway"** and **"Stop here"** work as before - move on, or stop the
run and leave every remaining field untested. The third, **"I corrected it at the panel - check
again"**, is for when you've just gone and fixed the affected value yourself at the physical control
panel: it triggers a pure, read-only re-scan compared against that same field's own baseline (no
write at all) - if it now matches again, the run simply continues on its own, exactly as "Test the
next field anyway" would; if it still finds something different, the banner updates to show exactly
what, and offers the same three options again, as many times as it takes. This replaces what
earlier versions did (silently moving on to the next field no matter what), which on a real
connection problem meant testing - and failing in exactly the same way - every remaining field in
the preset one after another, with no chance to stop and check what was actually going on until the
whole thing had already ground through all of them.

### If something goes wrong

**Do you have to stay on the admin page while a run is going?** No - the run itself happens
entirely on the adapter side (every read, write and restore is driven from the adapter process);
the admin page only polls for status once a second to update what it shows you. Closing the tab,
switching to a different admin section, or closing the browser entirely does not pause, cancel, or
otherwise affect a run that has already started. The one thing it costs you: this page has no way
to reattach to a run already in progress if you leave and come back - trying to start a new one
just gets you "a data block scan or write-learn test is already in progress" until the first one
finishes. The ioBroker log (next paragraph) is the reliable way to check on it without the live
table.

**What shows up in the log.** Every field gets two lines at the adapter's normal "info" level: one
when it starts being tested, one with the outcome once it finishes - `confirmed`/`no-effect` stay at
info level, anything needing attention (`collision`/`unknown-collision`/`restore-mismatch`, or an
outright `error`) logs at `warn` instead, together with the exact decoded before/after values for
everything that changed, not just the one field being tested. (The flood of `block scan: requesting
block XX` lines the several internal re-reads behind each field used to log at info is now at
`debug`, specifically so these two lines are what you actually see.) Using "I corrected it at the
panel - check again" also logs its own line, at info once it comes back clean again or at warn if it
still finds a difference.

**If a field reports `error`.** Unlike a safely-detected `collision` (always restored and logged in
full) or a plain `no-effect`, `error` means something - usually a timeout waiting for the heat pump
to acknowledge a write, or a dropped connection - interrupted the test partway through. The error
message itself says which of two things happened: either the test write was still only queued and
has now been discarded (nothing was sent to the heat pump for that field - safe), or sending it had
already started before the timeout gave up, in which case it may have reached the heat pump with no
further automatic attempt to restore it. The log line (and the admin UI's pause banner, see above)
names the field and its function id either way; if it says the write may have been sent, check that
field's current value at the physical control panel against what it should normally be before
trusting it again. (`restore-mismatch` is the related case where a restore WAS attempted but didn't
fully take, and `unknown-collision` is the case where a changed byte range has no known field behind
it at all, so there was nothing to restore it through in the first place - same manual check applies
to both; everything else that COULD be identified and restored still is.) Before 2.4.5, a write that
never finished sending was left
sitting in the session's internal send queue rather than being discarded either way - harmless on
its own, but if that then happened to EVERY field in a run (for example because something about the
run itself, not the connection, was silently preventing any of its test writes from ever being sent
in the first place - exactly what happened in practice, see the 2.4.5 changelog entry below), every
one of those never-sent test values stayed queued and could then be drained and actually sent to the
real hardware later, completely unsupervised and with no restore ever attempted, once normal
operation resumed at the end of the run. 2.4.5 fixes both the underlying cause and this queueing
behavior; anyone who ran write-learn mode on an earlier version and saw every field in a run fail
identically like this should check the fields in that run's preset at the physical panel.

**If the adapter itself restarts while a run is in progress** - you restart it from ioBroker admin,
the ioBroker host reboots, or it crashes - everything this feature knows about that run (progress,
which field was mid-test, the eventual report) lives only in memory and is gone the moment the
adapter process is gone. The run does not resume, and neither the adapter's states nor the admin UI
will show afterwards that it was interrupted. The log is what survives this: look for the last
`write-learn: testing "..."` line before the restart - if no matching `write-learn: "..." test value
... -> ...` line follows it, that field may be exactly the one left mid-test, and is worth checking
at the panel.

**While a run is going,** avoid making changes at the physical control panel yourself - normal
polling and writing are paused for the whole run regardless of whether you're watching, so a manual
change there wouldn't just go unnoticed, it could also get mistaken for a collision on whatever
field happens to be tested next.

## Hardware setup
You need an Ethernet-to-RS422 converter (also called a serial server or serial device server) to
connect to the multitalent control - the adapter talks to it over the network (TCP), and it talks
to the heat pump's control board over RS422. The screenshots and setup below use a Moxa serial
server as an example; any Ethernet-to-RS422 converter that can be configured with the serial
settings below should work.

![system overview](resources/idm%20RS422%20Anschluss.drawio.png)

1. Connect the converter to your network (LAN) - this is what the adapter will connect to, so it
   needs an IP address reachable from your ioBroker host.
2. Wire the converter's serial side to the 4-pin plug on the **back** of the Multitalent.002
   control display: `Tx-`, `Tx+`, `Rx-`, `Rx+`, matching the same labels on the converter.
   **Important:** also connect the converter's ground/shield to the control's/heat pump's ground -
   without this, electrical interference can corrupt sensor readings.
3. Configure the converter's own serial port settings (in the converter's own web interface, not
   in ioBroker) to match what the control expects:
   ```
    Baud Rate(bps) 19200
    Parity         Even
    Data Bit       8
    Stop Bit       1
    Flow Control   None
    UART FIFO      Disable
   ```
4. Install the adapter (see [Installation](#installation) below) and, when adding an instance,
   enter the converter's IP address and TCP port in the instance configuration.

**Known quirk - heat pump reboots (e.g. after a power loss):** while the control is booting, it
should not be polled. The adapter does **not** currently detect this on its own, so if the control
fails to start with the adapter running, stop the adapter, power-cycle the control, wait for it to
finish booting, then start the adapter again. A delayed switch-on of the serial connection is
already built in to reduce how often this happens, but it isn't a complete fix yet.

Example screenshots of objects:
![Heizkreis A](resources/ioBrokerAdapter-HKA.jpg)
![Heizung](resources/ioBrokerAdapter-Heizung.jpg)
![Warmwasser](resources/ioBrokerAdapter-Warmwasser.jpg)
![Status](resources/ioBrokerAdapter-Status.jpg)

## Sentry error reporting and usage info
Since 2.4.42, this adapter's `io-package.json` has its own Sentry.io project configured
(`common.plugins.sentry.dsn`). This is handled centrally by ioBroker's own
[`@iobroker/plugin-sentry`](https://github.com/ioBroker/plugin-sentry) - the adapter itself
contains no reporting code for this part. It automatically sends a report **only when the adapter
process crashes** (an uncaught exception or unhandled promise rejection), tagged with generic,
non-adapter-specific info such as the Node.js version, OS platform, and js-controller version -
nothing about your heat pump, its readings, or your configuration.

**"Send anonymous usage info to Sentry" setting (instance config, off by default):** added in
2.4.44 as just the checkbox (the adapter didn't act on it yet, so it could be announced to existing
users first); active since 2.4.47. When turned on, the adapter sends a single short, info-level
Sentry message once per adapter start (right after it detects the heat pump's firmware), containing
only:
* the adapter version,
* the heat pump firmware version it detected, and
* a bare "read/write working" / "read/write not working" status word (the same signal already used
  for this adapter's "system health" finding about unsupported firmware: a recognized firmware
  means both reading and writing are expected to work, an unrecognized one means neither is).

It will never include any sensor reading, any configured setting value, or anything else specific
to your installation - and it stays entirely separate from (and isn't needed for) the automatic
crash reporting described above, which is unaffected by this setting either way. If the Sentry
plugin itself is unavailable for some reason, turning this setting on simply has no effect (nothing
to send it through) - it never causes an error. The reason for adding it at all: Sentry's automatic
crash reporting only ever tells us about installations that crash - since this adapter essentially
never crashes in practice, it previously gave no visibility into how many installations exist,
which versions/firmware they run, or whether they're working correctly. This setting exists to
close exactly that gap, with the minimum information needed and nothing more.

## Changelog
### 3.0.4 (2027-01-02)
* (zloe) Every state is now grouped under its own ioBroker `channel` object instead of existing
  only as a flat state with no declared parent object. The object-structure export attached to
  PR [#7681](https://github.com/ioBroker/ioBroker.repositories/pull/7681) surfaced this: on
  S_H726100 alone, 13 top-level state namespaces (`Heizkreis-A`/`B`/`C`/`D`, `Heizung`,
  `Kuehlung-A`/`B`, `PID`, `Status`, `Stoerungen`, `Waermepumpe`, `Warmwasser`, `Zeit`) existed
  with no backing `channel` object at all - `CreateStates()` only ever created the leaf `state`
  objects directly, relying purely on the dots in their names for the admin UI's visual
  grouping. `createIDMChannel()` now creates one `channel` object per namespace (derived
  dynamically from the statenames actually in use, so a custom data block file's own namespaces
  are covered too, just without a translated name), with a translated `common.name` for every
  namespace used across all bundled firmware definitions. Purely an additional object per
  namespace - no state, value, or existing object is changed or renamed.

### 3.0.3 (2027-01-02)
* (zloe) Addressed every ERROR flagged by the official `@iobroker/repochecker` during the
  repository submission review (PR [#7681](https://github.com/ioBroker/ioBroker.repositories/pull/7681)):
  bumped the copyright year in this README's License section and in `LICENSE` itself;
  reworded the "old package stays installable" note in
  [Renaming / migration](#renaming--migration-from-idm-multitalent_002) so it no longer
  reads as a direct npm install instruction for the adapter (the checker's rule applies
  regardless of the actual intent); replaced every remaining untranslated German quote in
  this changelog with an English translation (the checker requires README.md to be English
  throughout); and added the required standard Sentry notice text near the very top of this
  README, ahead of the existing, more detailed
  [Sentry error reporting and usage info](#sentry-error-reporting-and-usage-info) section.
  Purely documentation/metadata - no code changes.

### 3.0.2 (2027-01-01)
* (zloe) Confirmed the PID controller states on S_H726100 - `PID.Proportional`, `PID.Integral`,
  `PID.Differential`, `PID.Vorhaltezeit`, `PID.Nachstellzeit`, `PID.minDrehzahl`, `PID.Deviation`
  were already read and exposed, but never independently verified against real hardware; a panel
  readout matched all seven live values exactly, field by field. Marks them `confirmed`
  in `lib/datablocks/S_H726100.json` - pure data/metadata change, no code changes, nothing for
  existing users to do.

### 3.0.1 (2027-01-01)
* (zloe) Maintenance release based on running the official ioBroker repository checker
  (`@iobroker/repochecker`) against the renamed repo ahead of the official-repository submission
  (this sandbox can't run it live against GitHub directly, so its own rule modules were invoked
  by hand against a local checkout instead - same effect):
  * `io-package.json`'s `common.news` trimmed down to versions that actually exist under the new
    package name - the repository builder ignores entries for versions published only under the
    old `iobroker.idm-multitalent_002` name anyway, and separately truncates at 7 entries
    regardless of the 20-entry schema limit. The full history is unaffected in this README's own
    changelog below.
  * `axios` moved from `devDependencies` to `dependencies` - it's `require()`'d by `lib/tools.js`
    (the translation helper used by `gulpfile.js`'s translate task), which ships with the
    package; a plain `npm install` of the published package doesn't install devDependencies.
  * `lib/write-learn.js`'s wait-between-writes now defaults to the adapter's own tracked delay
    (`this.delay()`, passed in from `main.js`) instead of calling plain `setTimeout()` directly,
    so a write-learn run in progress can't leave a lingering timer behind if the adapter is
    stopped mid-run. (`lib/write-learn.js` itself still falls back to plain `setTimeout()` when no
    `sleep` option is passed - used as-is by its own and `main.test.js`'s fake-adapter-based
    tests, which have no real `this.delay()` to call.)

### 3.0.0 (2027-01-01)
* (zloe) **Renamed the adapter**: `idm-multitalent_002` (npm `iobroker.idm-multitalent_002`) ->
  `idm-multitalent` (npm `iobroker.idm-multitalent`), ahead of submitting to the official ioBroker
  adapter repository, whose checker blocks underscores in the adapter name for new submissions
  (`E4021`). This is the last release under the old name/package - see
  [Renaming / migration](#renaming--migration-from-idm-multitalent_002) above for how to move an
  existing instance over, including carrying over logged history if you want to.
* (zloe) Admin UI: replaced the deprecated `common.materialize: true` flag with the current
  `common.adminUI.config: "materialize"` property in `io-package.json`. No visible or functional
  change - confirmed (by reading the official `@iobroker/repochecker` source directly) that
  `"materialize"` remains a fully valid, non-deprecated admin UI type, so the hand-written
  `admin/index_m.html` UI itself did not need to change at all for this.

### 2.4.49 (2026-12-31)
* (zloe) Fixed the actual root cause of the Sentry checkbox not responding to mouse clicks - the
  2.4.45/2.4.46/2.4.48 left-padding increases were treating a symptom, not the cause, and this was
  only confirmed by capturing the real click events live against a running instance, comparing a
  working checkbox against the broken one. Root cause: ioBroker admin's own `js/adapter-settings.js`
  re-binds a click handler on every `class="value"` checkbox's label text that manually toggles it
  (`$input.prop('checked', !$input.prop('checked')).trigger('change')`) - but, unlike another, more
  complete handler elsewhere in that same file (explicitly commented "workaround for materialize
  checkbox problem"), this one never calls `preventDefault()`/`stopImmediatePropagation()`. Without
  those, the browser's own native "a click on a `<label>`'s content forwards to its checkbox"
  behaviour *also* fires afterwards and toggles `.checked` a second time, silently cancelling the
  manual toggle back out - net visible effect: nothing happens. This only affects checkboxes with
  `class="value"` (explaining why the "Show already confirmed fields too" checkbox on the
  "Read-check" tab, which has no `class="value"`, was never affected) and never affected Space-key
  toggling (which dispatches its click straight on the `<input>`, never through this span-click
  path at all). Fixed by re-binding our own, correct version of that same handler shortly after
  admin's own startup processing has had its turn (`fixCheckboxClickHandler()` in
  `admin/index_m.html`) - verified live, before and after, via a captured click-event log, that
  this removes the double-toggle and restores normal mouse clicking.

### 2.4.48 (2026-12-31)
* (zloe) Increased the Sentry opt-in checkbox's left padding from 24px (2.4.45) to 64px - 24px still
  left the checkbox's icon inside ioBroker admin's invisible left-edge swipe-detection dead zone in
  at least one real browser/window combination, so a mouse click directly on the icon still did
  nothing there even after 2.4.45 (confirmed working via keyboard and via the admin's own save
  pipeline, so this was specifically a click-position issue, not a save bug - see 2.4.46/2.4.47).
  The dead zone's exact width appears to depend on window size/zoom/sidebar state rather than being
  fixed, so this is now a deliberately generous margin instead of a tightly measured one. Clicking
  the label text next to the icon, or using the keyboard (Tab + Space), has always worked and is
  unaffected either way.

### 2.4.47 (2026-12-31)
* (zloe) The "Send anonymous usage info to Sentry" setting (added as an inert checkbox in 2.4.44,
  confirmed to save correctly end-to-end in 2.4.45/2.4.46) now actually does something when turned
  on: once per adapter start, right after the heat pump's firmware is detected, the adapter sends a
  single short info-level Sentry message via ioBroker's own Sentry plugin (`getPluginInstance
  ('sentry').getSentryObject()`) containing only the adapter version, the detected firmware version,
  and whether this adapter knows how to read/write that firmware's data (reusing the same
  `idmControlVersionSupported` signal `buildHealthFindings()`'s "unsupportedFirmwareVersion" finding
  already relies on). No sensor reading or setting value is ever included. If the Sentry plugin
  isn't available for any reason, this is silently a no-op - never an error. See README ("Sentry
  error reporting and usage info") for the exact wording sent and why this exists.

### 2.4.46 (2026-12-31)
* (zloe) Added: the adapter now logs the Sentry opt-in setting's actual state ("enabled"/"disabled")
  once at startup, read directly from the saved config. After changing the setting (and waiting for
  the automatic adapter restart that follows any config change), you can check the log for a
  definitive answer on whether the change actually took effect, instead of relying on what the admin
  UI shows. Background: the save mechanism itself (checkbox -> admin "Save"/"Save and close" ->
  `native.sentryTelemetry`) was re-verified end-to-end live against a running instance in this
  release and works correctly, both via mouse click and via keyboard (Space). If the checkbox still
  doesn't seem to save correctly in your own browser, try a hard refresh (Ctrl+Shift+R) or clear the
  browser's cache for the admin page before reporting it as a bug - a stale cached copy of the
  config page was the most likely explanation found while investigating this.

### 2.4.45 (2026-12-31)
* (zloe) Fixed: the new "Send anonymous usage info to Sentry" checkbox (added in 2.4.44) couldn't
  actually be ticked in some setups - clicking directly on its icon did nothing. Root cause:
  ioBroker admin's own left-edge swipe-to-open-drawer detection area (a few pixels wide) overlapped
  the checkbox and silently swallowed the click before it reached this page - confirmed live
  (clicking the label text instead of the icon worked fine, which was the giveaway that pointed at
  something outside this adapter rather than a markup bug). Fixed by giving the checkbox a bit of
  left padding so its icon sits clear of that zone. Nothing about what the setting does or sends
  changed - it's still off by default.

### 2.4.44 (2026-12-31)
* (zloe) Added a new "Send anonymous usage info to Sentry" instance setting (off by default) - see
  [Sentry error reporting and usage info](#sentry-error-reporting-and-usage-info) above for exactly
  what it is, why, and what it will (and won't) ever send. This release adds only the setting
  itself, documented and defaulting to off; the adapter doesn't act on it yet - that's deliberately
  being held back for a later release, so the setting can be announced to existing users first.

### 2.4.43 (2026-12-31)
* (zloe) Trimmed `common.news` back under ioBroker's hard 20-entry limit. 2.4.41/2.4.42 pushed it
  to 22 entries, which the official `io-package.json` schema (and the adapter test suite's own
  package-file check) reject outright - this is exactly what made the "Test and Release" CI run
  fail right after 2.4.42 was pushed. Dropped the two oldest entries (2.4.21/2.4.22) in that
  release and, to make room for this one, the now-oldest (2.4.23) here - purely a maintenance
  trim, no functional change. Since `check-and-lint` gates both `adapter-tests` and `deploy`,
  2.4.42 never actually got as far as publishing to npm.

### 2.4.42 (2026-12-31)
* (zloe) Enabled ioBroker's Sentry crash-reporting plugin (`common.plugins.sentry` in
  `io-package.json`) with Klaus' own Sentry.io project DSN - js-controller now automatically
  reports this adapter's uncaught exceptions and unhandled promise rejections to that project.
  Uses Klaus' own free-tier Sentry account, not the shared ioBroker-hosted one (which needs a
  separate request/review process), so no dependency on that. Purely additive - older
  js-controller versions that don't know about this plugin config simply ignore it.

### 2.4.41 (2026-12-31)
* (zloe) Downgraded a harmless, self-healing multi-block collection give-up (when the heat pump's
  control doesn't finish replying to a batched sensor/settings block request within the allotted
  re-asks - a known, by-design fallback that simply retries the whole group from scratch next
  turn, with no data lost) from a `warn`-level log entry to `info`-level. It was never actually a
  fault - just normal, occasional line/timing variance - but showing up as a warning falsely
  suggested a problem (Klaus, after it appeared twice in one day's log with nothing actually
  wrong: "what I'd really like is no error message at all"). Purely a logging-severity change; the
  collection/retry mechanism itself (timing, re-ask counts, data handling) is unchanged.

### 2.4.40 (2026-12-29)
* (zloe) Added support for ioBroker's "system health" feature (`common.supportedMessages.health`,
  the `getHealth` message admin's System Health page sends). Klaus: "maybe we can also use this
  new feature of iobroker". Two findings so far, both built from things only this adapter knows:
  an unsupported heat pump firmware version (no bundled/custom data block definition for it), and
  a field whose decoded value ioBroker's own core keeps rejecting against its declared min/max -
  almost always a sign the data block definition itself is wrong, as it turned out to be for
  `Waermepumpe.Ueberhoehung`/`MaximaleSpreizung` (see 2.4.39). Purely additive - older js-controller/
  admin versions that don't know about `getHealth` simply never send it, same minimum versions as
  before.

### 2.4.39 (2026-12-28)
* (zloe) Fixed a long-standing misidentification on S_H726100/idm701100: `function` id 41,
  previously labelled `Waermepumpe.Ueberhoehung` (inherited, unverified, from idm701100's
  source documentation), is actually `Waermepumpe.MaximaleSpreizung` - confirmed by writing a
  test value through the adapter and watching the real control panel's "Max Spreizung VL/RL"
  change accordingly. `Waermepumpe.MaximaleSpreizung` already existed as a separate,
  read-verify-confirmed entry with no known `function` id; the two have been merged into one
  field (now both readable and writable). The old `Waermepumpe.Ueberhoehung` state is gone -
  **if you have scripts/VIS referencing it, update them to `Waermepumpe.MaximaleSpreizung`**.
  The byte position it used to occupy does read something real and stable, just not
  Ueberhoehung or anything else identified yet - see `OPEN_QUESTIONS.md`.
* (zloe) `Waermepumpe.VorverlegeZeit` (function 54) remains an open, unresolved probe - a
  write test produced no observable reaction on the real panel, which is inconclusive. See
  `OPEN_QUESTIONS.md`.

### 2.4.38 (2026-12-25)
* (zloe) Read-Verify's "Already confirmed" table is now collapsed by default, with a new
  "Show already confirmed fields too" checkbox to expand it. Klaus: "by default only offer
  the ones that aren't confirmed yet, but make it switchable so everything can be shown."
  Now that confirmations persist across restarts (2.4.33) plus the 47 backfilled from
  real-world production use (2.4.37), this list can easily be longer than the fields still
  needing attention - the heading's count stays visible either way, only the row list itself
  is hidden until toggled on.
* (zloe) Scanning/testing progress is now also shown right next to the button that
  triggered it, not only in a status line near the top of the tab. Klaus: "for the tests
  that scan, the progress display should also be near the scan button, otherwise you
  always have to scroll back and forth to see the progress." Byte finder's
  per-item scan now also updates that item's own status span next to its Scan button, and
  Read-Verify's baseline capture/test highlights the specific row being worked on (with its
  own inline status) instead of only updating the single global status line - useful once
  the "Still to confirm" table has well over a hundred rows and the one being tested has
  scrolled out of view.

### 2.4.37 (2026-12-25)
* (zloe) Backfilled the 47 datapoints already tracked in
  `lib/datablocks/confirmed/S_H726100.json` (24 confirmed via Klaus' own production
  ioBroker scripts, 23 via the 13 Dec 2026 write-learn test run) onto the new in-schema
  "confirmed"/"reviewed" marker, using each entry's original confirmation date. Klaus:
  "let's just take over the 47 above, those are fine." These now show up as already
  done in the read-verify admin UI from the start. Also cross-checked Klaus' full archive
  of historical scan/write-learn reports (2026-12-07 through 2026-12-13): nothing further
  to add beyond these 47 - one additional write-learn confirmation (Heizkreis-B.Betriebsart)
  was already covered via the production-script evidence, and 5 fields that came back
  "no-effect" in that same run (Heizkreis-B/C/D.Raumeinfluss, Kuehlung-B.Minimaltemperatur,
  Kuehlung-B.Schaltdifferenz) are not positive evidence either way, so were left unmarked.

### 2.4.36 (2026-12-25)
* (zloe) Fixed the 4 moderate GitHub Dependabot advisories (glob/minimatch, pulled in
  transitively via mocha/@iobroker/testing and via eslint's config-array) by pinning both
  packages to patched versions via an npm "overrides" entry (`npm audit` now reports 0
  vulnerabilities). All four affected packages are devDependencies only - the published
  adapter (lib/, main.js, io-package.json) never included them, so this never affected any
  installed adapter instance. Also fixed a `tsc --noEmit` regression 2.4.33 introduced in
  `markFieldConfirmed()` (a `let`-then-reassign loop that `strictNullChecks` narrowed to
  `never`), found while double-checking this change with `npm run check` - not part of
  `npm test`, so it had gone unnoticed.

### 2.4.35 (2026-12-25)
* (zloe) Fixed `scripts/apply-release.ps1`: running it with no argument only matched bundles
  named the old way (`idm-multitalent_002-*.bundle`), silently missing every release shipped
  since 2.4.21 under the current `idm-multitalent-X.Y.Z.bundle` naming - found live when
  Klaus ran it right after receiving 2.4.34. Now matches both naming conventions, still
  picking whichever file is actually newest.

### 2.4.34 (2026-12-25)
* (zloe) Three fields byte-finder confirmed today as exact matches for their current
  declaration - Waermepumpe.Maximaltemperatur, Waermepumpe.MaximaleSpreizung,
  Heizung.HGL-Temperatur - are now marked "confirmed" directly in S_H726100.json.
  Waermepumpe.Ueberhoehung and Waermepumpe.VorverlegeZeit, for which two separate
  byte-finder rounds never found a clean read-side match, are now temporarily
  writable (conservative placeholder min/max) so Klaus can try writing a value with
  each field's long-standing function id and check the real control panel for a
  reaction - a deliberate, documented probe (see KNOWN_UNRESOLVED_DIFFERENCES in
  lib/idm_datablocks.test.js), not a confirmed fix yet.

### 2.4.33 (2026-12-25)
* (zloe) Read-verify mode's confirmations are now persisted: the moment a field reaches
  "confirmed" (a setting) or "reviewed" (a sensor), that status is written straight into
  the data blocks definition file for the connected firmware version, and a fresh adapter
  start seeds the field's bookkeeping from it instead of starting back at "pending".
  Klaus: "don't we have a flag for whether a datapoint is confirmed correct?" and, confirming
  the feature: "yes, we'd already discussed that - whether a datapoint is okay should be
  persisted, so we don't keep trying to manually re-establish the same thing over and
  over." Only the two terminal outcomes are ever persisted this way -
  "investigate"/"ignored"/"pending" remain session-only triage states, same as before.

### 2.4.32 (2026-12-25)
* (zloe) "Byte finder" now flags each changed byte offset as "consistent" or "ruled out
  (inconsistent)" whenever a panel value is revisited more than once in a session - a
  stronger, more general version of the earlier start/end-only "back to start" check.
  Klaus, after the Überhöhung/Vorverlegezeit tests came back inconclusive and a full
  00-FF block scan confirmed this firmware has exactly the 11 known blocks (03-0D) and
  nothing else: "even if they don't correspond 1:1, the same values have to map the same
  way again - meaning I could do 2 rounds, and if there's no match then the value must
  be missing". Ambient sensor blocks drift between captures on their
  own, so with only one round trip more than one offset can look promising; revisiting
  the same panel value a second time (e.g. "2, 3, 4, 2, 3" instead of just "2, 3, 2") now
  actively rules out the ones that only coincidentally matched.

### 2.4.31 (2026-12-25)
* (zloe) two usability fixes for "Byte finder" (2.4.28/2.4.29) from Klaus' real-world use: an
  item's block range can now be edited at any time, not just before its first scan - "after the
  1st scan I can no longer change the blocks, that would be useful for narrowing down the scan
  once you already have a strong suspicion" - so narrowing down to a couple of suspect blocks once the
  diff table shows them no longer means starting a new item; and the "Scan" button is now disabled
  until the label field holds something new (non-blank, different from the previous capture) -
  "ADD should only work once you've entered something new in the text field" - preventing a stale or
  empty label from producing a capture indistinguishable from the one before it in the report.

### 2.4.30 (2026-12-25)
* (zloe) fixed the admin UI's tab bar: adding "Byte finder" in 2.4.28 made it five tabs without
  adjusting their Materialize grid column widths, which still summed to 15 instead of 12 - Klaus'
  screenshot showed only "Settings", "Data block scan", "Byte finder" and "Read-check"; the last tab,
  **"EXPERT MODE: write test"**, had silently fallen outside the visible/clickable tab area (not
  wrapped to a new line) and was unreachable from 2.4.28 onward. Rebalanced the column widths back
  to summing to 12 (`col s2`/`s3`/`s2`/`s3`/`s2`); all five tabs are reachable again.

### 2.4.29 (2026-12-25)
* (zloe) "Byte finder" items (see 2.4.28 below) now scan a whole block *range* instead of one
  fixed block, after Klaus pointed out the obvious gap right after 2.4.28 shipped: "could it be
  several blocks? I really don't know where it'll be, I only have the heat-pump panel in front
  of me" -
  not knowing which block a field lives in is the normal starting point for this tool, not
  something you need to figure out first. Each item now has a from/to block range (same `00`-`20`
  default as "Data block scan", freely widenable to e.g. `FF`) and every scan captures/diffs the
  whole range: a block that's consistently rejected (doesn't exist on this firmware) is silently
  skipped, and every byte offset that changed in some block that DID answer is listed with that
  block's id alongside it. The live per-item view shows an "X/Y answered" summary per capture
  instead of raw hex (a whole range's worth would be unreadable inline); the downloadable report
  still lists every changed (block, offset) pair with its full value history across every capture.

### 2.4.28 (2026-12-25)
* (zloe) added a new **"Byte finder"** tab to the admin UI, between "Data block scan" and
  "Read-check" - Klaus, after resolving a couple of field mix-ups by hand (`Heizung.
  SchichttrennplatteVorhanden` reading 2817 where the panel said "mit" because it was declared one
  byte too wide; `Waermepumpe.Ueberhoehung`/`VorverlegeZeit` reading swapped) by diffing raw
  block-scan hex pasted into chat: "I'd still like to have my own tab for that, where you can
  work through a few values in one session right away with text entry, and get everything from
  the session via a download-report button for adjusting the data definitions". For each field: add its
  block, capture a scan, change the setting at the physical panel, scan again (and, ideally, change
  it back and scan once more) - any byte offset that changes together with the panel and lands back
  on its original value once reverted is almost certainly that field's real position, regardless of
  what the current data block definition declares. Any number of fields can be worked through in one
  sitting, each with its own free-text note and its own series of labeled scans, then one combined
  report covers everything, ready to use when correcting `lib/datablocks/*.json`. Purely
  client-side and read-only - it reuses the exact same `startBlockScan`/`getBlockScanProgress`
  commands "Data block scan" already used, just scoped to one block per item and kept around
  across several scans to diff against each other, so nothing on the adapter/protocol side needed
  to change.

### 2.4.27 (2026-12-25)
* (zloe) reverted 2.4.26's "pause an in-progress multi-block collection in place, run the write,
  then resume it with a bare re-ask" approach: against Klaus's real S_H726100 hardware this
  produced a recurring `data content request error, retry whole request.` (E1/E2) on the resumed
  request - harmless (the write still got through, self-healing via the existing error-recovery
  resync) but an unnecessary extra round trip every time, and not a risk worth keeping on real
  control electronics. A queued write now instead makes an in-progress collection give up on
  itself early - reusing the exact same, already hardware-proven code path as a normal give-up
  after too many re-asks - rather than pausing and resuming it; the write is only ever sent once
  that give-up has fully completed, never interleaved into a still-open exchange. The interrupted
  group is also marked as due again immediately (rather than waiting out its own minimum interval)
  so it doesn't lose responsiveness compared to 2.4.26.

### 2.4.26 (2026-12-25)
* (zloe) a write queued while a multi-block collection (sensor or settings) is still in progress
  now gets a slot between that collection's own re-asks instead of waiting for it to finish or
  give up entirely - this used to be able to delay a changed value (e.g.
  `Heizkreis-A.Nenntemperatur`) by up to roughly two minutes when several writes were queued close
  together, which from the Objects view looked like the value briefly "reverting" before it
  eventually took effect. Nothing queued is ever dropped or superseded; the collection resumes
  with the exact same progress and backoff it had before the write interrupted it.
* (zloe) removed the settings re-read that used to be forced right after every completed write -
  no longer needed now that a write gets picked up far sooner on its own, and it was only adding
  another full read cycle's worth of delay before the NEXT queued write got its turn.

### 2.4.25 (2026-12-25)
* (zloe) added debug-level logging in `setIDMState()` that records when a state's value changes
  from what was last confirmed - added to help investigate a reported issue where editing a
  writable state directly in the Objects view (e.g. `Heizkreis-A.Nenntemperatur`) sometimes
  reverts to the old value, usually taking effect only on a second attempt. No behavior change;
  only visible once the adapter instance's log level is set to `debug`.

### 2.4.24 (2026-12-25)
* (zloe) added a `common.states` display-text mapping for the plain `Raumeinfluss` on/off toggle
  itself (0 = aus, 1 = ein), alongside the existing mappings for `Betriebsart`, `RaumeinflussVon`
  and the now-partially-resolved `RaumeinflussAuf`.
* (zloe) picked up Dependabot's pending `semver` bump (7.8.5 -> 7.8.6 and the nested 6.3.1 ->
  6.3.2) via `npm update` rather than merging its stale PR branch directly - that branch had been
  cut long before the 2.4.x line and would have reverted a lot of unrelated history if merged
  as-is. The three other open Dependabot PRs at the time (`cross-spawn` to 7.1.2, `@iobroker/
  testing` to 6.3.3, `node-forge` to 1.4.2) turned out to already be superseded - the lockfile
  already resolved each of those to an equal or newer version - so nothing needed to change for
  them; they can be closed on GitHub as already satisfied.

### 2.4.23 (2026-12-23)
* (zloe) partially resolved `RaumeinflussAuf` (which heating circuit(s) a circuit's own room-sensor
  reading is routed to): raw `0` confirmed as "the circuit's own name" and raw `3` as "kein
  Einfluss" (none), from live panel data Klaus provided - Heizkreis-A set to "Ziel: A" read raw 0;
  Heizkreis-B, -C and -D, each independently set to "kein Einfluss", all read raw 3, consistent
  with those same three circuits' already-confirmed "kein Raumfuehler" `RaumeinflussVon` value.
  This corrects an earlier note in [`lib/datablocks/README.md`](lib/datablocks/README.md) claiming
  every observed value was 0 regardless of the panel's text - that didn't hold up once checked
  specifically against "kein Einfluss". The two remaining raw values (`1` = the paired partner
  circuit, `2` = both circuits together) are Klaus' own plausible suspicion, but have no live data
  point yet, so they're deliberately left out of the new `states` display mapping rather than
  shown as if confirmed. `writable` stays `false` until the full enum is resolved; this release is
  a display-only change.

### 2.4.22 (2026-12-14)
* (zloe) added display-text mappings (ioBroker's `common.states`) for every field whose numeric
  meaning is already confirmed with confidence: `Betriebsart` (every heating circuit and
  `Warmwasser`), `Heizkreisart`, `Mischervorhanden`, `RaumeinflussVon`, and the external-contact
  function (`Heizung.ExternerKontakt`). Admin and visualization now show the actual German text
  (e.g. "Kühlen" instead of the bare "5") for these fields, while the value actually stored in
  ioBroker and sent to the heat pump is - and always was - the plain number underneath; nothing
  about reading or writing these fields changed, only how their value is displayed. See
  [`lib/datablocks/README.md`](lib/datablocks/README.md)'s new `states` field and "Known
  operating-mode enumerations" section for the full list and the confidence behind each mapping.
  Already-existing installations get the new mapping synced onto their already-created states
  automatically on the next adapter start, the same way a `min`/`max`/`writable` fix already was.
  Klaus, 2026-12-14: "can we make the ioBroker states so that the numbers stay in the
  background for operating mode etc., but the correct 'text' gets displayed (a kind of
  enum)".

### 2.4.21 (2026-12-13)
* (zloe) split the combined `heizkreis-bcd-kuehlung` write-learn preset: it now covers only
  `Heizkreis-[BCD].*` (still fully safe - these circuits don't physically exist on Klaus' unit).
  `Kuehlung-[AB].*` moved out into its own, clearly-labelled `kuehlung-ab` preset after the same-day
  write-learn run (see the 2.4.20 entry above) turned up a real side effect: testing
  `Kuehlung-A.Freigabe` landed, unrestored, on the real, in-use `Heizung.SchichttrennplatteVorhanden`
  field. Klaus checked the physical panel by hand afterwards and confirmed that setting is still
  correct, so no lasting harm, but the preset is no longer presented as side-effect-free.
* (zloe) documented a likely root cause in
  [`docs/multitalent-funktionsbeschreibung.md`](docs/multitalent-funktionsbeschreibung.md): comparing
  `S_H726100.json`'s data block 08 against the older, 4-circuit-capable `idm711100.json`/
  `idm712100.json` shows an extra, never-identified padding byte at offset 3 that shifts every
  Kuehlung-A/B field one byte downstream relative to those two files, while the function ids
  themselves (45, 46, 47, 49, 61, 68, 69) are identical and consistent across all three. Deliberately
  left unfixed: the collision run tested several fields back-to-back, so a result after an
  unrestored field can be a downstream artifact rather than an isolated measurement, and Klaus' unit
  can't actually cool at all despite "Kühlen" being a selectable `Betriebsart` and has no visible
  Kühlung settings on its own control panel - there's no live reference to check a fix against until
  he can test it properly in summer.

### 2.4.20 (2026-12-13)
* (zloe) added a third write-learn preset, `heizkreis-a-remaining`, for Heizkreis-A - Klaus' own
  real, physically installed circuit, unlike B/C/D/Kuehlung-A/B which are all physically absent on
  his installation. Scoped to exactly the four writable fields on that circuit not already
  confirmed another way: `Maximaltemperatur`, `Minimaltemperatur`, `Konstanttemperatur`,
  `RaumeinflussVon`. `Betriebsart`/`Nenntemperatur`/`Spartemperatur` are deliberately left out
  (confirmed by Klaus' own production ioBroker scripts) and so are `Raumeinfluss`/
  `AnteilRaumeinfluss` (confirmed by live panel/ioBroker reading alone, December 2026) - same
  explicit statename-list approach as `raumeinfluss-auf-bcd`, so this preset only ever tests what
  genuinely still needs it.
* (zloe) a full `heizkreis-bcd-kuehlung` + `raumeinfluss-auf-bcd` write-learn run (the same day)
  confirmed 23 of the 24 tested Heizkreis-B/C/D fields cleanly. The one exception,
  `Heizkreis-B/C/D.Raumeinfluss`, showed "no-effect" on all three circuits - not a mapping bug
  (both the function id and the byte position check out against the evidence from 2.4.15's own,
  header-bug-confused test, see the 2.4.19 entry above and
  [`docs/multitalent-funktionsbeschreibung.md`](docs/multitalent-funktionsbeschreibung.md)), but a
  firmware-side self-reset: `Raumeinfluss` snaps straight back to "aus" whenever that circuit's
  `RaumeinflussVon`/`RaumeinflussAuf` aren't configured, which was the case for all three at test
  time. Found by Klaus himself.
* (zloe) added `lib/datablocks/confirmed/` - a new, per-firmware record (separate from the field
  definitions themselves) of which ioBroker states are known-good, whether from a formal
  write-learn run or from someone's own production automation scripts, with a test that
  cross-checks every entry against the real field definitions so a later rename/removal is caught
  instead of silently going stale. Seeded with the 24 fields Klaus already relies on in his own
  scripts plus the 23 fields confirmed by the write-learn run above.

### 2.4.19 (2026-12-13)
* (zloe) found and fixed a fundamental bug in `IdmSession#scanDataBlocks()` ("Scan data blocks" in
  the admin UI, and the primitive both write-learn mode and read-verify mode are built on): a
  scanned block's raw bytes still included the protocol's own 4-byte reply header (`"01F2"` +
  status + block-id), which normal live polling has always stripped (`interpret_data()`'s
  `data.slice(8)`) before decoding - so every field offset read from a scan landed 4 bytes too far
  into the data. Found via Klaus' read-verify test of `Warmwasser.Sollwert`: "Capture Baseline"
  itself decoded to 768 right after the normal polling table correctly showed 44, with the real
  `2C 00` (=44) bytes sitting exactly 4 bytes further into the very same raw string. This also
  finally explains the long-standing `-3583` anomaly from several earlier, unrelated
  investigations in this changelog: it's simply the header's own fixed first two bytes (`01F2`),
  decoded as if they were a field. Fixed at the source in `lib/idm-session.js`
  (`recordBlockScanResult('ok', received_data.slice(8))`), so "Scan data blocks" now shows exactly
  the same payload bytes normal polling decodes - no more header noise to account for by hand.
* (zloe) because this bug was present throughout 2.4.13's, 2.4.15's and 2.4.18's own field-position
  diagnoses on S_H726100 (all three were "confirmed" via exactly this scan/write-learn mechanism),
  every offset those diagnoses reported was itself 4 bytes too high. Correcting for that lands each
  one exactly back on this firmware's original, vendor-declared position - a precise match for two
  independent fields, which is strong (though, given an unresolved inconsistency in 2.4.13's own
  original write-learn narrative, not airtight) evidence that all three were misdiagnoses of this
  same bug. Reverted `lib/datablocks/S_H726100.json`'s block 04 definition back to its original,
  pre-2.4.13 layout: `Heizkreis-C.Betriebsart` (function 72) is a 2-byte field at offset 37-38
  again (matching EVR752101/idm750100, not the 1-byte offset-0 or offset-41 positions 2.4.13 and
  2.4.18 each moved it to), and `Heizkreis-C.Raumeinfluss`/`Heizkreis-D.Raumeinfluss` (functions
  78/79) are back at offset 47/48 with `Heizkreis-D.Absenkfaktor` (function 81) restored as a
  2-byte field at offset 51-52 (undoing 2.4.15's removal of it). If you have an S_H726100 control,
  please re-check these fields with a fresh panel-driven before/after "Scan data blocks" test now
  that the tool is fixed, for a fully independent reconfirmation that doesn't depend on this
  after-the-fact correction.

### 2.4.18 (2026-12-13)
* (zloe) the write-learn table (both the live view and the downloaded report) now has its own
  "Status" column instead of a pending/"testing now..." row swallowing the rest of the row via
  colspan, and shows every field's own value-before right away - as soon as the run starts, for
  every field, not just once that field's own turn comes up. Klaus: "the page is still
  confusing / value-before could just be shown right away, and maybe put 'testing now' in
  its own status column".
* (zloe) fixed a real timeout bug: while write-learn is paused waiting for a confirmation click,
  it produces zero traffic to the heat pump at all (normal polling is suspended for the whole
  run) - so if the pause runs longer than `reconnectinterval` seconds (default 90), the session's
  own "totally silent connection" watchdog (unrelated to write-learn, and unaware it's paused)
  forces a reconnect, and the very next action then fails with "not connected to the heat pump
  control" even though nothing is actually wrong. A background keepalive ping (a harmless data
  block scan, swallowed/logged at debug if it fails) now runs every half of that interval while
  paused, and stops the moment the pause is resolved. Klaus, after his write-learn run hit exactly
  this during a real reconnect at 18:34-18:35: "could be that we're running into a timeout
  there if I wait too long to confirm something during the write test".
* (zloe) found and fixed a THIRD register-mapping bug on S_H726100, and a more fundamental one
  than 2.4.13's own fix for the same field: `Heizkreis-C.Betriebsart` (function 72) was never
  really at data block 04 offset 0 as 2.4.13 "confirmed" it - that confirmation came from a
  software write/readback test alone, which can only prove a position is writable and stores what
  was written, never that it's the REAL register the physical panel drives (an unused/padding byte
  would pass the exact same test). Klaus noticed the panel wasn't reflecting write-learn's own
  changes ("I don't see any change when I switch that on the control panel") and, after ruling out an
  uninstalled circuit (Heizkreis D, from the same "safe to test" preset, works fine via the
  panel), scanned data block 04 before and after a real PANEL-initiated change from "Aus" to
  "Heizprogramm". Only ONE byte actually changed: offset 41 (3 → 0), right after
  `Heizkreis-D.Betriebsart`'s own already-confirmed 2-byte position - offset 0/1 stayed constant
  at the same nonsensical value (`01F2` = -3583, outside the field's own declared 0-5 range) the
  whole time, which also finally explains that long-standing anomaly. `Betrieb_C` is now correctly
  declared as a single byte at offset 41; the old offset 0/1 slot is relabeled
  `betrieb_C_unconfirmed` (unused) rather than silently dropped.
* (zloe) write-learn now logs the raw block hex alongside its existing "current value already
  outside declared range" warning, whenever that happens - exactly the detail that was missing
  (and had to be gathered by hand via a manual "Scan data blocks") the first few times this came
  up. Klaus: "where does the initial value come from? ... but why does the write test say
  value before -3583".
* (zloe) CI: 2.4.14's Windows Defender exclusion (excluding the node/npm *processes* from
  real-time scanning) turned out to be ineffective - per Microsoft's own documentation, a process
  exclusion only applies to real-time protection and does not exclude the files that process
  touches, so a path exclusion would have been needed instead. Replaced it with
  `Set-MpPreference -DisableRealtimeMonitoring $true` (a full, temporary disable of real-time
  protection for the `adapter-tests` Windows job only), kept the path exclusions as defense in
  depth, and added `Get-MpPreference`/`Get-MpComputerStatus` logging right after so the next CI
  run's log shows directly whether it actually took effect this time.

### 2.4.17 (2026-12-13)
* (zloe) the write-learn report table - both the live view during a run and the downloaded report
  afterwards - now has three new columns: the field's own value right before the test, the test
  value written, and its value right after the write. Previously only the outcome and the list of
  changed byte ranges were shown, which, for outcomes like `unknown-collision` where the write
  lands somewhere other than the field's own position, left the field's own before/after value
  invisible even though it never actually changed. These two new values (`valueBefore`/`valueAfter`
  on each test result) are always read directly from the field's own declared position in the
  before/after scans, independent of whether that position shows up in the changes list at all.
  Klaus: "and it would also be cool if the table showed info like value before test, test
  value and value after test."

### 2.4.16 (2026-12-13)
* (zloe) write-learn mode now treats any change inside a declared `sensorBlocks` block (live
  telemetry the heat pump updates continuously, independent of any write) the same as a `volatile`
  field: excluded from collision detection entirely, except for the one field actually under test
  (in case that field itself happens to live in a sensor block, like S_H726100's one writable
  sensor-block field, `Heizkreis-D.Vorrang`). Klaus, after an otherwise effect-free re-test of
  `Heizkreis-C.Betriebsart` (function 72, test value 0) still came back `unknown-collision` purely
  from drift in two sensor blocks (07/0C): "aren't the collisions fine anyway since it's
  sensor data?" -
  yes. This had likely been producing false `unknown-collision`/`collision` outcomes on nearly every
  write-learn test since the tool existed, since blocks 07 and 0C in particular seem to carry
  constantly-drifting bytes (a counter/heartbeat and some status-flag-like bits) that have shown up
  as "changes" on several completely unrelated tests already. No change to settings-block behavior.

### 2.4.15 (2026-12-13)
* (zloe) fixed a second register-mapping bug on S_H726100, found the same way as 2.4.13's and
  visible immediately thanks to 2.4.14's new offset display: Klaus's write-learn tests of
  `Heizkreis-C.Raumeinfluss` (function 78, test value 1) and `Heizkreis-D.Raumeinfluss` (function 79,
  test value 1) each produced a byte-for-byte matching change at offset 51/52 of data block 04 - the
  low and high byte of what was declared as the single 2-byte `Heizkreis-D.Absenkfaktor` field
  (function 81) - while the fields' own declared offsets (47/48) showed no change at all. Moved
  `Heizkreis-C.Raumeinfluss`/`Heizkreis-D.Raumeinfluss` to their confirmed real position (offset
  51/52, one byte each) and marked the old offsets 47/48 unconfirmed, following the same pattern as
  2.4.13's fix. `Heizkreis-D.Absenkfaktor` (function 81) no longer has a confirmed position in this
  firmware - its old slot was never really its own, and this round of testing didn't pin down where
  it actually lives, so it's left undeclared rather than guessed at; needs its own live test.
  `Heizkreis-C.Betriebsart` (function 72) was also re-tested this round (test value 0, outcome
  no-effect, no stray changes anywhere) - confirms 2.4.13's fix is holding. A third field under test,
  `Heizkreis-D.Betriebsart` (function 73, test value 1), came back `unknown-collision` too, but with
  changes only in two blocks that have no field definitions at all in that byte range (block 07/0C
  "undocumented trailing bytes") and none at its own declared offset 39 - inconclusive from this test
  alone (block 0C's single-byte drift looks like unrelated background noise, already present in
  2.4.13's original test too; block 07's two flipped bytes could be a real side effect of changing a
  Betriebsart rather than a mapping bug). Left as-is pending a clearer test.
* (zloe) CI: excluded the workspace, npm cache, and node/npm processes from Windows Defender's
  real-time scanning in the `adapter-tests` GitHub Actions job. Windows runs were taking 4-5x longer
  than the identical Linux/macOS runs (4m10s-4m38s vs. 42s-1m13s, observed live) for what should be
  comparable hardware - almost entirely Defender re-scanning every file `npm install` writes into
  node_modules, plus general Windows process/filesystem overhead. No change to what's tested, only
  how fast Windows gets there.

### 2.4.14 (2026-12-13)
* (zloe) write-learn and read-check reports now show the exact byte offset alongside every changed
  field, not just its name/function. Needed this chasing a confusing follow-up to 2.4.13's
  Heizkreis-C.Betriebsart fix: several genuinely different, not-yet-identified byte positions in the
  same data block all render under the exact same generic "(unidentified/padding)" label (any
  not-yet-confirmed row with no statename does, regardless of its own internal field name) - so two
  reports both saying "04 (unidentified/padding) [func=-1]: 03 -> 00" could have been pointing at
  completely different bytes with no way to tell from the report alone. No other behavior change.

### 2.4.13 (2026-12-13)
* (zloe) fixed a real register-mapping bug on S_H726100, found via two independent pieces of
  evidence: Klaus's very first live write-learn test of `Heizkreis-C.Betriebsart` (function 72)
  already read back an impossible "current" value of 257 - outside its own declared 0-5 range,
  which can only happen when a field's declared byte position was never really its own - and a
  follow-up test (writing test value 5) showed the byte that actually changed to exactly 5 was data
  block 04's very first field, previously declared as unidentified "padding", not the position
  function 72 was declared at 37 bytes later. The two positions are now swapped. Klaus confirmed it
  directly at the physical panel: Heizkreis C's Betriebsart switched to "Kühlen", exactly matching
  test value 5 per the known Betriebsart encoding (0=Automatik, 1=Dauer-Nennbetrieb,
  2=Dauer-Sparbetrieb, 3=aus, 4=Konstanttemperaturbetrieb, 5=Kühlen) - the write really does control
  this field, just not at the byte position we had on file. The old position is now marked
  unconfirmed/unused instead of claiming to be Betriebsart C. Note for anyone with circuit C
  actually installed on an S_H726100: the live test left the real hardware set to "Kühlen" (it
  couldn't be auto-restored, since the register wasn't recognized as a known field before this fix)
  - worth checking the panel and setting it back if that's not what you want. The same field is
  declared at a structurally identical, equally untested position on idm750100 and EVR752101 and may
  have the same bug - not changed here without their own live confirmation.

### 2.4.12 (2026-12-12)
* (zloe) reworked the "Read-check" tab's whole verification method, after Klaus worked through the
  actual test scenarios in detail: each field now shows its live current value straight from the
  adapter's own last poll, no scan needed - an immediate heads-up if it's already off before you
  even start. For a writable "setting" there is now an explicit "capture baseline" step: a full
  scan of every firmware data block taken right before you go change the value at the physical
  panel (optionally compared against what the panel itself shows beforehand). After changing the
  value, "test" takes a second full scan; if the entered value doesn't show up where expected, the
  adapter automatically searches the baseline/after diff for a changed field that does carry it -
  first within the field's own data block, then, only if nothing turned up there, across every
  other block. A match, several candidates, or none at all are shown; a field is also flagged for a
  look if its baseline didn't agree with the panel to begin with, even when the test itself later
  matches. Fields needing a closer look land in their own "to investigate" table. The pending table
  also gained an "ignore" action to set a field aside (with an "ignored" note in the confirmed
  table) and an "unignore" to bring it back. As always, nothing here ever writes to the heat pump.
  Klaus, working out the scenarios step by step: "you'd need to do a current scan before
  changing values, and then a new scan and compare the data" / "first check in the block
  and if nothing is found then in others ... and in the 1st table have an 'ignore' option
  -> moves to table 2 with an ignored note, and there the option to 'unignore' it again"

### 2.4.11 (2026-12-12)
* (zloe) added a new "Read-check" tab to the admin UI for cleanly collecting confirmed setting/
  sensor values from the live hardware, ahead of a future write-learn run against them. For a
  writable "setting": change it at the panel to any value of your choosing, enter that value, and
  a single matching read-back confirms it. For a read-only "sensor"/status field: just enter what
  the panel currently shows - since nobody deliberately set that value, it only counts as confirmed
  once at least 2 DIFFERENT values have each matched. Confirmed fields move out of the "still to
  confirm" table into their own "already confirmed" table below it. This never writes anything to
  the heat pump, unlike the write test further down - safe to use even on a circuit you actually
  rely on. Results can be filtered by name/type and downloaded as a report. Klaus, planning ahead
  before his next write-learn session: "I want to get as many settings and sensor reads as
  possible from my firmware, really cleanly" / "what matters is that it's easy to work through:
  the table with values still to confirm on top, and everything confirmed moves down into the
  2nd table"

### 2.4.9 (2026-12-12)
* (zloe) fixed a real bug Klaus' first live write-learn run turned up: a `testDelta` item whose
  CURRENT value already reads outside its own declared `min`/`max` (only possible when the
  field's declared byte position is wrong to begin with - a correctly-wired field can never
  already violate its own range) used to fall back to an unclamped, possibly nonsensical test
  value instead of a value the field's own definition actually allows. Example: "Heizkreis-C.
  Betriebsart" (declared `min:0`/`max:5`) read back a current value of 257 on Klaus' hardware, and
  write-learn tested it with 256 - now it tests the declared-range boundary (5) instead
* (zloe) write-learn mode now shows the current value and the value being tested live, while the
  test is actually running, not just in the final report - Klaus: "it would be good if it
  showed what's being tested - value before, test value, possibly an alternative test value
  - already while the test is running". A current value already outside the field's declared range is called out explicitly,
  both in the admin UI's status line and the log
* (zloe) added a `volatile` flag for a data block field definition (see
  `lib/datablocks/README.md`): marks a field whose value can legitimately change on its own,
  simply because the heat pump is live and running, independent of anything write-learn mode
  does. Write-learn's own before/after comparison now ignores any change to such a field
  entirely, so normal background ticking is never mistaken for a collision. Applied for now to
  the clock block (`Zeit.Sekunde`/`Minute`/`Stunde`/`Tag`/`Monat`/`Jahr`) in every bundled
  firmware definition - Klaus, after the very first live test turned up `Zeit.Monat`/`Zeit.Jahr`
  as unrelated "changes" alongside the field actually under test: "we should ignore the
  time values in the change comparison, they're confirmed and have no relevance for our
  tests". Excluding confirmed SENSOR readings the same way is a follow-up, pending improving
  how they're read in first
* (zloe) fixed the paused-for-confirmation banner showing literal `&gt;` text instead of an arrow,
  and squashing a long change list (a dozen-plus entries isn't unusual once unrelated sensor/
  status drift on a live, running heat pump shows up alongside the actual correction) into one
  hard-to-scan run-on sentence. It is now a real, height-capped bulleted list, so the decision
  buttons stay reachable underneath it. Klaus: "the display during the re-scan after a
  manual correction is very confusing"
* (zloe) every "I corrected it at the panel - check again" attempt (what was still different
  against the baseline, and whether it eventually matched) is now recorded onto the field's own
  report entry, so it also shows up in the downloadable report once the run finishes or is
  stopped - previously it only ever appeared in the live pause banner while the run was still
  going, and was gone without a trace the moment it ended. Klaus, after stopping a run: "the
  manual correction attempt and the re-scan weren't mentioned in the download"

### 2.4.10 (2026-12-12)
* (zloe) fixed a serious bug: normal sensor/settings polling could permanently stop after a
  write-learn run ended (finished, was aborted, or even crashed) - `request_data()` silently
  refuses to do anything (or reschedule itself for later) while a run owns the connection, and
  nothing ever called it again once the run was over to get things moving again, unlike a plain
  data block scan (whose own finish handler already does exactly that). The adapter was then left
  reading nothing at all until its next reconnect. Klaus, after stopping a run: "after
  stopping the write test, the adapter doesn't read anything anymore" - the log showed "sensor: 0 sweeps; settings: 0
  sweeps" for three consecutive 10-minute windows afterwards. 2.4.9 was already published by the
  time this was found, so it ships here instead. If you're on 2.4.9 and hit this, restarting the
  adapter instance brings it back immediately

### 2.4.8 (2026-12-12)
* (zloe) split the admin UI's former "Diagnostics" tab into two: "Data block scan (new firmware)"
  (purely read-only, for investigating an unsupported firmware) and its own **"EXPERT MODE: write
  test"** tab for write-learn mode - requested by Klaus so the one tool that actually writes real
  test values to the connected heat pump is clearly set apart from the two purely read-only ones
  ("Settings", "Data block scan"), rather than sharing a tab with another diagnostic that never
  writes anything. Nothing about either tool's own behavior changed, only where it's shown

### 2.4.6 (2026-12-12)
* (zloe) write-learn mode now scans every known data block once, right at the start of a run, to see
  which ones actually respond on the connected firmware - the rest of the run then only ever
  re-reads those, instead of asking after (and waiting out the timeout for) every non-responding
  block again for every single field. Pure a performance improvement for a whole preset's worth of
  fields; which blocks are known to exist and what a field's own result means is unchanged
* (zloe) fixed a real restore bug: when a test write also changed a DIFFERENT, already-documented
  field (a `collision`), the restore previously always wrote the TESTED field's own old value back
  through the TESTED field's own function id - even though what actually needed undoing was the
  other field's change. If the two fields differ in byte width or scaling factor, this could restore
  the wrong thing. Every changed byte range is now restored individually, through its OWN function
  id and its OWN previously-read value (captured in the very same baseline scan that covers every
  block, not just the one being tested)
* (zloe) replaced the `ambiguous` outcome with `unknown-collision`: a changed byte range that belongs
  to no known, writable field at all genuinely cannot be auto-restored (there's no function id to
  restore it through), and now says so explicitly - everything else that changed and COULD be
  identified is still restored as normal, rather than the whole field being left untouched the way
  `ambiguous` previously meant
* (zloe) the admin UI's pause banner, shown whenever a field needs attention, now offers a third
  option alongside "Test the next field anyway" and "Stop here": **"I corrected it at the panel -
  check again"**, for when you've just fixed the value yourself at the physical control panel. It
  triggers a pure, read-only re-scan against that field's own baseline (no write at all) - clean,
  and the run continues on its own; still different, and the banner updates with exactly what's
  still wrong and offers the same three choices again, however many times it takes. Requested by
  Klaus after his first live runs against real hardware, where the obvious next step after a
  collision was simply correcting it by hand right there and continuing, without restarting the
  whole preset

### 2.4.7 (2026-12-12)
* (zloe) a `testDelta` field (the common case for an already-writable field) that comes back
  `no-effect` now automatically retries once more with the OTHER delta direction, when that's
  itself in range, before concluding the function id really does nothing: a write that actually
  lands on the wrong register can coincidentally leave that register's byte unchanged, if it
  already happened to hold the value being written, which would otherwise be misreported as
  `no-effect` - the same coincidence landing on two distinct probe values is far less likely than
  on just one. Klaus: "if we write a value and it ends up going somewhere else, the other
  value could coincidentally already have been that same value, and we wouldn't see that
  anything was written at all ... then it would be good to write yet another value"

### 2.4.5 (2026-12-11)
* (zloe) fixed a real deadlock in write-learn mode: a field's test write was enqueued to be sent,
  but nothing was actually left to pick it up and send it once the field's own baseline scan
  finished, because write-learn mode pauses the one thing (`request_data()`) that scan completion
  otherwise relies on to resume the connection - so the write just sat there, unsent, until
  write-learn's own 20-second timeout gave up on it. This hit on the very first live run against
  real hardware: all 32 fields of the `heizkreis-bcd-kuehlung` preset failed with the exact same
  "did not finish sending" error, and none of the adapter's own "sent: ..." log lines ever
  appeared, confirming not one of the 32 test values actually went out during the run itself.
  `IdmSession#enqueueWrite()` now gives a freshly queued write its own chance to be sent the moment
  nothing else is already doing so, instead of only ever waiting for an ambient cycle tail that
  write-learn mode can end up silencing for its whole run.
* (zloe) as a safety net for the OTHER half of that incident - even once a write is never left
  stuck like this again, a genuine connection problem can still make one not settle in time -
  a write that times out is now always either confirmed discarded before ever reaching the wire,
  or clearly flagged as possibly already sent; previously it was left queued either way, to be
  silently drained and sent to the real hardware later, unsupervised, once normal operation
  resumed at the end of the run, with no restore ever attempted. See
  [If a field reports error](#if-something-goes-wrong) above.
* (zloe) the run now pauses and asks before testing any further field once one comes back needing
  attention, instead of silently continuing through the rest of the preset - "the test needs
  to clearly show right away if something didn't work and exactly what, and should only
  continue with confirmation" (Klaus, after the incident above ran through all 32 fields identically instead of
  stopping at the first one). See [Validating data block definitions](#validating-data-block-definitions-write-learn-mode)
  above for what the admin page now shows and asks at that point.

### 2.4.4 (2026-12-11)
* (zloe) write-learn mode now logs what it's actually doing: one line per field at info level when
  it starts being tested and again once it finishes - confirmed/no-effect stay at info,
  collision/ambiguous/restore-mismatch/error log at warn instead, with the exact decoded
  before/after values for everything that changed. The several internal full-block re-scans each
  field triggers (previously the only thing visible in the log, as a flood of "block scan:
  requesting block XX" lines) now log at debug instead. Also documented, in the README and briefly
  in the admin UI itself: you can leave the admin page while a run is going (it runs entirely on the
  adapter), what an `error` outcome and an adapter restart mid-run actually mean for a field that
  may have been left un-restored, and what to check at the physical panel - see
  [If something goes wrong](#if-something-goes-wrong)

### 2.4.3 (2026-12-11)
* (zloe) split the admin UI into two tabs, "Settings" (the ordinary connection config) and
  "Diagnostics" (Scan data blocks + Write-learn mode, including its new live table from 2.4.2
  above) - requested by Klaus so the diagnostics tools, whose results tables can get sizeable,
  have the full page to themselves instead of sharing room with the settings fields above them.
  Settings fields and their values are unaffected; nothing besides where they're shown changed

### 2.4.2 (2026-12-11)
* (zloe) write-learn mode's admin UI now shows a live, field-by-field table while a run is in
  progress (see [Validating data block definitions (write-learn mode)](#validating-data-block-definitions-write-learn-mode)
  above) instead of only a single "Testing field X (i/N)..." status line: every field already
  tested shows its real outcome as soon as it finishes - with the same decoded before/after values
  the final downloaded report shows, not just the raw byte - the one currently running is marked as
  such, and the rest are shown as still pending. Requested by Klaus after running the first real
  write-learn test against his own heat pump and finding the single status line wasn't
  clear at a glance enough to tell what had already been tested and whether it had
  succeeded. The final HTML report is unchanged and still downloads once the run finishes

### 2.4.1 (2026-12-11)
* (zloe) added a second write-learn preset, `raumeinfluss-auf-bcd`, so the write path for `Heizkreis-B/C/D.RaumeinflussAuf` (see the 2.4.0 entry below) can actually be confirmed rather than left on faith: tests their now-corrected function ids (34/76/77), nudging the live value by 1 within the confirmed 0-3 range. Deliberately its own preset rather than folded into `heizkreis-bcd-kuehlung` - that one only ever builds from fields the firmware's own definition already marks writable, and these three are still `writable: false` on purpose, pending exactly this. `Heizkreis-A.RaumeinflussAuf` is deliberately left out - already confirmed correct by reading alone, and A is Klaus' real, physically installed circuit

### 2.4.0 (2026-12-10)
* (zloe) added a "write-learn mode" diagnostic to the admin UI, next to "Scan data blocks" (see [Validating data block definitions (write-learn mode)](#validating-data-block-definitions-write-learn-mode) below): for a curated set of fields it writes a small, safe test value to the connected heat pump, re-reads every data block to see exactly what changed, and restores the original value before moving to the next field - confirming that each field's "function" id (the real wire register address a write targets, with no block number in it at all) is genuinely wired to the right register, rather than just being unique within its own file (which 2.3.6 already validates, but can't catch a function id that's unique yet still wrong). The first preset, `heizkreis-bcd-kuehlung`, covers every writable Heizkreis-B/C/D and Kuehlung-A/B field confirmed against makki's own original reference documents (`idm712-datatype.txt`, `idm750_Datatypes.xlsx`) - circuits many installations (including the maintainer's own) don't have physically installed, making them safe to probe with no real heating/cooling hardware to misbehave. It builds from whatever the connected firmware's own definition currently says is writable, not a hardcoded field list, so it automatically grew from 23 to 29 fields once `Heizkreis-*.Raumeinfluss`/`AnteilRaumeinfluss` became writable (see below) - no code change needed for that. (An earlier draft of this preset also added a not-yet-defined "candidate" function id, `Kuehlung-B.Freigabe` at function 70, reasoning from idm711100/idm712100's own definitions - makki's reference showed this was wrong before it ever shipped: function 70 is already used on the relevant firmware generation, S_H726100/idm750100/EVR752101, for an unrelated field, `Heizkreis-C.Schnellabsenkung` (genuinely writable on the real hardware, but deliberately not exposed as such by this adapter - see the `locked`/`lockedReason` convention in [`lib/datablocks/README.md`](lib/datablocks/README.md)), part of a clean 68-101 block that generation uses for its whole Heizkreis-C/D extension - which also defines zero Kuehlung-* fields anywhere, suggesting this product line dropped active cooling entirely rather than just leaving it undocumented. The candidate was dropped before release.) Requires typing the exact confirmation text "iDM" (checked server-side, not just in the browser) before anything is written, and pauses normal polling/writing for its whole run, same as a block scan; results download as an HTML report
* (zloe) data block field definitions can now mark a field `"locked": true` (with an optional `"lockedReason"`) alongside `"writable": false` - purely documentary, it changes nothing about the adapter's behavior, but tells apart two different reasons a field can be non-writable here: the ordinary case (nobody has confirmed a write would even be accepted on real hardware) versus a field that genuinely IS writable on the real hardware but is deliberately kept non-writable anyway, to rule out an accidental write nobody asked for. Introduced for the four `Heizkreis-*.Schnellabsenkung` fields across every bundled firmware (see above) - see [`lib/datablocks/README.md`](lib/datablocks/README.md) for the convention
* (zloe) `Heizkreis-*.Raumeinfluss` (plain on/off) and `Heizkreis-*.AnteilRaumeinfluss` (10-150%) are now `writable: true` with `min`/`max` set, for every circuit (A/B/C/D) on every bundled firmware that defines them - confirmed adjustable "am Bedienteil" by Klaus, with the exact values independently cross-checked live: Heizkreis-A's panel and its ioBroker object agreed at the same moment (`Raumeinfluss` = aus/`0`, `AnteilRaumeinfluss` = 45%/`45`). `Heizkreis-*.RaumeinflussVon` (which room sensor feeds this circuit's reading: "kein Raumfühler"/"vom Raumgerät"/"vom Bediengerät") is also now `writable: true` with `min`/`max` 0/2, resolved from four live data points with zero contradiction - see [`lib/datablocks/README.md`](lib/datablocks/README.md) for the enum
* (zloe) fixed `Heizkreis-B/C/D.RaumeinflussAuf` (which circuit(s) a room sensor reading feeds into) in `S_H726100.json`: all three were silently pointed at the wrong byte in block 04 (B) or sitting on an unused "padding" byte that was never decoded at all (C, D), so they always read back a constant, unrelated value instead of the real setting. Found and fixed via live differential block scans against Klaus' own heat pump (one targeted panel change at a time, full block scan before/after, raw bytes diffed) - see [`docs/multitalent-funktionsbeschreibung.md`](docs/multitalent-funktionsbeschreibung.md#live-abgleich-gegen-klaus-anlage-s_h726100-dezember-2026) for the full byte-by-byte resolution, including a hardware interlock Klaus discovered along the way (a circuit can only ever be targeted by one source at a time). The three old, wrongly-placed field definitions were retired rather than deleted outright (cleared `statename`, `function: -1`) so the firmware file keeps a record of why. Still `writable: false` for all three: a write addresses a register purely by its "function" id, independent of the byte position just corrected, and that write path hasn't been live-verified yet - a deliberate, safe stopping point

### 2.3.7 (2026-12-08)
* (zloe) internal cleanup, no functional change: removed two dead branches in `idm-protocol.js`'s `interpret_data()` that could never actually run (`IdmSession#receive_data()` always intercepts those replies earlier via `protocol_state()`), a test-only helper (`stringToUInt8Array`) that had ended up shipped in the runtime `idm-utils.js` instead of living with the one test file that uses it, and various leftover commented-out `@iobroker/create-adapter` template/debug code in `main.js`

### 2.3.6 (2026-12-07)
* (zloe) fixed: the validation catching two fields that claim the same `function` (register) id only ever compared within one data block - but a write message (`IdmProtocol#create_set_value_message()`) addresses a register purely by this id, with no block number in it at all, so a collision across two *different* blocks was just as real a risk and went undetected. Extending the check to the whole file (not just automated - cross-checked by hand against every other bundled firmware first) found three: `S_H726100.json`'s `Heizkreis-C/D.MischerVorhanden` collided with its own `Kuehlung-B.Minimaltemperatur`/`Schaltdifferenz` (confirmed correct by matching `idm711100.json`/`idm712100.json`), and `idm701100.json`'s `Waermepumpe.MaximaleSpreizung` collided with its own `Waermepumpe.Ueberhoehung` (confirmed correct by matching `S_H726100.json`). None of the three affected fields were ever writable, so nothing was ever actually sent wrong - they're now marked `function: -1` (unidentified) until independently re-verified against real hardware

### 2.3.5 (2026-12-07)
* (zloe) fixed: removed the "estimated" `min 0`/`max 1` limit on S_H726100's `Kuehlung-A.Freigabe` that caused spurious out-of-range warnings for legitimate hardware values (such as `10`). Comparing against `idm711100.json`/`idm712100.json`, which document the exact same register (same data block, same byte position, same `function` id), shows both deliberately leave it unbounded - the byte mapping itself is correct and agrees across all three firmware definitions, it was only the guessed 0/1 range on this one file that was never hardware-verified (the field may be a multi-value mode rather than a plain on/off flag)

### 2.3.4 (2026-12-07)
* (zloe) fixed: the "Scan data blocks" tool ran the normal decode pipeline (`interpret_data()`, field updates, wireLength learning) on any scanned block that the connected firmware version already recognizes - the exact same processing, warnings included, as a live polled block. This is why a "Kuehlung-A.Freigabe"-style out-of-range warning could still appear during a scan even after 2.3.3 fixed the scan's pause of normal polling for its full duration: the warning came from the scan's own reply for that block, not from interleaved normal polling. A scan is meant to be a pure, read-only capture of the raw wire bytes - it now records only the raw reply for every block it probes, known or not, and never decodes or publishes a single field while scanning

### 2.3.3 (2026-12-07)
* (zloe) fixed: the "Scan data blocks" admin UI button (2.3.2 made it scan one block per request instead of the whole range at once, to work around a long single round-trip getting lost) gave up pausing normal polling/writing for the whole scan - each one-block request only paused things for that one block, so normal polling (and its warnings) kept interleaving between blocks. It now starts the scan as a single, continuously-paused run over the whole range again via a new `startBlockScan` message (same as the very first version), and the admin page instead polls a separate, near-instant `getBlockScanProgress` message roughly once a second to show progress and know when it's done

### 2.3.2 (2026-12-07)
* (zloe) fixed: the "Scan data blocks" admin UI button (just fixed in 2.3.1) scanned the whole requested block range in a single, long-running request/response round-trip - fine for a short range, but the default `00`-`20` (33 blocks) can take a minute or more overall, and a round-trip that long risks the admin connection losing track of that one pending callback long before the adapter is done, leaving the page stuck on "Scanning..." with nothing to show even though the scan itself finished normally in the background. It now does one short round-trip per block instead, with a live per-block progress indicator - no backend change needed, `scanDataBlocks()` already supported being called once per block just as well as once for a whole range

### 2.3.1 (2026-12-07)
* (zloe) fixed: the "Scan data blocks" admin UI button added in 2.3.0 silently did nothing when clicked - it referenced a JavaScript variable (`namespace`) that doesn't exist on this adapter's (classic, non-React) config page, throwing before the request could even be sent. Now correctly addresses the instance via `adapter + '.' + instance`, the pattern this page's helper script (`adapter-settings.js`) actually provides
* (zloe) widened several multi-year-old "estimated" `min`/`max` limits on S_H726100 (`Heizung.HGL-Temperatur`, `Kuehlung-A.Minimaltemperatur`, `Waermepumpe.MinimaldrehzahlLadepumpe`) that turned out to be too narrow for real-world values once 2.2.9's object metadata fix started actually enforcing them on existing installations, producing spurious "value outside range" warnings for perfectly normal readings

### 2.3.0 (2026-12-06)
* (zloe) added a "Scan data blocks" diagnostic tool to the admin UI: probes a configurable range of data block ids (default `00`-`20` hex) against the connected control and offers the raw per-block results as a downloadable HTML report - useful to investigate a firmware the adapter doesn't support yet, or doesn't fully support (such as the newly-reported idm601100). If a known firmware is currently being polled, the scan pauses normal polling and any pending write until it finishes, then resumes automatically; for an unsupported firmware there is nothing to pause, since the adapter already does nothing in that case
* (zloe) fixed a related protocol gap: the control's "no such block" rejection (seen as `01F101` on real idm601100 hardware, distinct from the `01F100` success ack) was previously misclassified as an unknown/unexpected response and triggered a full, noisy connection reset - it is now recognized on its own and handled gracefully, both during a block scan and in normal operation

### 2.2.9 (2026-12-06)
* (zloe) fixed: a data block definition fix (such as the Kuehlung-A/B writable fix in 2.2.8, or the earlier Heizkreis B/`Waermepumpe.Maximaltemperatur` fixes in 2.2.3/2.2.4) only ever took effect for a state object created fresh after the fix - on an already-running installation, the existing object kept its stale `common.write`/`min`/`max`/`unit` forever, because object creation only ever uses `setObjectNotExistsAsync` (a no-op once the object exists). Every state's `common.write`/`min`/`max`/`unit` is now re-synced from the current data block definition on every adapter start via `extendObject` (a merge, not a replace), so a definition fix now actually reaches existing installations too, without touching anything else already set on the object (custom name, room, icon, history settings, ...)

### 2.2.8 (2026-12-06)
* (zloe) fixed: on S_H726100, idm711100, and idm712100, `Kuehlung-A.Schaltdifferenz` and `Kuehlung-B.Minimaltemperatur` were incorrectly marked as read-only in the data block definition (`writable: false`), while the corresponding field on the other circuit (`Kuehlung-B.Schaltdifferenz` / `Kuehlung-A.Minimaltemperatur`) was already writable - found by the same automated cross-firmware consistency check that caught the Heizkreis B and `Waermepumpe.Maximaltemperatur` bugs in 2.2.3/2.2.4, this time comparing circuit A against circuit B within each firmware instead of across firmwares

### 2.2.4 (2026-10-10)
* (zloe) fixed the same "marked read-only by mistake" bug for `Waermepumpe.Maximaltemperatur` on EVR752101 (found by cross-checking all six firmware definitions against each other, same pattern as the Heizkreis B fix below)
* (zloe) added a permanent automated test (`lib/idm_datablocks.test.js`) that cross-checks every bundled firmware definition against the others - same statename + register ("function") id must agree on `writable`/`length`/`factor` - so this class of bug is caught by CI from now on instead of needing a one-off manual check. A handful of genuine, still-unconfirmed differences (`Waermepumpe.MinimaleLaufzeit` writable, and three `length` mismatches around `Heizkreis-A.Absenkfaktor`/`Heizung.PufferVorhanden`/`Heizung.SchichttrennplatteVorhanden`) are documented as known exceptions in that test rather than guessed at - see the test file for why

### 2.2.3 (2026-10-10)
* (zloe) fixed: "Heizkreis B" operating mode (Betriebsart) could not be changed on the S_H726100 and idm750100 control versions - it was incorrectly marked read-only in the data block definition (`writable: false` instead of `true`), while reading always worked fine. Found by cross-checking all six firmware definitions against each other: every other control version already had `function: 19` (same register, same min/max) correctly set to `writable: true`

### 2.2.2 (2026-09-13)
* (zloe) scheduler tests (sensor/settings priority, sweep completion, no starvation, debug-level logging) now run against every bundled firmware, not just idm701100/S_H726100 - and against a synthetic, non-bundled definition too, proving the scheduler doesn't just happen to work for the shapes this project ships, but for any valid "Custom data blocks directory" file a user adds themselves
* (zloe) docs: the hardware/RS422 setup instructions have their own clear, numbered "Hardware setup" section now, instead of being mixed into the intro alongside a duplicate (and out-of-place) explanation of the polling architecture
* (zloe) housekeeping ahead of submitting to the official ioBroker adapter repository: cleaned up devDependencies already provided by `@iobroker/testing`, updated `@iobroker/testing` and pinned `@types/node` to the actually supported Node range, removed the now-redundant `.npmignore`, added Node.js 26.x to the CI test matrix, and removed a stale `common.news` entry for a version that was never actually published to npm

### 2.2.1 (2026-09-13)
* (zloe) the per-sweep log line introduced in 2.2.0 (`sensor sweep done in ...`) is now logged at debug level instead of info - in normal operation a sensor sweep completes roughly every 10s, which was far too chatty for info level. In its place, a new info-level summary is logged once every 10 minutes with a small statistic (sweep count, min/avg/max duration) per group covering that window

### 2.2.0 (2026-09-11)
* (zloe) sensor and settings are no longer polled in lockstep: sensor is read as fast as the protocol allows (throttled to at most once every 10s), settings only once every 60s plus once right away after any value is written to the heat pump - both intervals measured from the start of one full sweep to the start of the next, and neither configurable. This noticeably reduces how often the heat pump's own control gets polled for the slower-changing settings data, without making sensor data any less fresh
* (zloe) a group's sweep (round-robin or multi-block alike) is never interrupted by the other group becoming due partway through - previously only a multi-block collection had this guarantee; the classic one-block-at-a-time round-robin now gets it too
* (zloe) replaced the combined "full-coverage cycle" log line (which no longer makes sense once sensor and settings run on independent schedules) with one line per group, logged the moment that group's own sweep completes, showing its actual elapsed time and a rolling average over its last 10 sweeps - the old per-block delay breakdown is gone along with it
* (zloe) docs: shortened and reworked the Architecture section's description of the sensor/settings polling cadence, with a small sequence diagram

### 2.1.3 (2026-09-11)
* (zloe) every data block's wire length - even a hand-verified one built into a firmware's data block definition - now always needs at least one confirming read against the actual connected hardware before multi-block requests trust it, exactly like a value learned from scratch or restored from a previous run; previously a built-in value was trusted outright, forever, with no live check at all. This costs nothing extra in the normal case (that one confirming read happens as part of the startup phase every firmware already goes through) and means every firmware benefits equally from the same safety net: if a multi-block reply is ever misread (lost sync - an unrecognized block id, a block shorter than expected, or leftover trailing bytes), the adapter now forgets every wire length for that whole group and re-confirms it from scratch instead of continuing to (mis)use a length that just proved wrong
* (zloe) sensor and settings turns now alternate strictly 1:1 (previously sensor got 2 turns for every 1 settings turn) - the 2:1 bias dated from when a settings turn could take much longer than a sensor turn to actually finish; since 2.1.2 a turn always collects its whole group before yielding either way, so the old bias no longer bought sensor anything and settings now gets its fair share of turns too
* (zloe) the maximum frame length the adapter will buffer before giving up on a stuck/noisy connection is reduced from 2048 to 1024 hex characters (~512 bytes) - still more than double the largest real combined multi-block reply seen so far (S_H726100's 7-block settings group, ~442 hex characters), while catching runaway noise sooner
* (zloe) new `info`-level log lines, once per connection: how many blocks in each of the sensor/settings groups still need a confirming measurement before that group can switch to multi-block requests (0 means it starts on multi-block requests right away)
* (zloe) fix: the intro's description of sensor/settings polling still implied a firmware's built-in wire lengths were trusted immediately and that sensor was read twice as often as settings - both are addressed by the two changes above

### 2.1.2 (2026-09-10)
* (zloe) fix: 2.1.0's interleaving made a multi-block group's turn give up after exactly one `0171`/`0172` attempt and yield to the other group, even if that attempt hadn't found every block yet - on real hardware, where settings typically needs several re-asks to fully arrive, this meant each of those re-asks now had to wait through two full sensor turns and a connection resync in between, so a full settings refresh actually got close to as slow as before 2.0.0 despite sensor freshness genuinely improving. A group's turn now again collects the whole group - re-asking with a bare `0172` at an adaptive backoff, exactly like the original (2.0.0) settings-only mechanism, just extended to sensor too - before yielding to the next turn in the poll pattern (see the Architecture section)

### 2.1.1 (2026-09-10)
* (zloe) fix: the intro's description of how sensor/settings values are polled still described the pre-2.0.0 behavior (one settings block read per cycle, a fixed "~5-6 cycles" for a full settings refresh) - now describes the actual (2.1.0) polling, without repeating the Architecture section's exact schedule

### 2.1.0 (2026-09-10)
* (zloe) auto-learn each data block's actual wire length from real traffic instead of only relying on hand-verified values (logged, and persisted to the `info.measuredWireLengths` state so it survives a restart - though every restart still re-confirms it once, in case a heat pump setting somehow affects it) - once a firmware's SENSOR blocks (not just its settings blocks, extending 2.0.0) all have a trusted length this way, they too are requested as one multi-block batch. Sensor and settings polling is now also interleaved (2 sensor turns for every 1 settings turn, sensor first) instead of settings collection running to completion before sensor data gets another look in, so sensor freshness no longer suffers while a slow settings collection is still catching up (see the Architecture section)

### 2.0.0 (2026-09-10)
* (zloe) for S_H726100 (currently the only firmware with every data block's actual wire length verified against real hardware), collect all settings data blocks in one multi-block request per settings turn instead of one block per poll cycle, with automatic re-asking/backoff for the control's typically-partial replies - a full settings refresh now takes seconds instead of roughly a minute. Every other supported firmware is completely unaffected and keeps requesting settings blocks one at a time (see the Architecture section)

Older changes (versions 1.1.0 - 1.3.10) have been moved to [CHANGELOG_OLD.md](CHANGELOG_OLD.md).

## Installation
As the adapter is not (yet) listed in the official ioBroker repository, install it through the Admin UI rather than a direct npm command:
1. In ioBroker Admin, go to **Adapters** and click the **"+" (custom install from URL)** icon in the top right
1. Paste `https://github.com/zloe/ioBroker.idm-multitalent` (or, for a specific released version, `iobroker.idm-multitalent@x.y.z`) into the field and confirm
1. Once installed, add an instance and, in its configuration, enter the IP address and TCP port of
   your Ethernet-to-RS422 converter (see [Hardware setup](#hardware-setup) above if you haven't
   wired that up yet)

## Renaming / migration from idm-multitalent_002

As of v3.0.0 this adapter has been renamed from `idm-multitalent_002` (npm package
`iobroker.idm-multitalent_002`) to `idm-multitalent` (npm package `iobroker.idm-multitalent`), as
part of preparing it for submission to the official ioBroker adapter repository (that repository's
checker rejects adapter names containing an underscore for new submissions).

**This is not an automatic update.** To ioBroker, the renamed adapter is a brand-new adapter with
no relationship to the old one - an existing `idm-multitalent_002.0` instance keeps running exactly
as before, untouched, until you act.

**Staying on 2.x - installed via npm vs. via a GitHub URL behave differently:**
- If you installed via npm, nothing changes for you at all: the old package
  `iobroker.idm-multitalent_002` stays published on npm exactly as it is, indefinitely (marking it
  deprecated doesn't remove anything, it only adds a warning) - installing any 2.x version of it
  (e.g. 2.4.49) through the Admin UI keeps working forever.
- If you installed via ioBroker Admin's **"Custom install from URL"** field, be careful: that
  feature passes the URL straight to npm's GitHub-install syntax, which without a specific
  branch/tag always fetches the repository's current default branch - and since this is the *same*
  repository just renamed (not a separate old one), its default branch now contains 3.0.0, not 2.x.
  In other words, simply re-pasting the (old or new) repository URL will pull **3.0.0**, not the
  2.x line you may be expecting. **To stay on a specific 2.x release this way, pin the version's
  git tag explicitly**: `https://github.com/zloe/ioBroker.idm-multitalent#v2.4.49` (tags are
  preserved across the rename). Leaving off the `#v2.4.49` part is what gets you bumped to 3.0.0.

Moving to the new adapter instead takes a few manual steps:

1. **Install the new adapter** (`idm-multitalent`) alongside the old one, following
   [Installation](#installation) above.
2. **Recreate your instance's settings** - there are only a handful of fields to copy over from the
   old instance's configuration tab: the TCP IP address and port of your Ethernet-to-RS422
   converter, the poll/reconnect interval, the custom data blocks directory (if you use one), and
   the "Send anonymous usage info to Sentry" opt-in.
3. **Update anything that references the old object IDs** - VIS views/widgets, scripts, and other
   adapters' configs that point at `idm-multitalent_002.0.*` states need to be repointed at
   `idm-multitalent.0.*` (the states themselves are otherwise unchanged - same structure, same
   names, just under the new instance).
4. **Carry over your logged history, if you want an unbroken graph** - optional, and only matters
   if you have a history/sql/influxdb instance logging this adapter's states. Two ways to do it,
   from simplest to most involved:
   - **Alias-ID (recommended for most people):** in your history adapter's own per-state logging
     settings for each *new* (`idm-multitalent.0.*`) state, set its **Alias ID** to the
     corresponding *old* (`idm-multitalent_002.0.*`) state's ID. New readings then keep landing in
     the same, unbroken time series as before - nothing to convert, fully reversible. Make sure
     logging is enabled on the new state only, not on both old and new at the same time, or you'll
     get duplicate/overlapping entries.
   - **Direct database move (sql adapter, advanced, optional):** instead of the alias indirection,
     you can physically re-point the historized rows from the old datapoint id to the new one in
     the sql adapter's own database. Outline (back up your database first!): look up both
     datapoints' numeric ids in the sql adapter's `datapoints` table, reconcile any rows where both
     old and new were briefly logged in parallel, then `UPDATE ts_number SET id = <new_id> WHERE id
     = <old_id>` (and the equivalent for `ts_string`/`ts_bool` if those types were logged) to move
     the rows in one step, and finally remove the now-empty old `datapoints` row. The exact SQL
     varies a little by backend (SQLite/MySQL/Postgres/MSSQL); ask in the
     [ioBroker forum thread](https://forum.iobroker.net/topic/54253/test-adapter-idm-multitalent_002)
     if you get stuck. This only applies to the "sql" adapter - influxdb/history users should use
     the Alias-ID approach above instead.
5. **Remove the old instance (and, once you're confident everything moved over, the old adapter)**
   once you've confirmed the new one is working.

## Developer manual
The serial protocol itself was reverse-engineered (RS422 sniffing, no official iDM documentation exists) mainly by user "makki" in the [KNX-User-Forum "idm Wärmepumpe" thread](https://knx-user-forum.de/forum/%C3%B6ffentlicher-bereich/knx-eib-forum/1251-idm-w%C3%A4rmepumpe) and refined further here; see also the [ioBroker adapter thread](https://forum.iobroker.net/topic/54253/test-adapter-idm-multitalent_002). Neither source documents official min/max limits for the writable values (see below) - they only cover which register a value lives in and how it is encoded.

See [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md) for the current working notes on open register-identity
leads, still-unidentified fields per firmware, and the remaining steps toward official ioBroker
repository submission.

### Data block definitions
The register/data-block layout for every supported control version (which fields exist, at which position, with which factor/length, and whether they may be written) lives in one JSON file per firmware version under [`lib/datablocks/`](lib/datablocks/) (e.g. `idm701100.json`), **not** in the adapter's code - `lib/idm_datablocks.js` only loads, matches and validates them. See [`lib/datablocks/README.md`](lib/datablocks/README.md) for the full file format and the (few) known min/max ranges.

### Decoding or diffing a raw scan without the adapter
[`tools/scan-tool.js`](tools/scan-tool.js) decodes a raw block payload - from the admin "Scan data blocks" tool or the `block X read ok (raw, ...)` debug log line - field by field against a firmware's data block definition, or diffs two such payloads (e.g. a setting's value before/after changing it on the control) to show exactly which bytes changed and which field(s) they belong to. It reuses `IdmProtocol`'s own definition loading and decode rules directly, so it never drifts from what a live read would show, and needs no running adapter or hardware connection:
```
node tools/scan-tool.js list
node tools/scan-tool.js decode <version> <block> <hex>
node tools/scan-tool.js diff   <version> <block> <hexBefore> <hexAfter>
```
It is a development tool only (not shipped with the adapter) - see the comment at the top of the file for the exact hex format and a worked example.

### Architecture
`main.js` only wires the adapter lifecycle (config, ioBroker objects/states) together; the actual
TCP connection and the request/response state machine that talks to the control (connect/
reconnect, sending init/data-block/data-content/set-value messages at the delays it needs,
retrying, recovering from a dropped connection or an unexpected reply) live in
[`lib/idm-session.js`](lib/idm-session.js) (`IdmSession`), which knows nothing about ioBroker
itself - it reports what happened through a small set of hooks instead, so it can be (and is,
see `lib/idm-session.test.js`) unit-tested without an adapter instance. `lib/idm-protocol.js`
(`IdmProtocol`) below that builds/parses the wire messages and holds the loaded data block
definitions (see below); `lib/idm-utils.js` has the low-level byte/hex helpers both use. Each
adapter instance creates its own `IdmProtocol` and `IdmSession` - see the comment at the top of
either class for why they must not be shared between instances running in the same process
(ioBroker "compact mode").

`IdmSession` also arms a short response timeout after every request it sends and resets the
connection if nothing valid comes back in time, instead of relying only on the much coarser
per-`reconnectinterval` silence watchdog - so a single dropped reply is now noticed and
recovered from in seconds rather than potentially up to a whole `reconnectinterval`.

After a data block request is acknowledged, the control needs a bit of time before its content is
actually ready - too short a wait gets an "NR" (not ready) reply, costing a retry. That time isn't
the same for every data block, so instead of one fixed guess for all of them, `IdmSession`
hill-climbs a per-block delay: a cycle that needed a retry grows that block's delay a little
(capped); several consecutive cycles that didn't need one ease it back down a little - but never
below the original fixed default, which is a hard floor, not just a starting point. This
deliberately isn't based on how long a cycle actually took (that's mostly just however long we
ourselves chose to wait before asking, so it could only ever justify growing the delay, never
discovering a shorter one would also work) - only on whether a retry was actually needed, so the
delay for a block can also come back down over time instead of only ratcheting upward, converging
on the actual sweet spot rather than trading unlimited retries for an unbounded wait, or the
reverse. The adaptive step itself is shared by both directions and starts coarse (100ms): it
halves every time it's used to ease a block down, down to a 1ms floor, so a block gets found in
its rough neighborhood quickly, then refined ever more finely the longer it stays stable, instead
of only ever landing on multiples of 100ms. A retry corrects the delay back up by that SAME
(possibly already tiny) step, then doubles it for next time (capped at the original coarse
ceiling) - so a lone retry on an already finely-tuned block only costs a small, proportional
correction instead of always jumping by the full coarse amount; only genuinely repeated retries
escalate the step back up. See `contentDelayForCurrentBlock()`/`updateContentDelayEstimate()` and
the "adaptive per-data-block content delay" tests in `lib/idm-session.test.js`.

#### Sensor and settings: independent polling cadence

Every call to `request_data()` is one "turn" - a request for either the sensor or the settings
group, decided by `chooseNextGroup()`. The two groups are no longer polled in lockstep: each has
its own minimum interval between the *start* of one full sweep (every block in that group actually
read at least once) and the start of its next - sensor as fast as the protocol allows, but never
sooner than **10s** apart; settings only every **60s**, plus once right after any value is written
to the heat pump, so a change you make shows up promptly instead of waiting out the rest of that
window. Both numbers are fixed (not configurable) - the point is purely to spare the heat pump's
own control, since settings rarely change and doesn't need reading nearly as often as sensor data.

Once a sweep for a group has started, it keeps getting that group's turns - regardless of whether
the other group is also due - until every one of its blocks has actually been read; only then does
the interval rule decide when that group may sweep again. This is the same "never interrupted
partway through" rule a multi-block collection already followed (see below), now applied to the
classic one-block-at-a-time round-robin too. A batch of writes is never interrupted by a settings
read either: `request_data()` is only reached once the whole write queue has drained, so several
values submitted together always finish, uninterrupted, before the one settings refresh they
trigger.

```mermaid
sequenceDiagram
    participant HP as Heat pump
    participant S as IdmSession
    Note over S: sensor due (≥10s since its last sweep started)
    S->>HP: request sensor blocks
    HP-->>S: sensor data
    Note over S: sensor sweep complete
    Note over S: settings not due yet - parks, nothing sent
    Note over S: a value gets written
    S->>HP: write value
    HP-->>S: ack
    Note over S: write queue drained - settings refresh forced
    S->>HP: request settings blocks
    HP-->>S: settings data
    Note over S: settings sweep complete
```

Each completed sweep logs its own actual elapsed time plus a rolling average over the last 10
sweeps at **debug** level, e.g. `sensor sweep done in 1400ms (avg of last 10: 1360ms)` - one line
per group, logged the moment that group's sweep finishes. As before, this is driven by data
actually being *received* (`recordBlockRead()`), not merely requested - a block that was asked for
but never got a reply (a retry, a response-watchdog reset, the periodic resync) does not count.

Since a sensor sweep normally completes roughly every 10s, debug is the right level for that
per-sweep detail - logging it at info would flood the log in normal operation. Instead, once every
10 minutes (fixed), one small **info**-level summary line reports both groups' activity over that
window, e.g. `last 10min - sensor: 58 sweep(s), 1360ms avg (min 1210ms, max 1890ms); settings: 9
sweep(s), 640ms avg (min 600ms, max 720ms)` - or `0 sweeps` for a group that hasn't completed one
in that window. This is the only sweep-related log at info level now; it replaces the earlier
combined "full-coverage cycle" line, which no longer made sense once the two groups started running
on independent schedules.

#### Multi-block requests, per group

The serial protocol allows requesting several data blocks in one `0171` message, combined in a
single `01F2`/`0172` reply - but real control traffic (confirmed against S_H726100) showed two
quirks: a block's reply can be a few bytes LONGER than its documented fields (harmless alone, but
fatal for splitting several blocks out of one reply unless each one's exact length is known), and a
single `0172` typically only returns a PARTIAL subset of what was asked for. Because of this, the
multi-block path is strictly opt-in, gated independently per group:
`IdmProtocol#firmwareSupportsMultiBlockRequestsForBlocks()` (and its `...ForSensors()`/plain
`...Requests()` wrappers for sensor/settings) only returns true once every block in that group has
a TRUSTED wire length - confirmed from real traffic (see "wireLength learning" below), whether it
started from an explicit `wireLength` in the data block definition (see
[`lib/datablocks/README.md`](lib/datablocks/README.md)), a value restored from a previous run, or
nothing at all. The two groups can be in different states; whichever hasn't (yet) qualified just
keeps using the plain one-block-per-turn round-robin.

Where a group is multi-block-capable, `IdmSession#beginGroupCollection()` requests every block in
that group at once instead of just one - a single `0171` naming the whole group - reusing the very
same request/response state machine (the "R1" ack and the `0172` content request are exactly the
same messages the single-block path already sends) - only the reply is parsed differently
(`IdmProtocol#parse_multi_block_reply()`, using each block's verified wire length to find its
boundary). Because a single `0172` typically only returns a partial subset (see above), the
collection then keeps RE-ASKING - a bare `0172`, without repeating the block list, since the
control already knows what was requested from the initial `0171` - until every block has actually
been found, merging newly-found blocks into what it already has and only asking again for whatever
is still missing. Each re-ask waits `multiBlockReaskBaseDelay` (900ms) after the previous reply by
default; a reply that comes back with nothing NEW doubles that wait next time (capped at
`multiBlockReaskMaxDelay`, 4000ms) - real traffic showed the control sometimes needs longer to
finish preparing the rest, or occasionally repeats an identical stale partial reply if re-asked too
soon - while a reply that DOES make progress resets the wait back down to the base. If a
collection still hasn't finished after `multiBlockMaxReasks` (20) re-asks, it gives up on the
stragglers for now (falling back to idle exactly as if it had completed) and starts completely
fresh - asking for every one of that group's blocks again - next time that group's turn comes
around, so nothing is permanently lost, only deferred.

A reply that can't be fully parsed at all (`IdmProtocol#parse_multi_block_reply()`'s "lost sync" -
an unrecognized block id, a block truncated shorter than its wire length, or trailing bytes left
over after the last complete block) is treated differently from a routine partial reply: it means
one of the group's wire lengths is no longer correct, though not which one, so
`IdmSession#handleMultiBlockDataReply()` immediately abandons the collection and calls
`IdmProtocol#forgetMeasuredWireLengths()` to discard EVERY one of that group's wire lengths - both
confirmed values and unconfirmed seeds, deliberately not re-seeding from the same (possibly wrong)
built-in value - before falling back to idle. `firmwareSupportsMultiBlockRequestsForBlocks()` then
correctly returns false for the group, so its very next turn drops back to the classic
one-block-at-a-time round-robin and re-confirms every block from scratch, exactly like a block seen
for the first time ever. This benefits every firmware equally, not just the ones with hand-verified
lengths: whatever the length's original source, a wrong assumption never lingers past the collection
it broke.

A collection's own re-asks are never interleaved with an unrelated request from the other group in
between, so there is no uncertainty about whether the control could resume a partial reply across
such an interruption - that situation simply never arises. See the "multi-block collection, sensor
and settings" tests in `lib/idm-session.test.js`, which drive this against a small simulated
control (`MultiBlockControllerSim`) modeling the partial-reply/stale-repeat/not-ready behavior
actually observed on real hardware.

#### wireLength learning

A block's wire length only needs to be trusted, not necessarily hand-verified up front: every
classic single-block reply is fully checksum-framed regardless of its actual length, so
`IdmSession#learnWireLengthFrom()` passively measures it from ordinary traffic at essentially no
cost, for any block that doesn't already have a trusted length. A measurement alone isn't trusted
immediately, though - `IdmProtocol#recordMeasuredWireLength()` requires the SAME length twice in a
row (a disagreement logs a warning and restarts the count from the new value, never averages)
before treating it as confirmed, in case a firmware turns out to add a different number of
undocumented bytes on different occasions.

That two-in-a-row rule has exactly one shortcut, applied uniformly regardless of where a starting
value came from: `IdmProtocol#seedMeasuredWireLength()` seeds a length as an unconfirmed CANDIDATE
rather than an already-trusted value, and a candidate counts as the FIRST of the two required
measurements, so only one further fresh, matching read is needed to confirm it - never an instant
grant. Two things get seeded this way: a value restored from a previous adapter run (see below), and
- as of this release - an explicit, hand-verified `wireLength` in a firmware's data block definition
(see [`lib/datablocks/README.md`](lib/datablocks/README.md)), seeded by `IdmProtocol#initialize()`
for every block that declares one. Previously a declared `wireLength` was trusted outright and
forever, with no live check at all; now it still costs nothing extra in the normal case (the one
confirming read happens as part of the startup phase every firmware already goes through), but every
firmware - built-in lengths or not - gets the same live safety net, and a firmware update or
undocumented quirk that changes a block's actual length no longer goes undetected forever.

Every outcome is logged (routine progress at `info`, a disagreement at `warn`), and the moment a
group's every block becomes trusted this way, that's logged too and multi-block requests for it
start from its very next turn. Each newly CONFIRMED length is also persisted to the
`info.measuredWireLengths` ioBroker state (`onWireLengthLearned` hook, wired up in `main.js`) as
`{"<firmware version>": {"<block id>": <byte length>}}`, and restored on the next adapter start
(`loadMeasuredWireLengths()`, before the session starts) via `seedMeasuredWireLength()` - the same
seed-then-confirm path described above, so it too needs one fresh matching measurement before
relying on it again, in case some heat pump setting turns out to affect a block's length after all.

A length - seeded or fully confirmed - can also be forgotten outright: see the "lost sync" handling
in the "Multi-block requests, per group" section above (`IdmProtocol#forgetMeasuredWireLengths()`),
which forces a whole group back through this same measurement path from scratch after a multi-block
reply couldn't be parsed. See the "wireLength learning" tests in `lib/idm-session.test.js` (and
`idm-protocol.test.js` for the underlying confirm/mismatch/seed/forget mechanics).

### Overriding the data blocks without an adapter update
The instance setting **"Custom data blocks directory"** (`native.dataBlocksDir`) can point at a directory of your own such files. Each file's `"version"` field is matched against the version string the heat pump reports after connecting - a match REPLACES that version's bundled definition entirely (it is not merged field-by-field), useful for adding min/max limits you have verified for your own installation, fixing a field, or adding a not-yet-supported control version, all without reinstalling or upgrading the adapter. Versions with no matching (and valid) custom file keep using their bundled definition. A file that fails validation, or two files claiming the same version, are both rejected with a warning in the adapter's log - the bundled definition (if any) is kept in that case.

Attention, still experimental, ... the adapter sets values of the heatpump, so do not install, unless you know what you are doing and have contacted the author! 

## License
MIT License

Copyright (c) 2027 zloe <klaus@zloebl.net>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
