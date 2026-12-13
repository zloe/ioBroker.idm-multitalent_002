const { expect } = require('chai');
const IdmProtocol = require('./idm-protocol');
const { buildPreset, listPresets } = require('./write-learn-presets');

/** @typedef {import('./write-learn').WriteLearnItem} WriteLearnItem */

/** Narrows buildPreset()'s WriteLearnItem[]|null return for the type checker - every call below
 * is for a preset name known to exist, so a null here is itself a test failure, not a valid case.
 * @param {WriteLearnItem[]|null} items
 * @returns {WriteLearnItem[]}
 */
function mustBuild(items) {
    expect(items, 'expected a known preset to build a non-null item list').to.not.be.null;
    return /** @type {WriteLearnItem[]} */ (items);
}

// Builds both presets against the REAL bundled firmware definitions (not a synthetic/fake idm),
// unlike write-learn.test.js (which exercises runWriteLearnTest() itself against a tiny fake
// firmware). This file is the one place that would catch a preset's own filter logic silently
// matching nothing, or matching the wrong fields, against the actual data it runs on in
// production - exactly the kind of mistake the 2.3.6 changelog entry (an unconfirmed "candidate"
// field almost shipped in "heizkreis-bcd-kuehlung") came from.
describe('write-learn-presets', () => {
    /** @type {IdmProtocol} */
    let idm;

    before(() => {
        idm = new IdmProtocol();
        idm.initialize();
    });

    describe('listPresets()', () => {
        it('lists every preset with a name and a label', () => {
            const presets = listPresets();
            expect(presets.length).to.be.at.least(2);
            for (const p of presets) {
                expect(p.name).to.be.a('string').that.is.not.empty;
                expect(p.label).to.be.a('string').that.is.not.empty;
            }
        });
    });

    describe('buildPreset()', () => {
        it('returns null for an unknown preset name', () => {
            expect(buildPreset('does-not-exist', idm, 'S_H726100')).to.be.null;
        });

        describe('"heizkreis-bcd-kuehlung"', () => {
            it('only ever includes writable Heizkreis-B/C/D fields, on real S_H726100 data', () => {
                const items = mustBuild(buildPreset('heizkreis-bcd-kuehlung', idm, 'S_H726100'));
                expect(items.length).to.be.at.least(1);
                for (const item of items) {
                    expect(item.label).to.match(/^Heizkreis-[BCD]\./);
                    expect(item.function).to.be.a('number').that.is.not.equal(-1);
                }
            });

            it('never includes a read-only field such as Heizkreis-C.Schnellabsenkung (the 2.3.6 near-miss)', () => {
                const items = mustBuild(buildPreset('heizkreis-bcd-kuehlung', idm, 'S_H726100'));
                expect(items.some((i) => i.function === 70)).to.be.false;
                expect(items.some((i) => i.label === 'Heizkreis-C.Schnellabsenkung')).to.be.false;
            });

            it('no longer includes Kuehlung-A/B - split into its own "kuehlung-ab" preset (2026-12-13, see its own comment)', () => {
                const items = mustBuild(buildPreset('heizkreis-bcd-kuehlung', idm, 'S_H726100'));
                expect(items.some((i) => i.label.startsWith('Kuehlung-'))).to.be.false;
            });
        });

        describe('"kuehlung-ab"', () => {
            it('only ever includes writable Kuehlung-A/B fields, on real S_H726100 data', () => {
                const items = mustBuild(buildPreset('kuehlung-ab', idm, 'S_H726100'));
                expect(items.length).to.be.at.least(1);
                for (const item of items) {
                    expect(item.label).to.match(/^Kuehlung-[AB]\./);
                    expect(item.function).to.be.a('number').that.is.not.equal(-1);
                }
            });
        });

        describe('"raumeinfluss-auf-bcd"', () => {
            it('includes exactly Heizkreis-B/C/D.RaumeinflussAuf with their confirmed function ids, on real S_H726100 data', () => {
                const items = mustBuild(buildPreset('raumeinfluss-auf-bcd', idm, 'S_H726100'));
                const byLabel = Object.fromEntries(items.map((i) => [i.label, i]));
                expect(Object.keys(byLabel).sort()).to.deep.equal([
                    'Heizkreis-B.RaumeinflussAuf',
                    'Heizkreis-C.RaumeinflussAuf',
                    'Heizkreis-D.RaumeinflussAuf',
                ]);
                expect(byLabel['Heizkreis-B.RaumeinflussAuf'].function).to.equal(34);
                expect(byLabel['Heizkreis-C.RaumeinflussAuf'].function).to.equal(76);
                expect(byLabel['Heizkreis-D.RaumeinflussAuf'].function).to.equal(77);
                for (const item of items) {
                    expect(item.length).to.equal(1);
                    expect(item.min).to.equal(0);
                    expect(item.max).to.equal(3);
                    expect(item.testDelta).to.equal(1);
                }
            });

            it('deliberately leaves out Heizkreis-A.RaumeinflussAuf - already confirmed by reading alone, and A is real hardware', () => {
                const items = mustBuild(buildPreset('raumeinfluss-auf-bcd', idm, 'S_H726100'));
                expect(items.some((i) => i.label === 'Heizkreis-A.RaumeinflussAuf')).to.be.false;
            });
        });

        describe('"heizkreis-a-remaining"', () => {
            it('includes exactly the four Heizkreis-A fields not yet confirmed any other way, on real S_H726100 data', () => {
                const items = mustBuild(buildPreset('heizkreis-a-remaining', idm, 'S_H726100'));
                const byLabel = Object.fromEntries(items.map((i) => [i.label, i]));
                expect(Object.keys(byLabel).sort()).to.deep.equal([
                    'Heizkreis-A.Konstanttemperatur',
                    'Heizkreis-A.Maximaltemperatur',
                    'Heizkreis-A.Minimaltemperatur',
                    'Heizkreis-A.RaumeinflussVon',
                ]);
                expect(byLabel['Heizkreis-A.Maximaltemperatur'].function).to.equal(14);
                expect(byLabel['Heizkreis-A.Minimaltemperatur'].function).to.equal(26);
                expect(byLabel['Heizkreis-A.Konstanttemperatur'].function).to.equal(58);
                expect(byLabel['Heizkreis-A.RaumeinflussVon'].function).to.equal(31);
                for (const item of items) {
                    expect(item.testDelta).to.equal(item.factor);
                }
            });

            it('leaves out the Heizkreis-A fields already confirmed by script usage or by reading alone', () => {
                const items = mustBuild(buildPreset('heizkreis-a-remaining', idm, 'S_H726100'));
                const labels = items.map((i) => i.label);
                for (const alreadyConfirmed of [
                    'Heizkreis-A.Betriebsart', 'Heizkreis-A.Nenntemperatur', 'Heizkreis-A.Spartemperatur',
                    'Heizkreis-A.Raumeinfluss', 'Heizkreis-A.AnteilRaumeinfluss',
                ]) {
                    expect(labels).to.not.include(alreadyConfirmed);
                }
            });
        });
    });
});
