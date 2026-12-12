'use strict';

const { expect } = require('chai');
const idm_utils = require('./idm-utils');
const { listFields, readField } = require('./read-verify');

const VERSION = 'test-fw';

/**
 * A tiny two-block synthetic firmware, same spirit as write-learn.test.js's own DEFINITIONS:
 *  - block 'A': Foo.Bar (function 17, writable "setting", 2 bytes), padding, Foo.Clock (volatile).
 *  - block 'B': Foo.Baz (function 99, read-only "sensor", 1 byte).
 */
const DEFINITIONS = {
    A: [
        { statename: 'Foo.Bar', field: 'bar', description: 'Bar', length: 2, factor: 1, writable: true, function: 17, min: 0, max: 100 },
        { statename: '', field: 'padding', description: 'padding', length: 2, factor: 1, writable: false, function: -1 },
        { statename: 'Foo.Clock', field: 'clock', description: 'Clock', length: 1, factor: 1, writable: false, function: 50, volatile: true },
    ],
    B: [
        { statename: 'Foo.Baz', field: 'baz', description: 'Baz', length: 1, factor: 1, writable: false, function: 99 },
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

function makeFakeSession(hardware) {
    return {
        /** @type {Array<{ blockIds: string[], opts: object|undefined }>} */
        scanDataBlocksCalls: [],
        async scanDataBlocks(blockIds, opts) {
            this.scanDataBlocksCalls.push({ blockIds, opts });
            return blockIds.map((b) => {
                const bytes = hardware.get(b);
                if (!bytes) return { block: b, raw: '', outcome: 'rejected' };
                return { block: b, raw: hexOf(bytes), outcome: 'ok' };
            });
        },
    };
}

describe('read-verify mode (lib/read-verify.js)', () => {
    describe('listFields()', () => {
        it('lists every identified, non-volatile field across every block, writable and read-only alike', () => {
            const fields = listFields(makeIdm(), VERSION);
            expect(fields.map((f) => f.label)).to.deep.equal(['Foo.Bar', 'Foo.Baz']);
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
    });

    describe('readField()', () => {
        it('decodes the field\'s current real-world value from a quiet, single-block scan', async () => {
            const hardware = new Map([['A', [42, 0, 0, 0]], ['B', [7]]]);
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await readField(session, makeIdm(), VERSION, field);

            expect(result).to.deep.equal({ value: 42, raw: 42, rawHex: hexOf([42, 0]), scanOutcome: 'ok' });
            // Only the field's OWN block is scanned - not every block, unlike write-learn's scanAll().
            expect(session.scanDataBlocksCalls).to.deep.equal([{ blockIds: ['A'], opts: { quiet: true } }]);
        });

        it('applies the field\'s factor', async () => {
            const definitions = {
                A: [{ statename: 'Foo.Temp', field: 'temp', length: 2, factor: 0.1, writable: true, function: 5, min: -20, max: 50 }],
            };
            const hardware = new Map([['A', [215, 0]]]);
            const session = makeFakeSession(hardware);
            const field = listFields(makeIdm(definitions), VERSION)[0];

            const result = await readField(session, makeIdm(definitions), VERSION, field);

            expect(result.raw).to.equal(215);
            expect(result.value).to.be.closeTo(21.5, 1e-9);
        });

        it('reports scanOutcome from the scan itself (e.g. "rejected") and a null value when the block never answered', async () => {
            const hardware = new Map([['B', [7]]]); // 'A' deliberately missing
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(), VERSION), 'Foo.Bar');

            const result = await readField(session, makeIdm(), VERSION, field);

            expect(result).to.deep.equal({ value: null, raw: null, rawHex: null, scanOutcome: 'rejected' });
        });

        it('matches the field by function id, not by array position - robust against the definition being reordered', async () => {
            const hardware = new Map([['A', [1, 0, 2, 0]]]); // Foo.Bar first, Foo.Other second
            const definitions = {
                A: [
                    { statename: 'Foo.Bar', field: 'bar', length: 2, factor: 1, writable: true, function: 17, min: 0, max: 100 },
                    { statename: 'Foo.Other', field: 'other', length: 2, factor: 1, writable: true, function: 18, min: 0, max: 100 },
                ],
            };
            const session = makeFakeSession(hardware);
            const field = getField(listFields(makeIdm(definitions), VERSION), 'Foo.Other');

            const result = await readField(session, makeIdm(definitions), VERSION, field);

            expect(result.value).to.equal(2);
        });
    });
});
