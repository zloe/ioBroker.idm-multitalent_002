'use strict';

// Unit tests for main.js - now just the ioBroker glue around IdmSession (see lib/idm-session.js
// for the actual TCP connection + request/response state machine, tested independently in
// lib/idm-session.test.js). These tests replace IdmSession itself with a small fake that
// records what main.js does with it (config passed in, start()/stop()/enqueueWrite() calls)
// and lets the test invoke the hooks main.js wires up, the same way the real IdmSession would
// when something happens on the wire - so main.js's own responsibilities (creating ioBroker
// states/objects, the min/max write gate, wiring config through) can be tested in isolation.

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire').noPreserveCache();
const { EventEmitter } = require('events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** A small stand-in for IdmSession that just records what main.js does with it. */
class FakeIdmSession {
    /** @type {FakeIdmSession[]} */
    static instances = [];

    constructor(idm, config, log, hooks) {
        this.idm = idm;
        this.config = config;
        this.log = log;
        this.hooks = hooks;
        this.started = false;
        this.stopped = false;
        this.enqueued = [];
        FakeIdmSession.instances.push(this);
    }
    start() { this.started = true; }
    stop() { this.stopped = true; }
    enqueueWrite(message) { this.enqueued.push(message); }
    /** @type {sinon.SinonStub} stands in for IdmSession#request_data() - asserted on to confirm
     * normal polling is kicked back into motion once a write-learn run ends (see main.js's
     * handleStartWriteLearnTestMessage() finally-block comment for why this is needed at all). */
    request_data = sinon.stub();
    /** @type {((blockIds: string[]) => Promise<any>) | undefined} set per-test via sinon.stub() */
    scanDataBlocks;
    /** @type {{ index: number, blockIds: string[] } | null} mirrors the real IdmSession field a
     * getBlockScanProgress poll reads while a scan is still running - null/undefined otherwise. */
    blockScan = null;
}

/** A minimal stand-in for the @iobroker/adapter-core Adapter base class. */
class FakeAdapterBase extends EventEmitter {
    constructor(options) {
        super();
        this.name = options.name;
        this.instance = 0;
        this.namespace = `${options.name}.0`;
        this.config = options.config || {};
        this.objects = new Map();
        this.states = new Map();
        this.log = {
            silly: sinon.stub(), debug: sinon.stub(), info: sinon.stub(),
            warn: sinon.stub(), error: sinon.stub(),
        };
        this.subscribeStates = sinon.stub();
        this.sendTo = sinon.stub();
        // Real adapter-core's getPluginInstance('sentry') returns undefined unless the Sentry
        // plugin is actually enabled for this instance - same default here; tests for
        // reportSentryTelemetry() override this per-case with their own fake plugin/SDK.
        this.getPluginInstance = sinon.stub().returns(undefined);
        // Real adapter-core fires 'ready' asynchronously, after the subclass constructor
        // (and its event registrations) has finished running.
        process.nextTick(() => this.emit('ready'));
    }
    _fullId(id) {
        return id.startsWith(this.namespace + '.') ? id : `${this.namespace}.${id}`;
    }
    async setObjectNotExistsAsync(id, obj) {
        const fullId = this._fullId(id);
        if (!this.objects.has(fullId)) this.objects.set(fullId, obj);
        return { id: fullId };
    }
    async extendObjectAsync(id, obj) {
        const fullId = this._fullId(id);
        const existing = this.objects.get(fullId) || { type: 'state', common: {}, native: {} };
        const merged = {
            ...existing,
            common: { ...(existing.common || {}), ...(obj.common || {}) },
            native: { ...(existing.native || {}), ...(obj.native || {}) },
        };
        this.objects.set(fullId, merged);
        return { id: fullId, value: merged };
    }
    async setStateAsync(id, value, ack) {
        const fullId = this._fullId(id);
        const val = (value && typeof value === 'object' && 'val' in value) ? value.val : value;
        const ackFlag = (value && typeof value === 'object' && 'ack' in value) ? value.ack : ack;
        this.states.set(fullId, { val, ack: ackFlag });
        return {};
    }
    async getStateAsync(id) {
        const fullId = this._fullId(id);
        return this.states.has(fullId) ? this.states.get(fullId) : null;
    }
    setState(id, value, ack, callback) {
        if (typeof ack === 'function') {
            callback = ack;
            ack = undefined;
        }
        this.setStateAsync(id, value, ack).then(() => callback && callback(null)).catch(err => callback && callback(err));
    }
    // Real adapter-core wraps the global timer functions so it can force-clear anything left
    // running on unload. These fakes just delegate to the (possibly sinon-faked) globals.
    setTimeout(fn, ms, ...args) { return setTimeout(fn, ms, ...args); }
    clearTimeout(t) { return clearTimeout(t); }
    setInterval(fn, ms, ...args) { return setInterval(fn, ms, ...args); }
    clearInterval(t) { return clearInterval(t); }
}

const flush = async () => {
    // Let already-resolved promise chains (setObjectNotExistsAsync, extendObjectAsync,
    // setStateAsync, ...) drain. createIDMState() now awaits two calls per state instead of
    // one (setObjectNotExistsAsync, then extendObjectAsync to sync common.write/min/max/unit
    // onto already-existing objects too - see main.js), so this needs enough rounds to cover
    // that doubled per-state chain across every state in a firmware's definition.
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('main.js - IdmMultitalent (ioBroker glue around IdmSession)', () => {
    let clock, adapter, session;

    beforeEach(async () => {
        FakeIdmSession.instances = [];

        const createAdapter = proxyquire('./main.js', {
            '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
            './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
        });

        clock = sinon.useFakeTimers();
        adapter = createAdapter({
            config: { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 },
        });
        clock.runMicrotasks();
        await flush();
        session = FakeIdmSession.instances[0];
    });

    afterEach(() => {
        clock.restore();
    });

    it('creates exactly one session with the configured connection settings once ready', () => {
        expect(FakeIdmSession.instances).to.have.lengthOf(1);
        expect(session.config).to.deep.equal({ tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 });
    });

    it('starts the session only after the initial connection delay', () => {
        expect(session.started).to.be.false;
        clock.tick(adapter.initialConnectionDelay - 1);
        expect(session.started).to.be.false;
        clock.tick(1);
        expect(session.started).to.be.true;
    });

    it('onConnectionChange hook mirrors the connection state to info.connection and adapter.connectedToIDM', async () => {
        session.hooks.onConnectionChange(true);
        await flush();
        expect(adapter.states.get(`${adapter.namespace}.info.connection`)).to.deep.equal({ val: true, ack: true });
        expect(adapter.connectedToIDM).to.equal(true);

        session.hooks.onConnectionChange(false);
        await flush();
        expect(adapter.states.get(`${adapter.namespace}.info.connection`)).to.deep.equal({ val: false, ack: true });
        expect(adapter.connectedToIDM).to.equal(false);
    });

    it('onVersion hook records the version, sets idm_control_version and creates the states for it', async () => {
        session.hooks.onVersion('idm701100');
        await flush();
        await flush(); // CreateStates -> mapStatenames -> per-state setObjectNotExistsAsync chain

        expect(adapter.idmControlVersion).to.equal('idm701100');
        expect(adapter.states.get(`${adapter.namespace}.idm_control_version`)).to.deep.equal({ val: 'idm701100', ack: true });
        expect(adapter.statesCreated).to.be.true;
        expect(adapter.stateNameMap.has('Heizkreis-A.Betriebsart')).to.be.true;
    });

    describe('createIDMChannel (one `channel` object per state namespace - see CHANNEL_NAMES)', () => {
        it('creates a `channel` object, with a translated common.name, for every namespace used by the connected firmware', async () => {
            session.hooks.onVersion('idm701100');
            await flush();
            await flush();

            const channelObj = adapter.objects.get(`${adapter.namespace}.Heizkreis-A`);
            expect(channelObj, 'expected a Heizkreis-A channel object to exist').to.exist;
            expect(channelObj.type).to.equal('channel');
            expect(channelObj.common.name).to.include({ en: 'Heating circuit A', de: 'Heizkreis A' });

            // every namespace that Heizkreis-A.Betriebsart etc. actually use should have gotten one
            expect(adapter.objects.get(`${adapter.namespace}.Stoerungen`).type).to.equal('channel');
            expect(adapter.objects.get(`${adapter.namespace}.Waermepumpe`).type).to.equal('channel');
        });

        it('falls back to the raw namespace string as common.name for a namespace not in CHANNEL_NAMES', async () => {
            await adapter.createIDMChannel('SomeCustomBlockFileNamespace');
            const channelObj = adapter.objects.get(`${adapter.namespace}.SomeCustomBlockFileNamespace`);
            expect(channelObj.type).to.equal('channel');
            expect(channelObj.common.name).to.equal('SomeCustomBlockFileNamespace');
        });

        it('only creates each channel once per run, not once per state sharing that namespace', async () => {
            const setObjectSpy = sinon.spy(adapter, 'setObjectNotExistsAsync');

            session.hooks.onVersion('idm701100');
            await flush();
            await flush();

            const heizkreisACalls = setObjectSpy.getCalls().filter(c => c.args[0] === 'Heizkreis-A');
            expect(heizkreisACalls).to.have.lengthOf(1);
        });
    });

    it('onVersion hook syncs common.write/min/max/unit onto an ALREADY-EXISTING object, not just newly-created ones', async () => {
        // Simulate an existing installation from before a data block definition fix: the object
        // is already there (so setObjectNotExistsAsync alone would be a no-op) and still carries
        // the stale "writable: false" from whatever version first created it, plus an unrelated
        // field (icon) that a definition update has no business touching.
        const fullId = `${adapter.namespace}.Heizkreis-A.Betriebsart`;
        adapter.objects.set(fullId, {
            type: 'state',
            common: { name: 'Heizkreis-A.Betriebsart', type: 'number', role: 'value', read: true, write: false, icon: 'my-custom-icon.png' },
            native: {},
        });

        session.hooks.onVersion('idm701100'); // idm701100's own definition has this field writable: true
        await flush();
        await flush();

        const obj = adapter.objects.get(fullId);
        expect(obj.common.write).to.be.true;
        expect(obj.common.icon).to.equal('my-custom-icon.png'); // untouched by the sync
    });

    it('sets common.states on a field with a confirmed enum mapping (e.g. Heizkreis-A.Betriebsart), so admin/visualization shows text instead of the bare number', async () => {
        session.hooks.onVersion('idm701100');
        await flush();
        await flush();

        const obj = adapter.objects.get(`${adapter.namespace}.Heizkreis-A.Betriebsart`);
        expect(obj.common.states).to.deep.equal({
            '0': 'Automatik-Betrieb (nach Uhrenprogramm)',
            '1': 'Dauer-Nennbetrieb',
            '2': 'Dauer-Sparbetrieb',
            '3': 'aus',
            '4': 'Konstanttemperaturbetrieb',
            '5': 'Kühlen',
        });
        // the raw value itself is unaffected - still the plain number, never the display text
        expect(obj.common.type).to.equal('number');
    });

    it('onVersion hook syncs a newly-added common.states mapping onto an ALREADY-EXISTING object too', async () => {
        const fullId = `${adapter.namespace}.Heizkreis-A.Betriebsart`;
        adapter.objects.set(fullId, {
            type: 'state',
            common: { name: 'Heizkreis-A.Betriebsart', type: 'number', role: 'value', read: true, write: true },
            native: {},
        });

        session.hooks.onVersion('idm701100');
        await flush();
        await flush();

        const obj = adapter.objects.get(fullId);
        expect(obj.common.states).to.deep.equal({
            '0': 'Automatik-Betrieb (nach Uhrenprogramm)',
            '1': 'Dauer-Nennbetrieb',
            '2': 'Dauer-Sparbetrieb',
            '3': 'aus',
            '4': 'Konstanttemperaturbetrieb',
            '5': 'Kühlen',
        });
    });

    it('sets a per-field common.states mapping for a PARTIALLY confirmed enum (RaumeinflussAuf), leaving the unconfirmed raw values out rather than guessing', async () => {
        session.hooks.onVersion('idm701100');
        await flush();
        await flush();

        // Klaus, 2026-12-23: only raw 0 (the circuit's own name) and raw 3 ("kein Einfluss") are
        // confirmed by live data so far - raw 1/2 (the paired partner / both circuits) are his own
        // strong suspicion, not yet backed by a data point, so they must NOT appear here.
        expect(adapter.objects.get(`${adapter.namespace}.Heizkreis-A.RaumeinflussAuf`).common.states)
            .to.deep.equal({ '0': 'Heizkreis A', '3': 'kein Einfluss' });
        expect(adapter.objects.get(`${adapter.namespace}.Heizkreis-B.RaumeinflussAuf`).common.states)
            .to.deep.equal({ '0': 'Heizkreis B', '3': 'kein Einfluss' });
    });

    it('sets common.states on the plain Raumeinfluss on/off toggle too (0 = aus, 1 = ein)', async () => {
        session.hooks.onVersion('idm701100');
        await flush();
        await flush();

        expect(adapter.objects.get(`${adapter.namespace}.Heizkreis-A.Raumeinfluss`).common.states)
            .to.deep.equal({ '0': 'aus', '1': 'ein' });
        expect(adapter.objects.get(`${adapter.namespace}.Heizkreis-B.Raumeinfluss`).common.states)
            .to.deep.equal({ '0': 'aus', '1': 'ein' });
    });

    it('logs which firmware versions have a data block definition available, once ready', () => {
        const infoCall = adapter.log.info.getCalls().find(c => /data block definitions available for/.test(c.args[0]));
        expect(infoCall, 'expected a log.info call listing the available versions').to.exist;
        expect(infoCall.args[0]).to.match(/idm701100/);
    });

    it('onVersion hook logs which definition was selected for a known version', async () => {
        session.hooks.onVersion('idm701100');
        await flush();

        expect(adapter.log.warn.called, 'a known version should not log a warning').to.be.false;
        const infoCall = adapter.log.info.getCalls().find(c => /heat pump reports version "idm701100"/.test(c.args[0]));
        expect(infoCall, 'expected a log.info call naming the selected definition').to.exist;
        expect(infoCall.args[0]).to.match(/using its bundled data block definition/);
    });

    it('onVersion hook logs a warning when the reported version has no known data block definition', async () => {
        session.hooks.onVersion('totally-unknown-version');
        await flush();

        const warnCall = adapter.log.warn.getCalls().find(c => /no data block definition is available/.test(c.args[0]));
        expect(warnCall, 'expected a log.warn call about the missing definition').to.exist;
    });

    it('onNeedStates hook creates states once and is a no-op afterwards', async () => {
        const createStatesSpy = sinon.spy(adapter, 'CreateStates');

        session.hooks.onVersion('idm701100'); // first creation, via onVersion
        await flush();
        await flush();
        expect(createStatesSpy.callCount).to.equal(1);
        expect(adapter.statesCreated).to.be.true;

        session.hooks.onNeedStates(); // request_data()'s "just in case" call
        await flush();
        expect(createStatesSpy.callCount, 'should not re-run CreateStates once already created').to.equal(1);
    });

    it('onDataBlockText hook sets the named data block state', async () => {
        session.hooks.onDataBlockText('Data_block_7', 'padding:0; some:text; ');
        await flush();
        expect(adapter.states.get(`${adapter.namespace}.Data_block_7`)).to.deep.equal({ val: 'padding:0; some:text; ', ack: true });
    });

    it('onFieldUpdate hook (setIDMState) sets the state and tracks it as the last acknowledged value', async () => {
        session.hooks.onFieldUpdate('Heizkreis-A.Betriebsart', 3);
        await flush();
        expect(adapter.states.get(`${adapter.namespace}.Heizkreis-A.Betriebsart`)).to.deep.equal({ val: 3, ack: true });
        expect(adapter.lastAckedValue.get('Heizkreis-A.Betriebsart')).to.equal(3);
    });

    describe('measuredWireLengths persistence (see loadMeasuredWireLengths() / the onWireLengthLearned hook)', () => {
        it('onWireLengthLearned hook persists a newly confirmed wireLength to the info.measuredWireLengths state', async () => {
            session.hooks.onWireLengthLearned('idm701100', '07', 30);
            await flush();

            expect(adapter.states.get(`${adapter.namespace}.info.measuredWireLengths`)).to.deep.equal({
                val: JSON.stringify({ idm701100: { '07': 30 } }),
                ack: true,
            });
            expect(adapter.measuredWireLengths).to.deep.equal({ idm701100: { '07': 30 } });

            // A second, different block (same or another version) merges in rather than replacing.
            session.hooks.onWireLengthLearned('idm701100', '09', 12);
            await flush();
            expect(adapter.states.get(`${adapter.namespace}.info.measuredWireLengths`).val).to.equal(
                JSON.stringify({ idm701100: { '07': 30, '09': 12 } })
            );
        });

        it('loadMeasuredWireLengths() seeds idm with whatever was persisted in a PREVIOUS run before the session starts', async () => {
            const createAdapter = proxyquire('./main.js', {
                '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
                './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
            });
            FakeIdmSession.instances = [];
            const freshAdapter = createAdapter({
                config: { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 },
            });
            // Pre-populate the persisted state BEFORE 'ready' fires (process.nextTick - see
            // FakeAdapterBase's constructor), simulating a restart after a previous run had
            // already confirmed this block's wireLength.
            freshAdapter.states.set(`${freshAdapter.namespace}.info.measuredWireLengths`, {
                val: JSON.stringify({ idm701100: { '07': 30 } }),
                ack: true,
            });

            clock.runMicrotasks();
            await flush();

            expect(freshAdapter.measuredWireLengths).to.deep.equal({ idm701100: { '07': 30 } });
            expect(freshAdapter.idm.getVerifiedBlockWireLength('idm701100', '07'),
                'a restored value is a candidate, not yet trusted - see idm.seedMeasuredWireLength()').to.be.null;
            const infoCall = freshAdapter.log.info.getCalls().find(c => /restored 1 previously-measured wireLength\(s\)/.test(c.args[0]));
            expect(infoCall, 'expected a log.info call about the restored wireLength(s)').to.exist;

            // The seeded value only counts as the FIRST of the two matching measurements every
            // restart still requires (see idm.seedMeasuredWireLength()'s comment) - confirm that
            // by recording one more matching measurement directly against the same idm instance.
            expect(freshAdapter.idm.recordMeasuredWireLength('idm701100', '07', 30).status).to.equal('confirmed');
        });

        it('loadMeasuredWireLengths() tolerates a missing/corrupted state and just starts fresh', async () => {
            // The shared beforeEach's adapter never had this state written, so it starts as null -
            // this is really exercising parseMeasuredWireLengths(undefined) via the real flow.
            expect(adapter.measuredWireLengths).to.deep.equal({});
        });
    });

    it('onUnload stops the session', async () => {
        expect(session.stopped).to.be.false;
        await new Promise(resolve => adapter.onUnload(resolve));
        expect(session.stopped).to.be.true;
    });

    it('onUnload does nothing (and does not throw) if called before the session was created', () => {
        const bareAdapter = Object.create(Object.getPrototypeOf(adapter));
        bareAdapter.session = null;
        bareAdapter.log = adapter.log;
        expect(() => bareAdapter.onUnload(() => {})).to.not.throw();
    });

    describe('onMessage (admin UI "Scan data blocks" button - see IdmSession#scanDataBlocks())', () => {
        it('replies with an error for an unknown command instead of silently doing nothing', () => {
            adapter.onMessage({ command: 'notARealCommand', from: 'admin.0', callback: 'cb1' });
            expect(adapter.sendTo.calledOnceWith('admin.0', 'notARealCommand', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
        });

        it('ignores a message with no callback (nothing to reply to) without throwing', () => {
            expect(() => adapter.onMessage({ command: 'notARealCommand', from: 'admin.0' })).to.not.throw();
            expect(adapter.sendTo.called).to.be.false;
        });

        describe('startBlockScan - starts the scan but does not wait for it (see onMessage()\'s own comment for why)', () => {
            it('replies with an error if the session is not ready yet', () => {
                const bareAdapter = Object.create(Object.getPrototypeOf(adapter));
                bareAdapter.session = null;
                bareAdapter.sendTo = sinon.stub();
                bareAdapter.handleStartBlockScanMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: {} });
                expect(bareAdapter.sendTo.calledOnceWith('admin.0', 'startBlockScan', sinon.match({ error: sinon.match(/not ready/) }), 'cb1')).to.be.true;
            });

            it('rejects an invalid block range instead of forwarding it to the session', () => {
                session.scanDataBlocks = sinon.stub().resolves([]);
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: { from: '20', to: '00' } }); // from > to
                expect(session.scanDataBlocks.called, 'should never even ask the session').to.be.false;
                expect(adapter.sendTo.calledOnceWith('admin.0', 'startBlockScan', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });

            it('replies with an error right away if a scan is already running, instead of pretending to start a second one', () => {
                session.blockScan = { index: 1, blockIds: ['00', '01', '02'] };
                session.scanDataBlocks = sinon.stub().resolves([]);
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: {} });
                expect(session.scanDataBlocks.called).to.be.false;
                expect(adapter.sendTo.calledOnceWith('admin.0', 'startBlockScan', sinon.match({ error: sinon.match(/already in progress/) }), 'cb1')).to.be.true;
            });

            it('expands the given from/to range into the full block id list, defaulting to 00-20 when omitted', () => {
                session.scanDataBlocks = sinon.stub().returns(new Promise(() => {})); // never resolves - irrelevant here
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: {} });
                expect(session.scanDataBlocks.calledOnce).to.be.true;
                const blockIds = session.scanDataBlocks.firstCall.args[0];
                expect(blockIds).to.deep.equal(Array.from({ length: 0x21 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0')));
            });

            it('expands a custom from/to range', () => {
                session.scanDataBlocks = sinon.stub().returns(new Promise(() => {}));
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: { from: '05', to: '08' } });
                expect(session.scanDataBlocks.firstCall.args[0]).to.deep.equal(['05', '06', '07', '08']);
            });

            it('replies with { started: true, total } immediately, without waiting for the scan itself to finish', () => {
                let resolveScan;
                session.scanDataBlocks = sinon.stub().returns(new Promise(resolve => { resolveScan = resolve; }));
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: { from: '07', to: '07' } });
                // Still pending - scanDataBlocks()'s own promise above was never resolved - and yet:
                expect(adapter.sendTo.calledOnceWith('admin.0', 'startBlockScan', { started: true, total: 1 }, 'cb1')).to.be.true;
                resolveScan([]); // avoid leaking a dangling promise into later tests
            });
        });

        describe('getBlockScanProgress - polled by the admin page until a scan started via startBlockScan is done', () => {
            it('replies with an error if no scan has ever been started', () => {
                adapter.onMessage({ command: 'getBlockScanProgress', from: 'admin.0', callback: 'cb1', message: {} });
                expect(adapter.sendTo.calledOnceWith('admin.0', 'getBlockScanProgress', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });

            it('reports { running: true, index, total } while session.blockScan is still set', () => {
                session.blockScan = { index: 2, blockIds: ['00', '01', '02', '03'] };
                adapter.onMessage({ command: 'getBlockScanProgress', from: 'admin.0', callback: 'cb1', message: {} });
                expect(adapter.sendTo.calledOnceWith('admin.0', 'getBlockScanProgress', { running: true, index: 2, total: 4 }, 'cb1')).to.be.true;
            });

            it('reports the results and the connected firmware version once the scan has finished successfully', async () => {
                const results = [{ block: '07', raw: '01F20007AABB', outcome: 'ok' }];
                session.scanDataBlocks = sinon.stub().resolves(results);
                adapter.idmControlVersion = 'idm701100';
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: { from: '07', to: '07' } });
                await flush();
                adapter.onMessage({ command: 'getBlockScanProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(adapter.sendTo.calledWith('admin.0', 'getBlockScanProgress',
                    { running: false, done: true, results, version: 'idm701100' }, 'cb2')).to.be.true;
            });

            it('reports an error (not a thrown/unhandled rejection) if the scan itself rejected', async () => {
                session.scanDataBlocks = sinon.stub().rejects(new Error('something went wrong mid-scan'));
                adapter.onMessage({ command: 'startBlockScan', from: 'admin.0', callback: 'cb1', message: {} });
                await flush();
                adapter.onMessage({ command: 'getBlockScanProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(adapter.sendTo.calledWith('admin.0', 'getBlockScanProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/something went wrong/) }), 'cb2')).to.be.true;
            });
        });
    });

    describe('writing values: min/max enforcement', () => {
        /** Reports idm701100 and waits for CreateStates() to finish populating stateNameMap. */
        async function reportVersionAndCreateStates() {
            session.hooks.onVersion('idm701100');
            await flush();
            await flush();
        }

        it('enqueues a write that is within the configured min/max range', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Heizkreis-A.Betriebsart`; // betrieb_A, min 0 / max 5

            adapter.onStateChange(id, { val: 2, ack: false });
            await flush();

            expect(session.enqueued, 'value within range should have been enqueued').to.have.lengthOf(1);
            expect(adapter.log.error.called, 'no error should have been logged').to.be.false;
        });

        it('rejects a write above the configured maximum and does not enqueue it', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Heizkreis-A.Betriebsart`; // betrieb_A, min 0 / max 5

            adapter.onStateChange(id, { val: 42, ack: false });
            await flush();

            expect(session.enqueued, 'out-of-range value must never reach the send queue').to.be.empty;
            expect(adapter.log.error.calledOnce, 'an error should have been logged').to.be.true;
            expect(adapter.log.error.firstCall.args[0]).to.match(/above the maximum/);
        });

        it('rejects a write below the configured minimum and does not enqueue it', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Heizkreis-A.Betriebsart`; // betrieb_A, min 0 / max 5

            adapter.onStateChange(id, { val: -1, ack: false });
            await flush();

            expect(session.enqueued).to.be.empty;
            expect(adapter.log.error.calledOnce).to.be.true;
            expect(adapter.log.error.firstCall.args[0]).to.match(/below the minimum/);
        });

        it('reverts the displayed value to the last acknowledged one after rejecting an out-of-range write', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Heizkreis-A.Betriebsart`;

            // Simulate a previously received/accepted value of 1 (ack = true), as if it had
            // come from the heat pump or from an earlier, accepted write.
            adapter.setIDMState('Heizkreis-A.Betriebsart', 1);
            await flush();
            expect(adapter.states.get(id)).to.deep.equal({ val: 1, ack: true });

            // The user (or a script) now writes an out-of-range value.
            adapter.onStateChange(id, { val: 42, ack: false });
            await flush();

            // The state should have been reverted back to the last known-good value, not left
            // showing 42 as if the heat pump had accepted it.
            expect(adapter.states.get(id)).to.deep.equal({ val: 1, ack: true });
            expect(session.enqueued).to.be.empty;
        });

        it('still enqueues writes for fields with no configured min/max (unchanged behavior)', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Warmwasser.Sollwert`; // WW_soll - no min/max configured

            adapter.onStateChange(id, { val: 999999, ack: false });
            await flush();

            expect(session.enqueued, 'fields without configured limits are not restricted').to.have.lengthOf(1);
        });

        it('does nothing for a non-writable state even if it somehow arrives with ack=false', async () => {
            await reportVersionAndCreateStates();
            // Frostschutz A (frost_A) is read-only (writable: false)
            const id = `${adapter.namespace}.Heizkreis-A.Frostschutz`;

            adapter.onStateChange(id, { val: 1, ack: false });
            await flush();

            expect(session.enqueued).to.be.empty;
        });

        it('refuses a write while session.writeLearnActive is set, reverting the displayed value, like an out-of-range write', async () => {
            await reportVersionAndCreateStates();
            const id = `${adapter.namespace}.Heizkreis-A.Betriebsart`;

            adapter.setIDMState('Heizkreis-A.Betriebsart', 1); // a previously accepted value
            await flush();

            session.writeLearnActive = true;
            adapter.onStateChange(id, { val: 2, ack: false });
            await flush();

            expect(session.enqueued, 'a write-learn run owns the write queue right now').to.be.empty;
            expect(adapter.states.get(id)).to.deep.equal({ val: 1, ack: true });
            expect(adapter.log.error.calledOnce).to.be.true;
            expect(adapter.log.error.firstCall.args[0]).to.match(/write-learn test is currently running/);
        });
    });

    describe('getHealth (ioBroker\'s "system health" feature - see buildHealthFindings())', () => {
        async function reportVersionAndCreateStates(version) {
            session.hooks.onVersion(version);
            await flush();
            await flush();
        }

        it('returns an empty array when nothing is wrong', async () => {
            await reportVersionAndCreateStates('idm701100');
            adapter.onMessage({ command: 'getHealth', from: 'admin.0', callback: 'cb1' });
            expect(adapter.sendTo.calledOnceWith('admin.0', 'getHealth', [], 'cb1')).to.be.true;
        });

        it('does nothing (no reply) if no callback is given, like every other command', async () => {
            await reportVersionAndCreateStates('idm701100');
            expect(() => adapter.onMessage({ command: 'getHealth', from: 'admin.0' })).to.not.throw();
            expect(adapter.sendTo.called).to.be.false;
        });

        it('flags an unsupported firmware version as an error-severity "config" finding', async () => {
            await reportVersionAndCreateStates('totally_unknown_version');
            expect(adapter.idmControlVersionSupported).to.be.false;

            adapter.onMessage({ command: 'getHealth', from: 'admin.0', callback: 'cb1' });

            const findings = adapter.sendTo.firstCall.args[2];
            expect(findings).to.have.lengthOf(1);
            expect(findings[0]).to.include({ check: 'unsupportedFirmwareVersion', severity: 'error', lens: 'config', subject: 'totally_unknown_version' });
            expect(findings[0].title.en).to.be.a('string').and.not.empty;
            expect(findings[0].title.de).to.be.a('string').and.not.empty;
        });

        it('does not flag a recognized firmware version', async () => {
            await reportVersionAndCreateStates('idm701100');
            expect(adapter.idmControlVersionSupported).to.be.true;

            adapter.onMessage({ command: 'getHealth', from: 'admin.0', callback: 'cb1' });
            expect(adapter.sendTo.firstCall.args[2]).to.deep.equal([]);
        });

        it('flags a field whose decoded value ioBroker\'s own core rejected (wrong min/max/identity)', async () => {
            await reportVersionAndCreateStates('idm701100');
            sinon.stub(adapter, 'setStateAsync').rejects(new Error('has value "30" greater than max "20"'));

            adapter.setIDMState('Waermepumpe.MaximaleSpreizung', 30);
            await flush();

            adapter.onMessage({ command: 'getHealth', from: 'admin.0', callback: 'cb1' });
            const findings = adapter.sendTo.lastCall.args[2];
            expect(findings).to.have.lengthOf(1);
            expect(findings[0]).to.include({ check: 'fieldWriteRejected', severity: 'warning', lens: 'config', subject: 'Waermepumpe.MaximaleSpreizung' });
            expect(findings[0].message.en).to.match(/30/);
            expect(findings[0].link).to.equal(`#tab-objects/select/${adapter.namespace}.Waermepumpe.MaximaleSpreizung`);
        });

        it('keeps only the latest rejection per field, not a growing list', async () => {
            await reportVersionAndCreateStates('idm701100');
            sinon.stub(adapter, 'setStateAsync').rejects(new Error('nope'));

            adapter.setIDMState('Waermepumpe.MaximaleSpreizung', 30);
            await flush();
            adapter.setIDMState('Waermepumpe.MaximaleSpreizung', 31);
            await flush();

            adapter.onMessage({ command: 'getHealth', from: 'admin.0', callback: 'cb1' });
            const findings = adapter.sendTo.lastCall.args[2];
            expect(findings.filter(f => f.subject === 'Waermepumpe.MaximaleSpreizung')).to.have.lengthOf(1);
            expect(findings[0].message.en).to.match(/31/);
        });
    });

    describe('onMessage (admin UI "write-learn mode" - see lib/write-learn.js)', () => {
        let wlAdapter, wlSession, runWriteLearnTestStub, buildPresetStub, listPresetsStub;

        beforeEach(async () => {
            FakeIdmSession.instances = [];
            runWriteLearnTestStub = sinon.stub();
            buildPresetStub = sinon.stub();
            listPresetsStub = sinon.stub().returns([{ name: 'heizkreis-bcd-kuehlung', label: 'Heizkreis B/C/D + Kühlung A/B' }]);

            const createAdapter = proxyquire('./main.js', {
                '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
                './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
                './lib/write-learn': { runWriteLearnTest: runWriteLearnTestStub, '@noCallThru': true },
                './lib/write-learn-presets': { buildPreset: buildPresetStub, listPresets: listPresetsStub, '@noCallThru': true },
            });
            wlAdapter = createAdapter({
                config: { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 },
            });
            clock.runMicrotasks();
            await flush();
            wlSession = FakeIdmSession.instances[0];
            wlAdapter.idmControlVersion = 'idm701100'; // pretend a known firmware is already connected
        });

        it('listWriteLearnPresets replies with the available presets (static metadata, no session needed)', () => {
            wlAdapter.onMessage({ command: 'listWriteLearnPresets', from: 'admin.0', callback: 'cb1' });
            expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'listWriteLearnPresets',
                { presets: [{ name: 'heizkreis-bcd-kuehlung', label: 'Heizkreis B/C/D + Kühlung A/B' }] }, 'cb1')).to.be.true;
        });

        describe('startWriteLearnTest', () => {
            it('replies with an error if the session is not ready yet', () => {
                const bareAdapter = Object.create(Object.getPrototypeOf(wlAdapter));
                bareAdapter.session = null;
                bareAdapter.sendTo = sinon.stub();
                bareAdapter.handleStartWriteLearnTestMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: {} });
                expect(bareAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/not connected/) }), 'cb1')).to.be.true;
            });

            it('replies with an error if no firmware version is known yet, without ever building the preset', () => {
                wlAdapter.idmControlVersion = undefined;
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/not connected/) }), 'cb1')).to.be.true;
                expect(buildPresetStub.called).to.be.false;
            });

            it('rejects a run if a data block scan is already in progress', () => {
                wlSession.blockScan = { index: 1, blockIds: ['00'] };
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/already in progress/) }), 'cb1')).to.be.true;
                expect(buildPresetStub.called).to.be.false;
            });

            it('rejects starting a second run while one is already running', () => {
                runWriteLearnTestStub.returns(new Promise(() => { })); // never resolves
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/already in progress/) }), 'cb2')).to.be.true;
                expect(runWriteLearnTestStub.calledOnce, 'the second request must never actually start a second run').to.be.true;
            });

            it('rejects a wrong or missing confirmation text, server-side, without ever building the preset', () => {
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'idm' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/confirmation/) }), 'cb1')).to.be.true;
                expect(buildPresetStub.called).to.be.false;

                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { preset: 'heizkreis-bcd-kuehlung' } }); // missing entirely
                expect(wlAdapter.sendTo.calledWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/confirmation/) }), 'cb2')).to.be.true;
            });

            it('rejects an unknown preset name', () => {
                buildPresetStub.returns(null);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'nope', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/unknown preset/) }), 'cb1')).to.be.true;
            });

            it('rejects a preset that builds no fields for the connected firmware', () => {
                buildPresetStub.returns([]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest', sinon.match({ error: sinon.match(/no fields/) }), 'cb1')).to.be.true;
            });

            it('replies with { started: true, total, items } immediately and sets session.writeLearnActive for the duration of the run', async () => {
                let resolveRun;
                runWriteLearnTestStub.returns(new Promise(resolve => { resolveRun = resolve; }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);

                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'startWriteLearnTest',
                    { started: true, total: 1, items: [{ label: 'A', function: 1 }] }, 'cb1')).to.be.true;
                expect(wlSession.writeLearnActive, 'should be set as soon as the run starts, not only once it finishes').to.be.true;

                expect(wlSession.request_data.called, 'must not resume polling before the run has actually ended').to.be.false;
                resolveRun([{ item: { label: 'A' }, outcome: 'ok', tests: [] }]);
                await flush();
                expect(wlSession.writeLearnActive, 'must be cleared again once the run resolves').to.be.false;
                expect(wlAdapter.writeLearnRunning).to.be.false;
                // Klaus, 2026-12-12: "nach dem stoppen des write tests liest der adapter nichts
                // mehr" - request_data() silently refuses to do anything (or reschedule itself)
                // while writeLearnActive is true, so nothing would ever resume normal polling
                // once a run ends unless this calls it explicitly, exactly like advanceBlockScan()
                // already does for a plain block scan.
                expect(wlSession.request_data.calledOnce, 'must resume normal polling once the run ends').to.be.true;
            });

            it('clears session.writeLearnActive and writeLearnRunning even if the run itself rejects', async () => {
                let rejectRun;
                runWriteLearnTestStub.returns(new Promise((resolve, reject) => { rejectRun = reject; }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);

                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                rejectRun(new Error('a write did not finish sending within 20000ms'));
                await flush();

                expect(wlSession.writeLearnActive, 'a crashed run must not permanently wedge every future write').to.be.false;
                expect(wlAdapter.writeLearnRunning, 'a crashed run must not permanently block starting another one').to.be.false;
                expect(wlSession.request_data.calledOnce, 'a crashed run must not leave the adapter reading nothing forever either').to.be.true;
            });

            it('logs which field is being tested now, at info level, every time onProgress fires', () => {
                runWriteLearnTestStub.returns(new Promise(() => { }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                const onProgress = runWriteLearnTestStub.firstCall.args[4].onProgress;
                onProgress({ index: 2, total: 5, item: { label: 'Heizkreis-B.RaumeinflussAuf', function: 34 } });

                expect(wlAdapter.log.info.calledWithMatch(/write-learn: testing "Heizkreis-B\.RaumeinflussAuf" \(function 34, 3\/5\)/)).to.be.true;
            });

            it('logs a confirmed/no-effect test result at info level, with the field, test value and decoded changes', () => {
                runWriteLearnTestStub.returns(new Promise(() => { }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                const onItemComplete = runWriteLearnTestStub.firstCall.args[4].onItemComplete;
                const item = { label: 'Heizkreis-B.RaumeinflussAuf', function: 34 };
                const itemReport = {
                    item, outcome: 'ok', tests: [{
                        testValue: 2, outcome: 'confirmed', restored: true,
                        changes: [{ block: '04', label: 'Heizkreis-B.RaumeinflussAuf', func: 34, beforeHex: '01', afterHex: '02', beforeValue: 1, afterValue: 2 }],
                    }],
                };
                onItemComplete({ index: 0, total: 1, item, itemReport });

                expect(wlAdapter.log.warn.called, 'a clean confirmed result needs no attention').to.be.false;
                expect(wlAdapter.log.info.calledWithMatch(
                    /write-learn: "Heizkreis-B\.RaumeinflussAuf" \(function 34\) test value 2 -> confirmed\. Changes: 04 Heizkreis-B\.RaumeinflussAuf \[func=34\]: 01 -> 02 \(1 -> 2\)/
                )).to.be.true;
            });

            it('logs a collision/ambiguous/restore-mismatch test result at WARN level (not info), so it stands out', () => {
                runWriteLearnTestStub.returns(new Promise(() => { }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                const onItemComplete = runWriteLearnTestStub.firstCall.args[4].onItemComplete;
                const item = { label: 'Heizkreis-C.RaumeinflussAuf', function: 76 };
                const itemReport = {
                    item, outcome: 'ok', tests: [{
                        testValue: 1, outcome: 'collision', restored: false,
                        changes: [
                            { block: '04', label: 'Heizkreis-C.RaumeinflussAuf', func: 76, beforeHex: '00', afterHex: '01', beforeValue: 0, afterValue: 1 },
                            { block: '07', label: 'Heizkreis-X.Unrelated', func: 99, beforeHex: '05', afterHex: '09', beforeValue: 5, afterValue: 9 },
                        ],
                    }],
                };
                onItemComplete({ index: 0, total: 1, item, itemReport });

                expect(wlAdapter.log.warn.calledWithMatch(
                    /write-learn: "Heizkreis-C\.RaumeinflussAuf" \(function 76\) test value 1 -> collision, NOT restored\. Changes: .*Heizkreis-X\.Unrelated/
                )).to.be.true;
                expect(wlAdapter.log.info.calledWithMatch(/test value 1 -> collision/),
                    'must not ALSO log the test result itself at info level').to.be.false;
            });

            it('logs an error outcome at WARN level with a hint to check the physical panel', () => {
                runWriteLearnTestStub.returns(new Promise(() => { }));
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                const onItemComplete = runWriteLearnTestStub.firstCall.args[4].onItemComplete;
                const item = { label: 'Does.NotExist', function: 12345 };
                const itemReport = { item, outcome: 'error', error: 'a write did not finish sending within 20000ms' };
                onItemComplete({ index: 0, total: 1, item, itemReport });

                expect(wlAdapter.log.warn.calledWithMatch(
                    /write-learn: "Does\.NotExist" \(function 12345\) -> ERROR: a write did not finish sending within 20000ms.*check this field at the physical panel/
                )).to.be.true;
            });

            describe('onNeedsConfirmation - pausing the run for the admin UI (see continueWriteLearnTest below)', () => {
                it('sets writeLearnPaused, logs a WARN, and reports it via getWriteLearnProgress while waiting', () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                    const itemReport = { item, outcome: 'error', error: 'a write did not finish sending within 20000ms' };
                    opts.onNeedsConfirmation({ index: 2, total: 5, item, itemReport }); // never awaited here - that's the whole point, it stays pending

                    expect(wlAdapter.log.warn.calledWithMatch(/write-learn: paused after "Heizkreis-C\.Betriebsart" \(function 34\).*before testing the next field \(4\/5\)/)).to.be.true;

                    wlAdapter.sendTo.resetHistory();
                    wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                    expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress', sinon.match({
                        running: true,
                        paused: { index: 2, total: 5, item, itemReport },
                    }), 'cb2')).to.be.true;
                });

                it('resolves with "continue" (not aborted) once continueWriteLearnTest reports { action: "continue" }, and clears writeLearnPaused', async () => {
                    let resolveRun;
                    runWriteLearnTestStub.returns(new Promise((resolve) => { resolveRun = resolve; }));
                    buildPresetStub.returns([
                        { label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 },
                        { label: 'B', function: 2, length: 1, factor: 1, testDelta: 1 },
                    ]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'A', function: 1 };
                    const itemReport = { item, outcome: 'error', error: 'boom' };
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 2, item, itemReport });
                    let decision;
                    confirmationPromise.then((d) => { decision = d; });

                    expect(wlAdapter.writeLearnPaused, 'set while awaiting confirmation').to.not.be.null;

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'continue' } });
                    await flush();

                    expect(decision, 'the Promise onNeedsConfirmation returned resolves with the choice').to.equal('continue');
                    expect(wlAdapter.writeLearnPaused, 'cleared again once resolved').to.be.null;
                    expect(wlAdapter.sendTo.calledWith('admin.0', 'continueWriteLearnTest', { ok: true }, 'cb2')).to.be.true;

                    // the run itself resolves normally afterwards - not marked aborted
                    resolveRun([itemReport, { item: { label: 'B' }, outcome: 'ok', tests: [] }]);
                    await flush();
                    expect(wlAdapter.writeLearnResult.aborted).to.be.false;
                });

                it('resolves with "abort" for { action: "abort" }, and the final result is reported with aborted: true', async () => {
                    let resolveRun;
                    runWriteLearnTestStub.returns(new Promise((resolve) => { resolveRun = resolve; }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'A', function: 1 };
                    const itemReport = { item, outcome: 'error', error: 'boom' };
                    opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'abort' } });
                    await flush();

                    expect(wlAdapter.log.warn.calledWithMatch(/write-learn: run aborted by confirmation from the admin UI/)).to.be.true;

                    // the stub's own Promise resolving afterwards (as runWriteLearnTest() itself
                    // would, having stopped early) is what then reports the final, partial result.
                    resolveRun([itemReport]);
                    await flush();
                    expect(wlAdapter.writeLearnResult.aborted).to.be.true;
                    // Aborting is one of the ways a run "ends" too - polling must resume here just
                    // the same as on a normal finish or a crash (see the other two finally-block
                    // tests above for the full story behind this assertion).
                    expect(wlSession.request_data.calledOnce, 'must resume normal polling after an abort too').to.be.true;
                });

                it('treats anything other than "abort" as "continue" (same as leaving action out)', async () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'A', function: 1 };
                    const itemReport = { item, outcome: 'error', error: 'boom' };
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport });
                    let decision;
                    confirmationPromise.then((d) => { decision = d; });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: {} });
                    await flush();

                    expect(decision).to.equal('continue');
                });

                it('on "recheck", calls recheck() and resolves with "continue" (clearing the pause) once it reports nothing is different anymore', async () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                    const itemReport = { item, outcome: 'collision', tests: [{ testValue: 1, outcome: 'collision', restored: false, changes: [] }] };
                    const recheck = sinon.stub().resolves([]);
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport, recheck });
                    let decision;
                    confirmationPromise.then((d) => { decision = d; });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'recheck' } });
                    await flush();

                    expect(recheck.calledOnce, 'the item\'s own recheck() must be called, not a fresh scan of its own').to.be.true;
                    expect(decision, 'a clean recheck must resolve the pause exactly like "continue"').to.equal('continue');
                    expect(wlAdapter.writeLearnPaused, 'cleared once the recheck comes back clean').to.be.null;
                    expect(wlAdapter.log.info.calledWithMatch(/write-learn: "Heizkreis-C\.Betriebsart" now matches its baseline again after the manual correction/)).to.be.true;
                });

                it('on "recheck", stays paused and updates writeLearnPaused.recheckChanges when recheck() still finds a mismatch, then lets a later "continue" move on', async () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                    const itemReport = { item, outcome: 'collision', tests: [{ testValue: 1, outcome: 'collision', restored: false, changes: [] }] };
                    const stillDiffering = [{ block: '07', label: 'Heizkreis-X.Unrelated', func: 99, beforeHex: '05', afterHex: '09', beforeValue: 5, afterValue: 9 }];
                    const recheck = sinon.stub().resolves(stillDiffering);
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport, recheck });
                    let decision;
                    confirmationPromise.then((d) => { decision = d; });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'recheck' } });
                    await flush();

                    expect(decision, 'must still be pending - a mismatch must not resolve the pause').to.be.undefined;
                    // itemReport is mutated in place (recheckAttempts appended - see below), so it
                    // is the SAME object on both sides of this comparison either way.
                    expect(wlAdapter.writeLearnPaused, 'stays paused, now carrying what is still different').to.deep.equal(
                        { index: 0, total: 1, item, itemReport, recheckChanges: stillDiffering });
                    expect(wlAdapter.log.warn.calledWithMatch(
                        /write-learn: "Heizkreis-C\.Betriebsart" still differs from its baseline after the manual correction.*Heizkreis-X\.Unrelated/
                    )).to.be.true;

                    // the person can still try continue/abort/recheck again afterwards - confirm "continue" still works
                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb3', message: { action: 'continue' } });
                    await flush();
                    expect(decision).to.equal('continue');
                    expect(wlAdapter.writeLearnPaused).to.be.null;
                });

                it('records every "recheck" attempt onto itemReport.recheckAttempts, so it also ends up in the final downloadable report - not just the live pause banner', async () => {
                    // Klaus, 2026-12-12, after stopping a run: "im download war der manuelle
                    // korrekturversuch und der re-scan nicht erwähnt" - itemReport is the SAME
                    // object runWriteLearnTest() already pushed into its own report array before
                    // ever calling onNeedsConfirmation (see lib/write-learn.js), so mutating it
                    // here is what makes a recheck attempt show up in the eventual report, too.
                    let resolveRun;
                    runWriteLearnTestStub.returns(new Promise((resolve) => { resolveRun = resolve; }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 72 };
                    const itemReport = { item, outcome: 'unknown-collision', tests: [{ testValue: 256, outcome: 'unknown-collision', restored: false, changes: [] }] };
                    const stillDiffering = [{ block: '07', label: 'Heizkreis-X.Unrelated', func: 99, beforeHex: '05', afterHex: '09', beforeValue: 5, afterValue: 9 }];
                    const recheck = sinon.stub();
                    recheck.onCall(0).resolves(stillDiffering); // first attempt: still different
                    recheck.onCall(1).resolves([]); // second attempt: matches again
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport, recheck });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'recheck' } });
                    await flush();
                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb3', message: { action: 'recheck' } });
                    await flush();

                    expect(itemReport.recheckAttempts).to.have.lengthOf(2);
                    expect(itemReport.recheckAttempts[0].matched).to.be.false;
                    expect(itemReport.recheckAttempts[0].changes).to.deep.equal(stillDiffering);
                    expect(itemReport.recheckAttempts[0].at).to.be.a('string');
                    expect(itemReport.recheckAttempts[1].matched).to.be.true;
                    expect(itemReport.recheckAttempts[1].changes).to.deep.equal([]);

                    // ...and it is still there once the run itself finishes - itemReport is the
                    // exact object the stubbed run "returns" below, same as a real run would.
                    resolveRun([itemReport]);
                    await flush();
                    await confirmationPromise;
                    expect(wlAdapter.writeLearnResult.report[0].recheckAttempts).to.have.lengthOf(2);
                });

                it('records a failed "recheck" attempt onto itemReport.recheckAttempts too, with its error, not just a log line', async () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                    const itemReport = { item, outcome: 'collision', tests: [{ testValue: 1, outcome: 'collision', restored: false, changes: [] }] };
                    const recheck = sinon.stub().rejects(new Error('a scan is already running'));
                    opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport, recheck });

                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'recheck' } });
                    await flush();

                    expect(itemReport.recheckAttempts).to.have.lengthOf(1);
                    expect(itemReport.recheckAttempts[0].error).to.equal('a scan is already running');
                    expect(itemReport.recheckAttempts[0].changes).to.be.undefined;
                });

                it('on "recheck", leaves the pause untouched and logs a warning if recheck() itself rejects', async () => {
                    runWriteLearnTestStub.returns(new Promise(() => { }));
                    buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                    wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                    const opts = runWriteLearnTestStub.firstCall.args[4];
                    const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                    const itemReport = { item, outcome: 'collision', tests: [{ testValue: 1, outcome: 'collision', restored: false, changes: [] }] };
                    const recheck = sinon.stub().rejects(new Error('a scan is already running'));
                    const confirmationPromise = opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport, recheck });
                    let decision;
                    confirmationPromise.then((d) => { decision = d; });

                    const pausedBeforeRecheck = wlAdapter.writeLearnPaused;
                    wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'recheck' } });
                    await flush();

                    expect(decision, 'a failed recheck must not resolve the pause').to.be.undefined;
                    expect(wlAdapter.writeLearnPaused, 'left exactly as it was before the failed recheck').to.deep.equal(pausedBeforeRecheck);
                    expect(wlAdapter.log.warn.calledWithMatch(/write-learn: re-check of "Heizkreis-C\.Betriebsart" failed: a scan is already running/)).to.be.true;
                });

                describe('keepalive ping while paused - see idm-session.js\'s "totally silent connection" watchdog', () => {
                    // Klaus, 2026-12-13, after a long pause for confirmation: the connection to the
                    // heat pump dropped on its own (idm-session.js's reconnect-timer watchdog, only
                    // ever reset by actually receiving data - and nothing at all is sent while
                    // write-learn holds session.writeLearnActive and is just sitting here waiting
                    // on a person), and the very next field then failed with "not connected to the
                    // heat pump control" - "kann sein, dass wir da in ein timeout laufen wenn ich zu
                    // lange warte um da beim write test was zu bestätigen". These tests cover the
                    // fix: a background ping, read-only, on an interval comfortably under
                    // this.config.reconnectinterval (90s here, configured in this describe's own
                    // beforeEach), for as long as the pause lasts.

                    it('pings a known data block on an interval while paused, and stops once the pause resolves', async () => {
                        sinon.stub(wlAdapter.idm, 'getSensorDataBlocks').returns(['07']);
                        wlSession.scanDataBlocks = sinon.stub().resolves([]);
                        runWriteLearnTestStub.returns(new Promise(() => { }));
                        buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                        wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                        const opts = runWriteLearnTestStub.firstCall.args[4];
                        const item = { label: 'Heizkreis-C.Betriebsart', function: 34 };
                        const itemReport = { item, outcome: 'error', error: 'boom' };
                        opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport });

                        expect(wlSession.scanDataBlocks.called, 'nothing yet - the interval has not fired').to.be.false;
                        await clock.tickAsync(45000); // half of reconnectinterval (90s)
                        expect(wlSession.scanDataBlocks.calledOnceWith(['07'], { quiet: true })).to.be.true;
                        await clock.tickAsync(45000);
                        expect(wlSession.scanDataBlocks.calledTwice).to.be.true;

                        wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb2', message: { action: 'continue' } });
                        await flush();
                        await clock.tickAsync(200000); // far past another interval - must not ping again
                        expect(wlSession.scanDataBlocks.calledTwice, 'must stop once the pause is over').to.be.true;
                    });

                    it('prefers a sensor data block over a settings block for the ping', async () => {
                        sinon.stub(wlAdapter.idm, 'getSensorDataBlocks').returns(['0B']);
                        sinon.stub(wlAdapter.idm, 'getDataBlocks').returns(['00', '01', '0B']);
                        wlSession.scanDataBlocks = sinon.stub().resolves([]);
                        runWriteLearnTestStub.returns(new Promise(() => { }));
                        buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                        wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                        const opts = runWriteLearnTestStub.firstCall.args[4];
                        const item = { label: 'A', function: 1 };
                        opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport: { item, outcome: 'error' } });

                        await clock.tickAsync(45000);
                        expect(wlSession.scanDataBlocks.calledOnceWith(['0B'], { quiet: true })).to.be.true;
                    });

                    it('falls back to any known data block when the firmware has no sensor blocks declared', async () => {
                        sinon.stub(wlAdapter.idm, 'getSensorDataBlocks').returns([]);
                        sinon.stub(wlAdapter.idm, 'getDataBlocks').returns(['00', '01']);
                        wlSession.scanDataBlocks = sinon.stub().resolves([]);
                        runWriteLearnTestStub.returns(new Promise(() => { }));
                        buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                        wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                        const opts = runWriteLearnTestStub.firstCall.args[4];
                        const item = { label: 'A', function: 1 };
                        opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport: { item, outcome: 'error' } });

                        await clock.tickAsync(45000);
                        expect(wlSession.scanDataBlocks.calledOnceWith(['00'], { quiet: true })).to.be.true;
                    });

                    it('never starts the ping at all if no data blocks are known for this firmware', async () => {
                        sinon.stub(wlAdapter.idm, 'getSensorDataBlocks').returns([]);
                        sinon.stub(wlAdapter.idm, 'getDataBlocks').returns([]);
                        wlSession.scanDataBlocks = sinon.stub().resolves([]);
                        runWriteLearnTestStub.returns(new Promise(() => { }));
                        buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                        wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                        const opts = runWriteLearnTestStub.firstCall.args[4];
                        const item = { label: 'A', function: 1 };
                        opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport: { item, outcome: 'error' } });

                        await clock.tickAsync(200000);
                        expect(wlSession.scanDataBlocks.called).to.be.false;
                    });

                    it('does not throw and just logs at debug when the ping itself fails (e.g. already reconnecting)', async () => {
                        sinon.stub(wlAdapter.idm, 'getSensorDataBlocks').returns(['07']);
                        wlSession.scanDataBlocks = sinon.stub().rejects(new Error('not connected to the heat pump control'));
                        runWriteLearnTestStub.returns(new Promise(() => { }));
                        buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                        wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });

                        const opts = runWriteLearnTestStub.firstCall.args[4];
                        const item = { label: 'A', function: 1 };
                        opts.onNeedsConfirmation({ index: 0, total: 1, item, itemReport: { item, outcome: 'error' } });

                        await clock.tickAsync(45000);
                        expect(wlAdapter.log.debug.calledWithMatch(/write-learn: keepalive ping while paused failed \(harmless\): not connected to the heat pump control/)).to.be.true;
                    });
                });
            });
        });

        describe('getWriteLearnProgress', () => {
            it('replies with an error if no run has ever been started', () => {
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb1', message: {} });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'getWriteLearnProgress', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });

            it('reports { running: true, index, total, label, completed: [] } while the run is in progress and nothing has finished yet', () => {
                const items = [
                    { label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 },
                    { label: 'B', function: 2, length: 1, factor: 1, testDelta: 1 },
                ];
                buildPresetStub.returns(items);
                runWriteLearnTestStub.callsFake((_session, _idm, _version, _items, opts) => {
                    opts.onProgress({ index: 1, total: 2, item: items[1] });
                    return new Promise(() => { });
                });
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress',
                    { running: true, index: 1, total: 2, label: 'B', completed: [], paused: null, initialValues: [] }, 'cb2')).to.be.true;
            });

            it('reports every item\'s own current value from onInitialValues, as soon as it fires - before the first item is even tested', () => {
                // Klaus, 2026-12-13: "value before kann ja gleich angezeigt werden".
                const items = [
                    { label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 },
                    { label: 'B', function: 2, length: 1, factor: 1, testDelta: 1 },
                ];
                buildPresetStub.returns(items);
                runWriteLearnTestStub.callsFake((_session, _idm, _version, _items, opts) => {
                    opts.onInitialValues([{ item: items[0], currentValue: 3 }, { item: items[1], currentValue: null }]);
                    return new Promise(() => { });
                });
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress', sinon.match({
                    running: true,
                    initialValues: [{ label: 'A', function: 1, currentValue: 3 }, { label: 'B', function: 2, currentValue: null }],
                }), 'cb2')).to.be.true;
            });

            it('reports completed so far (each with its full itemReport) alongside the item currently in progress', () => {
                const items = [
                    { label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 },
                    { label: 'B', function: 2, length: 1, factor: 1, testDelta: 1 },
                ];
                const itemAReport = { item: items[0], outcome: 'ok', tests: [{ testValue: 1, outcome: 'confirmed', changes: [], restored: true }] };
                buildPresetStub.returns(items);
                runWriteLearnTestStub.callsFake((_session, _idm, _version, _items, opts) => {
                    opts.onProgress({ index: 0, total: 2, item: items[0] });
                    opts.onItemComplete({ index: 0, total: 2, item: items[0], itemReport: itemAReport });
                    opts.onProgress({ index: 1, total: 2, item: items[1] });
                    return new Promise(() => { });
                });
                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress',
                    { running: true, index: 1, total: 2, label: 'B', completed: [itemAReport], paused: null, initialValues: [] }, 'cb2')).to.be.true;
            });

            it('reports the report and connected firmware version once the run finished successfully', async () => {
                const report = [{ item: { label: 'A' }, outcome: 'ok', tests: [{ testValue: 1, outcome: 'confirmed', changes: [], restored: true }] }];
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                runWriteLearnTestStub.resolves(report);

                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                await flush();
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress',
                    { running: false, done: true, report, version: 'idm701100', aborted: false }, 'cb2')).to.be.true;
            });

            it('reports an error (not a thrown/unhandled rejection) if the run itself rejected', async () => {
                buildPresetStub.returns([{ label: 'A', function: 1, length: 1, factor: 1, testDelta: 1 }]);
                runWriteLearnTestStub.rejects(new Error('a write did not finish sending'));

                wlAdapter.onMessage({ command: 'startWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { preset: 'heizkreis-bcd-kuehlung', confirmation: 'iDM' } });
                await flush();
                wlAdapter.onMessage({ command: 'getWriteLearnProgress', from: 'admin.0', callback: 'cb2', message: {} });
                expect(wlAdapter.sendTo.calledWith('admin.0', 'getWriteLearnProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/did not finish sending/) }), 'cb2')).to.be.true;
            });
        });

        describe('continueWriteLearnTest', () => {
            it('replies with an error if no write-learn test is currently waiting for confirmation', () => {
                wlAdapter.onMessage({ command: 'continueWriteLearnTest', from: 'admin.0', callback: 'cb1', message: { action: 'continue' } });
                expect(wlAdapter.sendTo.calledOnceWith('admin.0', 'continueWriteLearnTest', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });
        });
    });

    describe('onMessage (admin UI "read-verify mode" - see lib/read-verify.js)', () => {
        let rvAdapter, rvSession, listFieldsStub, captureBaselineStub, testFieldStub, markFieldConfirmedStub;
        const FIELD_SETTING = { label: 'Foo.Bar', block: 'A', function: 17, writable: true, length: 2, factor: 1, min: 0, max: 100 };
        const FIELD_SENSOR = { label: 'Foo.Baz', block: 'B', function: 99, writable: false, length: 1, factor: 1 };

        beforeEach(async () => {
            FakeIdmSession.instances = [];
            listFieldsStub = sinon.stub().returns([FIELD_SETTING, FIELD_SENSOR]);
            captureBaselineStub = sinon.stub();
            testFieldStub = sinon.stub();

            const createAdapter = proxyquire('./main.js', {
                '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
                './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
                './lib/read-verify': {
                    listFields: listFieldsStub, captureBaseline: captureBaselineStub, testField: testFieldStub,
                    '@noCallThru': true,
                },
            });
            rvAdapter = createAdapter({
                config: { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 },
            });
            clock.runMicrotasks();
            await flush();
            rvSession = FakeIdmSession.instances[0];
            rvAdapter.idmControlVersion = 'idm701100'; // pretend a known firmware is already connected
            // idm-protocol.js is the REAL module here (only lib/read-verify.js is stubbed above), so
            // without this, a test reaching 'confirmed'/'reviewed' would really write onto the
            // repo's own shipped lib/datablocks/idm701100.json - stub it out, the same way
            // sinon.stub(wlAdapter.idm, ...) is already done for write-learn's own tests below.
            markFieldConfirmedStub = sinon.stub(rvAdapter.idm, 'markFieldConfirmed');
        });

        describe('listReadVerifyFields', () => {
            it('replies with an error if no known firmware is connected yet, without ever listing fields', async () => {
                rvAdapter.idmControlVersion = undefined;
                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb1' });
                await flush();
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'listReadVerifyFields', sinon.match({ error: sinon.match(/not connected/) }), 'cb1')).to.be.true;
                expect(listFieldsStub.called).to.be.false;
            });

            it('reports every field as pending, with 0 observations, before any test has ever run', async () => {
                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb1' });
                await flush();
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'listReadVerifyFields', sinon.match({
                    version: 'idm701100',
                    fields: [
                        sinon.match({ label: 'Foo.Bar', writable: true, status: 'pending', observationsCount: 0, lastOutcome: null, currentValue: null }),
                        sinon.match({ label: 'Foo.Baz', writable: false, status: 'pending', observationsCount: 0, lastOutcome: null, currentValue: null }),
                    ],
                }), 'cb1')).to.be.true;
            });

            it('reports each field\'s CURRENT value straight from the adapter\'s own last-known state, no scan involved', async () => {
                await rvAdapter.setStateAsync('Foo.Bar', { val: 42, ack: true });
                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb1' });
                await flush();
                const call = rvAdapter.sendTo.getCalls().find((c) => c.args[3] === 'cb1');
                const bar = call.args[2].fields.find((f) => f.label === 'Foo.Bar');
                expect(bar.currentValue).to.equal(42);
                expect(listFieldsStub.called).to.be.true; // the field list itself still came from listFields(), not getState
            });

            it('reflects a field\'s current status/observations once a test has updated it', async () => {
                testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();

                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb2' });
                await flush();
                const call = rvAdapter.sendTo.getCalls().find((c) => c.args[3] === 'cb2');
                const fields = call.args[2].fields;
                const bar = fields.find((f) => f.label === 'Foo.Bar');
                expect(bar.status).to.equal('confirmed');
                expect(bar.observationsCount).to.equal(0);
            });

            it('persists a "setting" field\'s confirmation via idm.markFieldConfirmed() the moment it is confirmed (see idm-protocol.js)', async () => {
                testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();
                expect(markFieldConfirmedStub.calledOnceWith('idm701100', 17, 'confirmed')).to.be.true;
            });
        });

        describe('startReadVerifyBaseline', () => {
            it('replies with an error if no known firmware is connected yet', () => {
                rvAdapter.idmControlVersion = undefined;
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyBaseline', sinon.match({ error: sinon.match(/not connected/) }), 'cb1')).to.be.true;
            });

            it('rejects a baseline capture if a data block scan, write-learn test or another read-verify operation is already in progress', () => {
                rvSession.blockScan = { index: 1, blockIds: ['00'] };
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyBaseline', sinon.match({ error: sinon.match(/already in progress/) }), 'cb1')).to.be.true;
                expect(captureBaselineStub.called).to.be.false;
            });

            it('rejects an unknown function id', () => {
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 999 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyBaseline', sinon.match({ error: sinon.match(/unknown function/) }), 'cb1')).to.be.true;
            });

            it('rejects a sensor (read-only) field - a baseline is only meaningful for a writable setting', () => {
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 99 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyBaseline', sinon.match({ error: sinon.match(/sensor/) }), 'cb1')).to.be.true;
                expect(captureBaselineStub.called).to.be.false;
            });

            it('replies with { started: true } right away, without waiting for the scan', () => {
                captureBaselineStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyBaseline', { started: true }, 'cb1')).to.be.true;
            });

            it('rejects a second baseline/test while one is already running', () => {
                captureBaselineStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 17, enteredValue: 1 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/already in progress/) }), 'cb2')).to.be.true;
                expect(testFieldStub.called).to.be.false;
            });

            it('stores the baseline snapshot/value, with matchesPanel left null when no panel value was given', async () => {
                captureBaselineStub.resolves({ value: 21, raw: 21, rawHex: '15', scanOutcome: 'ok', snapshot: { A: '1500' } });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyBaselineProgress', sinon.match({
                    running: false, done: true, function: 17, value: 21, matchesPanel: null,
                }), 'cb2')).to.be.true;

                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb3' });
                await flush();
                const call = rvAdapter.sendTo.getCalls().find((c) => c.args[3] === 'cb3');
                const bar = call.args[2].fields.find((f) => f.label === 'Foo.Bar');
                expect(bar.baseline).to.deep.include({ value: 21, panelValue: null, matchesPanel: null });
            });

            it('computes matchesPanel against the given panelValue, using the field\'s own tolerance', async () => {
                captureBaselineStub.resolves({ value: 21, raw: 21, rawHex: '15', scanOutcome: 'ok', snapshot: { A: '15' } });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17, panelValue: 19 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyBaselineProgress', sinon.match({ matchesPanel: false }), 'cb2')).to.be.true;
            });

            it('clears a stale investigation and moves the field back to pending once a fresh baseline is captured', async () => {
                testFieldStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', matches: false, investigation: { outcome: 'not-found', searchedElsewhere: true, candidates: [] } });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 99 } });
                await flush();

                captureBaselineStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', snapshot: { A: '05' } });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb2', message: { function: 17 } });
                await flush();

                rvAdapter.onMessage({ command: 'listReadVerifyFields', from: 'admin.0', callback: 'cb3' });
                await flush();
                const call = rvAdapter.sendTo.getCalls().find((c) => c.args[3] === 'cb3');
                const bar = call.args[2].fields.find((f) => f.label === 'Foo.Bar');
                expect(bar.status).to.equal('pending');
                expect(bar.investigation).to.be.null;
            });

            it('reports an error (not a thrown/unhandled rejection) if the scan itself did not come back "ok"', async () => {
                captureBaselineStub.resolves({ value: null, raw: null, rawHex: null, scanOutcome: 'timeout', snapshot: {} });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyBaselineProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/timeout/) }), 'cb2')).to.be.true;
            });

            it('reports an error (not a thrown/unhandled rejection) if captureBaseline() itself rejects, and clears the busy flag', async () => {
                captureBaselineStub.rejects(new Error('boom'));
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyBaselineProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/boom/) }), 'cb2')).to.be.true;

                testFieldStub.resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb3', message: { function: 99, enteredValue: 10 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'startReadVerifyTest', { started: true }, 'cb3')).to.be.true;
            });
        });

        describe('getReadVerifyBaselineProgress', () => {
            it('replies with an error if no baseline capture has ever been started', () => {
                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb1' });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'getReadVerifyBaselineProgress', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });

            it('reports { running: true } while the scan is still going', () => {
                captureBaselineStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                rvAdapter.onMessage({ command: 'getReadVerifyBaselineProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyBaselineProgress', { running: true }, 'cb2')).to.be.true;
            });
        });

        describe('startReadVerifyTest', () => {
            it('replies with an error if no known firmware is connected yet', () => {
                rvAdapter.idmControlVersion = undefined;
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/not connected/) }), 'cb1')).to.be.true;
            });

            it('rejects a test if a data block scan or write-learn test is already in progress', () => {
                rvSession.blockScan = { index: 1, blockIds: ['00'] };
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/already in progress/) }), 'cb1')).to.be.true;
                expect(testFieldStub.called).to.be.false;
            });

            it('rejects an unknown function id', () => {
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 999, enteredValue: 50 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/unknown function/) }), 'cb1')).to.be.true;
            });

            it('rejects a non-numeric enteredValue', () => {
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 'not a number' } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/enteredValue/) }), 'cb1')).to.be.true;
            });

            it('replies with { started: true } right away, without waiting for the scan', () => {
                testFieldStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'startReadVerifyTest', { started: true }, 'cb1')).to.be.true;
            });

            it('rejects starting a second test while one is already running', () => {
                testFieldStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 99, enteredValue: 10 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'startReadVerifyTest', sinon.match({ error: sinon.match(/already in progress/) }), 'cb2')).to.be.true;
                expect(testFieldStub.calledOnce).to.be.true;
            });

            it('passes the field\'s stored baseline snapshot (if any) through to testField()', async () => {
                captureBaselineStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', snapshot: { A: 'AABB' } });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                await flush();

                testFieldStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', matches: false, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 17, enteredValue: 99 } });
                await flush();

                expect(testFieldStub.calledOnce).to.be.true;
                expect(testFieldStub.firstCall.args[4]).to.deep.include({ enteredValue: 99, baselineSnapshot: { A: 'AABB' } });
            });

            describe('a "setting" (writable) field - one matching value is enough to confirm it', () => {
                it('marks it confirmed the first time the decoded value matches what was entered', async () => {
                    testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        running: false, done: true, function: 17, matches: true, decodedValue: 50, status: 'confirmed',
                    }), 'cb2')).to.be.true;
                });

                it('does NOT confirm it when the decoded value does not match what was entered (no baseline - stays plain "pending")', async () => {
                    testFieldStub.resolves({ value: 51, raw: 51, rawHex: '3300', scanOutcome: 'ok', matches: false, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        matches: false, decodedValue: 51, status: 'pending',
                    }), 'cb2')).to.be.true;
                });

                it('tolerates float noise from the field\'s own factor instead of demanding exact equality', async () => {
                    testFieldStub.resolves({ value: 21.500000000000004, raw: 215, rawHex: 'D700', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 21.5 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({ matches: true, status: 'confirmed' }), 'cb2')).to.be.true;
                });

                it('parks the field under "investigate" with whatever testField() found when a baseline-backed search ran', async () => {
                    const investigation = { outcome: 'found', searchedElsewhere: true, candidates: [{ block: 'D', func: 21, label: 'Foo.Other' }] };
                    testFieldStub.resolves({ value: 51, raw: 51, rawHex: '3300', scanOutcome: 'ok', matches: false, investigation });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        matches: false, status: 'investigate', investigation: sinon.match({ outcome: 'found', searchedElsewhere: true }),
                    }), 'cb2')).to.be.true;
                });

                it('parks a MATCHING field under "investigate" anyway if its baseline had disagreed with the panel beforehand', async () => {
                    captureBaselineStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', snapshot: { A: '05' } });
                    rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17, panelValue: 99 } });
                    await flush(); // baseline value 5 != panelValue 99 -> matchesPanel: false

                    testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 17, enteredValue: 50 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb3' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        matches: true, status: 'investigate', investigation: sinon.match({ outcome: 'baseline-mismatch' }),
                    }), 'cb3')).to.be.true;
                });

                it('confirms normally when the baseline DID match the panel beforehand', async () => {
                    captureBaselineStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', snapshot: { A: '05' } });
                    rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17, panelValue: 5 } });
                    await flush();

                    testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 17, enteredValue: 50 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb3' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({ status: 'confirmed' }), 'cb3')).to.be.true;
                });
            });

            describe('a "sensor" (read-only) field - needs 2 DIFFERENT matching values before it counts', () => {
                it('stays pending after just one matching observation', async () => {
                    testFieldStub.resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 99, enteredValue: 10 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        matches: true, status: 'pending', observationsCount: 1,
                    }), 'cb2')).to.be.true;
                });

                it('becomes reviewed once 2 DIFFERENT values have each matched', async () => {
                    testFieldStub.onCall(0).resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 99, enteredValue: 10 } });
                    await flush();

                    testFieldStub.onCall(1).resolves({ value: 15, raw: 15, rawHex: '0F', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 99, enteredValue: 15 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb3' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        matches: true, status: 'reviewed', observationsCount: 2,
                    }), 'cb3')).to.be.true;
                });

                it('persists a "sensor" field\'s confirmation via idm.markFieldConfirmed() the moment it becomes reviewed, once only', async () => {
                    testFieldStub.onCall(0).resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 99, enteredValue: 10 } });
                    await flush();
                    expect(markFieldConfirmedStub.called, 'not yet - only 1 observation so far').to.be.false;

                    testFieldStub.onCall(1).resolves({ value: 15, raw: 15, rawHex: '0F', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 99, enteredValue: 15 } });
                    await flush();
                    expect(markFieldConfirmedStub.calledOnceWith('idm701100', 99, 'reviewed')).to.be.true;

                    // a 3rd distinct observation does not re-persist an already-reviewed field
                    testFieldStub.onCall(2).resolves({ value: 20, raw: 20, rawHex: '14', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb3', message: { function: 99, enteredValue: 20 } });
                    await flush();
                    expect(markFieldConfirmedStub.calledOnce, 'still only the one call from becoming reviewed').to.be.true;
                });

                it('does not count the SAME value entered twice as 2 distinct observations', async () => {
                    testFieldStub.resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 99, enteredValue: 10 } });
                    await flush();
                    rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 99, enteredValue: 10 } });
                    await flush();

                    rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb3' });
                    expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', sinon.match({
                        status: 'pending', observationsCount: 1,
                    }), 'cb3')).to.be.true;
                });
            });

            it('reports an error (not a thrown/unhandled rejection) if the scan itself did not come back "ok"', async () => {
                testFieldStub.resolves({ value: null, raw: null, rawHex: null, scanOutcome: 'timeout', matches: false, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/timeout/) }), 'cb2')).to.be.true;
            });

            it('reports an error (not a thrown/unhandled rejection) if testField() itself rejects', async () => {
                testFieldStub.rejects(new Error('not connected to the heat pump control'));
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();

                rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress',
                    sinon.match({ running: false, done: true, error: sinon.match(/not connected/) }), 'cb2')).to.be.true;
            });

            it('clears readVerifyRunning even on error, so a crashed test never permanently blocks starting another one', async () => {
                testFieldStub.rejects(new Error('boom'));
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();

                testFieldStub.resolves({ value: 10, raw: 10, rawHex: '0A', scanOutcome: 'ok', matches: true, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 99, enteredValue: 10 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'startReadVerifyTest', { started: true }, 'cb2')).to.be.true;
            });
        });

        describe('getReadVerifyTestProgress', () => {
            it('replies with an error if no read-verify test has ever been started', () => {
                rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb1' });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'getReadVerifyTestProgress', sinon.match({ error: sinon.match.string }), 'cb1')).to.be.true;
            });

            it('reports { running: true } while the scan is still going', () => {
                testFieldStub.returns(new Promise(() => { })); // never resolves
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                rvAdapter.onMessage({ command: 'getReadVerifyTestProgress', from: 'admin.0', callback: 'cb2' });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'getReadVerifyTestProgress', { running: true }, 'cb2')).to.be.true;
            });
        });

        describe('ignoreReadVerifyField / unignoreReadVerifyField', () => {
            it('moves a pending field to "ignored"', () => {
                rvAdapter.onMessage({ command: 'ignoreReadVerifyField', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'ignoreReadVerifyField', { ok: true }, 'cb1')).to.be.true;
                expect(rvAdapter.readVerifyState[17].status).to.equal('ignored');
                expect(rvAdapter.readVerifyState[17].ignoredAt).to.be.a('string');
            });

            it('rejects ignoring a field that is not pending (e.g. already confirmed)', async () => {
                testFieldStub.resolves({ value: 50, raw: 50, rawHex: '3200', scanOutcome: 'ok', matches: true, investigation: null });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb1', message: { function: 17, enteredValue: 50 } });
                await flush();

                rvAdapter.onMessage({ command: 'ignoreReadVerifyField', from: 'admin.0', callback: 'cb2', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'ignoreReadVerifyField', sinon.match({ error: sinon.match(/pending/) }), 'cb2')).to.be.true;
                expect(rvAdapter.readVerifyState[17].status).to.equal('confirmed');
            });

            it('rejects a non-numeric function id', () => {
                rvAdapter.onMessage({ command: 'ignoreReadVerifyField', from: 'admin.0', callback: 'cb1', message: { function: 'nope' } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'ignoreReadVerifyField', sinon.match({ error: sinon.match(/function/) }), 'cb1')).to.be.true;
            });

            it('moves an ignored field back to "pending"', () => {
                rvAdapter.onMessage({ command: 'ignoreReadVerifyField', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                rvAdapter.onMessage({ command: 'unignoreReadVerifyField', from: 'admin.0', callback: 'cb2', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'unignoreReadVerifyField', { ok: true }, 'cb2')).to.be.true;
                expect(rvAdapter.readVerifyState[17].status).to.equal('pending');
                expect(rvAdapter.readVerifyState[17].ignoredAt).to.be.null;
            });

            it('rejects unignoring a field that is not currently ignored', () => {
                rvAdapter.onMessage({ command: 'unignoreReadVerifyField', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'unignoreReadVerifyField', sinon.match({ error: sinon.match(/not currently ignored/) }), 'cb1')).to.be.true;
            });
        });

        describe('resetReadVerifyField', () => {
            it('clears an investigate field\'s baseline/investigation and moves it back to pending', async () => {
                captureBaselineStub.resolves({ value: 5, raw: 5, rawHex: '05', scanOutcome: 'ok', snapshot: { A: '05' } });
                rvAdapter.onMessage({ command: 'startReadVerifyBaseline', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                await flush();

                testFieldStub.resolves({
                    value: 51, raw: 51, rawHex: '33', scanOutcome: 'ok', matches: false,
                    investigation: { outcome: 'not-found', searchedElsewhere: true, candidates: [] },
                });
                rvAdapter.onMessage({ command: 'startReadVerifyTest', from: 'admin.0', callback: 'cb2', message: { function: 17, enteredValue: 99 } });
                await flush();
                expect(rvAdapter.readVerifyState[17].status).to.equal('investigate');

                rvAdapter.onMessage({ command: 'resetReadVerifyField', from: 'admin.0', callback: 'cb3', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledWith('admin.0', 'resetReadVerifyField', { ok: true }, 'cb3')).to.be.true;
                expect(rvAdapter.readVerifyState[17].status).to.equal('pending');
                expect(rvAdapter.readVerifyState[17].baselineSnapshot).to.be.null;
                expect(rvAdapter.readVerifyState[17].investigation).to.be.null;
            });

            it('rejects resetting a field that is not currently under investigation', () => {
                rvAdapter.onMessage({ command: 'resetReadVerifyField', from: 'admin.0', callback: 'cb1', message: { function: 17 } });
                expect(rvAdapter.sendTo.calledOnceWith('admin.0', 'resetReadVerifyField', sinon.match({ error: sinon.match(/not currently under investigation/) }), 'cb1')).to.be.true;
            });
        });
    });

    describe('custom data blocks directory', () => {
        let tmpDir, customAdapter, customSession;

        beforeEach(async () => {
            tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idm-main-test-'));
            fs.writeFileSync(path.join(tmpDir, 'idm701100.json'), JSON.stringify({
                version: 'idm701100',
                sensorBlocks: [],
                settingsBlocks: ['03'],
                speed: 100,
                data_blocks: [{ block_number: '03', definition: [
                    { statename: 'Warmwasser.Sollwert', field: 'WW_soll', description: 'Warmwasser-Sollwert', length: 2, factor: 1, writable: true, function: 1, min: 30, max: 65 },
                ] }],
            }));

            FakeIdmSession.instances = [];
            const createAdapter = proxyquire('./main.js', {
                '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
                './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
            });
            customAdapter = createAdapter({
                config: { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90, dataBlocksDir: tmpDir },
            });
            // The outer beforeEach's sinon fake timers (still active here) fake process.nextTick
            // too, which is what FakeAdapterBase uses to emit 'ready' - without this, onReady()
            // never runs.
            clock.runMicrotasks();
            await flush();
            customSession = FakeIdmSession.instances[0];
        });

        afterEach(() => {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        });

        it('logs which versions were overridden from the custom directory, and that the override was used on connect', async () => {
            const overrideCall = customAdapter.log.info.getCalls().find(c => /using custom data block definitions from/.test(c.args[0]));
            expect(overrideCall, 'expected the startup summary of which versions were overridden').to.exist;
            expect(overrideCall.args[0]).to.match(/idm701100/);

            customSession.hooks.onVersion('idm701100');
            await flush();

            const versionCall = customAdapter.log.info.getCalls().find(c => /heat pump reports version "idm701100"/.test(c.args[0]));
            expect(versionCall, 'expected a log.info call naming the selected definition').to.exist;
            expect(versionCall.args[0]).to.match(/using its custom override data block definition/);
        });
    });

    describe('reportSentryTelemetry (opt-in "Send anonymous usage info to Sentry" setting)', () => {
        /** A minimal stand-in for the object @iobroker/plugin-sentry's getSentryObject() returns. */
        const makeFakeSentry = () => ({ setTags: sinon.stub(), captureMessage: sinon.stub() });

        /** Builds a fresh adapter with the given config/plugin wiring, same pattern as the outer
         * beforeEach - needed here so each test controls config.sentryTelemetry and the fake
         * Sentry plugin independently. */
        const buildAdapter = async (config, pluginInstance) => {
            FakeIdmSession.instances = [];
            const createAdapter = proxyquire('./main.js', {
                '@iobroker/adapter-core': { Adapter: FakeAdapterBase, '@noCallThru': true },
                './lib/idm-session': { IdmSession: FakeIdmSession, '@noCallThru': true },
            });
            const a = createAdapter({ config });
            if (pluginInstance !== undefined) a.getPluginInstance = sinon.stub().returns(pluginInstance);
            clock.runMicrotasks();
            await flush();
            return { a, s: FakeIdmSession.instances[0] };
        };

        it('does nothing when sentryTelemetry is off (the default) - plugin is never even looked up', async () => {
            const fakeSentry = makeFakeSentry();
            const { a, s } = await buildAdapter(
                { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 }, // no sentryTelemetry
                { getSentryObject: () => fakeSentry },
            );
            s.hooks.onVersion('idm701100');
            await flush();

            expect(a.getPluginInstance.called, 'should not even look up the plugin when opted out').to.be.false;
            expect(fakeSentry.captureMessage.called).to.be.false;
        });

        it('sends adapter version, firmware and a working status once the firmware is known, when opted in', async () => {
            const fakeSentry = makeFakeSentry();
            const { s } = await buildAdapter(
                { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90, sentryTelemetry: true },
                { getSentryObject: () => fakeSentry },
            );
            s.hooks.onVersion('idm701100'); // a known version - read/write expected to work
            await flush();

            expect(fakeSentry.setTags.calledOnce).to.be.true;
            const tags = fakeSentry.setTags.firstCall.args[0];
            expect(tags.idmFirmware).to.equal('idm701100');
            expect(tags.idmAdapterVersion).to.be.a('string').and.not.empty;

            expect(fakeSentry.captureMessage.calledOnce).to.be.true;
            const [message, level] = fakeSentry.captureMessage.firstCall.args;
            expect(level).to.equal('info');
            expect(message).to.match(/idm701100/);
            expect(message).to.match(/working/);
            expect(message).to.not.match(/not working/);
        });

        it('reports "not working" for a firmware with no known data block definition', async () => {
            const fakeSentry = makeFakeSentry();
            const { s } = await buildAdapter(
                { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90, sentryTelemetry: true },
                { getSentryObject: () => fakeSentry },
            );
            s.hooks.onVersion('totally-unknown-version');
            await flush();

            const [message] = fakeSentry.captureMessage.firstCall.args;
            expect(message).to.match(/not working/);
        });

        it('only sends once per adapter run, even if onVersion fires again (e.g. after a reconnect)', async () => {
            const fakeSentry = makeFakeSentry();
            const { s } = await buildAdapter(
                { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90, sentryTelemetry: true },
                { getSentryObject: () => fakeSentry },
            );
            s.hooks.onVersion('idm701100');
            await flush();
            s.hooks.onVersion('idm701100');
            await flush();

            expect(fakeSentry.captureMessage.calledOnce, 'should not send a second time').to.be.true;
        });

        it('is a silent no-op when opted in but the Sentry plugin/SDK is not available', async () => {
            const { a, s } = await buildAdapter(
                { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90, sentryTelemetry: true },
                undefined, // getPluginInstance('sentry') returns undefined, as it does when Sentry is disabled
            );
            expect(() => s.hooks.onVersion('idm701100')).to.not.throw();
            await flush();

            expect(a.log.error.called, 'should never surface as an error').to.be.false;
        });
    });
});
