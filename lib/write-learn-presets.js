// Curated "write-learn mode" (see lib/write-learn.js) presets - built from the CONNECTED
// firmware's own definition at request time, not hardcoded field lists, so a preset automatically
// reflects whatever that firmware's JSON currently says is writable.

'use strict';

/** @typedef {import('./write-learn').WriteLearnItem} WriteLearnItem */

const PRESETS = {
    // Heizkreis B/C/D and Kuehlung A/B are both physically absent on Klaus's own installation
    // (confirmed in conversation), making every writable field in them safe to test with no real
    // heating/cooling hardware to misbehave - the ideal first batch to validate write-learn mode
    // itself against, before ever touching a field that actually controls something.
    'heizkreis-bcd-kuehlung': {
        label: 'Heizkreis B/C/D + Kühlung A/B (für Anlagen ohne diese Kreise - sicher zum Testen)',
        /** @returns {WriteLearnItem[]} */
        build(idm, version) {
            /** @type {WriteLearnItem[]} */
            const items = [];
            const seenFunctions = new Set();
            const blocks = idm.getDataBlocks(version) || [];
            for (const blockId of blocks) {
                const definition = idm.getDefinition(version, blockId) || [];
                for (const entry of definition) {
                    if (!entry.writable || !entry.statename) continue;
                    if (!/^Heizkreis-[BCD]\./.test(entry.statename) && !/^Kuehlung-[AB]\./.test(entry.statename)) continue;
                    seenFunctions.add(entry.function);
                    const isFreigabeStyle = /\.Freigabe$/.test(entry.statename);
                    items.push({
                        label: entry.statename,
                        function: entry.function,
                        length: entry.length,
                        factor: entry.factor,
                        min: entry.min,
                        max: entry.max,
                        // A Freigabe-style field may currently read something other than a plain
                        // 0/1 (see the 2.3.5 fix) - probe both explicitly rather than nudging
                        // whatever it happens to read right now. Everything else: nudge the live
                        // value by the smallest real-world unit (1 raw unit either way).
                        ...(isFreigabeStyle ? { testValues: [0, 1] } : { testDelta: entry.factor }),
                    });
                }
            }
            // Candidate: idm711100.json/idm712100.json both define Kuehlung-B.Freigabe at function
            // 70 (1 byte, factor 1) - S_H726100 defines every OTHER Kuehlung-B field but not this
            // one, and its block 08 has three still-unidentified 2-byte slots sitting right where
            // it would be (see docs/multitalent-funktionsbeschreibung.md's Live-Abgleich section).
            // Only added if this firmware doesn't already define function 70 itself.
            if (!seenFunctions.has(70)) {
                items.push({
                    label: 'Kuehlung-B.Freigabe (Kandidat, function=70 wie bei idm711100/idm712100 - in dieser Firmware noch nicht definiert)',
                    function: 70, length: 1, factor: 1, testValues: [0, 1],
                });
            }
            return items;
        },
    },
};

/**
 * @param {string} name
 * @param {{ getDataBlocks(version: string): string[]|null, getDefinition(version: string, block: string): any[]|null }} idm
 * @param {string} version
 * @returns {WriteLearnItem[]|null} null if `name` isn't a known preset
 */
function buildPreset(name, idm, version) {
    const preset = PRESETS[name];
    if (!preset) return null;
    return preset.build(idm, version);
}

function listPresets() {
    return Object.keys(PRESETS).map((name) => ({ name, label: PRESETS[name].label }));
}

module.exports = { buildPreset, listPresets };
