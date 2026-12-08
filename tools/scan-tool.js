#!/usr/bin/env node
// Decode or diff a raw data block scan - as produced by the admin "Scan data blocks" tool, or
// copied out of the adapter's debug log ("block X read ok (raw, not interpreted)", see
// lib/idm-session.js) - against a firmware's data block definition, without running the adapter
// or touching real hardware.
//
// This is a development/diagnosis tool, not part of the adapter itself (it isn't listed in
// package.json's "files" and is never shipped to users). It deliberately reuses IdmProtocol's own
// definition loading and the exact same per-field layout/decode rules parseProtocol() uses (1-byte
// fields via idm_utils.get_byte(), unsigned 0..255; 2-byte fields via idm_utils.get_int(), signed;
// real-world value = raw * factor) - see lib/datablocks/README.md's "File shape" section for what
// each field means. That means this tool can never silently drift from what a live block read
// would actually show; if the decode rules themselves ever change, this file does not need to be
// touched, since it calls into lib/idm-protocol.js rather than reimplementing them.
//
// Usage:
//   node tools/scan-tool.js list
//   node tools/scan-tool.js decode <version> <block> <hex>
//   node tools/scan-tool.js diff   <version> <block> <hexBefore> <hexAfter>
//
//   <version>  a firmware version string exactly as matched in lib/datablocks/*.json's "version"
//              field, e.g. S_H726100 (run "list" to see all known versions and their blocks)
//   <block>    two-digit block number as the scan/log reports it, e.g. 08
//   <hex>      the block's raw payload bytes as hex, e.g. 001E00000B0101002D0000FFFF... - just the
//              payload (no SOH/ETX framing, no checksum, no leading block-number byte): exactly
//              what the admin scan result and the "read ok (raw, ...)" debug line both show
//
// Examples:
//   node tools/scan-tool.js decode S_H726100 08 001E00000B0101002D0000FFFF0000000000000000000000000000000000000000
//   node tools/scan-tool.js diff   S_H726100 08 <before-hex> <after-hex>

'use strict';

const IdmProtocol = require('../lib/idm-protocol');
const idm_utils = require('../lib/idm-utils');

/** A freshly initialized IdmProtocol loaded with only the bundled data block definitions (no
 * "Custom data blocks directory" override - this tool always looks at what ships with the
 * adapter). */
function loadProtocol() {
    const proto = new IdmProtocol();
    proto.initialize();
    return proto;
}

function listVersionsAndBlocks(proto) {
    for (const version of proto.dataDefinitions.keys()) {
        const blocks = proto.getDataBlocks(version) || [];
        console.log(version + ':  ' + blocks.join(', '));
    }
}

/**
 * Decodes one block's raw hex payload field by field against `definition` (as returned by
 * IdmProtocol#getDefinition()), mirroring IdmProtocol#parseProtocol()'s own byte layout and
 * factor handling exactly.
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

function printDecode(definition, hex) {
    const { rows, leftover } = decodeFields(definition, hex);
    for (const row of rows) {
        const offsetStr = 'byte ' + String(row.offset).padStart(2, '0') + ' (' + row.entry.length + 'B)';
        if (row.rawHex === null) {
            console.log(offsetStr + '  ' + fieldLabel(row.entry) + '  -- missing data, hex too short');
            continue;
        }
        console.log(offsetStr + '  raw=' + row.rawHex + '  value=' + row.value + '  ' + fieldLabel(row.entry));
    }
    if (leftover) console.log('trailing bytes not covered by any field definition: ' + leftover);
}

function printDiff(definition, hexBefore, hexAfter) {
    const before = decodeFields(definition, hexBefore);
    const after = decodeFields(definition, hexAfter);
    const count = Math.max(before.rows.length, after.rows.length);
    let anyChange = false;
    for (let i = 0; i < count; i++) {
        const b = before.rows[i];
        const a = after.rows[i];
        if (!b || !a) continue;
        if (b.rawHex !== a.rawHex) {
            anyChange = true;
            const offsetStr = 'byte ' + String(a.offset).padStart(2, '0') + ' (' + a.entry.length + 'B)';
            console.log(offsetStr + '  ' + (b.rawHex || '?') + ' -> ' + (a.rawHex || '?') +
                '   (' + b.value + ' -> ' + a.value + ')  ' + fieldLabel(a.entry));
        }
    }
    if (before.leftover !== after.leftover) {
        anyChange = true;
        console.log('trailing bytes changed: ' + before.leftover + ' -> ' + after.leftover);
    }
    if (!anyChange) console.log('no byte differences found');
}

function main(argv) {
    const [cmd, ...rest] = argv;
    const proto = loadProtocol();

    if (!cmd || cmd === 'list') {
        listVersionsAndBlocks(proto);
        return;
    }

    if (cmd === 'decode' || cmd === 'diff') {
        const needed = cmd === 'decode' ? 3 : 4;
        if (rest.length < needed) {
            console.error(cmd === 'decode'
                ? 'usage: node tools/scan-tool.js decode <version> <block> <hex>'
                : 'usage: node tools/scan-tool.js diff <version> <block> <hexBefore> <hexAfter>');
            process.exitCode = 1;
            return;
        }
        const [version, block] = rest;
        const definition = proto.getDefinition(version, block);
        if (!definition) {
            console.error('no definition found for version "' + version + '" block "' + block +
                '" - run "node tools/scan-tool.js list" to see known versions/blocks');
            process.exitCode = 1;
            return;
        }
        if (cmd === 'decode') {
            printDecode(definition, rest[2].toUpperCase());
        } else {
            printDiff(definition, rest[2].toUpperCase(), rest[3].toUpperCase());
        }
        return;
    }

    console.error('unknown command "' + cmd + '" - expected "list", "decode" or "diff"');
    process.exitCode = 1;
}

if (require.main === module) {
    main(process.argv.slice(2));
}

module.exports = { loadProtocol, decodeFields, fieldLabel };
