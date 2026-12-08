const { expect } = require('chai');
const { loadProtocol, decodeFields, fieldLabel } = require('./scan-tool');

/** A small synthetic definition, independent of any real firmware file, covering: an
 * unidentified/padding position (function -1, no statename), a 1-byte unsigned field, a 2-byte
 * field with a non-1 factor, and a writable field - the combinations fieldLabel()/decodeFields()
 * need to tell apart. */
const sampleDefinition = [
    { statename: '', field: 'padding', description: 'padding', length: 2, factor: 1, writable: false, function: -1 },
    { statename: 'Heizung.Status', field: 'status', description: 'Status', length: 1, factor: 1, writable: false, function: 5 },
    { statename: 'Heizung.Temperatur', field: 'temp', description: 'Temperatur', length: 2, factor: 0.1, writable: true, function: 42 },
];

describe('scan-tool', () => {
    describe('decodeFields()', () => {
        it('decodes each field at its cumulative byte offset, in order', () => {
            // padding=0000, status=0A (10), temp=C800 (idm_utils.get_int reads the low byte
            // first, so raw 200 is encoded as C8 00, not 00 C8) -> 200 * 0.1 = 20.0
            const { rows } = decodeFields(sampleDefinition, '00000AC800');
            expect(rows).to.have.lengthOf(3);
            expect(rows[0]).to.include({ offset: 0, rawHex: '0000', raw: 0, value: 0 });
            expect(rows[1]).to.include({ offset: 2, rawHex: '0A', raw: 10, value: 10 });
            expect(rows[2]).to.include({ offset: 3, rawHex: 'C800', raw: 200 });
            expect(rows[2].value).to.be.closeTo(20.0, 1e-9);
        });

        it('reads a 2-byte field as signed, matching idm_utils.get_int() used for live replies', () => {
            // FFFF as a signed 16-bit int is -1 - a negative temperature reading
            const { rows } = decodeFields([sampleDefinition[2]], 'FFFF');
            expect(rows[0].raw).to.equal(-1);
            expect(rows[0].value).to.be.closeTo(-0.1, 1e-9);
        });

        it('marks a field as missing (not an error) when the hex runs out before it', () => {
            const { rows } = decodeFields(sampleDefinition, '00000A'); // temp's 2 bytes missing
            expect(rows[2].rawHex).to.equal(null);
            expect(rows[2].raw).to.equal(null);
            expect(rows[2].value).to.equal(null);
        });

        it('reports trailing bytes the definition does not account for', () => {
            const { leftover } = decodeFields(sampleDefinition, '00000AC800DEAD');
            expect(leftover).to.equal('DEAD');
        });

        it('reports no leftover when the hex exactly matches the definition length', () => {
            const { leftover } = decodeFields(sampleDefinition, '00000AC800');
            expect(leftover).to.equal('');
        });
    });

    describe('fieldLabel()', () => {
        it('marks a function:-1 field with no statename as unidentified/padding', () => {
            expect(fieldLabel(sampleDefinition[0])).to.equal('(unidentified/padding)');
        });

        it('includes name, function id and writability for an identified field', () => {
            expect(fieldLabel(sampleDefinition[1])).to.equal('Heizung.Status  [func=5, read-only]');
            expect(fieldLabel(sampleDefinition[2])).to.equal('Heizung.Temperatur  [func=42, writable]');
        });

        it('still shows a name (not the padding marker) for a function:-1 field that does have one', () => {
            const entry = { statename: 'Some.Field', field: 'f', length: 1, factor: 1, writable: false, function: -1 };
            expect(fieldLabel(entry)).to.equal('Some.Field  [func=-1 (none), read-only]');
        });
    });

    describe('loadProtocol() against the real bundled firmware definitions', () => {
        it('loads a known version/block and can decode a full real reply for it', () => {
            const proto = loadProtocol();
            const definition = proto.getDefinition('idm701100', '03');
            expect(definition).to.be.an('array').with.length.greaterThan(0);

            const totalBytes = definition.reduce((sum, f) => sum + f.length, 0);
            const hex = '00'.repeat(totalBytes); // content doesn't matter, just needs to be long enough
            const { rows, leftover } = decodeFields(definition, hex);

            expect(rows).to.have.lengthOf(definition.length);
            expect(rows.every(r => r.rawHex !== null)).to.equal(true);
            expect(leftover).to.equal('');
        });

        it('returns null for an unknown version, so callers can report it instead of crashing', () => {
            const proto = loadProtocol();
            expect(proto.getDefinition('no-such-version', '03')).to.equal(null);
        });
    });
});
