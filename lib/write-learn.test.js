const { expect } = require('chai');
const idm_utils = require('./idm-utils');
const { runWriteLearnTest } = require('./write-learn');
const { createVirtualHeatpump } = require('../test/virtual-heatpump');

// Every virtual heat pump created by makeFakeSession() below is tracked here and disposed (its
// fake clock restored) after each test - no test in this file creates more than one, so unlike
// read-verify.test.js's shared-clock arrangement, each just owns and tears down its own.
/** @type {Array<{ dispose: () => void }>} */
const activeHeatpumps = [];
afterEach(() => {
    while (activeHeatpumps.length) activeHeatpumps.pop().dispose();
});

const VERSION = 'test-fw';

/**
 * A tiny two-block synthetic firmware:
 *  - block 'A': Foo.Bar (function 17, 2 bytes, offset 0), then 2 bytes of unidentified padding.
 *  - block 'B': Foo.Baz (function 99, 1 byte, offset 0).
 * function 17 is the one every test writes to; whether it behaves exactly as this definition
 * claims (or secretly also/instead affects something else) is controlled per-test via the fake
 * session's "hardware" wiring, below - that disagreement is exactly what write-learn mode exists
 * to catch.
 */
const DEFINITIONS = {
    A: [
        { statename: 'Foo.Bar', field: 'bar', description: 'Bar', length: 2, factor: 1, writable: true, function: 17, min: 0, max: 100 },
        { statename: '', field: 'padding', description: 'padding', length: 2, factor: 1, writable: false, function: -1 },
    ],
    B: [
        { statename: 'Foo.Baz', field: 'baz', description: 'Baz', length: 1, factor: 1, writable: true, function: 99 },
    ],
};

function makeIdm(definitions = DEFINITIONS) {
    return {
        getDataBlocks: () => Object.keys(definitions),
        getDefinition: (version, block) => definitions[block] || null,
        create_set_value_message: (valueId, value, size, factor) => ({ valueId, value, size, factor }),
    };
}

/** Bytes-per-block "hardware" state, as an array of byte values, rendered to/from hex. */
function hexOf(bytes) {
    return bytes.map((b) => idm_utils.get_hex_from_byte(b < 0 ? b + 256 : b)).join('');
}

/**
 * A fake session standing in for IdmSession: scanDataBlocks()/enqueueWrite()/hasPendingWrite().
 * `hardware` maps a block id to its current byte array. `effects` maps a function id to a list of
 * { block, offset (byte index), length } positions a write to that function ACTUALLY changes -
 * this is independent of DEFINITIONS above, so a test can simulate a write landing somewhere the
 * adapter's own JSON doesn't expect.
 *
 * scanDataBlocks() itself is a REAL IdmSession#scanDataBlocks() call, driven end-to-end over a
 * simulated wire protocol (see test/virtual-heatpump.js) rather than a hand-rolled mock that
 * assumes its own contract - see that file's header comment for why that distinction matters: a
 * mock here could never have caught idm-session.js's own real scanDataBlocks() getting that
 * contract wrong, which is exactly what happened for most of this project's history (fixed
 * 2026-12-13). enqueueWrite()/hasPendingWrite()/cancelPendingWrite() stay lightweight, synchronous
 * fakes - write-learn.js's write path never touches field-diff.js's decodeFields() (the
 * header-stripping bug was entirely in the scan/read path), so simulating THEIR wire exchange too
 * would add real complexity for no corresponding gain here.
 */
function makeFakeSession(hardware, effects, opts = {}) {
    let pendingPolls = opts.pendingPollsPerWrite || 0;
    const vhp = createVirtualHeatpump({ version: VERSION, hardware });
    activeHeatpumps.push(vhp);
    return {
        /** @type {any[]} */
        writesSent: [],
        pollCalls: 0,
        enqueueWrite(message) {
            this.writesSent.push(message);
            pendingPolls = opts.pendingPollsPerWrite || 0;
            const targets = effects[message.valueId] || [];
            for (const t of targets) {
                const bytes = hardware.get(t.block);
                const raw = message.value / message.factor;
                if (t.length === 1) {
                    bytes[t.offset] = Math.round(raw) & 0xff;
                } else {
                    const v = Math.round(raw) & 0xffff;
                    bytes[t.offset] = v & 0xff;
                    bytes[t.offset + 1] = (v >> 8) & 0xff;
                }
            }
        },
        hasPendingWrite() {
            this.pollCalls++;
            if (pendingPolls > 0) { pendingPolls--; return true; }
            return false;
        },
        /** @type {any[]} */
        cancelPendingWriteCalls: [],
        cancelPendingWrite() {
            // Mirrors IdmSession#cancelPendingWrite()'s return value: true means "confirmed never
            // sent, safely discarded". This fake applies a write's effects synchronously in
            // enqueueWrite() above rather than modeling a real on-the-wire-or-not distinction, so a
            // test that needs the "may already have been sent" (false) branch sets
            // opts.cancelPendingWriteReturns explicitly.
            this.cancelPendingWriteCalls.push(true);
            return opts.cancelPendingWriteReturns !== undefined ? opts.cancelPendingWriteReturns : true;
        },
        /** @type {Array<{ blockIds: string[], opts: object|undefined }>} */
        scanDataBlocksCalls: [],
        async scanDataBlocks(blockIds, scanOpts) {
            this.scanDataBlocksCalls.push({ blockIds, opts: scanOpts });
            return vhp.scanDataBlocks(blockIds, scanOpts);
        },
        /** Advances the virtual heat pump's own (fake) clock far enough to let any in-flight
         * scanDataBlocks() call settle, without awaiting runWriteLearnTest()'s own overall
         * promise - for a test that needs to assert on a run's state while it is GENUINELY,
         * intentionally still paused elsewhere (e.g. inside an unresolved onNeedsConfirmation()),
         * where a real IdmSession needs actual (simulated) time to pass to get there, unlike the
         * one-microtask-hop timing the old hand-rolled scanDataBlocks() mock happened to have. */
        async settleScans() {
            for (let i = 0; i < 20; i++) {
                vhp.clock.tick(2000);
                await Promise.resolve();
            }
        },
    };
}

const instantOpts = { sleep: () => Promise.resolve(), settleMarginMs: 0, pendingWritePollMs: 0 };

describe('write-learn', () => {
    describe('runWriteLearnTest()', () => {
        it('reports "confirmed" when only the intended field changes, and restores it', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(results).to.have.lengthOf(1);
            expect(results[0].outcome).to.equal('ok');
            expect(results[0].tests).to.have.lengthOf(1);
            expect(results[0].tests[0].outcome).to.equal('confirmed');
            expect(results[0].tests[0].restored).to.be.true;
            expect(hardware.get('A')).to.deep.equal([5, 0, 0, 0]); // back to its original value
        });

        it('reports valueBefore/valueAfter for the tested field itself, read directly from its own declared position', async () => {
            // Klaus, 2026-12-13: "und in der Tabelle wäre es noch cool wenn die infos wie wert vor
            // test, test wert und wert nach test angezeigt werden" - these two fields exist
            // specifically so the before/after values survive into the final report/table, not just
            // the transient live onTestStart callback.
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            const test = results[0].tests[0];
            expect(test.valueBefore).to.equal(5);
            expect(test.valueAfter).to.equal(6);
        });

        it('reports valueAfter equal to valueBefore when the write has no effect at all', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware, {}); // no wiring at all for function 17
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            const test = results[0].tests[0];
            expect(test.outcome).to.equal('no-effect');
            expect(test.valueBefore).to.equal(5);
            expect(test.valueAfter).to.equal(5);
        });

        it('still reports the tested field\'s own correct, unchanged valueBefore/valueAfter even when the write actually landed on an unrelated unknown byte range ("unknown-collision")', async () => {
            // The write to function 17 is wired to land on the padding bytes (offset 2-3, function
            // -1 - not a real, addressable target) instead of its own declared offset 0-1. Foo.Bar's
            // own position never changes, so `changes` won't contain an entry for it at all - exactly
            // the case valueBefore/valueAfter is read directly from afterWrite for, rather than ever
            // being derived from `changes`.
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 2, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            const test = results[0].tests[0];
            expect(test.outcome).to.equal('unknown-collision');
            expect(test.valueBefore).to.equal(5);
            expect(test.valueAfter).to.equal(5);
        });

        it('passes quiet:true to every scanDataBlocks() call - this runs it several times per field, which at the session\'s normal per-block info logging would flood the log', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(session.scanDataBlocksCalls.length).to.be.greaterThan(0);
            session.scanDataBlocksCalls.forEach((c) => expect(c.opts).to.deep.equal({ quiet: true }));
        });

        it('reports "no-effect" when the write changes nothing anywhere', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware, {}); // no wiring at all for function 17
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(results[0].tests[0].outcome).to.equal('no-effect');
            expect(results[0].tests[0].changes).to.deep.equal([]);
        });

        it('reports "collision" (fully restored) when the write ALSO changes a different field, but to the same value', async () => {
            // Models func 17 really being a single physical register that two different JSON
            // entries (Foo.Bar in block A, Foo.Baz in block B) both happen to expose - both start
            // equal, so writing-then-restoring via the one shared function id cleanly undoes both.
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [5]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }, { block: 'B', offset: 0, length: 1 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            const test = results[0].tests[0];
            expect(test.outcome).to.equal('collision');
            expect(test.restored).to.be.true;
            expect(test.changes.map((c) => c.label).sort()).to.deep.equal(['Foo.Bar', 'Foo.Baz']);
            expect(hardware.get('A')).to.deep.equal([5, 0, 0, 0]);
            expect(hardware.get('B')).to.deep.equal([5]);
        });

        it('downgrades to "restore-mismatch" when restoring the intended field does not undo the collateral change', async () => {
            // function 17 is believed (per DEFINITIONS) to be Foo.Bar, but actually only affects
            // Foo.Baz, which started at an UNRELATED value (7) - writing Foo.Bar's own old value
            // (5) back through the same function id cannot coincidentally restore Foo.Baz to 7.
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'B', offset: 0, length: 1 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            const test = results[0].tests[0];
            expect(test.outcome).to.equal('restore-mismatch');
            expect(test.restored).to.be.false;
            const restoreChanges = test.restoreChanges || [];
            expect(restoreChanges).to.have.lengthOf(1);
            expect(restoreChanges[0].label).to.equal('Foo.Baz');
        });

        it('stops trying further testValues for an item once something needs manual attention', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }, { block: 'B', offset: 0, length: 1 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6, 7, 8] }], instantOpts);

            expect(results[0].tests).to.have.lengthOf(1); // did not go on to try 7 and 8
        });

        it('computes an auto testDelta from the live value, clamped to stay within max', async () => {
            const hardware = new Map([['A', [100, 0, 0, 0]], ['B', [7]]]); // already at Foo.Bar's max (100)
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 1, min: 0, max: 100 }], instantOpts);

            // +1 would exceed max (100), so it must have tried -1 (99) instead
            expect(results[0].tests[0].testValue).to.equal(99);
            expect(results[0].tests[0].outcome).to.equal('confirmed');
            expect(hardware.get('A')).to.deep.equal([100, 0, 0, 0]);
            expect(results[0].tests).to.have.lengthOf(1); // no opposite-direction retry - not needed, it was already confirmed
        });

        it('retries once with the opposite delta direction when the lone testDelta probe reports "no-effect", before giving up', async () => {
            // function 17 is wired to nothing at all here - every test value should show
            // "no-effect", whichever direction is tried first.
            const hardware = new Map([['A', [50, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware, {});
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 10 }], instantOpts);

            expect(results[0].tests).to.have.lengthOf(2);
            expect(results[0].tests[0].testValue).to.equal(60); // current (50) + delta, tried first
            expect(results[0].tests[0].outcome).to.equal('no-effect');
            expect(results[0].tests[1].testValue).to.equal(40); // the OTHER direction, tried automatically next
            expect(results[0].tests[1].outcome).to.equal('no-effect');
        });

        it('an opposite-direction retry can catch a collision that the first probe\'s own value coincidentally hid', async () => {
            // "wenn wir einen wert schreiben und der schreibt dann wo anders hin, könnte der
            // andere wert zufällig schon dieser wert gewesen sein, und wir sehen nicht dass
            // irgendwas geschrieben wurde" (Klaus) - function 17 is actually wired to Foo.Baz's
            // register (block B), not its own documented one (block A) at all. The first probe
            // (60, "up") happens to already match Foo.Baz's current value (60) - the write
            // genuinely goes out, but nothing anywhere reads back different, so it looks like
            // "no-effect". The second probe (40, "down") writes a DIFFERENT value to that same
            // real register, which Foo.Baz's own function id (99) can then be used to confirm and
            // cleanly restore.
            const hardware = new Map([['A', [50, 0, 0, 0]], ['B', [60]]]);
            const effects = {
                17: [{ block: 'B', offset: 0, length: 1 }], // the real (undocumented) wiring
                99: [{ block: 'B', offset: 0, length: 1 }], // Foo.Baz's own, genuine wiring
            };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 10 }], instantOpts);

            expect(results[0].tests).to.have.lengthOf(2);
            expect(results[0].tests[0].testValue).to.equal(60);
            expect(results[0].tests[0].outcome, 'masked by Foo.Baz already reading 60').to.equal('no-effect');
            const second = results[0].tests[1];
            expect(second.testValue).to.equal(40);
            expect(second.outcome).to.equal('collision');
            expect(second.changes).to.have.lengthOf(1);
            expect(second.changes[0].label).to.equal('Foo.Baz');
            expect(second.restored).to.be.true;
            expect(hardware.get('A')).to.deep.equal([50, 0, 0, 0]); // Foo.Bar's own (undocumented-wrong) position was never actually touched
            expect(hardware.get('B')).to.deep.equal([60]); // Foo.Baz restored to its real old value
        });

        it('does not retry with an opposite direction for an item using explicit testValues, even if its one listed value is "no-effect"', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware, {});
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(results[0].tests).to.have.lengthOf(1);
        });

        it('does not retry with an opposite direction when it would be out of range (see the "clamped to stay within max" test above, where this is also exercised via a "no-effect" outcome)', async () => {
            const hardware = new Map([['A', [100, 0, 0, 0]], ['B', [7]]]); // already at Foo.Bar's max (100)
            const session = makeFakeSession(hardware, {}); // wired to nothing - "no-effect" either way
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 1, min: 0, max: 100 }], instantOpts);

            // +1 (101) would exceed max, so 99 (-1) was the only one ever tried - and since 101 is
            // itself out of range, there is no OTHER direction left to retry with, even though the
            // one actually tried (99) came back "no-effect".
            expect(results[0].tests).to.have.lengthOf(1);
            expect(results[0].tests[0].testValue).to.equal(99);
            expect(results[0].tests[0].outcome).to.equal('no-effect');
        });

        it('clamps to the declared-range boundary - never an unclamped nudge - when the current reading itself is already outside [min, max]', async () => {
            // Exactly Klaus' 2026-12-12 live case: "Heizkreis-C.Betriebsart" (function 72 there,
            // declared min:0/max:5) read back a "current" value of 257 - impossible for a correctly-
            // wired field - and the old code still blindly computed "current - testDelta" (256) once
            // "current + testDelta" (258) was out of range, without ever checking that 256 was ALSO
            // out of range. Here: Foo.Bar decodes to 257 (bytes 1,1 little-endian) against a
            // declared min:0/max:5 - both directions (258, 256) are out of range, so the test value
            // must come from the DECLARED range itself, not from "current" at all.
            const hardware = new Map([['A', [1, 1, 0, 0]], ['B', [7]]]); // Foo.Bar decodes to 257
            const session = makeFakeSession(hardware, {}); // wired to nothing - only the chosen value matters here
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 1, min: 0, max: 5 }], instantOpts);

            expect(results[0].tests).to.have.lengthOf(1); // no opposite-direction retry once the boundary clamp kicks in
            expect(results[0].tests[0].testValue).to.equal(5); // the declared max - NOT 256
            expect(results[0].tests[0].testValue).to.be.at.least(0).and.at.most(5);
        });

        describe('onInitialValues - every item\'s own current value, right away, before anything is tested', () => {
            // Klaus, 2026-12-13, after the live table showed every not-yet-started field as a blank
            // "pending" row with no value at all: "value before kann ja gleich angezeigt werden".
            it('reports every item\'s current value, read from the one run-wide availability scan, before the first item is ever tested', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                let onInitialValuesCalledBeforeFirstOnProgress = false;
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] },
                        { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] }],
                    Object.assign({}, instantOpts, {
                        onInitialValues: (v) => { calls.push(v); onInitialValuesCalledBeforeFirstOnProgress = true; },
                        onProgress: () => {
                            if (!onInitialValuesCalledBeforeFirstOnProgress) throw new Error('onInitialValues must fire before the first onProgress');
                        },
                    }));

                expect(calls).to.have.lengthOf(1); // exactly once, for the whole run - not once per item
                expect(calls[0]).to.have.lengthOf(2);
                expect(calls[0][0].item.label).to.equal('Foo.Bar');
                expect(calls[0][0].currentValue).to.equal(5);
                expect(calls[0][1].item.label).to.equal('Foo.Baz');
                expect(calls[0][1].currentValue).to.equal(7);
            });

            it('reports null for a candidate item (nothing defined yet to read a position from)', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Kandidat (function=70)', function: 70, length: 2, factor: 1, testValues: [5] }],
                    Object.assign({}, instantOpts, { onInitialValues: (v) => calls.push(v) }));

                expect(calls[0][0].currentValue).to.be.null;
            });
        });

        describe('onTestStart - live visibility into the value about to be tested', () => {
            it('reports the value right before the write and the one about to be tried, once per probe', async () => {
                const hardware = new Map([['A', [50, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {}); // wired to nothing - both probes "no-effect"
                const idm = makeIdm();
                /** @type {any[]} */
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 10 }],
                    Object.assign({}, instantOpts, { onTestStart: (p) => calls.push(p) }));

                expect(calls).to.have.lengthOf(2); // one per probe, including the automatic opposite-direction retry
                expect(calls[0]).to.include({ valueIndex: 0, totalValues: 1, currentValue: 50, testValue: 60, outOfDeclaredRange: false });
                expect(calls[1]).to.include({ valueIndex: 1, totalValues: 2, currentValue: 50, testValue: 40, outOfDeclaredRange: false });
            });

            it('flags outOfDeclaredRange when the current value already falls outside [min, max] - and reports the clamped test value, not an unclamped one', async () => {
                const hardware = new Map([['A', [1, 1, 0, 0]], ['B', [7]]]); // decodes to 257
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                /** @type {any[]} */
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 1, min: 0, max: 5 }],
                    Object.assign({}, instantOpts, { onTestStart: (p) => calls.push(p) }));

                expect(calls).to.have.lengthOf(1);
                expect(calls[0].currentValue).to.equal(257);
                expect(calls[0].testValue).to.equal(5);
                expect(calls[0].outOfDeclaredRange).to.be.true;
                // Klaus, 2026-12-13: a surprising out-of-range currentValue (e.g. a heating circuit
                // that isn't actually installed) is much easier to actually diagnose with the raw
                // scan reply in hand, not just the already-decoded number.
                expect(calls[0].block).to.equal('A');
                expect(calls[0].rawBlockHex).to.equal(hexOf(hardware.get('A')));
            });

            it('leaves block/rawBlockHex null when the current value is within range - only meant to help diagnose a surprising one', async () => {
                const hardware = new Map([['A', [50, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                /** @type {any[]} */
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testDelta: 10, min: 0, max: 100 }],
                    Object.assign({}, instantOpts, { onTestStart: (p) => calls.push(p) }));

                expect(calls[0].outOfDeclaredRange).to.be.false;
                expect(calls[0].block).to.be.null;
                expect(calls[0].rawBlockHex).to.be.null;
            });

            it('reports currentValue: null for a candidate item (nothing defined yet to read a "current" value from)', async () => {
                const hardware = new Map([['A', [5, 0, 9, 0]], ['B', [7]]]); // bytes 2-3 of block A are undocumented padding
                const effects = { 70: [{ block: 'A', offset: 2, length: 2 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();
                /** @type {any[]} */
                const calls = [];

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Kandidat (function=70)', function: 70, length: 2, factor: 1, testValues: [5] }],
                    Object.assign({}, instantOpts, { onTestStart: (p) => calls.push(p) }));

                expect(calls).to.have.lengthOf(1);
                expect(calls[0].currentValue).to.be.null;
                expect(calls[0].testValue).to.equal(5);
                expect(calls[0].outOfDeclaredRange).to.be.false;
            });
        });

        it('ignores a changed "volatile" field entirely in the comparison, treating its change as if it never happened', async () => {
            // Klaus, 2026-12-12, after the clock block (Zeit.*) turned up as unrelated "changes" on
            // the very first live test: "die Zeit Werte sollten wir ignorieren beim
            // Änderungsvergleich, die sind bestätigt und haben für unsere Tests keine Bedeutung".
            // Modeled here as a side effect of the SAME write (same mechanism diffAll() sees either
            // way, whether the real cause is this write or just normal background drift between the
            // two scans) - a volatile field's change must never turn a 'confirmed' into a
            // 'collision', nor even be listed among the reported changes at all.
            const definitions = {
                A: [
                    { statename: 'Foo.Bar', field: 'bar', description: 'Bar', length: 2, factor: 1, writable: true, function: 17, min: 0, max: 100 },
                    { statename: '', field: 'padding', description: 'padding', length: 2, factor: 1, writable: false, function: -1 },
                ],
                B: [
                    { statename: 'Foo.Baz', field: 'baz', description: 'Baz', length: 1, factor: 1, writable: true, function: 99 },
                    { statename: 'Zeit.Sekunde', field: 'sek', description: 'Sekunde', length: 1, factor: 1, writable: false, function: 202, volatile: true },
                ],
            };
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7, 30]]]);
            const effects = {
                17: [
                    { block: 'A', offset: 0, length: 2 }, // Foo.Bar's own, genuine effect
                    { block: 'B', offset: 1, length: 1 }, // the volatile clock second, ticking alongside it
                ],
            };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm(definitions);

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(results[0].tests[0].outcome).to.equal('confirmed'); // not 'collision' - the volatile change is invisible to the comparison
            expect(results[0].tests[0].changes).to.have.lengthOf(1);
            expect(results[0].tests[0].changes[0].label).to.equal('Foo.Bar');
            expect(hardware.get('A')).to.deep.equal([5, 0, 0, 0]); // Foo.Bar itself still restored normally
        });

        describe('sensor blocks (live telemetry, declared via getSensorDataBlocks())', () => {
            // Klaus, 2026-12-13, after an otherwise effect-free write-learn test still came back
            // 'unknown-collision' purely from changes in two sensor blocks: "sind die collisions
            // nicht eh ok weil sensor daten?" - yes: every field in a declared sensor block is live
            // measurement data the heat pump updates on its own, the same idea as the single
            // "volatile" clock field above but for a whole block at once.
            const sensorDefinitions = {
                A: [
                    { statename: 'Foo.Bar', field: 'bar', description: 'Bar', length: 2, factor: 1, writable: true, function: 17, min: 0, max: 100 },
                    { statename: '', field: 'padding', description: 'padding', length: 2, factor: 1, writable: false, function: -1 },
                ],
                // A sensor block with both a read-only declared field (Temp.Aussen) and 4 bytes of
                // undocumented trailing data - neither should ever show up as a "change", however
                // much they drift between the two scans a test takes.
                S: [
                    { statename: 'Temp.Aussen', field: 'taussen', description: 'Aussentemperatur', length: 2, factor: 1, writable: false, function: 500 },
                ],
            };

            function makeSensorIdm() {
                return {
                    getDataBlocks: () => Object.keys(sensorDefinitions),
                    getDefinition: (version, block) => sensorDefinitions[block] || null,
                    getSensorDataBlocks: () => ['S'],
                    create_set_value_message: (valueId, value, size, factor) => ({ valueId, value, size, factor }),
                };
            }

            it('ignores a changed field inside a sensor block entirely, even though it has its own statename', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['S', [1, 0, 0xaa, 0xbb, 0xcc, 0xdd]]]);
                const effects = {
                    17: [
                        { block: 'A', offset: 0, length: 2 }, // Foo.Bar's own, genuine effect
                        { block: 'S', offset: 0, length: 2 }, // Temp.Aussen drifting on its own, alongside it
                    ],
                };
                const session = makeFakeSession(hardware, effects);
                const idm = makeSensorIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

                expect(results[0].tests[0].outcome).to.equal('confirmed'); // not 'collision'
                expect(results[0].tests[0].changes).to.have.lengthOf(1);
                expect(results[0].tests[0].changes[0].label).to.equal('Foo.Bar');
            });

            it('ignores drifting undocumented trailing bytes inside a sensor block', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['S', [1, 0, 0xaa, 0xbb, 0xcc, 0xdd]]]);
                const effects = {
                    17: [
                        { block: 'A', offset: 0, length: 2 },
                        { block: 'S', offset: 4, length: 1 }, // one of the trailing, undeclared bytes
                    ],
                };
                const session = makeFakeSession(hardware, effects);
                const idm = makeSensorIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

                expect(results[0].tests[0].outcome).to.equal('confirmed'); // not 'unknown-collision'
                expect(results[0].tests[0].changes).to.have.lengthOf(1);
                expect(results[0].tests[0].changes[0].label).to.equal('Foo.Bar');
            });

            it('still sees and restores the field actually under test, even when that field itself lives in a sensor block', async () => {
                // S_H726100's own real-world case: block 0D is a sensor block, but it has one
                // writable field ("vorrang") - testing THAT field must still work normally.
                const hardware = new Map([['A', [5, 0, 0, 0]], ['S', [1, 0, 0xaa, 0xbb, 0xcc, 0xdd]]]);
                const effects = { 500: [{ block: 'S', offset: 0, length: 2 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeSensorIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Temp.Aussen', function: 500, length: 2, factor: 1, testValues: [9] }], instantOpts);

                expect(results[0].tests[0].outcome).to.equal('confirmed');
                expect(results[0].tests[0].changes).to.have.lengthOf(1);
                expect(results[0].tests[0].changes[0].label).to.equal('Temp.Aussen');
                expect(hardware.get('S')).to.deep.equal([1, 0, 0xaa, 0xbb, 0xcc, 0xdd]); // restored normally
            });
        });

        describe('candidate function ids (not yet defined anywhere)', () => {
            it('confirms a candidate when exactly one byte range of the guessed width changes', async () => {
                const hardware = new Map([['A', [5, 0, 9, 0]], ['B', [7]]]); // bytes 2-3 of block A are undocumented padding
                const effects = { 70: [{ block: 'A', offset: 2, length: 2 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Candidate', function: 70, length: 2, factor: 1, testValues: [1] }], instantOpts);

                expect(results[0].tests[0].outcome).to.equal('confirmed');
                expect(hardware.get('A')).to.deep.equal([5, 0, 9, 0]); // restored from the raw bytes it read beforehand
            });

            it('reports "no-effect" for a candidate wired to nothing - unambiguous, nothing to restore', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {}); // function 70 wired to nothing
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Candidate', function: 70, length: 2, factor: 1, testValues: [1] }], instantOpts);

                expect(results[0].tests[0].outcome).to.equal('no-effect');
                expect(results[0].tests[0].restored).to.be.true;
            });

            it('restores what it can, and reports "restore-mismatch", when a candidate write also collides with a known field it cannot cleanly separate from its own guessed effect', async () => {
                // Function 70 physically also touches Foo.Baz (block B, function 99) - block B's
                // change gets correctly identified and an attempted restore is sent through ITS OWN
                // function id (99, not 70). But restoring the CANDIDATE's own guessed effect
                // afterwards has to go back through function 70 itself (there is no other way to
                // address it - that is exactly what "candidate" means), and function 70's write
                // physically re-touches block B too, undoing the 99-restore that already happened -
                // a genuinely hard case (two overlapping physical writes, order-dependent) that this
                // correctly surfaces as still-wrong rather than silently declaring success.
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const effects = { 70: [{ block: 'A', offset: 2, length: 2 }, { block: 'B', offset: 0, length: 1 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Candidate', function: 70, length: 2, factor: 1, testValues: [1] }], instantOpts);

                const test = results[0].tests[0];
                expect(test.outcome).to.equal('restore-mismatch');
                expect(test.restored).to.be.false;
                expect((test.restoreChanges || []).map((c) => c.label)).to.deep.equal(['Foo.Baz']);
                // the candidate's own guessed effect (block A) WAS correctly restored
                expect(hardware.get('A')).to.deep.equal([5, 0, 0, 0]);
            });

            it('restores a COLLIDED known field through ITS OWN function id and old value, not the tested field\'s - the actual bug this replaced', async () => {
                // Function 17 is really a single physical write that also touches Foo.Baz (block B)
                // - but they started at genuinely DIFFERENT values (5 vs 20). Restoring Foo.Baz by
                // writing Foo.Bar's own old value (5) back through function 17 - what this code used
                // to do unconditionally - would incorrectly leave Foo.Baz at 5. Foo.Baz is instead
                // identified by its own function id (99) and restored to its own old value (20).
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [20]]]);
                const effects = {
                    17: [{ block: 'A', offset: 0, length: 2 }, { block: 'B', offset: 0, length: 1 }],
                    99: [{ block: 'B', offset: 0, length: 1 }],
                };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

                const test = results[0].tests[0];
                expect(test.outcome).to.equal('collision');
                expect(test.restored).to.be.true;
                expect(hardware.get('A')).to.deep.equal([5, 0, 0, 0]);
                expect(hardware.get('B')).to.deep.equal([20]); // its OWN old value, not 5 (Foo.Bar's)
            });

            it('reports "unknown-collision" (and restores everything else it can) when a changed byte range belongs to no known field at all', async () => {
                // Block A is extended here with two bytes beyond anything in DEFINITIONS -
                // genuinely undocumented data, not a known "(unidentified/padding)" row and not
                // this candidate's own guessed effect either (that is block A's offset 2-3 here).
                // There is no function id to address those two bytes with at all, so nothing can be
                // auto-restored for them - but the OTHER thing this write touches (Foo.Baz, a known,
                // writable field) still gets identified and restored normally.
                const hardware = new Map([['A', [5, 0, 0, 0, 9, 9]], ['B', [7]]]);
                const effects = {
                    17: [{ block: 'A', offset: 0, length: 2 }, { block: 'B', offset: 0, length: 1 }, { block: 'A', offset: 4, length: 2 }],
                    99: [{ block: 'B', offset: 0, length: 1 }],
                };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

                const test = results[0].tests[0];
                const blockA = /** @type {number[]} */ (hardware.get('A'));
                expect(test.outcome).to.equal('unknown-collision');
                expect(test.restored).to.be.false;
                expect(blockA.slice(0, 4)).to.deep.equal([5, 0, 0, 0]); // Foo.Bar, correctly restored
                expect(hardware.get('B')).to.deep.equal([7]); // Foo.Baz, correctly restored via its own function
                expect(blockA.slice(4)).to.not.deep.equal([9, 9]); // the undocumented bytes - left as the write left them
                expect((test.restoreChanges || []).map((c) => c.label)).to.deep.equal(['(undocumented trailing bytes)']);
            });

            it('rejects testDelta on a candidate (there is nothing to read a "current value" from)', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Candidate', function: 70, length: 2, factor: 1, testDelta: 1 }], instantOpts);

                expect(results[0].outcome).to.equal('error');
                expect(results[0].error).to.match(/testValues/);
            });
        });

        it('waits for hasPendingWrite() to clear before reading back, not just a fixed delay', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects, { pendingPollsPerWrite: 3 });
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(results[0].tests[0].outcome).to.equal('confirmed');
            expect(session.pollCalls).to.be.greaterThan(0);
        });

        it('fails the item (not the whole run) if a write never finishes sending', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const session = {
                enqueueWrite() { },
                hasPendingWrite: () => true, // never clears
                cancelPendingWrite: () => true,
                async scanDataBlocks(blockIds) { return blockIds.map((b) => ({ block: b, raw: hexOf(hardware.get(b)), outcome: 'ok' })); },
            };
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [
                    { label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] },
                    { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
                ],
                { ...instantOpts, pendingWriteTimeoutMs: 0 });

            expect(results[0].outcome).to.equal('error');
            expect(results[0].error).to.match(/did not finish sending/);
            // the second item still gets its own, independent attempt
            expect(results[1].outcome).to.equal('error');
        });

        it('reports an error for an item whose function id is undefined and has no testValues', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware, {});
            const idm = makeIdm();

            const results = await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Nothing', function: 12345, length: 1, factor: 1 }], instantOpts);

            expect(results[0].outcome).to.equal('error');
            expect(results[0].error).to.match(/testValues/);
        });

        it('calls onProgress once per item, in order, before testing it', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }], 99: [{ block: 'B', offset: 0, length: 1 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();
            const seen = [];

            await runWriteLearnTest(session, idm, VERSION, [
                { label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] },
                { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
            ], { ...instantOpts, onProgress: (p) => seen.push(p.item.label) });

            expect(seen).to.deep.equal(['Foo.Bar', 'Foo.Baz']);
        });

        it('calls onItemComplete once per item, in order, after testing it, with its full itemReport', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();
            const seen = [];

            const results = await runWriteLearnTest(session, idm, VERSION, [
                { label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] },
                // function 12345 is undefined anywhere and has no testValues - itemReport.outcome
                // will be 'error', and onItemComplete must still fire for it, same as for a normal
                // item, so a caller tracking "what's done so far" never has to special-case errors.
                { label: 'Nothing', function: 12345, length: 1, factor: 1 },
            ], { ...instantOpts, onItemComplete: (p) => seen.push({ index: p.index, label: p.item.label, itemReport: p.itemReport }) });

            expect(seen.map((s) => s.index)).to.deep.equal([0, 1]);
            expect(seen.map((s) => s.label)).to.deep.equal(['Foo.Bar', 'Nothing']);
            // what onItemComplete hands back is exactly what ends up in the final returned report -
            // not a separate/lagging copy of it
            expect(seen[0].itemReport).to.equal(results[0]);
            expect(seen[1].itemReport).to.equal(results[1]);
        });

        it('calls onItemComplete for the item AFTER onProgress for it, never interleaved with the next item\'s onProgress', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const effects = { 17: [{ block: 'A', offset: 0, length: 2 }], 99: [{ block: 'B', offset: 0, length: 1 }] };
            const session = makeFakeSession(hardware, effects);
            const idm = makeIdm();
            /** @type {string[]} */
            const order = [];

            await runWriteLearnTest(session, idm, VERSION, [
                { label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] },
                { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
            ], {
                ...instantOpts,
                onProgress: (p) => order.push('start:' + p.item.label),
                onItemComplete: (p) => order.push('done:' + p.item.label),
            });

            expect(order).to.deep.equal(['start:Foo.Bar', 'done:Foo.Bar', 'start:Foo.Baz', 'done:Foo.Baz']);
        });

        describe('onNeedsConfirmation - pausing after a field that needs attention', () => {
            it('does not call onNeedsConfirmation for a clean ("confirmed") item', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const effects = { 17: [{ block: 'A', offset: 0, length: 2 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();
                let called = false;

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }],
                    { ...instantOpts, onNeedsConfirmation: () => { called = true; return Promise.resolve('continue'); } });

                expect(called).to.be.false;
            });

            it('calls onNeedsConfirmation and awaits it before testing the next item, for an item that errors', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                /** @type {string[]} */
                const order = [];
                let resolveConfirmation;

                const pending = runWriteLearnTest(session, idm, VERSION, [
                    { label: 'Nothing', function: 12345, length: 1, factor: 1 }, // undefined, no testValues -> errors
                    { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
                ], {
                    ...instantOpts,
                    onProgress: (p) => order.push('start:' + p.item.label),
                    onItemComplete: (p) => order.push('done:' + p.item.label),
                    onNeedsConfirmation: (p) => {
                        order.push('paused-after:' + p.item.label);
                        return new Promise((resolve) => { resolveConfirmation = resolve; });
                    },
                });

                // The second item must not even start yet - the run is genuinely sitting paused,
                // awaiting confirmation for the first one.
                await session.settleScans();
                expect(order).to.deep.equal(['start:Nothing', 'done:Nothing', 'paused-after:Nothing']);

                resolveConfirmation('continue');
                const results = await pending;

                expect(order).to.deep.equal(['start:Nothing', 'done:Nothing', 'paused-after:Nothing', 'start:Foo.Baz', 'done:Foo.Baz']);
                expect(results).to.have.lengthOf(2);
            });

            it('calls onNeedsConfirmation for a non-error outcome that still needs attention (e.g. "collision"), not just a thrown error', async () => {
                // Same fixture as the "reports 'collision'" test above: func 17 really is one
                // physical register two different JSON entries both happen to expose.
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [5]]]);
                const effects = { 17: [{ block: 'A', offset: 0, length: 2 }, { block: 'B', offset: 0, length: 1 }] };
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();

                const seenConfirmations = [];
                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }],
                    {
                        ...instantOpts,
                        onNeedsConfirmation: (p) => { seenConfirmations.push(p.itemReport.tests[0].outcome); return Promise.resolve('continue'); },
                    });

                expect(seenConfirmations).to.deep.equal(['collision']);
            });

            it('stops the whole run (no further items tested) when onNeedsConfirmation resolves "abort"', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                const seenLabels = [];

                const results = await runWriteLearnTest(session, idm, VERSION, [
                    { label: 'Nothing', function: 12345, length: 1, factor: 1 }, // errors
                    { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
                    { label: 'Foo.Qux', function: 100, length: 1, factor: 1, testValues: [9] },
                ], {
                    ...instantOpts,
                    onProgress: (p) => seenLabels.push(p.item.label),
                    onNeedsConfirmation: () => Promise.resolve('abort'),
                });

                // Only the first item (the one that errored) was ever touched - the run stopped
                // right there instead of testing the remaining two.
                expect(seenLabels).to.deep.equal(['Nothing']);
                expect(results).to.have.lengthOf(1);
            });

            it('defaults to resolving "continue" immediately when no onNeedsConfirmation is given - every existing caller keeps running straight through', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION, [
                    { label: 'Nothing', function: 12345, length: 1, factor: 1 }, // errors
                    { label: 'Foo.Baz', function: 99, length: 1, factor: 1, testValues: [8] },
                ], instantOpts);

                expect(results).to.have.lengthOf(2);
            });
        });

        describe('recheck() - a read-only re-check against the item\'s own baseline, for "I just fixed it at the panel"', () => {
            it('returns what is still different, then empty once the hardware genuinely matches the baseline again - however many times it is called', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const effects = { 17: [{ block: 'B', offset: 0, length: 1 }] }; // same fixture as the "restore-mismatch" test above
                const session = makeFakeSession(hardware, effects);
                const idm = makeIdm();
                let capturedRecheck;

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }],
                    {
                        ...instantOpts,
                        onNeedsConfirmation: async (p) => {
                            capturedRecheck = p.recheck;
                            const stillDiffering1 = await p.recheck();
                            expect(stillDiffering1).to.have.lengthOf(1);
                            expect(stillDiffering1[0].label).to.equal('Foo.Baz');

                            // Simulate the person correcting it by hand at the physical panel.
                            hardware.set('B', [7]);

                            const stillDiffering2 = await p.recheck();
                            expect(stillDiffering2).to.deep.equal([]);
                            return 'continue';
                        },
                    });

                expect(capturedRecheck).to.be.a('function');
            });

            it('resolves to an empty array (nothing to recheck against) when the item errored before any baseline scan ever ran', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {});
                const idm = makeIdm();
                let stillDiffering;

                await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Nothing', function: 12345, length: 1, factor: 1 }], // undefined, no testValues -> errors immediately
                    { ...instantOpts, onNeedsConfirmation: async (p) => { stillDiffering = await p.recheck(); return 'continue'; } });

                expect(stillDiffering).to.deep.equal([]);
            });
        });

        it('only requests the blocks that actually responded in the one run-wide scan at the start, on every later scan - not just the ones a single item happens to touch', async () => {
            const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
            const idm = {
                getDataBlocks: () => ['A', 'B', 'C'], // 'C' is a known block id that never actually responds
                getDefinition: (version, block) => DEFINITIONS[block] || null,
                create_set_value_message: (valueId, value, size, factor) => ({ valueId, value, size, factor }),
            };
            /** @type {string[][]} */
            const scanCalls = [];
            const session = {
                enqueueWrite() { },
                hasPendingWrite: () => false,
                cancelPendingWrite: () => true,
                async scanDataBlocks(blockIds) {
                    scanCalls.push(blockIds.slice());
                    return blockIds.map((b) => b === 'C'
                        ? { block: b, raw: '', outcome: 'error' }
                        : { block: b, raw: hexOf(hardware.get(b)), outcome: 'ok' });
                },
            };

            await runWriteLearnTest(session, idm, VERSION,
                [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }], instantOpts);

            expect(scanCalls.length).to.be.greaterThan(1);
            expect(scanCalls[0]).to.deep.equal(['A', 'B', 'C']); // the run-wide check itself asks about every known block
            scanCalls.slice(1).forEach((laterCall) => expect(laterCall).to.deep.equal(['A', 'B'])); // every scan after that skips 'C'
        });

        describe('cancelling a write that never settled in time', () => {
            it('calls session.cancelPendingWrite() and says the write was discarded, never sent, when it reports true', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {}, { pendingPollsPerWrite: Infinity, cancelPendingWriteReturns: true });
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }],
                    { ...instantOpts, pendingWriteTimeoutMs: 0 });

                expect(session.cancelPendingWriteCalls).to.have.lengthOf(1);
                expect(results[0].error).to.match(/did not finish sending/);
                expect(results[0].error).to.match(/discarded - nothing was sent/);
            });

            it('says the write may already have reached the heat pump when cancelPendingWrite() reports false', async () => {
                const hardware = new Map([['A', [5, 0, 0, 0]], ['B', [7]]]);
                const session = makeFakeSession(hardware, {}, { pendingPollsPerWrite: Infinity, cancelPendingWriteReturns: false });
                const idm = makeIdm();

                const results = await runWriteLearnTest(session, idm, VERSION,
                    [{ label: 'Foo.Bar', function: 17, length: 2, factor: 1, testValues: [6] }],
                    { ...instantOpts, pendingWriteTimeoutMs: 0 });

                expect(results[0].error).to.match(/may have reached the heat pump/);
                expect(results[0].error).to.match(/check this field at the physical panel/);
            });
        });
    });
});
