// Decodes a data block's raw hex payload against a firmware's field `definition` array, and
// compares two such decodes of the same block to find what changed - shared by tools/scan-tool.js
// (decode/diff a raw scan by hand, no adapter needed) and lib/write-learn.js (compare a block
// before/after a test write, to confirm a write landed on the intended field and nowhere else).
//
// This is part of the shipped adapter (unlike tools/scan-tool.js itself), so it lives in lib/, not
// tools/ - lib/write-learn.js runs as part of the admin UI's "write-learn mode" feature and must
// not depend on anything that isn't actually installed for a real user.
//
// Mirrors IdmProtocol#parseProtocol()'s own per-field layout and decode rules exactly (1-byte
// fields via idm_utils.get_byte(), unsigned 0..255; 2-byte fields via idm_utils.get_int(), signed;
// real-world value = raw * factor) - see lib/datablocks/README.md's "File shape" section for what
// each field means. That means this never silently drifts from what a live block read would show;
// if the decode rules themselves ever change, only idm-protocol.js needs to be touched.

'use strict';

const idm_utils = require('./idm-utils');

/**
 * Decodes one block's raw hex payload field by field against `definition` (as returned by
 * IdmProtocol#getDefinition()).
 * @param {any[]} definition
 * @param {string} hex
 * @returns {{rows: Array<{offset: number, entry: any, rawHex: string|null, raw: number|null, value: number|null}>, leftover: string}}
 */
function decodeFields(definition, hex) {
    const rows = [];
    let pos = 0;
    for (const entry of definition) {
        const nextPos = pos + entry.length * 2;
        const rawHex = hex.length >= nextPos ? hex.slice(pos, nextPos) : null;
        /** @type {number|null} */
        let raw = null;
        /** @type {number|null} */
        let value = null;
        if (rawHex !== null) {
            raw = entry.length === 1 ? idm_utils.get_byte(rawHex) : idm_utils.get_int(rawHex);
            value = raw * entry.factor;
        }
        rows.push({ offset: pos / 2, entry, rawHex, raw, value });
        pos = nextPos;
    }
    const leftover = hex.length > pos ? hex.slice(pos) : '';
    return { rows, leftover };
}

/** Short human label for one field definition entry: name plus function id/writability, or an
 * explicit "(unidentified/padding)" marker for a `function: -1` position with no state name -
 * exactly the positions still under investigation (see lib/datablocks/README.md's `-1` marker). */
function fieldLabel(entry) {
    if (entry.function === -1 && (!entry.statename || entry.statename.length === 0)) {
        return '(unidentified/padding)';
    }
    const name = entry.statename || entry.field || '(unnamed)';
    const func = entry.function === -1 ? 'func=-1 (none)' : 'func=' + entry.function;
    const rw = entry.writable ? 'writable' : 'read-only';
    return name + '  [' + func + ', ' + rw + ']';
}

/**
 * Compares two decodes of the SAME block (e.g. before/after a test write) and returns only the
 * byte ranges that differ - every OTHER field position is left out entirely, so a caller only
 * ever sees genuine changes, whether or not they were expected.
 * @param {any[]} definition
 * @param {string} hexBefore
 * @param {string} hexAfter
 * @returns {{changes: Array<{offset: number, entry: any, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>, leftoverChanged: boolean, beforeLeftover: string, afterLeftover: string}}
 */
function diffFields(definition, hexBefore, hexAfter) {
    const before = decodeFields(definition, hexBefore);
    const after = decodeFields(definition, hexAfter);
    const count = Math.max(before.rows.length, after.rows.length);
    const changes = [];
    for (let i = 0; i < count; i++) {
        const b = before.rows[i];
        const a = after.rows[i];
        if (!b || !a) continue;
        if (b.rawHex !== a.rawHex) {
            changes.push({
                offset: a.offset,
                entry: a.entry,
                beforeHex: b.rawHex,
                afterHex: a.rawHex,
                beforeValue: b.value,
                afterValue: a.value,
            });
        }
    }
    return {
        changes,
        leftoverChanged: before.leftover !== after.leftover,
        beforeLeftover: before.leftover,
        afterLeftover: after.leftover,
    };
}

module.exports = { decodeFields, fieldLabel, diffFields };
