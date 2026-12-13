// Curated "write-learn mode" (see lib/write-learn.js) presets - built from the CONNECTED
// firmware's own definition at request time, not hardcoded field lists, so a preset automatically
// reflects whatever that firmware's JSON currently says is writable.

'use strict';

/** @typedef {import('./write-learn').WriteLearnItem} WriteLearnItem */

const PRESETS = {
    // Heizkreis B/C/D is physically absent on Klaus's own installation (confirmed in
    // conversation), making every writable field in it safe to test with no real heating hardware
    // to misbehave - the ideal first batch to validate write-learn mode itself against, before
    // ever touching a field that actually controls something.
    //
    // Kuehlung A/B used to be included here too (hence the name), on the same "physically absent,
    // so safe" reasoning - 2026-12-13's actual run on real S_H726100 hardware disproved that
    // assumption: testing Kuehlung-A.Freigabe produced an "unknown-collision" that failed to
    // restore, landing on the REAL, in-use Heizung.SchichttrennplatteVorhanden field in a
    // different block (03) entirely - not harmless at all. See the now-separate 'kuehlung-ab'
    // preset below for the full story and why it is no longer bundled in with this one.
    'heizkreis-bcd-kuehlung': {
        label: 'Heizkreis B/C/D (für Anlagen ohne diese Kreise - sicher zum Testen)',
        /** @returns {WriteLearnItem[]} */
        build(idm, version) {
            /** @type {WriteLearnItem[]} */
            const items = [];
            const blocks = idm.getDataBlocks(version) || [];
            for (const blockId of blocks) {
                const definition = idm.getDefinition(version, blockId) || [];
                for (const entry of definition) {
                    if (!entry.writable || !entry.statename) continue;
                    if (!/^Heizkreis-[BCD]\./.test(entry.statename)) continue;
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
            // No "candidate" (not-yet-defined function id) item here anymore - a previous version
            // of this preset added Kuehlung-B.Freigabe as one, at function 70, reasoning that
            // idm711100.json/idm712100.json both define it there and S_H726100 defines every OTHER
            // Kuehlung-B field but not that one. Checking against makki's own original reference
            // documents (idm712-datatype.txt, idm750_Datatypes.xlsx - both re-shared by Klaus)
            // disproved this: function 70 is NOT free on the firmware generation that matters here
            // (S_H726100, and also idm750100/EVR752101) - it is already defined there as
            // "Heizkreis-C.Schnellabsenkung" (part of a clean, sequential 68-101 block that
            // generation uses for its whole Heizkreis-C/D extension). (A once-held follow-on belief
            // that this generation therefore defines NO Kuehlung fields anywhere at all was itself
            // later disproved by live differential scans - see 'kuehlung-ab' below; S_H726100.json
            // does define Kuehlung-A/B, just apparently with a byte-offset bug.) The bug that let
            // this happen: the old code only recorded a function id as "seen" if it belonged to a
            // WRITABLE field inside this preset's own Heizkreis-B/C/D / Kuehlung-A/B scope -
            // Heizkreis-C.Schnellabsenkung is read-only, so it slipped past that check entirely. Had
            // this run, "function 70" would have silently been tested (and restored) under the
            // wrong label, a mismatch write-learn.js's own findDefined() would actually have caught
            // as "defined", not "candidate" - so no restore risk, but a thoroughly misleading
            // report. A future candidate, if a genuinely still-unidentified field is ever found,
            // must be checked against EVERY function id this firmware defines ANYWHERE (any block,
            // any field, writable or not) - not just this preset's own narrow matched scope -
            // exactly mirroring write-learn.js's own findDefined().
            return items;
        },
    },

    // Split out of 'heizkreis-bcd-kuehlung' above after 2026-12-13's run on real S_H726100
    // hardware showed Kuehlung A/B are NOT side-effect-free to test, unlike Heizkreis B/C/D:
    // testing Kuehlung-A.Freigabe (function 45) produced an "unknown-collision" at
    // Heizung.SchichttrennplatteVorhanden (block 03, function 55) - a REAL, in-use field on
    // Klaus' installation - that failed to restore (that field isn't modeled as writable, so
    // write-learn has no way to write it back). Klaus manually confirmed afterwards that
    // Schichttrennplatte itself was unaffected in practice, so no lasting harm this time, but the
    // mechanism clearly isn't isolated to Kuehlung's own, otherwise-unused byte range the way
    // Heizkreis B/C/D's is.
    //
    // A likely cause, found by comparing against idm711100.json/idm712100.json (same function ids
    // 45/46/47/49/61/68/69 for the same fields in all three files - the ids themselves check out):
    // S_H726100's block 08 has an extra, never-identified padding byte at offset 3 that the other
    // two don't have, shifting every Kuehlung-A/B field from Raumtemperatur-A onward by exactly
    // +1 byte relative to them. Left unconfirmed and unfixed for now rather than guessed at,
    // because a) the 2026-12-13 run tested every Kuehlung-A field back-to-back in one go, so once
    // the first item's restore failed, every later item's result could just be cascading fallout
    // from that already-broken state rather than an independent measurement, and b) Klaus' own
    // heat pump cannot actually cool at all despite "Kühlen" being a selectable Betriebsart, and
    // Kuehlung's settings don't show up on his panel anywhere he could find - so there is no live
    // reference to confirm a fix against until a real differential-scan session, planned for
    // summer when heating isn't needed and an accidental side effect matters less.
    'kuehlung-ab': {
        label: 'Kühlung A/B (VORSICHT: hat am 13.12.2026 Heizung.SchichttrennplatteVorhanden mitgerissen - nur im Sommer testen)',
        /** @returns {WriteLearnItem[]} */
        build(idm, version) {
            /** @type {WriteLearnItem[]} */
            const items = [];
            const blocks = idm.getDataBlocks(version) || [];
            for (const blockId of blocks) {
                const definition = idm.getDefinition(version, blockId) || [];
                for (const entry of definition) {
                    if (!entry.writable || !entry.statename) continue;
                    if (!/^Kuehlung-[AB]\./.test(entry.statename)) continue;
                    const isFreigabeStyle = /\.Freigabe$/.test(entry.statename);
                    items.push({
                        label: entry.statename,
                        function: entry.function,
                        length: entry.length,
                        factor: entry.factor,
                        min: entry.min,
                        max: entry.max,
                        ...(isFreigabeStyle ? { testValues: [0, 1] } : { testDelta: entry.factor }),
                    });
                }
            }
            return items;
        },
    },

    // Heizkreis-B/C/D.RaumeinflussAuf (see docs/multitalent-funktionsbeschreibung.md's
    // "Raumeinfluss von / Raumeinfluss auf" section, Dezember 2026): live differential block
    // scans against Klaus' own heat pump confirmed the correct BYTE position for all three, but
    // only the read side - a write addresses a register purely by its "function" id, independent
    // of that byte position, and these three function ids (34, 76, 77) have never actually been
    // exercised as a write before (the fields were writable:false this whole time). Deliberately
    // its own preset rather than folded into "heizkreis-bcd-kuehlung" above: that one only ever
    // picks up fields the firmware's own definition already marks writable, and these three are
    // still writable:false on purpose, pending exactly this confirmation. Same safety rationale
    // as above still applies (Heizkreis B/C/D are physically absent on Klaus' own installation),
    // which is also why Heizkreis-A.RaumeinflussAuf (function 33, already confirmed correct by
    // reading alone) is deliberately left out here - A is Klaus' real, physically installed
    // circuit, and there is no need to write-test what reading already settled.
    'raumeinfluss-auf-bcd': {
        label: 'Raumeinfluss auf (Heizkreis B/C/D) - Byte-Position bestätigt, Schreibpfad noch offen',
        /** @returns {WriteLearnItem[]} */
        build(idm, version) {
            /** @type {WriteLearnItem[]} */
            const items = [];
            const blocks = idm.getDataBlocks(version) || [];
            for (const blockId of blocks) {
                const definition = idm.getDefinition(version, blockId) || [];
                for (const entry of definition) {
                    if (!entry.statename || !/^Heizkreis-[BCD]\.RaumeinflussAuf$/.test(entry.statename)) continue;
                    items.push({
                        label: entry.statename,
                        function: entry.function,
                        length: entry.length,
                        factor: entry.factor,
                        // Not read from entry.min/max - the field is writable:false on purpose, so
                        // the definition itself carries no min/max yet. 0-3 is the confirmed
                        // "A/B/C/D, zweite Option, Kombi, kein Einfluss" enum shared by this and
                        // Heizkreis-A/B.RaumeinflussAuf (see the Funktionsbeschreibung section above).
                        min: 0,
                        max: 3,
                        testDelta: entry.factor,
                    });
                }
            }
            return items;
        },
    },

    // Heizkreis-A is Klaus' real, physically installed circuit - unlike B/C/D/Kuehlung-A/B above,
    // it is live year-round, so this preset is deliberately scoped to only the subset of its
    // writable fields that are neither already write-learn-confirmed nor confirmed by real-world
    // script usage (see lib/datablocks/confirmed/S_H726100.json): Betriebsart, Nenntemperatur,
    // Spartemperatur, Raumeinfluss and AnteilRaumeinfluss are all already confirmed one way or
    // another and deliberately left out here, so this preset only ever touches the handful of
    // fields that genuinely still need it (2026-12-13: Maximaltemperatur, Minimaltemperatur,
    // Konstanttemperatur, RaumeinflussVon). As with raumeinfluss-auf-bcd, an explicit statename
    // list rather than a prefix match - a plain "every writable Heizkreis-A field" filter would
    // silently re-test fields that don't need it the moment a new one is confirmed elsewhere,
    // instead of just needing this list trimmed.
    'heizkreis-a-remaining': {
        label: 'Heizkreis A - restliche unbestätigte Felder (ECHTER, aktiver Heizkreis - mit Bedacht einsetzen)',
        /** @returns {WriteLearnItem[]} */
        build(idm, version) {
            /** @type {WriteLearnItem[]} */
            const items = [];
            const targets = new Set([
                'Heizkreis-A.Maximaltemperatur',
                'Heizkreis-A.Minimaltemperatur',
                'Heizkreis-A.Konstanttemperatur',
                'Heizkreis-A.RaumeinflussVon',
            ]);
            const blocks = idm.getDataBlocks(version) || [];
            for (const blockId of blocks) {
                const definition = idm.getDefinition(version, blockId) || [];
                for (const entry of definition) {
                    if (!entry.writable || !entry.statename) continue;
                    if (!targets.has(entry.statename)) continue;
                    items.push({
                        label: entry.statename,
                        function: entry.function,
                        length: entry.length,
                        factor: entry.factor,
                        min: entry.min,
                        max: entry.max,
                        testDelta: entry.factor,
                    });
                }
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
