// "Read-verify mode" - a lightweight companion to write-learn mode (lib/write-learn.js) for
// confirming a field's definition is correct WITHOUT the adapter ever writing anything itself.
// Klaus, 2026-12-12, after his first live write-learn run: he wants to validate as many
// settings/sensor fields as possible by changing values HIMSELF at the physical panel (for a
// writable "setting" field) or simply reading off what the panel already shows (for a read-only
// "sensor"/status field), then having the adapter read back and compare - safe even for a field on
// an actively-used heating circuit, unlike write-learn's own automatic test writes, which is
// exactly why write-learn's presets (lib/write-learn-presets.js) deliberately stick to circuits
// Klaus doesn't actually use.
//
// Klaus, same day, after thinking through the actual workflow: a plain single-field read-back only
// tells you the TARGET field's own value - if that doesn't match what was just set at the panel, it
// could mean the field's definition is simply wrong (wrong block, wrong offset) rather than that
// nothing changed at all. So for a writable "setting" field, testField() below can also take a
// "baseline" snapshot of the WHOLE firmware captured right before the panel change (see
// captureBaseline()), and - only on a mismatch - diffs it against a fresh snapshot to find where the
// expected old-value-to-new-value transition actually landed: "zuerst im block checken und wenn nix
// gefunden dann in anderen" (his own block first, only then every other block).
//
// Like write-learn.js, this is deliberately NOT part of idm-session.js's own state machine - it is
// pure orchestration on top of IdmSession#scanDataBlocks(), the same already-thoroughly-tested
// primitive write-learn mode and the admin UI's standalone "Scan data blocks" tool both already use.
// scanDataBlocks() already pauses and resumes normal polling around itself (see its own comment), so
// there is no separate "active" flag to manage here the way write-learn mode needs one for its own,
// much longer-lived run.
//
// The bookkeeping of what's been confirmed/reviewed/ignored so far, and the stored baseline
// snapshots, are deliberately kept in main.js, not here - see main.js's own read-verify state for
// why - this module is just the read+decode+diff half.

'use strict';

const { decodeFields, diffFields } = require('./field-diff');

/**
 * @typedef {object} ReadVerifyField
 * @property {string} label - statename, e.g. "Heizkreis-A.Nenntemperatur"
 * @property {string} block - 2-hex-char data block id this field lives in
 * @property {number} function - the field's function id (unique per firmware - see write-learn.js's
 *   own WriteLearnItem typedef for why this, not the block+offset, is what actually identifies a
 *   field on the wire)
 * @property {boolean} writable - true for a "setting" (Klaus can deliberately set it to a known
 *   value at the panel), false for a "sensor"/status field (only ever observable, never set)
 * @property {number} length
 * @property {number} factor
 * @property {number} [min]
 * @property {number} [max]
 * @property {{status: 'confirmed'|'reviewed', at: string} | null} persistedConfirmation - a
 *   confirmation a PREVIOUS session already wrote back into the data blocks file (see
 *   idm-protocol.js's markFieldConfirmed()); main.js's handleListReadVerifyFieldsMessage() seeds a
 *   field's read-verify status from this the first time it's seen THIS session, instead of
 *   starting every field back at 'pending' after every adapter restart.
 */

/**
 * Enumerates every field of `version` a read-verify session can test: every IDENTIFIED field (has
 * a statename and a real function id) that isn't `volatile` - a volatile field's value can change
 * entirely on its own (the heat pump's own clock, so far - see write-learn.js's diffAll()), so a
 * single read-back of it proves nothing about whether its definition is actually correct.
 * @param {{ getDataBlocks(version: string): string[]|null, getDefinition(version: string, block: string): any[]|null }} idm
 * @param {string} version
 * @returns {ReadVerifyField[]}
 */
function listFields(idm, version) {
    /** @type {ReadVerifyField[]} */
    const fields = [];
    const blocks = idm.getDataBlocks(version) || [];
    for (const blockId of blocks) {
        const definition = idm.getDefinition(version, blockId) || [];
        for (const entry of definition) {
            if (!entry.statename || entry.function === -1 || entry.volatile) continue;
            fields.push({
                label: entry.statename,
                block: blockId,
                function: entry.function,
                writable: !!entry.writable,
                length: entry.length,
                factor: entry.factor,
                min: entry.min,
                max: entry.max,
                persistedConfirmation: entry.confirmed || null,
            });
        }
    }
    return fields;
}

/**
 * Scans every known data block of `version`, quiet, and returns a plain, serializable
 * `{ blockId: rawHex }` snapshot (a block that didn't come back "ok" is simply left out) - the
 * shared primitive behind both a field's own current value and the before/after diff search
 * testField() falls back to on a mismatch.
 * @param {{ scanDataBlocks(blockIds: string[], opts?: {quiet?: boolean}): Promise<Array<{block: string, raw: string, outcome: string}>> }} session
 * @param {{ getDataBlocks(version: string): string[]|null }} idm
 * @param {string} version
 * @returns {Promise<Object<string, string>>}
 */
async function scanSnapshot(session, idm, version) {
    const blocks = idm.getDataBlocks(version) || [];
    const results = await session.scanDataBlocks(blocks, { quiet: true });
    /** @type {Object<string, string>} */
    const snapshot = {};
    for (const r of results || []) {
        if (r.outcome === 'ok') snapshot[r.block] = r.raw;
    }
    return snapshot;
}

/** Decodes `field`'s own value out of a snapshot (see scanSnapshot()) - 'error' covers both "block
 * wasn't in the snapshot at all" and "block was scanned but didn't come back ok", since a snapshot
 * only ever stores the ok ones. */
function decodeFieldFromSnapshot(idm, version, field, snapshot) {
    const raw = snapshot[field.block];
    if (raw === undefined) {
        return { value: null, raw: null, rawHex: null, scanOutcome: 'error' };
    }
    const definition = idm.getDefinition(version, field.block) || [];
    const decoded = decodeFields(definition, raw);
    // Matched by function id, not array position - decodeFields() walks `definition` in its own
    // declared order, which is stable, but matching the row this way is self-documenting and
    // immune to the definition ever being reordered.
    const row = decoded.rows.find((r) => r.entry.function === field.function);
    if (!row) {
        return { value: null, raw: null, rawHex: null, scanOutcome: 'not-found' };
    }
    return { value: row.value, raw: row.raw, rawHex: row.rawHex, scanOutcome: 'ok' };
}

/**
 * Captures a "baseline" snapshot of the WHOLE firmware (not just `field`'s own block) right before
 * Klaus changes something at the physical panel - the "before" half of the before/after diff
 * testField() falls back to when the field itself doesn't show the expected value afterwards.
 * @returns {Promise<{ value: number|null, raw: number|null, rawHex: string|null, scanOutcome: string, snapshot: Object<string,string> }>}
 */
async function captureBaseline(session, idm, version, field) {
    const snapshot = await scanSnapshot(session, idm, version);
    const decoded = decodeFieldFromSnapshot(idm, version, field, snapshot);
    return Object.assign({}, decoded, { snapshot });
}

/** Of a changed-byte-ranges list (see diffAgainstSnapshot()), the ones whose AFTER value matches
 * `targetValue` - tolerance uses each CANDIDATE's own factor (not the field under test's), since a
 * diff search spans fields with different factors. Mirrors the float-noise tolerance used
 * everywhere else here and in write-learn.js: half a raw unit, via that field's own factor.
 * @param {ReadVerifyCandidate[]} changes
 * @param {number} targetValue
 * @returns {ReadVerifyCandidate[]}
 */
function findCandidates(changes, targetValue) {
    return changes.filter((c) => {
        if (c.afterValue === null) return false;
        const tolerance = Math.max(Math.abs(c.factor) / 2, 1e-9);
        return Math.abs(c.afterValue - targetValue) <= tolerance;
    });
}

/**
 * @typedef {object} ReadVerifyCandidate
 * @property {string} block
 * @property {number} offset
 * @property {string} label
 * @property {number} func
 * @property {boolean} writable
 * @property {number} factor
 * @property {string|null} beforeHex
 * @property {string|null} afterHex
 * @property {number|null} beforeValue
 * @property {number|null} afterValue
 */

/** Every non-volatile byte-range change between `beforeSnapshot` and `afterSnapshot`, restricted to
 * `blockIds` - the same approach write-learn.js's own diffAll() uses for its own before/after
 * comparison (see that function's comment for why volatile fields are excluded), reimplemented here
 * in miniature so this module never has to touch write-learn.js's own, much longer-lived state
 * machine.
 * @returns {ReadVerifyCandidate[]}
 */
function diffAgainstSnapshot(idm, version, beforeSnapshot, afterSnapshot, blockIds) {
    const changes = [];
    for (const blockId of blockIds) {
        const b = beforeSnapshot[blockId];
        const a = afterSnapshot[blockId];
        if (b === undefined || a === undefined) continue; // can't compare a block that wasn't scanned ok both times
        const definition = idm.getDefinition(version, blockId);
        if (!definition) continue;
        const d = diffFields(definition, b, a);
        for (const c of d.changes) {
            if (c.entry.volatile) continue;
            changes.push({
                block: blockId, offset: c.offset, label: c.entry.statename || c.entry.field || '(unnamed)',
                func: c.entry.function, writable: !!c.entry.writable, factor: c.entry.factor,
                beforeHex: c.beforeHex, afterHex: c.afterHex, beforeValue: c.beforeValue, afterValue: c.afterValue,
            });
        }
    }
    return changes;
}

/**
 * Runs one read-verify test for `field`: reads its current value back and compares it to
 * `enteredValue` (what Klaus just set at the panel, for a "setting", or simply what the panel shows
 * right now, for a "sensor"). If it does NOT match and a `baselineSnapshot` was captured earlier
 * (see captureBaseline()), this also searches for where the expected change actually landed: first
 * within the field's OWN block (its definition might just have the wrong offset/factor), then, only
 * if nothing turns up there, across every OTHER block (the field might be mapped to entirely the
 * wrong block). Klaus, 2026-12-12: "zuerst im block checken und wenn nix gefunden dann in anderen".
 * Without a baseline, a mismatch is reported with no investigation at all - there is nothing to
 * diff against, same as the original, simpler single-shot version of this check.
 * @param {object} opts
 * @param {number} opts.enteredValue
 * @param {Object<string,string>|null} [opts.baselineSnapshot]
 * @returns {Promise<{ value: number|null, raw: number|null, rawHex: string|null, scanOutcome: string, matches: boolean, investigation: null|{ outcome: 'found'|'ambiguous'|'not-found', searchedElsewhere: boolean, candidates: ReadVerifyCandidate[] } }>}
 */
async function testField(session, idm, version, field, opts) {
    const { enteredValue, baselineSnapshot } = opts;
    const afterSnapshot = await scanSnapshot(session, idm, version);
    const result = decodeFieldFromSnapshot(idm, version, field, afterSnapshot);
    if (result.scanOutcome !== 'ok') {
        return Object.assign({}, result, { matches: false, investigation: null });
    }
    const tolerance = Math.max(Math.abs(field.factor) / 2, 1e-9);
    const matches = result.value !== null && Math.abs(result.value - enteredValue) <= tolerance;
    if (matches || !baselineSnapshot) {
        return Object.assign({}, result, { matches, investigation: null });
    }

    const allBlocks = idm.getDataBlocks(version) || [];
    const otherBlocks = allBlocks.filter((b) => b !== field.block);

    let changes = diffAgainstSnapshot(idm, version, baselineSnapshot, afterSnapshot, [field.block]);
    let candidates = findCandidates(changes, enteredValue);
    let searchedElsewhere = false;
    if (candidates.length === 0 && otherBlocks.length > 0) {
        searchedElsewhere = true;
        changes = diffAgainstSnapshot(idm, version, baselineSnapshot, afterSnapshot, otherBlocks);
        candidates = findCandidates(changes, enteredValue);
    }
    /** @type {'found'|'ambiguous'|'not-found'} */
    const outcome = candidates.length === 0 ? 'not-found' : candidates.length === 1 ? 'found' : 'ambiguous';
    return Object.assign({}, result, { matches: false, investigation: { outcome, searchedElsewhere, candidates } });
}

module.exports = { listFields, captureBaseline, testField };
