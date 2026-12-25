'use strict';

const { expect } = require('chai');
const idm_utils = require('./idm-utils');
const { listFields, captureBaseline, testField } = require('./read-verify');

const VERSION = 'test-fw';

/**
 * A small synthetic firmware, same spirit as write-learn.test.js's own DEFINITIONS, spread across
 * FOUR blocks so a mismatch's diff search has somewhere to look both "in its own block" and
 * "everywhere else" (Klaus, 2026-12-12: "zuerst im block checken und wenn nix gefunden dann in
 * anderen"):
 *  - block 'A': Foo.Bar (function 17, writable "setting"), Foo.Bar2 (function 18, writable, a
 *    second field in the SAME block as Foo.Bar - for the "found in its own block" case), padding,
 *    Foo.Clock (volatile - must never show up as a diff candidate).
 *  - block 'B': Foo.Baz (function 99, read-only "sensor").
 *  - block 'C': Foo.Qux (function 20, writable - lives in a DIFFERENT block from Foo.Bar).
 *  - block 'D': Foo.Other (function 21, writable - another different block).
 */
const DEFINITIONS = {
    A: [
        { statename: 'Foo.Bar', field: 'bar', description: 'Bar', length: 1, factor: 1, writable: true, function: 17, min: 0, max: 255 },
        { statename: 'Foo.Bar2', field: 'bar2', description: 'Bar2', length: 1, factor: 1, writable: true, function: 18, min: 0, max: 255 },
        { statename: '', field: 'padding', description: 'padding', length: 1, factor: 1, writable: false, function: -1 },
        { statename: 'Foo.Clock', field: 'clock', description: 'Clock', length: 1, factor: 1, writable: false, function: 50, volatile: true },
    ],
    B: [
        { statename: 'Foo.Baz', field: 'baz', description: 'Baz', length: 1, factor: 1, writable: false, function: 99 },
    ],
    C: [
        { statename: 'Foo.Qux', field: 'qux', description: 'Qux', length: 1, factor: 1, writable: true, function: 20, min: 0, max: 255 },
    ],
    D: [
        { statename: 'Foo.Other', field: 'other', description: 'Other', length: 1, factor: 1, writable: true, function: 21, min: 0, max: 255 },
    ],
};

/** @param {Record<string, any[]>} [definitions] */
function makeIdm(definitions = DEFINITIONS) {
    return {
        getDataBlocks: () => Object.keys(definitions),
        getDefinition: (version, block) => definitions[block] || null,
    };
}

function hexOf(bytes) {
    return bytes.map((b) => idm_utils.get_hex_from_byte(b < 0 ? b + 256 : b)).join('');
}

/** `fields.find(...)`, but throws instead of possibly returning undefined - every test below knows
 * exactly which label it put into DEFINITIONS, so a miss here is a bug in the test itself. */
function getField(fields, label) {
    const field = fields.find((f) => f.label === label);
    if (!field) throw new Error('test setup bug: no field labeled "' + label + '"');
    return field;
}

/** `result.investigation`, but throws instead of possibly being null - every "WITH a baseline"
 * test below only calls this once it has already set up a genuine mismatch, so a miss here is a
 * bug in the test itself, not a real possibly-null case to handle gracefully. */
function expectInvestigation(result) {
    if (!result.investigation) throw new Error('test setup bug: expected result.investigation to be set');
    return result.investigation;
}

const sinon = require('sinon');
const { createVirtualHeatpump } = require('../test/virtual-heatpump');

// One shared fake clock per test, reused by every makeFakeSession() call within it - see that
// function's own comment for why some tests create more than one session (a baseline, then an
// "after" one). @sinonjs/fake-timers refuses to install a second fake clock onto the same global
// object without restoring the first, so every virtual heat pump created in a test MUST share the
// one clock this beforeEach/afterEach pair manages, rather than each creating (and leaking) its
// own.
//
// IMPORTANT: this MUST stay declared inside the describe() block below, not at the top level of
// the file. A top-level beforeEach()/afterEach() in Mocha attaches to the implicit ROOT suite,
// which runs for EVERY test in the ENTIRE suite across every file - not just this file's own
// tests. That exact mistake briefly broke idm-session.test.js's own, unrelated sinon.useFakeTimers()
// call whenever both files ran in the same process: the root hook installed a fake clock before
// each test ran, and idm-session.test.js's own beforeEach then tried to install a second one on
// top of it, throwing "Can't install fake timers twice on the same global object."
/** @type {import('sinon').SinonFakeTimers} */
let sharedClock;

/** A fake IdmSession#scanDataBlocks() backed by a `hardware` Map<blockId, byte[]> that the test can
 * mutate between a "baseline" capture and a later "after" scan, to simulate the panel change Klaus
 * makes in between the two. A block missing from `hardware` comes back 'rejected', same as a real
 * control that doesn't answer for a given block.
 *
 * scanDataBlocks() itself is a REAL IdmSession#scanDataBlocks() call, driven end-to-end over a
 * simulated wire protocol (see test/virtual-heatpump.js) rather than a hand-rolled mock that
 * assumes its own contract - see that file's header comment for why that distinction matters: a
 * mock here could never have caught idm-session.js's own real scanDataBlocks() getting that
 * contract wrong, which is exactly what happened for most of this project's history (fixed
 * 2026-12-13). */
function makeFakeSession(hardware) {
    const vhp = createVirtualHeatpump({ version: VERSION, hardware, clock: sharedClock });
    return {
        /** @type {Array<{ blockIds: string[], opts: object|undefined }>} */
        scanDataBlocksCalls: [],
        async scanDataBlocks(blockIds, opts) {
            this.scanDataBlocksCalls.push({ blockIds, opts });
            return vhp.scanDataBlocks(blockIds, opts);
        },
    };
}

describe('read-verify mode (lib/read-verify.js)', () => {
    beforeEach(() => { sharedClock = sinon.useFakeTimers(); });
    afterEach(() => { sharedClock.restore(); });

    describe('listFields()', () => {
        it('lists every identified, non-volatile field across every block, writable and read-only alike', () => {
            const fields = listFields(makeIdm(), VERSION);
            expect(fields.map((f) => f.label).sort()).to.deep.equal(['Foo.Bar', 'Foo.Bar2', 'Foo.Baz', 'Foo.Other', 'Foo.Qux']);
        });

        it('leaves out unidentified/padding fields (no statename)', () => {
            const fields = listFields(makeIdm(), VERSION);
            expect(fields.some((f) => f.label === '')).to.be.false;
        });

        it('leaves out volatile fields - a single read-back of a self-changing value proves nothing', () => {
            const fields = listFields(makeIdm(), VERSION);
            expect(fields.some((f) => f.label === 'Foo.Clock')).to.be.false;
        });

        it('reports writable:true for a setting and writable:false for a sensor/status field', () => {
            const fields = listFields(makeIdm(), VERSION);
            expect(getField(fields, 'Foo.Bar').writable).to.be.true;
            expect(getField(fields, 'Foo.Baz').writable).to.be.false;
        });

        it('returns [] for a version idm knows no data blocks for', () => {
            const idm = { getDataBlocks: () => null, getDefinition: () => null };
            expect(listFields(idm, 'unknown-version')).to.deep.equal([]);
        });

        it('exposes a field\'s persisted confirmation (idm-protocol.js\'s markFieldConfirmed()) as persistedConfirmation, null when there is none', () => {
            const definitions = {
                A: [
                    { statename: 'Foo.Bar', field: 'bar', length: 1, factor: 1, writable: true, function: 17 },
                    { statename: 'Foo.Bar2', field: 'bar2', length: 1, factor: 1, writable: true, function: 18, confirmed: { status: 'confirmed', at: '2026-12-25T00:00:00.000Z' } },
                ],
            };
            const fields = listFields(makeIdm(definitions), VERSION);
            expect(getField(fields, 'Foo.Bar').persistedConfirmation).to.be.null;
            expect(getField(fields, 'Foo.Bar2').persistedConfirmation).to.deep.equal({ status: 'confirmed', at: '2026-12-25T00:00:00.000Z' });
        });
    });

    describe('captureBaseline()', () => {
        it('scans EVERY known block, not just the field\'s own - needed later to search "everywhere else"', async () => {
            const hardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            await captureBaseline(session, makeIdm(), VERSION, field);

            expect(session.scanDataBlocksCalls).to.deep.equal([{ blockIds: ['A', 'B', 'C', 'D'], opts: { quiet: true } }]);
        });

        it('decodes the field\'s own current value, applying its factor', async () => {
            const definitions = { A: [{ statename: 'Foo.Temp', field: 'temp', length: 1, factor: 0.1, writable: true, function: 5, min: -20, max: 50 }] };
            const hardware = new Map([['A', [215]]]);
            const session = makeFakeSession(hardware);
            const field = listFields(makeIdm(definitions), VERSION)[0];

            const result = await captureBaseline(session, makeIdm(definitions), VERSION, field);

            expect(result.raw).to.equal(215);
            expect(result.value).to.be.closeTo(21.5, 1e-9);
            expect(result.scanOutcome).to.equal('ok');
        });

        it('returns a snapshot with the raw hex of every block that answered ok, keyed by block id', async () => {
            const hardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]]]); // 'D' deliberately missing
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await captureBaseline(session, makeIdm(), VERSION, field);

            expect(result.snapshot).to.deep.equal({ A: hexOf([5, 1, 0, 0]), B: hexOf([7]), C: hexOf([9]) });
        });

        it('reports scanOutcome "error" (and a null value) when the field\'s own block never answered', async () => {
            const hardware = new Map([['B', [7]], ['C', [9]], ['D', [11]]]); // 'A' deliberately missing
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await captureBaseline(session, makeIdm(), VERSION, field);

            expect(result).to.include({ value: null, raw: null, rawHex: null, scanOutcome: 'error' });
        });
    });

    describe('testField()', () => {
        it('reports matches:true and no investigation when the decoded value equals what was entered', async () => {
            const hardware = new Map([['A', [99, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await testField(session, makeIdm(), VERSION, field, { enteredValue: 99, baselineSnapshot: null });

            expect(result.matches).to.be.true;
            expect(result.value).to.equal(99);
            expect(result.investigation).to.be.null;
        });

        it('tolerates float noise from the field\'s own factor instead of demanding exact equality', async () => {
            const definitions = { A: [{ statename: 'Foo.Temp', field: 'temp', length: 1, factor: 0.1, writable: true, function: 5, min: -20, max: 50 }] };
            const hardware = new Map([['A', [215]]]); // 215 * 0.1 = 21.500000000000004 in JS float math
            const session = makeFakeSession(hardware);
            const field = listFields(makeIdm(definitions), VERSION)[0];

            const result = await testField(session, makeIdm(definitions), VERSION, field, { enteredValue: 21.5, baselineSnapshot: null });

            expect(result.matches).to.be.true;
        });

        it('without a baseline, a mismatch is reported with no investigation at all - nothing to diff against', async () => {
            const hardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await testField(session, makeIdm(), VERSION, field, { enteredValue: 99, baselineSnapshot: null });

            expect(result.matches).to.be.false;
            expect(result.value).to.equal(5);
            expect(result.investigation).to.be.null;
        });

        it('reports scanOutcome/matches:false/investigation:null (no diff attempted) when the field\'s own block doesn\'t answer', async () => {
            const hardware = new Map([['B', [7]], ['C', [9]], ['D', [11]]]); // 'A' missing
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await testField(session, makeIdm(), VERSION, field, { enteredValue: 99, baselineSnapshot: { A: hexOf([5, 1, 0, 0]) } });

            expect(result.scanOutcome).to.equal('error');
            expect(result.matches).to.be.false;
            expect(result.investigation).to.be.null;
        });

        describe('a mismatch WITH a baseline - searches for where the change actually landed', () => {
            it('finds it in the field\'s OWN block first, without ever looking elsewhere', async () => {
                const idm = makeIdm();
                const baselineHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const baselineSession = makeFakeSession(baselineHardware);
                const field = getField(listFields(idm, VERSION), 'Foo.Bar');
                const baseline = await captureBaseline(baselineSession, idm, VERSION, field);

                // Foo.Bar (the field under test) stays at 5 - a mismatch against enteredValue=99 -
                // but Foo.Bar2, right next to it in the SAME block, changed to 99 instead.
                const afterHardware = new Map([['A', [5, 99, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const afterSession = makeFakeSession(afterHardware);

                const result = await testField(afterSession, idm, VERSION, field, { enteredValue: 99, baselineSnapshot: baseline.snapshot });

                expect(result.matches).to.be.false;
                expect(expectInvestigation(result).outcome).to.equal('found');
                expect(expectInvestigation(result).searchedElsewhere).to.be.false;
                expect(expectInvestigation(result).candidates).to.have.lengthOf(1);
                expect(expectInvestigation(result).candidates[0]).to.include({ block: 'A', func: 18, label: 'Foo.Bar2' });
                // Only block A (the field's own) was ever diffed - no need to look anywhere else.
                expect(afterSession.scanDataBlocksCalls).to.have.lengthOf(1);
            });

            it('searches every OTHER block only once nothing turns up in the field\'s own block', async () => {
                const idm = makeIdm();
                const baselineHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const baselineSession = makeFakeSession(baselineHardware);
                const field = getField(listFields(idm, VERSION), 'Foo.Bar');
                const baseline = await captureBaseline(baselineSession, idm, VERSION, field);

                // Nothing in block A changed (Foo.Bar stays 5, Foo.Bar2 stays 1) - but Foo.Other, in
                // block D, changed to 99.
                const afterHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [99]]]);
                const afterSession = makeFakeSession(afterHardware);

                const result = await testField(afterSession, idm, VERSION, field, { enteredValue: 99, baselineSnapshot: baseline.snapshot });

                expect(expectInvestigation(result).outcome).to.equal('found');
                expect(expectInvestigation(result).searchedElsewhere).to.be.true;
                expect(expectInvestigation(result).candidates).to.have.lengthOf(1);
                expect(expectInvestigation(result).candidates[0]).to.include({ block: 'D', func: 21, label: 'Foo.Other' });
            });

            it('reports "ambiguous" with every candidate when more than one changed field matches', async () => {
                const idm = makeIdm();
                const baselineHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const baselineSession = makeFakeSession(baselineHardware);
                const field = getField(listFields(idm, VERSION), 'Foo.Bar');
                const baseline = await captureBaseline(baselineSession, idm, VERSION, field);

                // BOTH Foo.Qux (block C) and Foo.Other (block D) happen to land on 99.
                const afterHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [99]], ['D', [99]]]);
                const afterSession = makeFakeSession(afterHardware);

                const result = await testField(afterSession, idm, VERSION, field, { enteredValue: 99, baselineSnapshot: baseline.snapshot });

                expect(expectInvestigation(result).outcome).to.equal('ambiguous');
                expect(expectInvestigation(result).candidates.map((c) => c.block).sort()).to.deep.equal(['C', 'D']);
            });

            it('reports "not-found" when nothing anywhere changed to the expected value', async () => {
                const idm = makeIdm();
                const baselineHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const baselineSession = makeFakeSession(baselineHardware);
                const field = getField(listFields(idm, VERSION), 'Foo.Bar');
                const baseline = await captureBaseline(baselineSession, idm, VERSION, field);

                // Nothing at all changed anywhere.
                const afterHardware = new Map(baselineHardware);
                const afterSession = makeFakeSession(afterHardware);

                const result = await testField(afterSession, idm, VERSION, field, { enteredValue: 99, baselineSnapshot: baseline.snapshot });

                expect(expectInvestigation(result).outcome).to.equal('not-found');
                expect(expectInvestigation(result).candidates).to.deep.equal([]);
            });

            it('never treats a volatile field\'s own change as a candidate, even if it happens to match', async () => {
                const idm = makeIdm();
                const baselineHardware = new Map([['A', [5, 1, 0, 0]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const baselineSession = makeFakeSession(baselineHardware);
                const field = getField(listFields(idm, VERSION), 'Foo.Bar');
                const baseline = await captureBaseline(baselineSession, idm, VERSION, field);

                // Only Foo.Clock (volatile, function 50) changed, and it happens to now read 99 -
                // purely coincidental background ticking, must NOT be reported as a find.
                const afterHardware = new Map([['A', [5, 1, 0, 99]], ['B', [7]], ['C', [9]], ['D', [11]]]);
                const afterSession = makeFakeSession(afterHardware);

                const result = await testField(afterSession, idm, VERSION, field, { enteredValue: 99, baselineSnapshot: baseline.snapshot });

                expect(expectInvestigation(result).outcome).to.equal('not-found');
            });
        });
    });
});
