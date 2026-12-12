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
// Like write-learn.js, this is deliberately NOT part of idm-session.js's own state machine - it is
// pure orchestration on top of IdmSession#scanDataBlocks(), the same already-thoroughly-tested
// primitive write-learn mode and the admin UI's standalone "Scan data blocks" tool both already
// use. A single field's test is just one single-block scan (scanDataBlocks() already pauses and
// resumes normal polling around it on its own - see that method's own comment - so there is no
// separate "active" flag to manage here the way write-learn mode needs one for its whole,
// much longer-lived run).
//
// The bookkeeping of what's been confirmed/reviewed so far is deliberately NOT kept here either -
// see main.js's own read-verify state for why - this module is just the read+decode half.

'use strict';

const { decodeFields } = require('./field-diff');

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
            });
        }
    }
    return fields;
}

/**
 * Reads back `field`'s CURRENT real-world value, via one single-block, quiet scan of the block it
 * lives in - the read half of a read-verify test; the caller (main.js) decides what to do with it
 * (compare against what the person typed in, and update confirmed/reviewed bookkeeping).
 * @param {{ scanDataBlocks(blockIds: string[], opts?: {quiet?: boolean}): Promise<Array<{block: string, raw: string, outcome: 'ok'|'rejected'|'timeout'|'error'}>> }} session
 * @param {{ getDefinition(version: string, block: string): any[]|null }} idm
 * @param {string} version
 * @param {ReadVerifyField} field
 * @returns {Promise<{ value: number|null, raw: number|null, rawHex: string|null, scanOutcome: 'ok'|'rejected'|'timeout'|'error'|'not-found' }>}
 */
async function readField(session, idm, version, field) {
    const results = await session.scanDataBlocks([field.block], { quiet: true });
    const result = results && results[0];
    if (!result || result.outcome !== 'ok') {
        return { value: null, raw: null, rawHex: null, scanOutcome: (result && result.outcome) || 'error' };
    }
    const definition = idm.getDefinition(version, field.block) || [];
    const decoded = decodeFields(definition, result.raw);
    // Matched by function id, not array position - decodeFields() walks `definition` in its own
    // declared order, which is stable, but matching the row this way is self-documenting and
    // immune to the definition ever being reordered.
    const row = decoded.rows.find((r) => r.entry.function === field.function);
    if (!row) {
        return { value: null, raw: null, rawHex: null, scanOutcome: 'not-found' };
    }
    return { value: row.value, raw: row.raw, rawHex: row.rawHex, scanOutcome: 'ok' };
}

module.exports = { listFields, readField };
