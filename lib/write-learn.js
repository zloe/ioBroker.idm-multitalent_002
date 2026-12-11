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
 *   units (one test only), clamped to min/max (tries the opposite direction if the computed value
 *   would be out of range). Requires this firmware to already define `function` somewhere.
 * @property {number} [min]
 * @property {number} [max]
 */

/**
 * @typedef {object} WriteLearnTestResult
 * @property {number} testValue - the real-world value that was written
 * @property {'confirmed'|'no-effect'|'collision'|'restore-mismatch'|'ambiguous'} outcome
 *   - 'confirmed': exactly the intended field changed, nothing else, and it was restored cleanly.
 *   - 'no-effect': nothing changed anywhere - the function id does not seem to do anything on this
 *     firmware (or at least not anything visible in a known data block).
 *   - 'collision': the intended field changed as well as at least one OTHER field, or ONLY a
 *     different field changed - the write landed (at least partly) on the wrong register.
 *   - 'ambiguous': (candidates only) more than one byte range changed, or the changed width didn't
 *     match the guessed length - too uncertain to safely compute a restore write, so none was
 *     attempted; left exactly as the write left it. (Zero changes is 'no-effect', not this - that
 *     case is unambiguous.)
 *   - 'restore-mismatch': the restore write was sent, but the next scan didn't match the baseline -
 *     needs manual attention at the physical panel.
 * @property {Array<{block: string, offset: number|null, label: string, func: number|null, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>} changes
 *   - every byte range that changed anywhere across every known block, whether or not it was the
 *   intended one.
 * @property {boolean} restored - whether the situation is back to baseline (true for 'no-effect'
 *   and 'confirmed'; false for 'ambiguous' and 'restore-mismatch', where nothing more was done
 *   automatically).
 * @property {Array<{block: string, offset: number|null, label: string, func: number|null, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>} [restoreChanges]
 *   - only set for 'restore-mismatch': what the restore write left different from baseline, same
 *   shape as `changes`.
 */

/**
 * Runs a write-learn test for one or more items, one at a time, never in parallel. See this
 * file's own top comment for the overall design.
 *
 * session/idm's write-related methods pass an opaque "message" through untouched - this module
 * never inspects it, only IdmSession does - so its type is left as `any` here on purpose, letting
 * a test double return whatever shape is convenient for its own assertions.
 * @param {{ scanDataBlocks(blockIds: string[], opts?: { quiet?: boolean }): Promise<Array<{block: string, raw: string, outcome: string}>>, enqueueWrite(message: any): void, hasPendingWrite(): boolean, cancelPendingWrite(): boolean }} session
 * @param {{ getDataBlocks(version: string): string[]|null, getDefinition(version: string, block: string): any[]|null, create_set_value_message(valueId: number, value: number, size: number, factor: number): any }} idm
 * @param {string} version - the currently connected firmware version (IdmMultitalent002#idmControlVersion)
 * @param {WriteLearnItem[]} items
 * @param {{
 *   sleep?: (ms: number) => Promise<void>,
 *   settleMarginMs?: number,
 *   pendingWritePollMs?: number,
 *   pendingWriteTimeoutMs?: number,
 *   onProgress?: (p: { index: number, total: number, item: WriteLearnItem }) => void,
 *   onItemComplete?: (p: { index: number, total: number, item: WriteLearnItem, itemReport: { item: WriteLearnItem, outcome: 'ok'|'error', error?: string, tests: WriteLearnTestResult[] } }) => void,
 *   onNeedsConfirmation?: (p: { index: number, total: number, item: WriteLearnItem, itemReport: { item: WriteLearnItem, outcome: 'ok'|'error', error?: string, tests: WriteLearnTestResult[] } }) => Promise<'continue'|'abort'>,
 * }} [opts] - onNeedsConfirmation: called (and awaited) right after onItemComplete, but only for
 *   an item whose outcome needs a human to actually look at it before any further field is tested
 *   (see itemNeedsAttention()) - an error, or any test outcome other than 'confirmed'/'no-effect'.
 *   Defaults to resolving 'continue' immediately (every existing caller that doesn't pass this
 *   keeps running straight through exactly as before). The caller decides how to actually ask -
 *   typically by pausing here (this run stays "in progress" from the outside, since this await
 *   simply hasn't resolved yet) until its own UI reports back what the person chose. Resolving
 *   'abort' stops the run right after this item - every remaining item is left untested rather
 *   than reported as any kind of failure.
 * @returns {Promise<Array<{ item: WriteLearnItem, outcome: 'ok'|'error', error?: string, tests: WriteLearnTestResult[] }>>}
 */
async function runWriteLearnTest(session, idm, version, items, opts = {}) {
    const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const settleMarginMs = opts.settleMarginMs ?? 1000;
    const pendingWritePollMs = opts.pendingWritePollMs ?? 200;
    const pendingWriteTimeoutMs = opts.pendingWriteTimeoutMs ?? 20000;
    const onProgress = opts.onProgress || (() => { });
    const onItemComplete = opts.onItemComplete || (() => { });
    const onNeedsConfirmation = opts.onNeedsConfirmation || (() => Promise.resolve('continue'));

    const allBlocks = idm.getDataBlocks(version) || [];
    if (!allBlocks.length) {
        throw new Error('no known data blocks for firmware "' + version + '" - nothing to test against');
    }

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
            await sleep(pendingWritePollMs);
        }
        await sleep(settleMarginMs);
    }

    /** A full raw scan of every block this firmware defines, keyed by block id. One item can run
     * this several times (baseline / after-write / after-restore), so logging every block request
     * at the normal info level (as a standalone "Scan data blocks" run does) would flood the log
     * with "requesting block XX" lines for every one of those - quiet:true keeps those at debug,
     * leaving room for the far more useful per-item start/outcome lines main.js logs around this
     * whole run instead (see handleStartWriteLearnTestMessage()). */
    async function scanAll() {
        const results = await session.scanDataBlocks(allBlocks, { quiet: true });
        const byBlock = new Map();
        for (const r of results) byBlock.set(r.block, r);
        return byBlock;
    }

    function fieldLabelFor(entry) {
        if (entry.function === -1 && (!entry.statename || entry.statename.length === 0)) return '(unidentified/padding)';
        return entry.statename || entry.field || '(unnamed)';
    }

    /** Every byte range that differs between two full scans, across ALL blocks - not just one. */
    function diffAll(before, after) {
        const changes = [];
        for (const blockId of allBlocks) {
            const b = before.get(blockId);
            const a = after.get(blockId);
            if (!b || !a || b.outcome !== 'ok' || a.outcome !== 'ok') continue; // can't compare a rejected/timed-out read
            const definition = idm.getDefinition(version, blockId);
            if (!definition) continue;
            const d = diffFields(definition, b.raw, a.raw);
            for (const c of d.changes) {
                changes.push({
                    block: blockId, offset: c.offset, label: fieldLabelFor(c.entry), func: c.entry.function,
                    beforeHex: c.beforeHex, afterHex: c.afterHex, beforeValue: c.beforeValue, afterValue: c.afterValue,
                });
            }
            if (d.leftoverChanged) {
                changes.push({
                    block: blockId, offset: null, label: '(undocumented trailing bytes)', func: null,
                    beforeHex: d.beforeLeftover, afterHex: d.afterLeftover, beforeValue: null, afterValue: null,
                });
            }
        }
        return changes;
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

    /** @type {Array<{ item: WriteLearnItem, outcome: 'ok'|'error', error?: string, tests: WriteLearnTestResult[] }>} */
    const report = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        onProgress({ index: i, total: items.length, item });
        /** @type {{ item: WriteLearnItem, outcome: 'ok'|'error', error?: string, tests: WriteLearnTestResult[] }} */
        const itemReport = { item, outcome: 'ok', tests: [] };
        try {
            const defined = findDefined(item.function);
            if (!defined && !item.testValues) {
                throw new Error('function ' + item.function + ' ("' + item.label + '") is not defined anywhere in ' +
                    version + ' - a not-yet-defined candidate must use testValues, not testDelta');
            }

            /** @type {number[]} */
            let testValues;
            if (item.testValues) {
                testValues = item.testValues;
            } else {
                if (item.testDelta === undefined) {
                    throw new Error('item "' + item.label + '" has neither testValues nor testDelta');
                }
                const baseline = await scanAll();
                const current = currentValueOf(defined, baseline);
                if (current === null) throw new Error('could not read the current value of function ' + item.function);
                const candidate = current + item.testDelta;
                const outOfRange = (item.max !== undefined && candidate > item.max) || (item.min !== undefined && candidate < item.min);
                testValues = [outOfRange ? current - item.testDelta : candidate];
            }

            for (const testValue of testValues) {
                const baseline = await scanAll();
                const currentBeforeWrite = defined ? currentValueOf(defined, baseline) : null;
                if (defined && currentBeforeWrite === null) {
                    throw new Error('could not read the current value of function ' + item.function + ' to know what to restore it to afterwards');
                }

                session.enqueueWrite(idm.create_set_value_message(item.function, testValue, item.length, item.factor));
                await waitForWriteToSettle();
                const afterWrite = await scanAll();
                const changes = diffAll(baseline, afterWrite);

                /** @type {WriteLearnTestResult} */
                const testResult = { testValue, outcome: 'no-effect', changes, restored: true };
                let restoreMessage = null;

                if (changes.length === 0) {
                    testResult.outcome = 'no-effect';
                } else if (defined && currentBeforeWrite !== null) {
                    const onlyIntendedChanged = changes.length === 1 && changes[0].func === item.function;
                    testResult.outcome = onlyIntendedChanged ? 'confirmed' : 'collision';
                    restoreMessage = idm.create_set_value_message(item.function, currentBeforeWrite, item.length, item.factor);
                } else {
                    // Candidate: trust the result only if exactly one byte range changed, and it's
                    // exactly the byte width we guessed - anything else is too ambiguous to risk an
                    // automated restore write for (see this file's own top comment).
                    const onlyOneNarrowChange = changes.length === 1 && changes[0].beforeHex && changes[0].beforeHex.length === item.length * 2;
                    testResult.outcome = onlyOneNarrowChange ? 'confirmed' : 'ambiguous';
                    if (onlyOneNarrowChange) {
                        const rawBefore = item.length === 1 ? idm_utils.get_byte(changes[0].beforeHex) : idm_utils.get_int(changes[0].beforeHex);
                        restoreMessage = idm.create_set_value_message(item.function, rawBefore, item.length, 1);
                    }
                }

                if (restoreMessage) {
                    session.enqueueWrite(restoreMessage);
                    await waitForWriteToSettle();
                    const afterRestore = await scanAll();
                    const restoreChanges = diffAll(baseline, afterRestore);
                    testResult.restored = restoreChanges.length === 0;
                    if (!testResult.restored) {
                        testResult.outcome = 'restore-mismatch';
                        testResult.restoreChanges = restoreChanges;
                    }
                } else {
                    testResult.restored = testResult.outcome !== 'ambiguous';
                }

                itemReport.tests.push(testResult);

                // Stop testing further values for this item the moment something needs a human to
                // look at it - further automated writes on top of an unresolved state only make the
                // eventual manual cleanup harder to reason about.
                if (testResult.outcome === 'collision' || testResult.outcome === 'ambiguous' || testResult.outcome === 'restore-mismatch') {
                    break;
                }
            }
        } catch (e) {
            itemReport.outcome = 'error';
            itemReport.error = String((e && e.message) || e);
        }
        report.push(itemReport);
        onItemComplete({ index: i, total: items.length, item, itemReport });
        if (itemNeedsAttention(itemReport)) {
            const decision = await onNeedsConfirmation({ index: i, total: items.length, item, itemReport });
            if (decision === 'abort') break;
        }
    }
    return report;
}

module.exports = { runWriteLearnTest };
