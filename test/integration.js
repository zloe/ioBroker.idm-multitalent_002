const path = require('node:path');
const { tests } = require('@iobroker/testing');

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
//
// Pin a known-good, released js-controller version instead of letting @iobroker/testing default to its
// "dev" npm dist-tag on Node.js > 20 (see controllerSetup.js's prepareTestDir()). That tag tracks
// unreleased, actively-changing js-controller 8.0.0 prerelease builds - on 2026-11-29 the then-current
// one (8.0.0-beta.1-20261129-410230535) no longer created iobroker-data/iobroker.json during
// installation, which made every integration test run fail with an unrelated-looking
// "ENOENT: .../iobroker-data/iobroker.json" error, on every Node.js version in the test matrix, with
// nothing wrong in this adapter's own code. Pin to the latest actual stable release (`npm view
// iobroker.js-controller dist-tags` -> "stable") so CI stays green regardless of what the unreleased
// "dev" prerelease channel is doing on any given day; bump this deliberately (and re-check that the
// "dev" tag's current build still works) rather than letting it float.
tests.integration(path.join(__dirname, '..'), { controllerVersion: '7.2.5' });