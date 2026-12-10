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
const { decodeFields, fieldLabel, diffFields } = require('../lib/field-diff');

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

// decodeFields()/fieldLabel() used to be defined here; they now live in lib/field-diff.js (a
// shipped lib file, unlike this tool) so lib/write-learn.js's admin "write-learn mode" feature can
// reuse the exact same decode/diff logic without depending on anything under tools/, which is
// never part of the published package. Re-imported above, kept exported below unchanged.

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
    const { changes, leftoverChanged, beforeLeftover, afterLeftover } = diffFields(definition, hexBefore, hexAfter);
    for (const c of changes) {
        const offsetStr = 'byte ' + String(c.offset).padStart(2, '0') + ' (' + c.entry.length + 'B)';
        console.log(offsetStr + '  ' + (c.beforeHex || '?') + ' -> ' + (c.afterHex || '?') +
            '   (' + c.beforeValue + ' -> ' + c.afterValue + ')  ' + fieldLabel(c.entry));
    }
    if (leftoverChanged) console.log('trailing bytes changed: ' + beforeLeftover + ' -> ' + afterLeftover);
    if (!changes.length && !leftoverChanged) console.log('no byte differences found');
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
