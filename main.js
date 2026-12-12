'use strict';

/*
 * Created with @iobroker/create-adapter v2.0.2
 */

// The adapter-core module gives you access to the core ioBroker functions
// you need to create an adapter
const utils = require('@iobroker/adapter-core');

// Load your modules here, e.g.:
// const fs = require("node:fs");
const IdmProtocol = require('./lib/idm-protocol');
const idm_u = require('./lib/idm-utils');
const { IdmSession } = require('./lib/idm-session');
const { runWriteLearnTest } = require('./lib/write-learn');
const { buildPreset, listPresets } = require('./lib/write-learn-presets');
const readVerify = require('./lib/read-verify');

/**
 * Renders a WriteLearnTestResult's (or restore's) `changes` array as one compact, plain-text log
 * line - same information as the admin UI's own changesToHtml() (admin/index_m.html), just without
 * the HTML, and joined with "; " instead of line breaks so it stays one single log entry. Used
 * only for logging (see handleStartWriteLearnTestMessage() below) - the live admin UI table and
 * the final downloadable report are unaffected by this and keep rendering straight from the same
 * `changes` data themselves.
 * @param {Array<{block: string, label: string, func: number|null, beforeHex: string|null, afterHex: string|null, beforeValue: number|null, afterValue: number|null}>} changes
 */
function changesToLogText(changes) {
    if (!changes || !changes.length) return '(none)';
    return changes.map((c) => {
        const funcPart = (c.func !== null && c.func !== undefined) ? ' [func=' + c.func + ']' : '';
        const valuePart = (c.beforeValue !== null && c.afterValue !== null) ? ' (' + c.beforeValue + ' -> ' + c.afterValue + ')' : '';
        return c.block + ' ' + c.label + funcPart + ': ' + (c.beforeHex || '') + ' -> ' + (c.afterHex || '') + valuePart;
    }).join('; ');
}

class IdmMultitalent002 extends utils.Adapter {

    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    constructor(options) {
        super({
            ...options,
            name: 'idm-multitalent_002'
        });
        this.statesCreated = false;
        this.statesSubscribed = false;
        // Each adapter instance gets its OWN IdmProtocol and IdmSession. They hold per-
        // connection state (the incoming-byte parser buffer, the request/response state
        // machine) as well as the data block definitions, which can now differ per instance
        // (see the "Custom data blocks directory" setting) - none of it may be shared with
        // another instance running in the same process, e.g. two heat pumps under ioBroker
        // "compact mode" would otherwise corrupt each other's incoming data. See lib/idm-
        // session.js and lib/idm-protocol.js for why.
        this.idm = new IdmProtocol();
        // Load the bundled defaults now, so this.idm.* is usable even before onReady/config are
        // available. onReady() re-runs this with the configured custom directory (if any).
        this.idm.initialize();
        this.connectedToIDM = false;
        /** @type {InstanceType<typeof IdmSession> | null} created in onReady(), once this.config is available */
        this.session = null;
        // Set once a block scan started via the admin UI (see onMessage()) finishes, read (and left
        // alone - a later getBlockScanProgress poll after it's already been reported just sees the
        // same thing again) by handleGetBlockScanProgressMessage(); cleared again by the next
        // handleStartBlockScanMessage(). null while no scan has finished yet (none ever run, or one
        // is still running - see session.blockScan for that case instead).
        /** @type {{ done: true, results: Array<{block: string, raw: string, outcome: string}>, version: string | undefined } | { done: true, error: string } | null} */
        this.blockScanResult = null;
        // Set while a write-learn-mode run (see lib/write-learn.js, started via the admin UI's
        // startWriteLearnTest message - see handleStartWriteLearnTestMessage()) is in progress.
        // Distinct from session.writeLearnActive: that one is read by IdmSession itself (to pause
        // normal polling - see its own comment), this one is read by handleGetWriteLearnProgress-
        // Message() to know whether to report progress or the final result.
        this.writeLearnRunning = false;
        // Updated via runWriteLearnTest()'s onProgress callback while writeLearnRunning - which
        // item (of how many) is currently being tested. Read by handleGetWriteLearnProgressMessage().
        // currentValue/testValue/outOfDeclaredRange are added in right afterwards by the
        // onTestStart callback, once the actual probe value for this item is known - absent (not
        // just stale) for the brief window between onProgress firing and the first onTestStart for
        // THIS item, since onProgress always starts a fresh object with none of them set. Klaus,
        // 2026-12-12: "es wäre gut wenn angezeigt wird was getestet wird, also wert davor, test
        // wert ggf alternativ test wert, schon während des tests".
        /** @type {{ index: number, total: number, label: string, currentValue?: number|null, testValue?: number, outOfDeclaredRange?: boolean } | null} */
        this.writeLearnProgress = null;
        // Same role as blockScanResult, but for the write-learn run: set once runWriteLearnTest()
        // resolves/rejects, read (and left alone) by handleGetWriteLearnProgressMessage(), cleared
        // again by the next handleStartWriteLearnTestMessage().
        /** @type {{ done: true, report: Array<object>, version: string | undefined, aborted: boolean } | { done: true, error: string } | null} */
        this.writeLearnResult = null;
        // Filled in order via runWriteLearnTest()'s onItemComplete callback while writeLearnRunning
        // - every item finished so far, each with its own full itemReport (same shape as each entry
        // of the eventual report in writeLearnResult). Lets the admin page show a running "already
        // tested, here's what happened" table instead of only ever knowing about the one field
        // currently in progress. Read (and left alone) by handleGetWriteLearnProgressMessage();
        // reset to [] again by the next handleStartWriteLearnTestMessage().
        /** @type {Array<{ item: object, outcome: 'ok' | 'error', error?: string, tests: Array<object> }>} */
        this.writeLearnCompleted = [];
        // Set (via runWriteLearnTest()'s onNeedsConfirmation callback - see
        // handleStartWriteLearnTestMessage()) whenever a just-finished item needs a human to look
        // at it before any further field is tested - an error, or a test outcome other than
        // 'confirmed'/'no-effect'. While this is non-null, the run itself is paused (the awaited
        // callback simply hasn't resolved yet) - handleGetWriteLearnProgressMessage() reports it so
        // the admin page can show it immediately, right in the middle of a still-"running" poll,
        // rather than only finding out once the whole run eventually finishes. `recheckChanges` is
        // only set after a `{action: 'recheck'}` found the item STILL different from its own
        // baseline (see handleContinueWriteLearnTestMessage()) - the admin page shows this, when
        // present, instead of the original itemReport's own change list, since it reflects what is
        // actually still wrong right now, possibly after one or more manual corrections at the
        // panel. Cleared again by handleContinueWriteLearnTestMessage() (or the next
        // handleStartWriteLearnTestMessage()).
        /** @type {{ index: number, total: number, item: object, itemReport: object, recheckChanges?: object[] } | null} */
        this.writeLearnPaused = null;
        // The resolve function of the Promise runWriteLearnTest() is currently awaiting while
        // this.writeLearnPaused is set - called by handleContinueWriteLearnTestMessage() once the
        // admin page reports what the person chose. 'recheck' does not necessarily resolve anything
        // (see its own handling in handleStartWriteLearnTestMessage()) - only 'continue'/'abort' end
        // the pause for sure. null whenever writeLearnPaused is null.
        /** @type {((decision: 'continue' | 'abort' | 'recheck') => void) | null} */
        this.writeLearnConfirmResolve = null;
        // "Read-verify mode" (lib/read-verify.js) - Klaus, 2026-12-12: rather than write-learn's own
        // automatic test writes (too risky for a circuit actually in use), he wants to change a
        // setting HIMSELF at the physical panel (or just read off a sensor's current value there)
        // and have the adapter confirm it reads back the same thing. Per-field bookkeeping across
        // however many tests a session runs, keyed by function id (the one thing that actually
        // identifies a field - see lib/read-verify.js's own ReadVerifyField typedef): a "setting"
        // (writable field) is 'confirmed' the first time a deliberately-set value matches; a
        // "sensor" (read-only field) only becomes 'reviewed' once at least 2 DIFFERENT observed
        // values have each matched, since a single coincidental match (e.g. both still reading 0)
        // would prove far less for a value nobody deliberately set. Deliberately NOT persisted
        // across adapter restarts (same as write-learn's own report) - a session's results are
        // downloaded as a report, same pattern as write-learn, and folded into the shipped firmware
        // JSON definition by hand afterwards (see the "volatile" flag's own 2.4.9 addition for the
        // precedent). Reset only by adapter restart - deliberately NOT cleared by a single test, so
        // a whole evening's worth of panel visits all accumulate into the one running report.
        /** @type {Record<number, { status: 'pending'|'confirmed'|'reviewed', observations: Array<{value: number, at: string}>, lastOutcome: { matches: boolean, enteredValue: number, previousValue: number|null, decodedValue: number|null, at: string } | null }>} */
        this.readVerifyState = {};
        // Same role as this.blockScanResult / writeLearnRunning: true while one single-field test
        // (handleStartReadVerifyTestMessage()) is in flight, so a second one can't be started
        // concurrently and handleGetReadVerifyTestProgressMessage() knows whether to report
        // "still running" or the finished result.
        this.readVerifyRunning = false;
        /** @type {{ done: true, function: number, label: string, matches: boolean, decodedValue: number|null, rawHex: string|null, scanOutcome: string, status: string, observationsCount: number } | { done: true, error: string } | null} */
        this.readVerifyTestResult = null;
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    statesCreated;
    statesSubscribed;
    idmControlVersion;
    connectedToIDM;
    stateNameMap = new Map();
    // Last value actually confirmed for a state - either read from the heat pump, or a write
    // to it that was accepted and enqueued. Used to restore the displayed value if a write is
    // rejected by sendValue() (out of range), so the UI doesn't keep showing a value that was
    // never actually sent.
    lastAckedValue = new Map();
    // Wire lengths auto-learned from real traffic (see IdmSession#learnWireLengthFrom()),
    // persisted to measuredWireLengthsStateId so they survive a restart instead of having to be
    // re-learned from scratch every time - see loadMeasuredWireLengths() (read + seed, called
    // from onReady() before the session starts) and the onWireLengthLearned hook below (write, on
    // every newly CONFIRMED measurement). Shape: { "<firmware version>": { "<block id>": <byte
    // length> } }. Kept as a plain object (not a Map) since it is only ever read/written as a
    // whole via JSON.stringify/parse against the state.
    measuredWireLengths = {};
    measuredWireLengthsStateId = 'info.measuredWireLengths';

    /**
     * Parses the persisted measuredWireLengths state value, tolerating anything unexpected
     * (never written yet, corrupted, hand-edited) by just starting fresh instead of throwing -
     * this is a learned-from-traffic CACHE, not something the adapter can't run without.
     * @param {string | null | undefined} raw
     * @returns {Record<string, Record<string, number>>}
     */
    parseMeasuredWireLengths(raw) {
        if (!raw) return {};
        try {
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (e) {
            this.log.warn('could not parse the persisted ' + this.measuredWireLengthsStateId + ' state, starting fresh: ' + e);
            return {};
        }
    }

    /**
     * Reads back whatever wireLengths were confirmed (and persisted) in a PREVIOUS run and seeds
     * them into this.idm as candidates for this run - see idm.seedMeasuredWireLength()'s comment
     * for why a restored value still needs one fresh matching measurement before being trusted
     * again, rather than being restored as already-confirmed. Called from onReady(), before the
     * session (and therefore any actual traffic) starts.
     */
    async loadMeasuredWireLengths() {
        const state = await this.getStateAsync(this.measuredWireLengthsStateId);
        const raw = state && typeof state.val === 'string' ? state.val : undefined;
        this.measuredWireLengths = this.parseMeasuredWireLengths(raw);
        let seeded = 0;
        for (const [version, blocks] of Object.entries(this.measuredWireLengths)) {
            for (const [block, length] of Object.entries(blocks)) {
                this.idm.seedMeasuredWireLength(version, block, length);
                seeded++;
            }
        }
        if (seeded > 0) {
            this.log.info('restored ' + seeded + ' previously-measured wireLength(s) from ' + this.measuredWireLengthsStateId +
                ' - each still needs one fresh matching measurement this run before being trusted again for multi-block requests');
        }
    }

    setIDMState(stateName, value) {
        this.lastAckedValue.set(stateName, value);
        this.setStateAsync(stateName, value, true).catch(e => this.log.error('failed to set state ' + stateName + ': ' + e));
    }

    /**
     * @param {string} stateName
     * @param {any} description
     * @param {any} functionNr
     * @param {any} length
     * @param {any} factor
     * @param {any} unitOfMeasure
     * @param {any} minVal
     * @param {any} maxVal
     * @param {any} block
     */
    async createIDMState(stateName, writable = false, description, functionNr, length, factor, unitOfMeasure, minVal, maxVal, block) {
        await this.setObjectNotExistsAsync(stateName, {
            type: 'state',
            common: {
                name: stateName,
                type: 'number',
                role: 'value',
                read: true,
                write: writable,
                min: minVal,
                max: maxVal,
                unit: unitOfMeasure,
                desc: description,

            },
            native: {},
        });

        // setObjectNotExistsAsync above only creates the object the FIRST time a state is ever
        // seen - on every later adapter start (and every later adapter version) it is a no-op if
        // the object already exists, leaving a stale common.write/min/max/unit untouched forever.
        // That means a data block definition fix such as "this field actually is writable" (e.g.
        // the Kuehlung-A/B asymmetry fixed in 2.2.8) would otherwise only ever take effect for a
        // state created fresh after the fix, never for an existing installation's already-created
        // objects. Explicitly re-sync just these firmware-definition-driven fields on every start
        // instead, via extendObject (a merge, not a replace), so existing objects track the
        // currently-installed definition without touching anything else ioBroker or the user may
        // have set on the object (custom name, room assignment, icon, history settings, ...).
        await this.extendObjectAsync(stateName, {
            common: { write: writable, min: minVal, max: maxVal, unit: unitOfMeasure },
        });

        this.stateNameMap.set(stateName, {
            function : functionNr, writable: writable, length: length, factor: factor, unit: unitOfMeasure, min: minVal, max: maxVal, block: block
        });
        if (writable) {
            this.log.silly('subscribing to state ' + stateName + ' ***************');
            this.subscribeStates(stateName);
        } else {
            this.log.silly('not subscribing to state ' + stateName + (writable ? ' but was writable' : ''));
        }
    }

    // create the states
    async CreateStates() {
        this.log.debug('creating states');
        const dataBlocks = this.idm.getDataBlocks(this.idmControlVersion); // get the known data blocks for the connected version

        if (!dataBlocks) {
            this.log.warn('no data blocks defined, no states will be created');
            return;
        }

        // Wait for every state to actually be created before flagging statesCreated/statesSubscribed -
        // Array.prototype.forEach does not await its (async) callback, so this used to mark the states
        // as created while most of the setObjectNotExistsAsync calls were still in flight.
        await this.idm.mapStatenames(this.idmControlVersion, this.createIDMState.bind(this));
        for (const element of dataBlocks) {
            const stateName = 'Data_block_' + idm_u.get_byte(element);
            await this.setObjectNotExistsAsync(stateName, {
                type: 'state',
                common: {
                    name: stateName,
                    type: 'string',
                    role: 'value',
                    read: true,
                    write: false,
                },
                native: {},
            });
        }
        this.statesSubscribed = true;
        this.statesCreated = true;
        this.log.debug('states created');
    }

    initialConnectionDelay = 2000;
    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        // Initialize your adapter here

        // Reload the hardware data block definitions now that this.config is available: if
        // "Custom data blocks directory" is set in the instance configuration, any per-version
        // file in there (see lib/datablocks/README.md for the format) replaces the matching
        // bundled definition after validation, so device support, field fixes or min/max
        // limits can be added/changed without an adapter update.
        this.idm.initialize(this.config.dataBlocksDir, msg => this.log.warn(msg));
        this.log.info('data block definitions available for: ' + [...this.idm.dataDefinitions.keys()].sort().join(', '));
        if (this.config.dataBlocksDir) {
            const overridden = [...this.idm.dataSources]
                .filter(([, file]) => file.startsWith(this.config.dataBlocksDir))
                .map(([version]) => version);
            if (overridden.length > 0) {
                this.log.info('using custom data block definitions from ' + this.config.dataBlocksDir + ' for: ' + overridden.join(', '));
            } else {
                this.log.info('"Custom data blocks directory" is set (' + this.config.dataBlocksDir + '), but none of its files were used - check the warnings above and the bundled definitions are being used for every version');
            }
        }

        // See loadMeasuredWireLengths()'s comment - must happen before the session (and any
        // actual traffic) starts, and the state it reads from must exist first.
        await this.setObjectNotExistsAsync(this.measuredWireLengthsStateId, {
            type: 'state',
            common: {
                name: 'measuredWireLengths',
                type: 'string',
                role: 'json',
                read: true,
                write: false,
                desc: 'Wire lengths auto-learned per data block from real traffic (see README\'s ' +
                    '"wireLength learning" section), persisted so they do not have to be re-learned ' +
                    'from scratch after every restart. JSON: {"<firmware version>": {"<block id>": <byte length>}}',
            },
            native: {},
        });
        await this.loadMeasuredWireLengths();

        // The session owns the TCP connection and the request/response state machine (see
        // lib/idm-session.js); it knows nothing about ioBroker, so everything it needs to
        // report - a connection change, the version, a parsed data block, a single field's
        // value - comes back through these hooks instead.
        this.session = new IdmSession(
            this.idm,
            {
                tcpserverip: this.config.tcpserverip,
                tcpserverport: this.config.tcpserverport,
                reconnectinterval: this.config.reconnectinterval,
            },
            this.log,
            {
                onConnectionChange: (connected) => {
                    this.connectedToIDM = connected;
                    this.setState('info.connection', connected, true, (err) => {
                        // analyse if the state could be set (because of permissions)
                        if (err && this.log) this.log.error('Can not update connected state: ' + err);
                        else if (this.log) this.log.debug('connected set to ' + connected);
                    });
                },
                onVersion: (version) => {
                    this.idmControlVersion = version;
                    if (this.idm.dataDefinitions.has(version)) {
                        const sourceKind = this.idm.isCustomDefinition(version) ? 'custom override' : 'bundled';
                        this.log.info('heat pump reports version "' + version + '" - using its ' + sourceKind + ' data block definition (' + this.idm.dataSources.get(version) + ')');
                    } else {
                        this.log.warn('heat pump reports version "' + version + '", but no data block definition is available for it (see the list logged above) - no sensor/settings data can be read or written');
                    }
                    this.setStateAsync('idm_control_version', version, true)
                        .catch(e => this.log.error('failed to set idm_control_version: ' + e));
                    this.CreateStates().catch(e => this.log.error('failed to create states: ' + e));
                },
                onNeedStates: () => {
                    if (!this.statesCreated) {
                        // not awaited here (this hook is not async) - catch so a rejection
                        // doesn't surface as an unhandled promise rejection
                        this.CreateStates().catch(e => this.log.error('failed to create states: ' + e));
                    }
                },
                onDataBlockText: (stateName, text) => {
                    this.setStateAsync(stateName, text, true).catch(e => this.log.error('failed to set state ' + stateName + ': ' + e));
                },
                onFieldUpdate: this.setIDMState.bind(this),
                onWireLengthLearned: (version, block, length) => {
                    if (!this.measuredWireLengths[version]) this.measuredWireLengths[version] = {};
                    this.measuredWireLengths[version][block] = length;
                    this.setStateAsync(this.measuredWireLengthsStateId, JSON.stringify(this.measuredWireLengths), true)
                        .catch(e => this.log.error('failed to persist ' + this.measuredWireLengthsStateId + ': ' + e));
                },
                setTimeout: this.setTimeout.bind(this),
                clearTimeout: this.clearTimeout.bind(this),
                setInterval: this.setInterval.bind(this),
                clearInterval: this.clearInterval.bind(this),
            }
        );

        this.subscribeStates('idm_control_version');
        // You can also add a subscription for multiple states. The following line watches all states starting with "lights."
        // this.subscribeStates('lights.*');
        // Or, if you really must, you can also watch all states. Don't do this if you don't need to. Otherwise this will cause a lot of unnecessary load on the system:
        // this.subscribeStates('*');

        /*
        For every state in the system there has to be also an object of type state
        Because every adapter instance uses its own unique namespace variable names can't collide with other adapters variables
         */
        await this.setObjectNotExistsAsync('idm_control_version', {
            type: 'state',
            common: {
                name: 'idm_control_version',
                type: 'string',
                role: 'value',
                read: true,
                write: false,
            },
            native: {},
        });

        this.setTimeout(() => { if (this.session) this.session.start(); }, this.initialConnectionDelay);

    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     * @param {() => void} callback
     */
    onUnload(callback) {
        try {
            // Tears down the TCP connection and every pending communication timer - leaving
            // any of these running past unload means they could still fire on a destroyed
            // socket / a terminated adapter instance afterwards.
            if (this.session) this.session.stop();
            callback();
        } catch (e) {
            if (this.log) this.log.error('error during unload: ' + e);
            callback();
        }
    }

    /**
     * Validates a value against the field's min/max (if configured) and, if it passes,
     * enqueues it to be sent to the heat pump. A value that fails validation is never sent;
     * the state is instead reverted to the last value we actually saw acknowledged, so the
     * UI does not keep showing a value the heat pump never received.
     * @param {string} stateName
     * @param {{ function: any; length: any; writable: any; factor: any; min?: number|null; max?: number|null }} definition
     * @param {string | number | boolean | null} value
     */
    async sendValue(stateName, definition, value) {
        if (!definition.writable) return;

        // A write-learn-mode run (see lib/write-learn.js) is actively probing writable fields on
        // the real heat pump right now - refuse any OTHER write for its duration, the same way an
        // out-of-range write is refused below, rather than letting it interleave with the run's
        // own test/restore writes (which go straight through session.enqueueWrite(), bypassing
        // this method entirely - see handleStartWriteLearnTestMessage()).
        if (this.session && this.session.writeLearnActive) {
            this.log.error(`refusing to send ${stateName} = ${value}: a write-learn test is currently running - try again once it finishes`);
            if (this.lastAckedValue.has(stateName)) {
                this.setIDMState(stateName, this.lastAckedValue.get(stateName));
            }
            return;
        }

        const check = this.idm.checkValueRange(definition, value);
        if (!check.ok) {
            this.log.error(`refusing to send ${stateName} = ${value}: ${check.reason} - nothing was sent to the heatpump`);
            if (this.lastAckedValue.has(stateName)) {
                this.setIDMState(stateName, this.lastAckedValue.get(stateName));
            }
            return;
        }

        this.log.info('********* all prerequisites met, enqueuing data to be sent, value = ' + check.value + ' factor = ' + definition.factor);
        if (this.session) {
            this.session.enqueueWrite(this.idm.create_set_value_message(definition.function, check.value, definition.length, definition.factor));
        }
    }

    /**
     * Is called if a subscribed state changes
     * @param {string} id
     * @param {ioBroker.State | null | undefined} state
     */
    onStateChange(id, state) {
        if (state) {
            // The state was changed
            // if the state is still not acknowledged and the state is one of interrest then we enqueue the change
            if (state.ack === false) {
                const stateName = id.slice(this.namespace.length + 1);
                if (this.stateNameMap.has(stateName)) {
                    const definition = this.stateNameMap.get(stateName);
                    if (definition.writable) {
                        this.log.info(`state ${id} changed: ${state.val} (ack = ${state.ack}), checking before sending`);
                        this.sendValue(stateName, definition, state.val).catch(e => this.log.error('failed to process write to ' + stateName + ': ' + e));
                    }
                }
            }
        } else {
            // The state was deleted
            this.log.info(`state ${id} deleted`);
        }
    }

    /**
     * Some message was sent to this instance over message box - currently only the admin UI's
     * "Scan data blocks" button (see admin/index_m.html), which asks for a range of data block
     * ids to be probed against the connected control (see IdmSession#scanDataBlocks()'s own
     * comment for the full design) and sent back as a downloadable report.
     *
     * Two commands, not one: starting the scan and finding out how it's going are deliberately
     * separate round-trips (`startBlockScan` returns immediately; the admin page then polls
     * `getBlockScanProgress` every second or so until it's done) rather than one call that waits
     * for the whole (possibly tens-of-seconds-long) scan to finish before replying. An earlier
     * version did exactly that and it went through two broken iterations: first a single call
     * covering the whole range, whose reply could arrive well after the admin connection had lost
     * track of that one pending callback, leaving the page stuck forever with nothing to show even
     * though the scan itself had finished fine; then one call PER BLOCK instead, which fixed that
     * but gave up the "nothing else runs while a known firmware's being scanned" guarantee between
     * every single block, since each call's own pause only lasts for that one block. This keeps
     * session.scanDataBlocks() doing one single, continuously-paused run for the whole range again
     * (same as the very first version), just reported back to the admin page without a round-trip
     * anywhere near as long as that run itself.
     * @param {ioBroker.Message} obj
     */
    onMessage(obj) {
        if (typeof obj !== 'object' || !obj.command) return;
        if (obj.command === 'startBlockScan') {
            this.handleStartBlockScanMessage(obj);
            return;
        }
        if (obj.command === 'getBlockScanProgress') {
            this.handleGetBlockScanProgressMessage(obj);
            return;
        }
        if (obj.command === 'listWriteLearnPresets') {
            this.handleListWriteLearnPresetsMessage(obj);
            return;
        }
        if (obj.command === 'startWriteLearnTest') {
            this.handleStartWriteLearnTestMessage(obj);
            return;
        }
        if (obj.command === 'getWriteLearnProgress') {
            this.handleGetWriteLearnProgressMessage(obj);
            return;
        }
        if (obj.command === 'continueWriteLearnTest') {
            this.handleContinueWriteLearnTestMessage(obj);
            return;
        }
        if (obj.command === 'listReadVerifyFields') {
            this.handleListReadVerifyFieldsMessage(obj);
            return;
        }
        if (obj.command === 'startReadVerifyTest') {
            this.handleStartReadVerifyTestMessage(obj);
            return;
        }
        if (obj.command === 'getReadVerifyTestProgress') {
            this.handleGetReadVerifyTestProgressMessage(obj);
            return;
        }
        if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'unknown command "' + obj.command + '"' }, obj.callback);
    }

    /**
     * Builds the ['00', '01', ..., 'FF']-style block id list `obj.message.from`/`obj.message.to`
     * (both 2-hex-char strings, inclusive; default '00'/'20' - see admin/index_m.html) describes,
     * and starts it via session.scanDataBlocks() WITHOUT awaiting it - replies right away with
     * `{ started: true, total }` (or `{ error }` if it couldn't even be started - not connected
     * yet, a scan already running, or an invalid range) so the admin page can start polling
     * getBlockScanProgress. Whatever scanDataBlocks() eventually resolves/rejects with is stashed
     * in this.blockScanResult for that poll to pick up - see its own comment.
     * @param {ioBroker.Message} obj
     */
    handleStartBlockScanMessage(obj) {
        if (!this.session) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not ready yet' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const from = Number.parseInt(message.from ?? '00', 16);
        const to = Number.parseInt(message.to ?? '20', 16);
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 0xff || from > to) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'invalid block range (expected two 2-hex-char ids, 00-FF, from <= to)' }, obj.callback);
            return;
        }
        if (this.session.blockScan) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a data block scan is already in progress' }, obj.callback);
            return;
        }
        const blockIds = [];
        for (let b = from; b <= to; b++) blockIds.push(idm_u.get_hex_from_byte(b));

        this.log.info('block scan requested from the admin UI: blocks ' + blockIds[0] + '-' + blockIds[blockIds.length - 1] +
            ' (' + blockIds.length + ' total)' + (this.idmControlVersion ? ', firmware ' + this.idmControlVersion : ''));

        this.blockScanResult = null;
        this.session.scanDataBlocks(blockIds).then(results => {
            this.blockScanResult = { done: true, results, version: this.idmControlVersion };
        }).catch(e => {
            this.blockScanResult = { done: true, error: String((e && e.message) || e) };
        });

        if (obj.callback) this.sendTo(obj.from, obj.command, { started: true, total: blockIds.length }, obj.callback);
    }

    /**
     * Replies with how a scan started via handleStartBlockScanMessage() is doing: while
     * session.blockScan is still set, `{ running: true, index, total }` (index is how many blocks
     * have been scanned so far, i.e. where to resume counting progress from); once it's finished
     * (session.blockScan is null again), whatever handleStartBlockScanMessage()'s scanDataBlocks()
     * call stashed in this.blockScanResult - `{ running: false, done: true, results, version }` or
     * `{ running: false, done: true, error }`. `{ error }` alone if no scan has ever been started.
     * @param {ioBroker.Message} obj
     */
    handleGetBlockScanProgressMessage(obj) {
        if (!obj.callback) return;
        if (this.session && this.session.blockScan) {
            this.sendTo(obj.from, obj.command, {
                running: true,
                index: this.session.blockScan.index,
                total: this.session.blockScan.blockIds.length
            }, obj.callback);
            return;
        }
        if (this.blockScanResult) {
            this.sendTo(obj.from, obj.command, Object.assign({ running: false }, this.blockScanResult), obj.callback);
            return;
        }
        this.sendTo(obj.from, obj.command, { error: 'no scan has been started' }, obj.callback);
    }

    /**
     * Replies with the curated "write-learn mode" presets (see lib/write-learn-presets.js) the
     * admin page can offer in its preset dropdown. Static metadata only - does not need a live
     * connection, unlike actually starting a run.
     * @param {ioBroker.Message} obj
     */
    handleListWriteLearnPresetsMessage(obj) {
        if (obj.callback) this.sendTo(obj.from, obj.command, { presets: listPresets() }, obj.callback);
    }

    /**
     * Starts a "write-learn mode" run (see lib/write-learn.js) for one curated preset (see lib/
     * write-learn-presets.js) - same two-round-trip pattern as handleStartBlockScanMessage() (see
     * its own comment for why): this replies right away with `{ started: true, total }`, and the
     * admin page then polls getWriteLearnProgress.
     *
     * Requires BOTH a live connection to a firmware this adapter already knows the data layout
     * for (the preset is built from that firmware's own live definition - see buildPreset()) AND
     * the exact confirmation text "iDM" in the message, checked here, server-side - never trust
     * the admin page's own input validation alone for something that is about to write real
     * values to live heating hardware.
     * @param {ioBroker.Message} obj
     */
    handleStartWriteLearnTestMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        // Captured into a local const: TypeScript can't otherwise narrow this.session as non-null
        // inside the closures below, and it also reads slightly clearer than `this.session` repeated
        // five times for what is, for the rest of this call, one fixed session instance.
        const session = this.session;
        if (session.blockScan || this.writeLearnRunning) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a data block scan or write-learn test is already in progress' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        if (message.confirmation !== 'iDM') {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'confirmation text must be exactly "iDM"' }, obj.callback);
            return;
        }
        const items = buildPreset(message.preset, this.idm, this.idmControlVersion);
        if (!items) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'unknown preset "' + message.preset + '"' }, obj.callback);
            return;
        }
        if (!items.length) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'preset "' + message.preset + '" has no fields for firmware ' + this.idmControlVersion }, obj.callback);
            return;
        }

        this.log.info('write-learn test requested from the admin UI: preset "' + message.preset + '", ' +
            items.length + ' field(s), firmware ' + this.idmControlVersion);

        this.writeLearnResult = null;
        this.writeLearnProgress = { index: 0, total: items.length, label: items[0].label };
        // Reset for this run - see the constructor for what this field holds and why.
        this.writeLearnCompleted = [];
        this.writeLearnRunning = true;
        session.writeLearnActive = true;
        let userAbortedRun = false;
        runWriteLearnTest(session, this.idm, this.idmControlVersion, items, {
            onProgress: (p) => {
                this.writeLearnProgress = { index: p.index, total: p.total, label: p.item.label };
                // The only per-field line at info level while a run is going - everything else
                // scanAll() triggers underneath it (lib/write-learn.js) logs at debug (see
                // IdmSession#scanDataBlocks()'s quiet option), specifically so this and the
                // onItemComplete line below are the ones that actually stand out in the log,
                // instead of being buried under a flood of "block scan: requesting block XX"
                // lines from the several full re-scans each field needs.
                this.log.info('write-learn: testing "' + p.item.label + '" (function ' + p.item.function + ', ' +
                    (p.index + 1) + '/' + p.total + ')');
            },
            onTestStart: (p) => {
                this.writeLearnProgress = Object.assign({}, this.writeLearnProgress, {
                    currentValue: p.currentValue, testValue: p.testValue, outOfDeclaredRange: p.outOfDeclaredRange,
                });
                const probeText = p.totalValues > 1 ? ' [probe ' + (p.valueIndex + 1) + '/' + p.totalValues + ']' : '';
                const currentText = p.currentValue === null ? 'unknown' : String(p.currentValue);
                let line = 'write-learn: "' + p.item.label + '" (function ' + p.item.function + ')' + probeText +
                    ' - current value ' + currentText + ', testing ' + p.testValue;
                if (p.outOfDeclaredRange) {
                    // Not an error by itself - just surfaced loudly, since a correctly-wired field
                    // can never already read outside its own declared range: on its own a sign this
                    // field's declared byte position is wrong, before the write even reveals more.
                    line += ' (current value is already outside the declared range for this field)';
                    this.log.warn(line);
                } else {
                    this.log.info(line);
                }
            },
            onItemComplete: (p) => {
                this.writeLearnCompleted.push(p.itemReport);
                const label = '"' + p.item.label + '" (function ' + p.item.function + ')';
                if (p.itemReport.outcome === 'error') {
                    this.log.warn('write-learn: ' + label + ' -> ERROR: ' + p.itemReport.error +
                        ' - if a test write was already sent before this happened, it may not have been restored; check this field at the physical panel');
                    return;
                }
                p.itemReport.tests.forEach((t) => {
                    const needsAttention = t.outcome !== 'confirmed' && t.outcome !== 'no-effect';
                    const line = 'write-learn: ' + label + ' test value ' + t.testValue + ' -> ' + t.outcome +
                        (t.restored ? '' : ', NOT restored') + '. Changes: ' + changesToLogText(t.changes) +
                        (t.restoreChanges && t.restoreChanges.length
                            ? '. Still different from baseline after restore: ' + changesToLogText(t.restoreChanges)
                            : '');
                    if (needsAttention) this.log.warn(line); else this.log.info(line);
                });
            },
            // Pauses the run right here - awaited by runWriteLearnTest() itself - whenever the
            // item that was just reported above needs a human to actually look at it first (an
            // error, or any test outcome other than 'confirmed'/'no-effect'): "offensichtlich gab
            // es ein paar mismatches, ... wichtig ist, der test muss sofort übersichtlich anzeigen
            // wenn was nicht ging ... und darf dann nur mit bestätigung weitermachen" - ploughing
            // on through the rest of a preset once one field has already shown a problem only
            // makes the eventual manual cleanup harder to reason about, and previously meant 32
            // identical failures instead of one clear stop. this.writeLearnPaused is what
            // handleGetWriteLearnProgressMessage() reports so the admin page notices this
            // immediately (mid-poll, well before the run would otherwise "finish"); the Promise
            // here resolves once handleContinueWriteLearnTestMessage() reports back what the
            // person chose.
            onNeedsConfirmation: (p) => {
                this.log.warn('write-learn: paused after "' + p.item.label + '" (function ' + p.item.function +
                    ') - waiting for confirmation in the admin UI before testing the next field (' +
                    (p.index + 2) + '/' + p.total + ')');
                this.writeLearnPaused = { index: p.index, total: p.total, item: p.item, itemReport: p.itemReport };
                return new Promise((resolve) => {
                    // Handles every message handleContinueWriteLearnTestMessage() forwards here
                    // while this field is paused - there can be any number of them, not just one:
                    // 'recheck' asks p.recheck() (a pure read-only re-scan against this item's own
                    // baseline - see runWriteLearnTest()'s own comment on it) whether the person has
                    // since fixed the mismatch by hand at the physical panel, and - as long as it
                    // still finds something different - keeps this Promise pending and simply
                    // updates this.writeLearnPaused with what's still wrong, so the admin page can
                    // show that and ask again, as many times as it takes. Only 'continue'/'abort'
                    // actually resolve this Promise and let the run move on.
                    const handleDecision = async (decision) => {
                        if (decision === 'recheck') {
                            this.log.info('write-learn: re-checking "' + p.item.label +
                                '" against its baseline after a manual correction at the panel...');
                            let stillDiffering;
                            try {
                                stillDiffering = await p.recheck();
                            } catch (e) {
                                // Leave the pause exactly as it was and let the person try again
                                // (or pick continue/abort instead) - most likely cause is a scan
                                // already in progress from a second, overlapping click.
                                this.log.warn('write-learn: re-check of "' + p.item.label + '" failed: ' + String((e && e.message) || e));
                                if (!p.itemReport.recheckAttempts) p.itemReport.recheckAttempts = [];
                                p.itemReport.recheckAttempts.push({ at: new Date().toISOString(), error: String((e && e.message) || e) });
                                return;
                            }
                            // Recorded onto the SAME itemReport object runWriteLearnTest() already
                            // pushed into its own report array BEFORE ever calling
                            // onNeedsConfirmation (see lib/write-learn.js) - so this also ends up in
                            // the final downloadable report, not just the live pause banner, which
                            // used to be the only place a manual correction attempt showed up at
                            // all. Klaus, 2026-12-12, after stopping a run: "im download war der
                            // manuelle korrekturversuch und der re-scan nicht erwähnt".
                            if (!p.itemReport.recheckAttempts) p.itemReport.recheckAttempts = [];
                            p.itemReport.recheckAttempts.push({
                                at: new Date().toISOString(), changes: stillDiffering, matched: stillDiffering.length === 0,
                            });
                            if (stillDiffering.length === 0) {
                                this.log.info('write-learn: "' + p.item.label + '" now matches its baseline again after the manual correction - continuing');
                                this.writeLearnPaused = null;
                                this.writeLearnConfirmResolve = null;
                                resolve('continue');
                            } else {
                                this.log.warn('write-learn: "' + p.item.label + '" still differs from its baseline after the manual correction: ' +
                                    changesToLogText(stillDiffering));
                                this.writeLearnPaused = { index: p.index, total: p.total, item: p.item, itemReport: p.itemReport, recheckChanges: stillDiffering };
                                // Still paused - this.writeLearnConfirmResolve stays set to this same
                                // function, waiting for whatever the person tries next.
                            }
                            return;
                        }
                        this.writeLearnPaused = null;
                        this.writeLearnConfirmResolve = null;
                        if (decision === 'abort') {
                            userAbortedRun = true;
                            this.log.warn('write-learn: run aborted by confirmation from the admin UI - ' +
                                (p.total - p.index - 1) + ' field(s) were never tested');
                        } else {
                            this.log.info('write-learn: continuing by confirmation from the admin UI');
                        }
                        resolve(decision);
                    };
                    this.writeLearnConfirmResolve = handleDecision;
                });
            },
        }).then(report => {
            this.writeLearnResult = { done: true, report, version: this.idmControlVersion, aborted: userAbortedRun };
        }).catch(e => {
            this.writeLearnResult = { done: true, error: String((e && e.message) || e) };
        }).finally(() => {
            // Always clear every one of these, even on error - otherwise a crashed run would
            // permanently wedge the adapter into refusing every future write
            // (session.writeLearnActive), into refusing to ever start another run
            // (this.writeLearnRunning), or into a pause nothing can ever resolve
            // (this.writeLearnPaused/writeLearnConfirmResolve, e.g. if the run throws from
            // somewhere other than this callback while a confirmation was never asked for).
            this.writeLearnRunning = false;
            session.writeLearnActive = false;
            this.writeLearnPaused = null;
            this.writeLearnConfirmResolve = null;
            // Resume normal sensor/settings polling right away instead of waiting for it to pick
            // itself back up - exactly the call advanceBlockScan()'s finish branch makes for a
            // plain block scan (see its own comment), needed here for the same reason: request_data()
            // returns immediately without rescheduling itself whenever it's called while
            // writeLearnActive is still true (see lib/idm-session.js), which is exactly what
            // happens to whatever normal poll was already scheduled from before this run started -
            // its timer fires mid-run, hits that early return, and never reschedules. So once this
            // run ends (however it ends - finished, aborted, or crashed) nothing would ever call
            // request_data() again, and the adapter would sit there reading nothing at all until
            // its next reconnect. Klaus, 2026-12-12, after stopping a run: "nach dem stoppen des
            // write tests liest der adapter nichts mehr" - the log showed "sensor: 0 sweeps;
            // settings: 0 sweeps" for three consecutive 10-minute windows after the abort.
            session.request_data();
        });

        // `items` (just label/function, not the whole WriteLearnItem - the admin page has no use
        // for testValues/testDelta/min/max) lets the admin page draw the full field list as
        // "pending" right away, before a single one has even started.
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, {
                started: true,
                total: items.length,
                items: items.map((i) => ({ label: i.label, function: i.function })),
            }, obj.callback);
        }
    }

    /**
     * Replies with how a run started via handleStartWriteLearnTestMessage() is doing - same
     * shape convention as handleGetBlockScanProgressMessage(): `{ running: true, index, total,
     * label, completed }` while this.writeLearnRunning is still true (`completed`: every item
     * finished so far, in order, each with its own full itemReport - see onItemComplete above);
     * once it's finished, whatever was stashed in this.writeLearnResult (`{ running: false, done:
     * true, report, version }` or `{ running: false, done: true, error }`). `{ error }` alone if
     * no run has ever been started.
     * @param {ioBroker.Message} obj
     */
    handleGetWriteLearnProgressMessage(obj) {
        if (!obj.callback) return;
        if (this.writeLearnRunning) {
            this.sendTo(obj.from, obj.command,
                Object.assign({ running: true, completed: this.writeLearnCompleted, paused: this.writeLearnPaused },
                    this.writeLearnProgress), obj.callback);
            return;
        }
        if (this.writeLearnResult) {
            this.sendTo(obj.from, obj.command, Object.assign({ running: false }, this.writeLearnResult), obj.callback);
            return;
        }
        this.sendTo(obj.from, obj.command, { error: 'no write-learn test has been started' }, obj.callback);
    }

    /**
     * Resolves (or, for 'recheck', possibly just updates) the pause a run is currently sitting in
     * (see handleStartWriteLearnTestMessage()'s onNeedsConfirmation callback / this.writeLearnPaused)
     * once the admin page reports what the person chose for the field that needed attention:
     * `{ action: 'continue' }` to test the next field as-is, `{ action: 'abort' }` to stop the run
     * here and leave every remaining field untested, or `{ action: 'recheck' }` - "I just corrected
     * it by hand at the physical panel" - which re-scans and compares against this item's own
     * baseline without resolving anything: if it now matches, the run continues on its own exactly
     * as 'continue' would; if not, this.writeLearnPaused is updated with what's STILL different and
     * the run stays paused, waiting for whatever the person tries next (recheck again, continue
     * anyway, or abort). Anything else in `action` is treated as 'continue', same as leaving it out.
     * @param {ioBroker.Message} obj
     */
    handleContinueWriteLearnTestMessage(obj) {
        if (!this.writeLearnConfirmResolve) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'no write-learn test is currently waiting for confirmation' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const decision = message.action === 'abort' ? 'abort' : message.action === 'recheck' ? 'recheck' : 'continue';
        this.writeLearnConfirmResolve(decision);
        if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
    }

    /**
     * Replies with every field read-verify mode (lib/read-verify.js) can test for the connected
     * firmware, each merged with this.readVerifyState's own bookkeeping so far (status 'pending'
     * with no observations for a field never tested this session). The admin page uses this to
     * draw its two tables - "still to confirm" (pending) and "already confirmed" (confirmed/
     * reviewed) - see admin/index_m.html's renderReadVerifyTables().
     * @param {ioBroker.Message} obj
     */
    handleListReadVerifyFieldsMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        const fields = readVerify.listFields(this.idm, this.idmControlVersion).map((field) => {
            const state = this.readVerifyState[field.function] || { status: 'pending', observations: [], lastOutcome: null };
            return Object.assign({}, field, {
                status: state.status,
                observationsCount: state.observations.length,
                lastOutcome: state.lastOutcome,
            });
        });
        if (obj.callback) this.sendTo(obj.from, obj.command, { fields, version: this.idmControlVersion }, obj.callback);
    }

    /**
     * Starts one read-verify test (see lib/read-verify.js) for a single field: `obj.message` is
     * `{ function, enteredValue, previousValue? }` - `enteredValue` is what the person says is
     * actually set at the physical panel right now (the value they just set, for a writable
     * "setting" field, or simply what they currently read there, for a read-only "sensor" field);
     * `previousValue` is purely informational (shown in the report, never compared against
     * anything - the adapter has no way to independently confirm what used to be there).
     *
     * Same two-round-trip pattern as handleStartBlockScanMessage()/handleStartWriteLearnTestMessage()
     * (see handleStartBlockScanMessage()'s own comment for why) - replies with `{ started: true }`
     * right away; the admin page then polls getReadVerifyTestProgress. Unlike those two, a single
     * field's test is just ONE quiet, single-block scanDataBlocks() call - scanDataBlocks() itself
     * already pauses and resumes normal polling around it (see its own comment), so there is no
     * separate "active" flag to set here the way write-learn mode needs one for its own, much
     * longer-lived run.
     * @param {ioBroker.Message} obj
     */
    handleStartReadVerifyTestMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        const session = this.session;
        if (session.blockScan || this.writeLearnRunning || this.readVerifyRunning) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a data block scan, write-learn test or read-verify test is already in progress' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        const enteredValue = Number(message.enteredValue);
        const previousValue = message.previousValue === undefined || message.previousValue === null || message.previousValue === ''
            ? null : Number(message.previousValue);
        if (!Number.isFinite(functionId)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"function" must be a number' }, obj.callback);
            return;
        }
        if (!Number.isFinite(enteredValue)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"enteredValue" must be a number' }, obj.callback);
            return;
        }
        const field = readVerify.listFields(this.idm, this.idmControlVersion).find((f) => f.function === functionId);
        if (!field) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'unknown function id ' + functionId + ' for firmware ' + this.idmControlVersion }, obj.callback);
            return;
        }

        this.log.info('read-verify test requested from the admin UI: "' + field.label + '" (function ' + functionId +
            '), entered value ' + enteredValue + (previousValue !== null ? ' (was ' + previousValue + ')' : ''));

        this.readVerifyRunning = true;
        this.readVerifyTestResult = null;
        readVerify.readField(session, this.idm, this.idmControlVersion, field).then((result) => {
            if (result.scanOutcome !== 'ok') {
                this.readVerifyTestResult = { done: true, error: 'could not read block ' + field.block + ' (' + result.scanOutcome + ')' };
                return;
            }
            // A field's own real-world unit (its factor) decides what "the same value" means - e.g.
            // a factor of 0.1 makes 21.5 and 21.500000000000004 (float noise from raw*factor) the
            // same reading, exactly as much as it makes 21.5 and 21.6 genuinely different ones.
            const tolerance = Math.max(Math.abs(field.factor) / 2, 1e-9);
            const matches = result.value !== null && Math.abs(result.value - enteredValue) <= tolerance;
            const entry = this.readVerifyState[field.function] || (this.readVerifyState[field.function] = { status: 'pending', observations: [], lastOutcome: null });
            const at = new Date().toISOString();
            entry.lastOutcome = { matches, enteredValue, previousValue, decodedValue: result.value, at };
            if (matches) {
                if (field.writable) {
                    // A "setting" field: Klaus deliberately set this exact value at the panel just
                    // now - one matching read-back is as good a confirmation as write-learn mode's
                    // own write-then-read-back round trip, just done by hand instead of by the
                    // adapter itself.
                    entry.status = 'confirmed';
                } else {
                    // A "sensor"/status field: nobody set this value on purpose, so a single match
                    // could just as easily be coincidence (e.g. both happen to read 0 right now) -
                    // only count it once at least 2 DIFFERENT values have each been confirmed this
                    // way. Klaus, 2026-12-12: "da approven wir erst, wenn wir mindestens 2
                    // verschiedene werte verglichen haben".
                    const alreadyHaveThisValue = entry.observations.some((o) => Math.abs(o.value - enteredValue) <= tolerance);
                    if (!alreadyHaveThisValue) entry.observations.push({ value: enteredValue, at });
                    if (entry.observations.length >= 2) entry.status = 'reviewed';
                }
            }
            this.readVerifyTestResult = {
                done: true, function: field.function, label: field.label, matches,
                decodedValue: result.value, rawHex: result.rawHex, scanOutcome: result.scanOutcome,
                status: entry.status, observationsCount: entry.observations.length,
            };
        }).catch((e) => {
            this.readVerifyTestResult = { done: true, error: String((e && e.message) || e) };
        }).finally(() => {
            this.readVerifyRunning = false;
        });

        if (obj.callback) this.sendTo(obj.from, obj.command, { started: true }, obj.callback);
    }

    /**
     * Replies with how a test started via handleStartReadVerifyTestMessage() is doing - same shape
     * convention as handleGetBlockScanProgressMessage()/handleGetWriteLearnProgressMessage():
     * `{ running: true }` while still going, otherwise whatever this.readVerifyTestResult ended up
     * holding (left alone for a later poll after it's already been reported, same as the others -
     * cleared again by the next handleStartReadVerifyTestMessage()).
     * @param {ioBroker.Message} obj
     */
    handleGetReadVerifyTestProgressMessage(obj) {
        if (this.readVerifyRunning) {
            this.sendTo(obj.from, obj.command, { running: true }, obj.callback);
            return;
        }
        if (this.readVerifyTestResult) {
            this.sendTo(obj.from, obj.command, Object.assign({ running: false }, this.readVerifyTestResult), obj.callback);
            return;
        }
        this.sendTo(obj.from, obj.command, { error: 'no read-verify test has been started' }, obj.callback);
    }

}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    module.exports = (options) => new IdmMultitalent002(options);
} else {
    // otherwise start the instance directly
    new IdmMultitalent002();
}
