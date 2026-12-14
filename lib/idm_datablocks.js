// Loader for the hardware data block definitions.
//
// The register/data-block layout for every supported control version used to be one giant
// hard-coded JS object. It is now plain data, split into ONE JSON FILE PER FIRMWARE VERSION
// under lib/datablocks/ (e.g. lib/datablocks/idm701100.json) - each file's own "version" field
// is the key the adapter matches against the version string the heat pump reports after
// connecting.
//
// An installation can point the adapter (via the "Custom data blocks directory" instance
// setting, see io-package.json's native.dataBlocksDir) at a directory of its own such files -
// to add min/max limits for a specific installation, fix a field, or add a not-yet-supported
// control version - all without reinstalling or upgrading the adapter. A custom file for a
// given version REPLACES the bundled definition for that version entirely (it is not merged
// field-by-field); bundled versions with no matching custom file are unaffected. Because this
// data ends up being sent to a live heat pump: every file is structurally validated before
// use, a file that fails validation is skipped (logged, bundled definition kept if any), and -
// since a version can only ever mean one thing - two files in the SAME directory claiming the
// same version is treated the same way: both are rejected for that version and the bundled
// definition (if any) is kept, rather than silently picking one of the two.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BUNDLED_DIR = path.join(__dirname, 'datablocks');

function readJsonFile(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
}

/**
 * Structural validation for ONE version's data block file. Deliberately conservative: it only
 * checks the shape the rest of the adapter relies on (so a bad file fails loudly instead of
 * causing confusing errors - or worse, sending a garbage value to the heat pump - later).
 * @param {any} data
 * @returns {string[]} list of problems found, empty if the data looks usable
 */
function validateVersionFile(data) {
    const errors = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        errors.push('root of the file must be an object');
        return errors;
    }
    if (typeof data.version !== 'string' || data.version.length === 0) {
        errors.push('"version" must be a non-empty string - this is the value matched against what the heat pump reports');
    }
    if (!Array.isArray(data.sensorBlocks)) errors.push('"sensorBlocks" must be an array');
    if (!Array.isArray(data.settingsBlocks)) errors.push('"settingsBlocks" must be an array');
    if (typeof data.speed !== 'number') errors.push('"speed" must be a number (100 = normal speed)');
    if (!Array.isArray(data.data_blocks)) {
        errors.push('"data_blocks" must be an array');
        return errors;
    }

    // -1 is the established "no function / read-only position, not identified yet" marker
    // (see lib/datablocks/README.md) and is intentionally excluded below. Tracked once for the
    // WHOLE file, not per block: IdmProtocol#create_set_value_message() addresses a register
    // purely by this id (01 61 <id> ...) - the message carries no block number at all - so two
    // fields anywhere in the same file sharing a "function" id would make a write meant for one
    // of them land on the other instead, exactly as happened before (see the 1.2.7 changelog
    // entry), whether or not they happen to sit in the same block.
    /** @type {Map<number, {field: string, blockWhere: string}>} */
    const seenFunctions = new Map();

    data.data_blocks.forEach((block, blockIndex) => {
        const blockWhere = `data_blocks[${blockIndex}]`;
        if (typeof block.block_number !== 'string') {
            errors.push(`${blockWhere}: "block_number" must be a string`);
        }
        if (!Array.isArray(block.definition)) {
            errors.push(`${blockWhere}: "definition" must be an array`);
            return;
        }
        // Optional: the block's ACTUAL length on the wire, in bytes - see
        // IdmProtocol.getBlockWireLength()'s doc comment for why this can be (and often is)
        // larger than the sum of the fields below. Only present where it has been verified
        // against a real control (currently just S_H726100) - its presence for every settings
        // block is what gates the multi-block request path (see
        // IdmProtocol.firmwareSupportsMultiBlockRequests()).
        if (block.wireLength !== undefined) {
            if (typeof block.wireLength !== 'number' || !Number.isInteger(block.wireLength) || block.wireLength < 0) {
                errors.push(`${blockWhere}: "wireLength", if present, must be a non-negative integer`);
            } else {
                const docSum = block.definition.reduce((s, f) => s + (typeof f.length === 'number' ? f.length : 0), 0);
                if (block.wireLength < docSum) {
                    errors.push(`${blockWhere}: "wireLength" (${block.wireLength}) is smaller than the sum of its documented field lengths (${docSum}) - it can only be equal or larger (undocumented trailing bytes), never smaller`);
                }
            }
        }
        block.definition.forEach((field, fieldIndex) => {
            const where = `${blockWhere}.definition[${fieldIndex}]`;
            if (typeof field.field !== 'string') errors.push(`${where}: "field" must be a string`);
            if (typeof field.description !== 'string') errors.push(`${where}: "description" must be a string`);
            if (field.length !== 1 && field.length !== 2) errors.push(`${where}: "length" must be 1 or 2`);
            if (typeof field.factor !== 'number') errors.push(`${where}: "factor" must be a number`);
            if (typeof field.function !== 'number') errors.push(`${where}: "function" must be a number`);
            if (field.writable !== undefined && typeof field.writable !== 'boolean') {
                errors.push(`${where}: "writable" must be a boolean`);
            }
            // "locked" is purely documentary - it changes nothing about how the adapter treats
            // the field (that's still entirely decided by "writable"). It exists to tell apart
            // two very different reasons a field can be "writable": false: either it genuinely
            // isn't writable on the real hardware (the ordinary case, and the default assumption
            // when "locked" is absent), or - this flag - it IS writable on the real hardware but
            // the adapter deliberately doesn't expose it as such anyway, to avoid an accidental
            // write nobody asked for. See lib/datablocks/README.md for the convention and
            // docs/multitalent-funktionsbeschreibung.md's "Schnellabsenkung" section for the case
            // (Klaus, 2026-12-10) that introduced it.
            if (field.locked !== undefined && typeof field.locked !== 'boolean') {
                errors.push(`${where}: "locked" must be a boolean`);
            }
            if (field.locked === true && field.writable !== false) {
                errors.push(`${where}: "locked": true only makes sense alongside "writable": false - a field can't be both writable and deliberately locked`);
            }
            if (field.lockedReason !== undefined && typeof field.lockedReason !== 'string') {
                errors.push(`${where}: "lockedReason" must be a string`);
            }
            // "volatile" marks a field whose value can legitimately change on its own, independent
            // of anything write-learn mode does, simply because the heat pump is live and running
            // (the clock block, Zeit.*, is the first case) - write-learn's diffAll() ignores any
            // change to a field carrying this flag entirely, so normal background ticking during a
            // test is never mistaken for a collision. Klaus, 2026-12-12, after the very first live
            // write-learn test turned up Zeit.Monat/Zeit.Jahr as unrelated "changes" alongside the
            // field actually being tested. Purely consumed by lib/write-learn.js - everything else
            // (normal polling, state creation) treats it exactly like any other field.
            if (field.volatile !== undefined && typeof field.volatile !== 'boolean') {
                errors.push(`${where}: "volatile" must be a boolean`);
            }
            const hasMin = field.min !== undefined && field.min !== null;
            const hasMax = field.max !== undefined && field.max !== null;
            if (hasMin && typeof field.min !== 'number') errors.push(`${where}: "min" must be a number (or null/omitted)`);
            if (hasMax && typeof field.max !== 'number') errors.push(`${where}: "max" must be a number (or null/omitted)`);
            if (hasMin && hasMax && field.min > field.max) errors.push(`${where}: "min" (${field.min}) is greater than "max" (${field.max})`);

            // "states" is purely cosmetic - it only changes what ioBroker's admin/visualization
            // UI shows FOR the raw numeric value (e.g. a Betriebsart dropdown reading "Kühlen"
            // instead of "5"), never what is actually stored or sent to the heat pump, which is
            // and remains the plain number either way. Only ever added for a field whose numeric
            // meaning is already confirmed with confidence (see lib/datablocks/README.md's "Known
            // operating-mode enumerations") - a wrong label here is harmless to the hardware, but
            // still misleading to whoever reads it, so the same "don't guess" bar applies as
            // everywhere else in this file. Klaus, 2026-12-14: "können wir die states in iobroker
            // so machen, dass die zahlen zwar im hintergrund sind ... aber der richtige 'text'
            // angezeigt wird (eine art enum)".
            if (field.states !== undefined) {
                if (typeof field.states !== 'object' || field.states === null || Array.isArray(field.states)) {
                    errors.push(`${where}: "states" must be a plain object mapping each known raw value (as a string key) to its display text`);
                } else {
                    for (const [rawValue, label] of Object.entries(field.states)) {
                        if (!/^-?\d+$/.test(rawValue)) {
                            errors.push(`${where}: "states" key "${rawValue}" must be an integer written as a string (e.g. "0")`);
                        }
                        if (typeof label !== 'string' || label.length === 0) {
                            errors.push(`${where}: "states" value for key "${rawValue}" must be a non-empty string`);
                        }
                    }
                }
            }

            // A collision here means two fields would read/write the very same physical
            // register - if either is (or becomes) writable, a value meant for one field
            // could be sent to the other instead. This class of copy/paste bug has bitten
            // this project before (see the 1.2.7 changelog entry).
            if (typeof field.function === 'number' && field.function !== -1) {
                const clash = seenFunctions.get(field.function);
                if (clash !== undefined) {
                    errors.push(`"function" ${field.function} is used by both "${clash.field}" (${clash.blockWhere}) and "${field.field}" (${blockWhere}) - each must address a distinct register across the WHOLE file, not just within one block`);
                } else {
                    seenFunctions.set(field.function, { field: field.field, blockWhere });
                }
            }
        });
    });

    return errors;
}

/**
 * Reads every "*.json" file directly inside a directory and validates each as a version file.
 * Never throws for an individual bad file - it is reported in the returned list instead, so
 * one broken file doesn't take the rest of the directory down with it.
 * @param {string} dir
 * @returns {{version: string|null, file: string, data: any, errors: string[]}[]}
 */
function readVersionFilesFrom(dir) {
    const entries = fs.readdirSync(dir).filter(name => name.toLowerCase().endsWith('.json'));
    return entries.map(name => {
        const file = path.join(dir, name);
        try {
            const data = readJsonFile(file);
            const errors = validateVersionFile(data);
            return { version: errors.length === 0 ? data.version : null, file, data, errors };
        } catch (e) {
            return { version: null, file, data: null, errors: [`could not be read: ${e.message}`] };
        }
    });
}

/**
 * Resolves the complete set of data block definitions to use: the bundled ones (lib/datablocks/),
 * with any version-matching, individually-valid file from `customDir` overriding the bundled
 * definition for that version. Two files - bundled or custom - claiming the same version is
 * only ever expected within the bundled set (a bug in this adapter, so it throws) or within the
 * custom directory (a user mistake, so it is logged via `logWarn` and neither file is used for
 * that version - the bundled definition, if any, is kept instead).
 * @param {string} [customDir] absolute path to a directory of custom version files
 * @param {(msg: string) => void} [logWarn] called with a message for anything in customDir that
 *   could not be used
 * @returns {{byVersion: Map<string, any>, sources: Map<string, string>}}
 */
function resolve(customDir, logWarn) {
    const warn = typeof logWarn === 'function' ? logWarn : () => {};

    const byVersion = new Map();
    const sources = new Map();

    for (const { version, file, errors } of readVersionFilesFrom(BUNDLED_DIR)) {
        if (errors.length > 0) {
            // This would mean the adapter shipped a broken bundled file - a bug, not a user error.
            throw new Error(`bundled data blocks file "${file}" failed validation: ${errors.join('; ')}`);
        }
        if (byVersion.has(version)) {
            throw new Error(`bundled data blocks directory has more than one file for version "${version}" (${sources.get(version)} and ${file})`);
        }
        byVersion.set(version, readJsonFile(file));
        sources.set(version, file);
    }

    if (customDir) {
        let customFiles;
        try {
            customFiles = readVersionFilesFrom(customDir);
        } catch (e) {
            warn(`ignoring custom data blocks directory "${customDir}" because it could not be read: ${e.message}`);
            customFiles = [];
        }

        // Group by version first so a duplicate can be detected (and reported) before either
        // candidate is applied - order of files within a directory listing isn't something
        // that should silently decide the outcome.
        const byVersionInCustomDir = new Map();
        for (const entry of customFiles) {
            if (entry.errors.length > 0) {
                warn(`ignoring custom data blocks file "${entry.file}" because it failed validation: ${entry.errors.join('; ')}`);
                continue;
            }
            const list = byVersionInCustomDir.get(entry.version) || [];
            list.push(entry);
            byVersionInCustomDir.set(entry.version, list);
        }

        for (const [version, entries] of byVersionInCustomDir) {
            if (entries.length > 1) {
                const files = entries.map(e => e.file).join(', ');
                warn(`ignoring all custom data blocks files for version "${version}" - there must be only one, but found ${entries.length}: ${files}`);
                continue;
            }
            const [{ file, data }] = entries;
            byVersion.set(version, data);
            sources.set(version, file);
        }
    }

    return { byVersion, sources };
}

module.exports = { resolve, validateVersionFile, readVersionFilesFrom, BUNDLED_DIR };
