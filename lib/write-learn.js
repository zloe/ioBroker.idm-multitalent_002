// "Write-learn mode" - an admin-triggered diagnostic that validates currently-writable fields (or
// a not-yet-defined candidate function id) by actually writing a small, safe test value to the
// connected heat pump, then re-reading EVERY known data block (not just the target field's own
// block) to see what changed. A write addresses a register purely by its "function" id, with no
// block number in it at all (see IdmSession#create_set_value_message() / lib/datablocks/README.md)
// - so a wrong or colliding function id would otherwise go completely unnoticed until something in
// the real heating system behaved oddly. This catches that directly, on live hardware, one field
// at a time, and always restores the original value before moving on.
//
// Like IdmSession#scanDataBlocks() (which this reuses for every read), this is meant to run
// against an ALREADY CONNECTED, actively polled firmware - normal polling and writing are paused
// for the whole run (scanDataBlocks() already does this), and resumed automatically once it ends,
// including after an error.
//
// Deliberately NOT part of idm-session.js's own state machine: every read goes through the already
// thoroughly-tested scanDataBlocks()/enqueueWrite() public methods, so this file is pure
// orchestration on top of them - lower risk than teaching the state machine a third concurrent mode
// (normal polling, block scan, write-learn), and far easier to unit-test with simple fakes.

'use strict';

const { diffFields, decodeFields } = require('./field-diff');
const idm_utils = require('./idm-utils');

/**
 * @typedef {object} WriteLearnItem
 * @property {string} label - human-readable name for the report, e.g. "Heizkreis-B.Nenntemperatur"
 *   or "Kuehlung-B.Freigabe (Kandidat, function=70 - noch in keiner Definition dieser Firmware)".
 * @property {number} function - the write-message's valueId (IdmProtocol#create_set_value_message's
 *   first argument) - the real wire register address. MUST already be known to genuinely belong to
 *   this field (from this firmware's own JSON, or a confirmed match in another firmware's JSON for
 *   the exact same register) - this module never invents one.
 * @property {number} length - byte width of the register (1 or 2), as create_set_value_message
 *   expects.
 * @property {number} factor - as create_set_value_message expects (1 for most integer fields).
 * @property {number[]} [testValues] - explicit real-world values to try, in order (e.g. [0, 1] for
 *   a Freigabe-style field) - tried regardless of what the field currently reads. Required for a
 *   function id this firmware does not define anywhere yet (a "candidate").
 * @property {number} [testDelta] - instead of testValues: nudge the CURRENT value by this many raw
 *   units, clamped to min/max (tries the opposite direction if the computed value would be out of
 *   range). Normally just the one test - but if it comes back 'no-effect', the OTHER direction is
 *   tried automatically as well (when it's itself in range), before concluding the function id
 *   really does nothing: a write that lands on the wrong register can coincidentally leave that
 *   register unchanged if it already happened to hold the value being written, which would
 *   otherwise be misreported as 'no-effect' - see runWriteLearnTest()'s own code for exactly
 *   where. Requires this firmware to already define `function` somewhere. If the CURRENT value
 *   itself already reads outside [min, max] - which can only happen when this field's declared
 *   byte position is actually wrong, since a correctly-wired field can never already violate its
 *   own declared range - neither direction is "nudged" at all: the test value is simply the
 *   declared-range boundary closest to that out-of-range current reading, so a genuinely
 *   miswired field is never probed with a value its own definition calls invalid (see Klaus'
 *   2026-12-12 "warum 256 bei Betriebsart?" case, function 72 on S_H726100: the old code blindly
 *   used "current - testDelta" whenever "current + testDelta" was out of range, without ever
 *   checking that the subtraction landed back in range either).
 * @property {number} [min]
 * @property {number} [max]
 */

/**
 * @typedef {object} WriteLearnTestResult
 * @property {number} testValue - the real-world value that was written
 * @property {number|null} valueBefore - the field's own real-world value immediately before this
 *   write (same value onTestStart already reported live as `currentValue`, kept here too so it
 *   survives into the final report/table - not just the transient live status line). null for a
 *   not-yet-defined candidate item, which has no known position to read a value from at all.
 * @property {number|null} valueAfter - the field's own real-world value read back right after the
 *   write (before any restore attempt), decoded from its OWN declared position exactly like
 *   `valueBefore` - independent of whether that position happens to show up in `changes` below, so
 *   it stays meaningful even for 'unknown-collision'/'no-effect', where the field's own byte range
 *   may not appear in `changes` at all. null for a not-yet-defined candidate item, same as above.
 *   Klaus, 2026-12-13: "und in der Tabelle wäre es noch cool wenn die infos wie wert vor test, test
 *   wert und wert nach test angezeigt werden".
 * @property {'confirmed'|'no-effect'|'collision'|'restore-mismatch'|'unknown-collision'} outcome
 *   - 'confirmed': exactly the intended field changed, nothing else, and it was restored cleanly.
 *   - 'no-effect': nothing changed anywhere - the function id does not seem to do anything on this
 *     firmware (or at least not anything visible in a known data block).
 *   - 'collision': the intended field changed as well as at least one OTHER already-known,
 *     writable field, or ONLY a different already-known field changed - the write landed (at
 *     least partly) on the wrong register. Every such field was identified by its own function id
 *     and restored to ITS OWN previous value (not the intended field's), each individually
 *     confirmed by a follow-up scan.
 *   - 'unknown-collision': at least one changed byte range belongs to no known, writable field
 *     (undocumented data, or a documented-but-not-writable position) - there is no function id to
 *     safely restore it with, so nothing was attempted for that byte range; needs a human to check
 *     the physical panel and, if needed, correct it there. Any OTHER known field that also changed
 *     alongside it was still identified and restored individually, same as for 'collision'.
 *   - 'restore-mismatch': a restore write was sent for a known field, but the next scan showed
 *     something other than exactly the expected still-unrestorable byte ranges - needs manual
 *     attention at the physical panel.
 * @property {Array<{block: string, offset: number|null, label: string, func: number|null, length?: number, factor?: number, writable?: boolean, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>} changes
 *   - every byte range that changed anywhere across every known block, whether or not it was the
 *   intended one.
 * @property {boolean} restored - whether the situation is back to baseline (true for 'no-effect'
 *   and 'confirmed'; false for 'unknown-collision' and 'restore-mismatch', where at least one byte
 *   range is still left different from baseline).
 * @property {Array<{block: string, offset: number|null, label: string, func: number|null, length?: number, factor?: number, writable?: boolean, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>} [restoreChanges]
 *   - set whenever at least one restore write was attempted: what is still different from baseline
 *   afterwards (same shape as `changes`). For 'unknown-collision' this is expected to exactly match
 *   the byte ranges that could never be auto-restored in the first place; any other difference here
 *   means 'restore-mismatch' instead.
 */

/**
 * @typedef {object} WriteLearnItemReport
 * @property {WriteLearnItem} item
 * @property {'ok'|'error'} outcome
 * @property {string} [error]
 * @property {WriteLearnTestResult[]} tests
 * @property {Array<{ at: string, changes?: Array<{block: string, offset: number|null, label: string, func: number|null, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>, matched?: boolean, error?: string }>} [recheckAttempts]
 *   - NOT set by this module itself anywhere - purely a place for a caller to record, by mutating
 *   this object directly, what each `recheck()` call (see onNeedsConfirmation below) found: this
 *   is the EXACT SAME object already sitting in this function's own returned report array, so
 *   whatever a caller appends here ends up in the final report too. See main.js's
 *   onNeedsConfirmation for the one caller that actually does this - added so a manual correction
 *   at the panel, and whether it then matched again, ends up recorded somewhere a person can
 *   actually see it afterwards (previously only the live pause banner showed this, and it was
 *   gone the moment the run ended - Klaus, 2026-12-12: "im download war der manuelle
 *   korrekturversuch und der re-scan nicht erwähnt").
 */

/**
 * Runs a write-learn test for one or more items, one at a time, never in parallel. See this
 * file's own top comment for the overall design.
 *
 * session/idm's write-related methods pass an opaque "message" through untouched - this module
 * never inspects it, only IdmSession does - so its type is left as `any` here on purpose, letting
 * a test double return whatever shape is convenient for its own assertions.
 * @param {{ scanDataBlocks(blockIds: string[], opts?: { quiet?: boolean }): Promise<Array<{block: string, raw: string, outcome: string}>>, enqueueWrite(message: any): void, hasPendingWrite(): boolean, cancelPendingWrite(): boolean }} session
 * @param {{ getDataBlocks(version: string): string[]|null, getDefinition(version: string, block: string): any[]|null, getSensorDataBlocks?(version: string): string[]|null, create_set_value_message(valueId: number, value: number, size: number, factor: number): any }} idm
 * @param {string} version - the currently connected firmware version (IdmMultitalent#idmControlVersion)
 * @param {WriteLearnItem[]} items
 * @param {{
 *   sleep: (ms: number) => Promise<void>,
 *   settleMarginMs?: number,
 *   pendingWritePollMs?: number,
 *   pendingWriteTimeoutMs?: number,
 *   onProgress?: (p: { index: number, total: number, item: WriteLearnItem }) => void,
 *   onInitialValues?: (values: Array<{ item: WriteLearnItem, currentValue: number|null }>) => void,
 *   onTestStart?: (p: { index: number, total: number, item: WriteLearnItem, valueIndex: number, totalValues: number, currentValue: number|null, testValue: number, outOfDeclaredRange: boolean, block: string|null, rawBlockHex: string|null }) => void,
 *   onItemComplete?: (p: { index: number, total: number, item: WriteLearnItem, itemReport: WriteLearnItemReport }) => void,
 *   onNeedsConfirmation?: (p: { index: number, total: number, item: WriteLearnItem, itemReport: WriteLearnItemReport, recheck: () => Promise<Array<{block: string, offset: number|null, label: string, func: number|null, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>> }) => Promise<'continue'|'abort'|'recheck'>,
 * }} [opts] - onInitialValues: called exactly once, right after the run-wide availability scan and
 *   before the first item is tested, with every item's own current value at that moment (see its
 *   own comment above) - lets a caller render the whole table, fully populated, before anything has
 *   actually started.
 *   onTestStart: called right before EACH probe write is actually sent (so once per
 *   entry of testValues - twice for a testDelta item whose first probe came back 'no-effect' and
 *   triggered the opposite-direction retry). Klaus, 2026-12-12: "es wäre gut wenn angezeigt wird
 *   was getestet wird, also wert davor, test wert ... schon während des tests" - lets a caller
 *   show the value being tested, and what it was before, WHILE the run is still in progress,
 *   rather than only after onItemComplete reports the finished result. `currentValue` is the
 *   field's own live value right before this probe (null for a testValues-based candidate item,
 *   which has no "current" value to speak of - its function id isn't defined anywhere yet).
 *   `outOfDeclaredRange` is true when that current value itself already falls outside [min, max] -
 *   impossible for a correctly-wired field, so on its own a sign the field's declared byte
 *   position is wrong, independent of whatever the test write itself goes on to reveal - UNLESS
 *   the field in question belongs to hardware that isn't actually installed on this particular heat
 *   pump (e.g. an optional, uninstalled heating circuit - its register space still exists in the
 *   protocol, but its content is whatever the control's firmware leaves it at, not a real value).
 *   `block`/`rawBlockHex` are the field's own block id and the RAW scan reply for that whole block,
 *   set ONLY when outOfDeclaredRange is true (null otherwise, and always null for a candidate item
 *   with no known position) - only meant to help diagnose a surprising currentValue by hand; nothing
 *   in this module itself looks at them.
 *   onNeedsConfirmation: called (and awaited) right after onItemComplete, but only for
 *   an item whose outcome needs a human to actually look at it before any further field is tested
 *   (see itemNeedsAttention()) - an error, or any test outcome other than 'confirmed'/'no-effect'.
 *   Defaults to resolving 'continue' immediately (every existing caller that doesn't pass this
 *   keeps running straight through exactly as before). The caller decides how to actually ask -
 *   typically by pausing here (this run stays "in progress" from the outside, since this await
 *   simply hasn't resolved yet) until its own UI reports back what the person chose. Resolving
 *   'abort' stops the run right after this item - every remaining item is left untested rather
 *   than reported as any kind of failure. `recheck` lets the caller ask, as many times as it
 *   likes, whether the item's byte ranges now match its own baseline again (a PURE read-only
 *   re-scan plus diff - no write) - meant for "I just fixed it by hand at the physical panel,
 *   check again": if its result comes back empty, the caller can resolve 'continue' as if nothing
 *   had ever gone wrong; if not, show what's STILL different and ask again. Resolving with
 *   'recheck' itself does nothing here - only 'continue'/'abort' end this await; calling `recheck`
 *   however many times first is entirely up to the caller. The `itemReport` object here is the
 *   EXACT SAME one already pushed into this function's own returned report array (by reference,
 *   before onNeedsConfirmation is ever called) - a caller that records what each `recheck` call
 *   found by mutating it directly (e.g. appending its own `recheckAttempts` array) gets that
 *   recorded in the final report too, for free, with no extra plumbing needed here. See main.js's
 *   onNeedsConfirmation for the one caller that actually does this.
 * @returns {Promise<Array<WriteLearnItemReport>>}
 */
async function runWriteLearnTest(session, idm, version, items, opts = {}) {
    // Required, not defaulted to a plain setTimeout() here - every real caller has a better delay
    // of its own to use instead (main.js passes this.delay(), so a run in progress can't leave a
    // lingering timer behind if the adapter is stopped mid-run; this module's own tests pass an
    // instant no-op). Flagged by the official ioBroker repository checker ([S5005]/[S5051], e.g.
    // promoted to errors/warnings for a new adapter) when a plain setTimeout()/custom sleep is
    // found anywhere in a shipped source file, regardless of whether it's actually ever reached -
    // removing the fallback here (rather than just fixing the one real call site in main.js) is
    // what actually satisfies that check, since the checker is a static source scan, not data flow.
    const delay = opts.sleep;
    const settleMarginMs = opts.settleMarginMs ?? 1000;
    const pendingWritePollMs = opts.pendingWritePollMs ?? 200;
    const pendingWriteTimeoutMs = opts.pendingWriteTimeoutMs ?? 20000;
    const onProgress = opts.onProgress || (() => { });
    const onInitialValues = opts.onInitialValues || (() => { });
    const onTestStart = opts.onTestStart || (() => { });
    const onItemComplete = opts.onItemComplete || (() => { });
    const onNeedsConfirmation = opts.onNeedsConfirmation || (() => Promise.resolve('continue'));

    const allBlocks = idm.getDataBlocks(version) || [];
    if (!allBlocks.length) {
        throw new Error('no known data blocks for firmware "' + version + '" - nothing to test against');
    }

    // Blocks the firmware definition itself marks as "sensorBlocks" (live measurements the heat
    // pump updates continuously - temperatures, pressures, relay states - independent of anything
    // this test writes). Klaus, 2026-12-13, after a block 07/0C "collision" turned up on a test that
    // otherwise had zero effect: "sind die collisions nicht eh ok weil sensor daten?" - yes, almost
    // always: a change there during the handful of seconds a test takes is overwhelmingly more
    // likely to be the heat pump's own telemetry ticking between the two scans than anything this
    // write actually did. See diffAll() below for how this is used. `typeof ... === 'function'`
    // guards fake/mock idm objects in tests that don't implement this accessor at all - treated the
    // same as "this firmware has no declared sensor blocks" (i.e. no exclusion applied).
    const sensorBlockSet = new Set((typeof idm.getSensorDataBlocks === 'function' && idm.getSensorDataBlocks(version)) || []);

    // One-time, whole-run check of which of this firmware's known blocks actually respond right
    // now - every one of the (up to 3) full re-scans per test value below then only asks for
    // blocks worth asking for, instead of repeating the same handful of known-unresponsive ones
    // on every single scan for the rest of the run.
    const availability = await session.scanDataBlocks(allBlocks, { quiet: true });
    const workingBlocks = availability.filter((r) => r.outcome === 'ok').map((r) => r.block);
    if (!workingBlocks.length) {
        throw new Error('none of the known data blocks for firmware "' + version + '" responded - nothing to test against');
    }

    // Lets a caller show every item's own current value right away, before even the first one has
    // actually been tested - not just once each item's own turn comes up (onTestStart, below, only
    // fires per-item right before ITS probe). Read from this SAME run-wide availability scan rather
    // than a fresh one: good enough for an at-a-glance "what is this right now" column, and avoids
    // an extra full scan purely for display. A candidate item (not yet defined anywhere) has no
    // position to read from - null, same as currentValueOf()'s own candidate case elsewhere. Klaus,
    // 2026-12-13, after the live table showed every not-yet-started field as a blank "pending" row:
    // "value before kann ja gleich angezeigt werden".
    const availabilityByBlock = new Map(availability.map((r) => [r.block, r]));
    onInitialValues(items.map((item) => {
        const defined = findDefined(item.function);
        return { item, currentValue: defined ? currentValueOf(defined, availabilityByBlock) : null };
    }));

    /** Waits until nothing enqueued via session.enqueueWrite() is still in flight (see
     * IdmSession#hasPendingWrite()'s own comment for why this matters), plus a settle margin. */
    async function waitForWriteToSettle() {
        const start = Date.now();
        while (session.hasPendingWrite()) {
            if (Date.now() - start > pendingWriteTimeoutMs) {
                // Never leave the write sitting in session.sendQueue on the way out - see
                // IdmSession#cancelPendingWrite()'s own comment for why that matters: left alone,
                // it would eventually be drained and sent to the real hardware later, completely
                // unsupervised, once whatever's pausing normal operation (writeLearnActive) lifts
                // at the end of the run - with no restore ever attempted, since restoring is never
                // reached for an item that errors out here.
                const safelyUnsent = session.cancelPendingWrite();
                const err = new Error('a write did not finish sending within ' + pendingWriteTimeoutMs +
                    'ms - aborting rather than reading back a stale value' + (safelyUnsent
                    ? ' (it was still only queued and has now been discarded - nothing was sent to the heat pump for this test)'
                    : ' (sending it had already started before this gave up - it may have reached the heat pump; check this field at the physical panel)'));
                // Marks this specifically as the "the connection itself looks broken" failure mode
                // - itemNeedsAttention()'s caller uses this to decide whether to pause for
                // confirmation (every other kind of per-item error already does, via outcome
                // 'error' - this one additionally gets flagged here so a caller can tell it apart
                // from, say, "function not defined", if it ever wants to).
                /** @type {any} */ (err).isWriteSettleTimeout = true;
                throw err;
            }
            await delay(pendingWritePollMs);
        }
        await delay(settleMarginMs);
    }

    /** A full raw scan of every block this firmware defines, keyed by block id. One item can run
     * this several times (baseline / after-write / after-restore), so logging every block request
     * at the normal info level (as a standalone "Scan data blocks" run does) would flood the log
     * with "requesting block XX" lines for every one of those - quiet:true keeps those at debug,
     * leaving room for the far more useful per-item start/outcome lines main.js logs around this
     * whole run instead (see handleStartWriteLearnTestMessage()). */
    async function scanAll() {
        const results = await session.scanDataBlocks(workingBlocks, { quiet: true });
        const byBlock = new Map();
        for (const r of results) byBlock.set(r.block, r);
        return byBlock;
    }

    function fieldLabelFor(entry) {
        if (entry.function === -1 && (!entry.statename || entry.statename.length === 0)) return '(unidentified/padding)';
        return entry.statename || entry.field || '(unnamed)';
    }

    /** Every byte range that differs between two full scans, across every block that responded in
     * the run-wide availability check above. Each entry also carries the field's own `length`/
     * `factor`/`writable` (undefined for the "(undocumented trailing bytes)"/no-function-id case) -
     * everything needed to restore THAT SPECIFIC field, by its own function id, without relying on
     * whatever field this particular write was actually targeting.
     *
     * `testedFunction` (the function id of the field this particular test is writing to, or
     * undefined/null outside a test context) is the one exception to the sensor-block exclusion
     * below - see there for why. */
    function diffAll(before, after, testedFunction) {
        const changes = [];
        for (const blockId of workingBlocks) {
            const b = before.get(blockId);
            const a = after.get(blockId);
            if (!b || !a || b.outcome !== 'ok' || a.outcome !== 'ok') continue; // can't compare a rejected/timed-out read
            const definition = idm.getDefinition(version, blockId);
            if (!definition) continue;
            const d = diffFields(definition, b.raw, a.raw);
            const isSensorBlock = sensorBlockSet.has(blockId);
            for (const c of d.changes) {
                // "volatile" (see lib/datablocks/README.md) marks a field that can legitimately
                // change on its own, independent of anything this test write does, purely because
                // the heat pump is live and running - the clock block (Zeit.*) is the first such
                // case. Klaus, 2026-12-12, after function 72's first live test turned up
                // Zeit.Monat/Zeit.Jahr as unrelated "changes": "die Zeit Werte sollten wir
                // ignorieren beim Änderungsvergleich, die sind bestätigt und haben für unsere
                // Tests keine Bedeutung". Left out of `changes` entirely, not merely excluded from
                // restoration - it must never be able to turn a real 'confirmed'/'no-effect' into
                // a false 'collision'/'unknown-collision', nor show up in a report as something
                // that needs a look.
                if (c.entry.volatile) continue;
                // A whole-block version of the same idea: every field in a declared sensor block is
                // live telemetry by definition, not just the one clock field above happens to be.
                // Klaus, 2026-12-13, after a sensor-block-only "collision" showed up on a test that
                // otherwise had zero effect: "sind die collisions nicht eh ok weil sensor daten?".
                // The one field kept despite being in a sensor block is the one actually under test
                // right now (e.g. S_H726100's one writable sensor-block field, "vorrang" in block
                // 0D) - that one still needs to be seen, to confirm/restore it like any other tested
                // field; everything else in a sensor block is excluded the same way a volatile field
                // is.
                if (isSensorBlock && c.entry.function !== testedFunction) continue;
                changes.push({
                    block: blockId, offset: c.offset, label: fieldLabelFor(c.entry), func: c.entry.function,
                    length: c.entry.length, factor: c.entry.factor, writable: !!c.entry.writable,
                    beforeHex: c.beforeHex, afterHex: c.afterHex, beforeValue: c.beforeValue, afterValue: c.afterValue,
                });
            }
            // Undocumented trailing bytes in a sensor block are, by construction, never addressable
            // by function id - they can never be "the field under test" for any item, so unlike the
            // per-field loop above there is no exception to make here: always excluded for a sensor
            // block.
            if (d.leftoverChanged && !isSensorBlock) {
                changes.push({
                    block: blockId, offset: null, label: '(undocumented trailing bytes)', func: null,
                    beforeHex: d.beforeLeftover, afterHex: d.afterLeftover, beforeValue: null, afterValue: null,
                });
            }
        }
        return changes;
    }

    /** Whether two "changes" arrays (see diffAll()) describe exactly the same set of byte ranges,
     * ignoring their actual before/after values - used after a restore attempt to tell "only the
     * byte ranges we already knew we couldn't auto-restore are still different" (expected, for
     * 'unknown-collision') apart from "something else is ALSO unexpectedly still different"
     * (a genuine 'restore-mismatch'). */
    function sameLocations(a, b) {
        const key = (c) => c.block + ':' + (c.offset === null ? 'leftover' : c.offset);
        const setA = new Set(a.map(key));
        const setB = new Set(b.map(key));
        if (setA.size !== setB.size) return false;
        for (const k of setA) {
            if (!setB.has(k)) return false;
        }
        return true;
    }

    /** Finds, within some block's known definition, the entry for `func` - used to read the
     * CURRENT value of an already-defined field (for testDelta, and to restore it precisely by its
     * own factor/semantics rather than a raw byte value). */
    function findDefined(func) {
        for (const blockId of allBlocks) {
            const definition = idm.getDefinition(version, blockId);
            if (!definition) continue;
            const entry = definition.find((e) => e.function === func);
            if (entry) return { block: blockId, entry };
        }
        return null;
    }

    function currentValueOf(defined, scan) {
        const blockResult = scan.get(defined.block);
        if (!blockResult || blockResult.outcome !== 'ok') return null;
        const definition = idm.getDefinition(version, defined.block) || [];
        const { rows } = decodeFields(definition, blockResult.raw);
        const row = rows.find((r) => r.entry === defined.entry);
        return row ? row.value : null;
    }

    /** Whether a human should look at this item's result before any further field is tested - an
     * error, or any test outcome other than the two that mean "nothing left to look at". */
    function itemNeedsAttention(itemReport) {
        if (itemReport.outcome === 'error') return true;
        return itemReport.tests.some((t) => t.outcome !== 'confirmed' && t.outcome !== 'no-effect');
    }

    /** @type {Array<WriteLearnItemReport>} */
    const report = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        onProgress({ index: i, total: items.length, item });
        /** @type {WriteLearnItemReport} */
        const itemReport = { item, outcome: 'ok', tests: [] };
        // Set the moment the first baseline scan for this item completes - lets onNeedsConfirmation
        // offer a read-only recheck() against the SAME reference point later, however many times,
        // without this module needing to know anything about why the caller is asking again.
        /** @type {Map<string, {block: string, raw: string, outcome: string}> | null} */
        let lastBaseline = null;
        try {
            const defined = findDefined(item.function);
            if (!defined && !item.testValues) {
                throw new Error('function ' + item.function + ' ("' + item.label + '") is not defined anywhere in ' +
                    version + ' - a not-yet-defined candidate must use testValues, not testDelta');
            }

            // Usable regardless of testValues vs. testDelta - also used per-probe below (onTestStart)
            // to flag a current reading that already falls outside the field's own declared range.
            const inRange = (v) => (item.max === undefined || v <= item.max) && (item.min === undefined || v >= item.min);

            /** @type {number[]} */
            let testValues;
            // For a testDelta item whose lone probe comes back 'no-effect': the OTHER direction's
            // value, tried automatically before concluding the function id really does nothing -
            // see its use below for why. Left null for an item using explicit testValues (a preset
            // author who already lists several values has made that same call deliberately), or
            // when the other direction is out of range or identical to the one already chosen.
            /** @type {number|null} */
            let testDeltaFallbackValue = null;
            if (item.testValues) {
                testValues = item.testValues;
            } else {
                if (item.testDelta === undefined) {
                    throw new Error('item "' + item.label + '" has neither testValues nor testDelta');
                }
                const baseline = await scanAll();
                lastBaseline = baseline;
                const current = currentValueOf(defined, baseline);
                if (current === null) throw new Error('could not read the current value of function ' + item.function);
                const up = current + item.testDelta;
                const down = current - item.testDelta;
                const upOk = inRange(up);
                const downOk = inRange(down);
                let primary;
                if (upOk) {
                    primary = up;
                } else if (downOk) {
                    primary = down;
                } else {
                    // Neither direction stayed inside [min, max]. This used to fall back to `down`
                    // unconditionally, without ever checking that IT was in range either - fine as
                    // long as `current` itself was already inside [min, max] (the overwhelmingly
                    // common case, where at most one of the two directions can ever be the one
                    // that's out of bounds), but not when `current` is ALREADY outside its own
                    // field's declared range - which can only happen when this field's declared
                    // byte position is wrong to begin with, since a correctly-wired field can never
                    // already violate its own range. That is exactly what happened on Klaus'
                    // 2026-12-12 live test of "Heizkreis-C.Betriebsart" (function 72, declared
                    // min:0/max:5): the byte position being read back as "current" isn't really this
                    // field's at all, so it read back as 257 - both 258 and 256 are then equally
                    // out of range, and the old code picked 256 anyway, with no check at all. Settle
                    // on the declared-range boundary closest to that out-of-range current value
                    // instead - it still nudges whatever register the write actually targets (that's
                    // all a collision test needs), but never sends a value the field's own
                    // definition calls invalid.
                    if (item.max !== undefined && current > item.max) {
                        primary = item.max;
                    } else if (item.min !== undefined) {
                        primary = item.min;
                    } else if (item.max !== undefined) {
                        primary = item.max;
                    } else {
                        // No declared range at all to clamp against - nothing left to do but keep
                        // the plain nudge.
                        primary = up;
                    }
                }
                testValues = [primary];
                const otherDirection = primary === up ? down : (primary === down ? up : null);
                const otherOk = primary === up ? downOk : (primary === down ? upOk : false);
                if (otherDirection !== null && otherOk && otherDirection !== primary) {
                    testDeltaFallbackValue = otherDirection;
                }
            }

            for (let valueIndex = 0; valueIndex < testValues.length; valueIndex++) {
                const testValue = testValues[valueIndex];
                const baseline = await scanAll();
                lastBaseline = baseline;

                // currentValue is read from THIS SAME baseline (the one the actual diff below will
                // be measured against), not the earlier one testValues was computed from - the two
                // can differ by the time a retry probe (valueIndex > 0) runs. null for a candidate
                // item (!defined): it has no known position to read a "current" value from at all.
                const currentValue = defined ? currentValueOf(defined, baseline) : null;
                const outOfDeclaredRange = currentValue !== null && !inRange(currentValue);
                // Only filled in for an out-of-range reading, and only to help diagnose it - this is
                // the RAW scan reply for the field's own block, independent of currentValue's own
                // decode, so the exact bytes behind a surprising reading (e.g. Klaus, 2026-12-13:
                // currentValue -3583 for a 2-byte, min:0/max:5 field, while normal polling showed 0
                // moments apart) survive into the log instead of just the already-decoded number.
                const rawBlockHex = outOfDeclaredRange && defined ? (baseline.get(defined.block) || {}).raw ?? null : null;
                onTestStart({
                    index: i, total: items.length, item, valueIndex, totalValues: testValues.length,
                    currentValue, testValue, outOfDeclaredRange,
                    block: outOfDeclaredRange && defined ? defined.block : null, rawBlockHex,
                });

                session.enqueueWrite(idm.create_set_value_message(item.function, testValue, item.length, item.factor));
                await waitForWriteToSettle();
                const afterWrite = await scanAll();
                const changes = diffAll(baseline, afterWrite, item.function);

                // Read directly from afterWrite via the field's own declared position, the same way
                // currentValue above was read from baseline - deliberately NOT derived from `changes`
                // (which only lists ranges that actually differ): for a 'no-effect' probe afterWrite
                // equals baseline at this position, and for an 'unknown-collision' where the write
                // landed somewhere else entirely, this still correctly shows the field's own value
                // held steady, rather than coming back empty just because nothing there changed.
                const valueAfter = defined ? currentValueOf(defined, afterWrite) : null;

                /** @type {WriteLearnTestResult} */
                const testResult = {
                    testValue, valueBefore: currentValue, valueAfter, outcome: 'no-effect', changes, restored: true,
                };

                if (changes.length > 0) {
                    // Every changed byte range that belongs to an already-known, writable field -
                    // whether that's item.function's own field or a completely different one hit by
                    // collision - gets restored individually, by ITS OWN function id and old value
                    // (read from the SAME baseline scan, which covers every block, not just the
                    // intended one). item.function's own field is always treated as restorable here
                    // regardless of its own `writable` flag - we are, after all, deliberately
                    // testing a write to it; `writable` only gates an INCIDENTALLY-hit OTHER field,
                    // where we have no such assurance. A `-1` function id ("(unidentified/padding)"
                    // - a known row with no real function assigned) is deliberately excluded here:
                    // it is not a real, addressable write target, so it is treated the same as a
                    // genuinely unknown change.
                    const restorableKnown = changes.filter((c) =>
                        c.func !== null && c.func !== -1 && c.beforeValue !== null &&
                        (c.func === item.function || c.writable));
                    let unrestorableUnknown = changes.filter((c) => restorableKnown.indexOf(c) === -1);

                    // Candidate only (item.function is not defined anywhere yet): item.function's
                    // OWN effect, if the write actually did something, can never show up with a
                    // known function id (that is exactly what "candidate" means) - it lands in
                    // unrestorableUnknown above like any other unknown change. Pick it back out IF
                    // exactly one such change remains and its width matches what we guessed - see
                    // this file's own top comment on why anything less certain than that is left
                    // alone rather than risking an automated restore write.
                    let candidateOwnChange = null;
                    if (!defined) {
                        const unknownNoFunc = unrestorableUnknown.filter((c) => c.func === null || c.func === -1);
                        if (unknownNoFunc.length === 1 && unknownNoFunc[0].beforeHex && unknownNoFunc[0].beforeHex.length === item.length * 2) {
                            candidateOwnChange = unknownNoFunc[0];
                            unrestorableUnknown = unrestorableUnknown.filter((c) => c !== candidateOwnChange);
                        }
                    }

                    const onlyIntendedChanged = defined
                        ? changes.length === 1 && changes[0].func === item.function
                        : changes.length === 1 && candidateOwnChange !== null;

                    if (unrestorableUnknown.length > 0) {
                        testResult.outcome = 'unknown-collision';
                    } else if (onlyIntendedChanged) {
                        testResult.outcome = 'confirmed';
                    } else {
                        testResult.outcome = 'collision';
                    }

                    const toRestore = restorableKnown.slice();
                    if (candidateOwnChange) toRestore.push(candidateOwnChange);

                    if (toRestore.length > 0) {
                        for (const c of toRestore) {
                            // Identity, not c.func !== null: candidateOwnChange can itself carry
                            // func === -1 ("(unidentified/padding)") or func === null (genuinely
                            // undocumented trailing bytes) - neither is a real, addressable function
                            // id, so it is always restored via item.function's own raw bytes, same
                            // as every other entry in restorableKnown is restored via ITS OWN real
                            // function id.
                            const restoreMessage = c === candidateOwnChange
                                ? idm.create_set_value_message(item.function,
                                    item.length === 1 ? idm_utils.get_byte(c.beforeHex) : idm_utils.get_int(c.beforeHex),
                                    item.length, 1)
                                : idm.create_set_value_message(c.func, c.beforeValue, c.length, c.factor);
                            session.enqueueWrite(restoreMessage);
                            await waitForWriteToSettle();
                        }
                        const afterRestore = await scanAll();
                        const restoreChanges = diffAll(baseline, afterRestore, item.function);
                        testResult.restored = restoreChanges.length === 0;
                        if (!sameLocations(restoreChanges, unrestorableUnknown)) {
                            // Something other than exactly the byte ranges we already knew we
                            // couldn't auto-restore is still different - a genuine surprise.
                            testResult.outcome = 'restore-mismatch';
                            testResult.restoreChanges = restoreChanges;
                        } else if (unrestorableUnknown.length > 0) {
                            testResult.restoreChanges = restoreChanges;
                        }
                    } else {
                        // Nothing was even identifiable enough to attempt restoring.
                        testResult.restored = false;
                    }
                }

                itemReport.tests.push(testResult);

                // Stop testing further values for this item the moment something needs a human to
                // look at it - further automated writes on top of an unresolved state only make the
                // eventual manual cleanup harder to reason about.
                if (testResult.outcome !== 'confirmed' && testResult.outcome !== 'no-effect') {
                    break;
                }

                // A write that actually lands on the WRONG register can coincidentally leave that
                // register's byte unchanged, if it already happened to hold the value being
                // written - which would show up as 'no-effect' (nothing changed anywhere) even
                // though the function id IS wired to something. "wenn wir einen wert schreiben und
                // der schreibt dann wo anders hin, könnte der andere wert zufällig schon dieser
                // wert gewesen sein, und wir sehen nicht dass irgendwas geschrieben wurde ... dann
                // wäre es gut einen noch anderen wert zu schreiben um zu sehen ob dann was ankommt"
                // (Klaus). Trying the opposite delta direction once makes that same coincidence
                // landing on the same byte value far less likely to repeat.
                if (testResult.outcome === 'no-effect' && testDeltaFallbackValue !== null && valueIndex === testValues.length - 1) {
                    testValues.push(testDeltaFallbackValue);
                    testDeltaFallbackValue = null; // only ever add this once
                }
            }
        } catch (e) {
            itemReport.outcome = 'error';
            itemReport.error = String((e && e.message) || e);
        }
        report.push(itemReport);
        onItemComplete({ index: i, total: items.length, item, itemReport });
        if (itemNeedsAttention(itemReport)) {
            const baselineForRecheck = lastBaseline;
            const recheck = baselineForRecheck
                ? async () => diffAll(baselineForRecheck, await scanAll(), item.function)
                : async () => [];
            const decision = await onNeedsConfirmation({ index: i, total: items.length, item, itemReport, recheck });
            if (decision === 'abort') break;
        }
    }
    return report;
}

module.exports = { runWriteLearnTest };
