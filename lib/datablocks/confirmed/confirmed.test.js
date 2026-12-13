// Cross-checks every file in this folder (see README.md here for what they record) against the
// corresponding firmware definition one level up, so a typo or a field that gets renamed/removed
// later fails the test suite instead of silently going stale and misleading whoever reads it next.
'use strict';

const { expect } = require('chai');
const fs = require('node:fs');
const path = require('node:path');

const CONFIRMED_DIR = __dirname;
const DATABLOCKS_DIR = path.join(__dirname, '..');

/** @returns {string[]} every statename this version's bundled definition declares, across all blocks */
function statenamesFor(version) {
    const file = path.join(DATABLOCKS_DIR, `${version}.json`);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = new Set();
    for (const block of data.data_blocks) {
        for (const field of block.definition) {
            if (field.statename) names.add(field.statename);
        }
    }
    return names;
}

const confirmedFiles = fs.readdirSync(CONFIRMED_DIR).filter((name) => name.endsWith('.json'));

describe('confirmed datapoints (lib/datablocks/confirmed/*.json)', () => {
    for (const fileName of confirmedFiles) {
        describe(fileName, () => {
            /** @type {any} */
            let data;
            /** @type {Set<string>} */
            let definedStatenames;

            before(() => {
                data = JSON.parse(fs.readFileSync(path.join(CONFIRMED_DIR, fileName), 'utf8'));
                definedStatenames = statenamesFor(data.version);
            });

            it('has a "version" matching an existing lib/datablocks/<version>.json file', () => {
                expect(() => statenamesFor(data.version)).to.not.throw();
            });

            it('lists at least one datapoint', () => {
                expect(data.datapoints).to.be.an('array').that.is.not.empty;
            });

            it('every entry\'s statename exists in that version\'s own field definitions', () => {
                for (const entry of data.datapoints) {
                    expect(definedStatenames.has(entry.statename), `${entry.statename} (${fileName})`).to.be.true;
                }
            });

            it('every entry declares at least one of read/write as true - otherwise it confirms nothing', () => {
                for (const entry of data.datapoints) {
                    expect(entry.read || entry.write, `${entry.statename} (${fileName})`).to.be.true;
                }
            });

            it('no statename is listed twice in the same file', () => {
                const seen = new Set();
                for (const entry of data.datapoints) {
                    expect(seen.has(entry.statename), `${entry.statename} (${fileName}) listed more than once`).to.be.false;
                    seen.add(entry.statename);
                }
            });
        });
    }
});
