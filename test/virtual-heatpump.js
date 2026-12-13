'use strict';

// A reusable test harness that gives a test a REAL, protocol-level scanDataBlocks() - backed by an
// actual IdmSession talking to IdmProtocol over a fake (but otherwise unmodified) TCP socket -
// instead of a hand-written mock that bypasses idm-session.js entirely.
//
// Why this exists: write-learn.test.js's and read-verify.test.js's own fake sessions used to
// implement scanDataBlocks() themselves, returning `raw: hexOf(hardware.get(block))` directly.
// That already encoded the CORRECT contract (payload-only hex, no wire header) - so when the REAL
// IdmSession#scanDataBlocks() (in lib/idm-session.js) spent most of this project's history handing
// back the wire reply WITH its "01F2"+status+block-id header still attached (fixed 2026-12-13,
// see idm-session.js's recordBlockScanResult()), neither test suite could ever have noticed: they
// never ran that code at all. This harness exists so they do, while keeping everything else about
// those tests (their own small, readable synthetic field definitions; one `hardware` Map per
// block) exactly as before.
//
// Usage:
//   const vhp = createVirtualHeatpump({ version: 'test-fw', hardware: new Map([['A', [5, 0]], ['B', [7]]]) });
//   const results = await vhp.scanDataBlocks(['A', 'B']); // real IdmSession#scanDataBlocks(), real wire round trip
//   vhp.hardware.get('A')[0] = 6; // simulate a panel/write change before the next scan
//   vhp.dispose(); // restores the real timers this harness fakes
//
// Block ids can be whatever a test finds most readable ('A', 'B', ... - the same single-letter
// style write-learn.test.js/read-verify.test.js already use) - this harness assigns each one a
// real, valid 2-hex-character wire id of its own internally (IdmProtocol#interpret_data()/
// protocol_state() parse a block id out of the wire reply as one literal byte, so the real wire
// protocol can't carry an arbitrary multi-character id the way this harness's own public API can)
// and translates both ways at the edge, so neither a test's `hardware` Map nor its assertions on a
// scanDataBlocks() result ever need to know wire ids exist.
//
// No field definitions are needed here: IdmSession's own request/ack/content exchange (what
// scanDataBlocks() drives) only ever moves a block's raw bytes around by its id byte - it never
// calls getDefinition()/getDataBlocks() itself (those are for field-diff.js/write-learn.js/
// read-verify.js's own, separate `idm` object to interpret the bytes this harness hands back), so
// `hardware`'s own keys are the only thing this harness needs to know which blocks exist.
//
// Only scanDataBlocks() is simulated end-to-end here. Writes (enqueueWrite()) are deliberately NOT
// modeled - write-learn.js's own write path never touches field-diff.js's decodeFields() (the
// header-stripping bug was entirely in the scan/read path), so a lightweight, synchronous
// enqueueWrite() fake that mutates `hardware` directly (as write-learn.test.js already does) is
// both simpler and just as faithful for that half of its interface.

const sinon = require('sinon');
const proxyquire = require('proxyquire').noPreserveCache();
const { EventEmitter } = require('events');
const IdmProtocol = require('../lib/idm-protocol');

/** A minimal stand-in for a TCP net.Socket, fully driven by this harness (same shape as
 * lib/idm-session.test.js's own FakeSocket) - `_onWrite`, if set, is called synchronously with
 * every outgoing frame, which is what lets the auto-responder below react to it immediately. */
class FakeSocket extends EventEmitter {
    constructor() {
        super();
        this.written = [];
        this.destroyed = false;
    }
    connect(port, host, onConnect) {
        this.connectedTo = { port, host };
        if (onConnect) this.once('connect', onConnect);
        return this;
    }
    write(data) {
        this.written.push(Buffer.from(data));
        if (this._onWrite) this._onWrite(data);
        return true;
    }
    destroy() {
        this.destroyed = true;
    }
}

function hexEncodeAscii(str) {
    return [...str].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('');
}

function hexOfBytes(bytes) {
    return bytes.map((b) => (b < 0 ? b + 256 : b).toString(16).toUpperCase().padStart(2, '0')).join('');
}

/**
 * @param {object} opts
 * @param {string} opts.version firmware version string the simulated control reports
 * @param {Map<string, number[]>} opts.hardware block id (any string a test finds readable, e.g.
 *   "A") -> current byte array; mutate it between scans to simulate a panel change, same
 *   convention write-learn.test.js/read-verify.test.js already use for their own fake sessions'
 *   `hardware` Map. Its keys are also what tells this harness which blocks exist.
 * @param {object} [opts.sessionConfig] extra IdmSession config overrides (reconnectinterval etc.)
 * @param {import('sinon').SinonFakeTimers} [opts.clock] an existing sinon fake clock to drive this
 *   heat pump's timing from, for a test that creates more than one of these (sequentially - e.g.
 *   read-verify.test.js's "baseline, then after" pattern) and needs them to share one clock, since
 *   @sinonjs/fake-timers refuses to install a second one onto the same global object without
 *   restoring the first. When omitted, a fresh one is created here and torn down by dispose() -
 *   the common case of a test that only ever creates one of these.
 */
function createVirtualHeatpump({ version, hardware, sessionConfig = {}, clock: sharedClock }) {
    // Every external (test-facing) block id gets its own real, 2-hex-char wire id - see this
    // file's header comment for why. Assigned lazily (wireIdFor(), below) the first time an id is
    // seen, whether that's one of `hardware`'s own keys at construction or one a later
    // scanDataBlocks() call names that was never in `hardware` at all - read-verify.js's own
    // "scan every known block" deliberately does this to probe a block the simulated control
    // doesn't have data for, which must still come back 'rejected' rather than erroring out here.
    const externalToWire = new Map();
    const wireToExternal = new Map();
    function wireIdFor(externalId) {
        let wireId = externalToWire.get(externalId);
        if (wireId === undefined) {
            if (externalToWire.size >= 256) throw new Error('createVirtualHeatpump: at most 256 distinct block ids are supported (one byte each on the wire)');
            wireId = externalToWire.size.toString(16).toUpperCase().padStart(2, '0');
            externalToWire.set(externalId, wireId);
            wireToExternal.set(wireId, externalId);
        }
        return wireId;
    }
    for (const externalId of hardware.keys()) wireIdFor(externalId);

    // IdmSession's own request/ack/content exchange never calls getDefinition()/getDataBlocks()
    // (see this file's header comment) - the IdmProtocol instance below is used only for wire
    // framing (create_message()/add_to_packet()/protocol_state()), none of which consult a
    // registered definition, so nothing needs registering into it at all.
    const idm = new IdmProtocol();

    // A second, independent IdmProtocol instance used ONLY to de-frame (SOH/ETX/checksum/EOT) the
    // session's own outgoing writes back into plain hex request text - add_to_packet()/
    // get_data_packet() don't depend on any loaded definition, so this needs no registration.
    const requestParser = new IdmProtocol();

    const sockets = [];
    class TrackedFakeSocket extends FakeSocket {
        constructor() {
            super();
            sockets.push(this);
        }
    }

    const { IdmSession } = proxyquire('../lib/idm-session', {
        'node:net': { Socket: TrackedFakeSocket, '@noCallThru': true },
    });

    const hooks = {
        onConnectionChange: sinon.stub(), onVersion: sinon.stub(), onNeedStates: sinon.stub(),
        onDataBlockText: sinon.stub(), onFieldUpdate: sinon.stub(), onWireLengthLearned: sinon.stub(),
    };
    const log = {
        silly: sinon.stub(), debug: sinon.stub(), info: sinon.stub(),
        warn: sinon.stub(), error: sinon.stub(),
    };

    const ownsClock = !sharedClock;
    // Only fake the timer-scheduling functions IdmSession actually uses (setTimeout/setInterval
    // and their clear-counterparts) - NOT Date. By default sinon.useFakeTimers() also freezes
    // Date.now(), which silently broke write-learn.js's own, unrelated Date.now()-based
    // pendingWriteTimeoutMs deadline check (lib/write-learn.js): with Date.now() frozen,
    // "Date.now() - start > pendingWriteTimeoutMs" can never become true for pendingWriteTimeoutMs:
    // 0, turning its cancellation-timeout loop into a genuine infinite busy loop. Leaving Date real
    // keeps write-learn.js's wall-clock-based logic working exactly as it did against the old,
    // non-sinon mocks, while still giving us full control over the protocol's own setTimeout delays.
    const clock = sharedClock || sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const session = new IdmSession(idm, Object.assign(
        { tcpserverip: '10.0.0.1', tcpserverport: 4001, reconnectinterval: 90 }, sessionConfig,
    ), log, hooks);
    // Same reasoning as idm-session.test.js's own beforeEach: this harness's tests are never about
    // wireLength learning, and the real implementation could passively flip a version into
    // multi-block mode mid-test from nothing but this harness's own repeated same-length replies.
    sinon.stub(session, 'learnWireLengthFrom');

    let pendingBlockRequest = /** @type {string | null} */ (null);

    /** Reacts to one de-framed outgoing request, by SCHEDULING (never emitting synchronously) the
     * matching fake wire reply - this is what makes driving a scan or normal poll fully automatic
     * instead of needing a test to script out every clock.tick()/socket.emit() step by hand.
     *
     * The scheduling (setTimeout(..., 0) against the fake clock already active here, rather than a
     * same-tick socket.emit()) matters: write() runs synchronously from inside the very function
     * that, right after calling it, updates this session's own protocolState (e.g. send_init()
     * writes the init message, THEN sets protocolState = INIT_SENT). Replying synchronously from
     * inside that write() call would run receive_data() for the reply BEFORE that state update, so
     * it would act on stale state and then have its own effect immediately overwritten once the
     * caller's remaining code resumes - a reentrancy hazard that has nothing to do with the real
     * protocol, purely an artifact of auto-responding eagerly. Deferring to the next tick avoids it
     * exactly like a real socket would (a real reply can never come back before write() returns). */
    function respondTo(payload) {
        if (payload === '0160') { // create_init_message()
            setTimeout(() => socket.emit('data', idm.create_message('01E0' + hexEncodeAscii(version))), 0);
            return;
        }
        if (payload.length === 8 && payload.startsWith('0171') && payload.endsWith('00')) { // create_request_data_block_message()
            const wireId = payload.slice(4, 6);
            const externalId = wireToExternal.get(wireId);
            if (externalId !== undefined && hardware.has(externalId)) {
                pendingBlockRequest = wireId;
                setTimeout(() => socket.emit('data', idm.create_message('01F100' + wireId)), 0); // R1 ack
            } else {
                setTimeout(() => socket.emit('data', idm.create_message('01F101')), 0); // R2: no such block - real, deliberate behavior (see scanDataBlocks() probing unknown blocks)
            }
            return;
        }
        if (payload === '0172') { // create_request_data_content_message()
            if (pendingBlockRequest !== null) {
                const wireId = pendingBlockRequest;
                pendingBlockRequest = null;
                const bytes = hardware.get(wireToExternal.get(wireId));
                setTimeout(() => socket.emit('data', idm.create_message('01F200' + wireId + hexOfBytes(bytes))), 0);
            }
            return;
        }
        // Multi-block requests (payload.length > 8 && starts with '0171') and set-value requests
        // ('0161...') are not modeled - scanDataBlocks(), the thing this harness exists to drive
        // end-to-end, never sends either; see this file's header comment for why writes are out of
        // scope here.
    }

    session.start(); // connectAndRead -> (after socketRecycleTime) startConnection -> net.Socket#connect
    clock.tick(session.socketRecycleTime);
    const socket = sockets[sockets.length - 1];
    socket._onWrite = (data) => {
        const result = requestParser.add_to_packet(data);
        if (result === 3) {
            const payload = requestParser.get_data_packet();
            requestParser.reset();
            respondTo(payload);
        }
    };

    /** Ticks the fake clock forward in small steps (generous next to every delay this.session
     * actually configures) until `isDone()` is true, letting a whole request/ack/content/resync
     * chain - each step of it only scheduled, via respondTo() above, once the step before it has
     * fully returned - cascade through on its own instead of a test scripting it by hand. Also
     * drains any already-queued microtasks between ticks, since scanDataBlocks()'s own Promise
     * resolution needs one. `maxSteps` only guards against a genuinely stuck exchange (e.g. a
     * block missing from `hardware` that something still waits on) hanging the caller instead of
     * failing it. */
    async function drain(isDone, maxSteps = 500) {
        for (let i = 0; i < maxSteps && !isDone(); i++) {
            clock.tick(50);
            await Promise.resolve();
        }
    }

    socket.emit('connect'); // socketConnectHandler -> send_first_init() -> schedules "0160"'s reply via respondTo() above

    return {
        session, socket, clock, hardware, idm,

        /** Resolves once the simulated handshake has completed (session.connected === true) -
         * already awaited once before this function returns, so a caller normally never needs
         * this; exposed for a test that wants to assert on the connected state explicitly before
         * its first scanDataBlocks() call. */
        async waitUntilConnected() {
            await drain(() => session.connected);
        },

        /** Drives the session's real scanDataBlocks() to completion, auto-responding to every
         * wire exchange it generates in between (including an initial resync if the session
         * wasn't already past its handshake). Takes and returns this harness's own (external)
         * block ids - the real, internal-only wire ids never leak out here.
         * @returns {Promise<Array<{block: string, raw: string, outcome: string}>>} */
        async scanDataBlocks(blockIds, scanOpts) {
            await drain(() => session.connected); // in case called right after creation, before the initial handshake has had a chance to settle
            const wireBlockIds = blockIds.map(wireIdFor); // assigns a fresh wire id on first mention - see wireIdFor()'s own comment
            const pending = session.scanDataBlocks(wireBlockIds, scanOpts);
            let settled = false;
            pending.then(() => { settled = true; }, () => { settled = true; });
            await drain(() => settled);
            const results = await pending;
            return results.map((r) => Object.assign({}, r, { block: wireToExternal.get(r.block) }));
        },

        /** Restores the real timers this harness fakes - call in an `afterEach` alongside any test
         * that creates one of these. A no-op when this instance was given an existing `clock`
         * (opts.clock) rather than creating its own - whoever owns that clock restores it instead. */
        dispose() {
            if (ownsClock) clock.restore();
        },
    };
}

module.exports = { createVirtualHeatpump };
