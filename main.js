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

// Used only by reportSentryTelemetry() (see below) - read once at module load instead of via
// `this.version`/`this.common.version` (whose exact population timing in the Adapter base class
// isn't something this file wants to depend on).
const ADAPTER_VERSION = require('./package.json').version;

// Multi-language display names for each top-level state namespace (the part of a statename before
// its first dot, e.g. "Heizkreis-A" in "Heizkreis-A.Betriebsart") - used for the `channel` object
// createIDMChannel() creates to group that namespace's states in the ioBroker object tree. Before
// this, every state was created directly as a flat `type: 'state'` object with no `channel` parent
// at all - functionally harmless (states still worked, and ioBroker's admin UI still grouped them
// visually by the dots in their name), but flagged as a gap by the official repository review
// (object-structure export attached to PR #7681): 13 such namespaces existed on S_H726100 alone
// with no backing `channel` object. Covers every namespace used across all bundled firmware
// definitions (see lib/datablocks/*.json), not just S_H726100's 13, so it also covers a custom data
// block file that happens to reuse one of these names. A namespace not listed here (e.g. a
// genuinely new one introduced by a custom data block file) still gets a channel - just named
// after the raw namespace string itself instead of a translated one; see createIDMChannel().
const CHANNEL_NAMES = {
    'Bivalenz': {
        en: 'Bivalence', de: 'Bivalenz', ru: 'Бивалентность', pt: 'Bivalência', nl: 'Bivalentie',
        fr: 'Bivalence', it: 'Bivalenza', es: 'Bivalencia', pl: 'Biwalencja', 'zh-cn': '双能点',
        uk: 'Бівалентність',
    },
    'Heizkreis-A': {
        en: 'Heating circuit A', de: 'Heizkreis A', ru: 'Контур отопления A', pt: 'Circuito de aquecimento A',
        nl: 'Verwarmingscircuit A', fr: 'Circuit de chauffage A', it: 'Circuito di riscaldamento A',
        es: 'Circuito de calefacción A', pl: 'Obieg grzewczy A', 'zh-cn': '供暖回路 A', uk: 'Контур опалення A',
    },
    'Heizkreis-B': {
        en: 'Heating circuit B', de: 'Heizkreis B', ru: 'Контур отопления B', pt: 'Circuito de aquecimento B',
        nl: 'Verwarmingscircuit B', fr: 'Circuit de chauffage B', it: 'Circuito di riscaldamento B',
        es: 'Circuito de calefacción B', pl: 'Obieg grzewczy B', 'zh-cn': '供暖回路 B', uk: 'Контур опалення B',
    },
    'Heizkreis-C': {
        en: 'Heating circuit C', de: 'Heizkreis C', ru: 'Контур отопления C', pt: 'Circuito de aquecimento C',
        nl: 'Verwarmingscircuit C', fr: 'Circuit de chauffage C', it: 'Circuito di riscaldamento C',
        es: 'Circuito de calefacción C', pl: 'Obieg grzewczy C', 'zh-cn': '供暖回路 C', uk: 'Контур опалення C',
    },
    'Heizkreis-D': {
        en: 'Heating circuit D', de: 'Heizkreis D', ru: 'Контур отопления D', pt: 'Circuito de aquecimento D',
        nl: 'Verwarmingscircuit D', fr: 'Circuit de chauffage D', it: 'Circuito di riscaldamento D',
        es: 'Circuito de calefacción D', pl: 'Obieg grzewczy D', 'zh-cn': '供暖回路 D', uk: 'Контур опалення D',
    },
    'Heizung': {
        en: 'Heating', de: 'Heizung', ru: 'Отопление', pt: 'Aquecimento', nl: 'Verwarming',
        fr: 'Chauffage', it: 'Riscaldamento', es: 'Calefacción', pl: 'Ogrzewanie', 'zh-cn': '供暖',
        uk: 'Опалення',
    },
    'Kuehlung-A': {
        en: 'Cooling circuit A', de: 'Kühlung A', ru: 'Контур охлаждения A', pt: 'Circuito de arrefecimento A',
        nl: 'Koelcircuit A', fr: 'Circuit de refroidissement A', it: 'Circuito di raffreddamento A',
        es: 'Circuito de refrigeración A', pl: 'Obieg chłodzenia A', 'zh-cn': '制冷回路 A', uk: 'Контур охолодження A',
    },
    'Kuehlung-B': {
        en: 'Cooling circuit B', de: 'Kühlung B', ru: 'Контур охлаждения B', pt: 'Circuito de arrefecimento B',
        nl: 'Koelcircuit B', fr: 'Circuit de refroidissement B', it: 'Circuito di raffreddamento B',
        es: 'Circuito de refrigeración B', pl: 'Obieg chłodzenia B', 'zh-cn': '制冷回路 B', uk: 'Контур охолодження B',
    },
    'PID': {
        en: 'PID controller', de: 'PID-Regler', ru: 'ПИД-регулятор', pt: 'Controlador PID',
        nl: 'PID-regelaar', fr: 'Régulateur PID', it: 'Regolatore PID', es: 'Controlador PID',
        pl: 'Regulator PID', 'zh-cn': 'PID 调节器', uk: 'ПІД-регулятор',
    },
    'Status': {
        en: 'Status', de: 'Status', ru: 'Статус', pt: 'Estado', nl: 'Status', fr: 'État',
        it: 'Stato', es: 'Estado', pl: 'Status', 'zh-cn': '状态', uk: 'Статус',
    },
    'Stoerungen': {
        en: 'Faults', de: 'Störungen', ru: 'Неисправности', pt: 'Avarias', nl: 'Storingen',
        fr: 'Défauts', it: 'Guasti', es: 'Averías', pl: 'Usterki', 'zh-cn': '故障', uk: 'Несправності',
    },
    'Waermepumpe': {
        en: 'Heat pump', de: 'Wärmepumpe', ru: 'Тепловой насос', pt: 'Bomba de calor',
        nl: 'Warmtepomp', fr: 'Pompe à chaleur', it: 'Pompa di calore', es: 'Bomba de calor',
        pl: 'Pompa ciepła', 'zh-cn': '热泵', uk: 'Тепловий насос',
    },
    'Warmwasser': {
        en: 'Hot water', de: 'Warmwasser', ru: 'Горячая вода', pt: 'Água quente', nl: 'Warm water',
        fr: 'Eau chaude', it: 'Acqua calda', es: 'Agua caliente', pl: 'Ciepła woda', 'zh-cn': '热水',
        uk: 'Гаряча вода',
    },
    'Zeit': {
        en: 'Time', de: 'Zeit', ru: 'Время', pt: 'Hora', nl: 'Tijd', fr: 'Heure', it: 'Ora',
        es: 'Hora', pl: 'Czas', 'zh-cn': '时间', uk: 'Час',
    },
};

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

class IdmMultitalent extends utils.Adapter {

    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    constructor(options) {
        super({
            ...options,
            name: 'idm-multitalent'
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
        // Filled once via runWriteLearnTest()'s onInitialValues callback, right at the start of the
        // run before the first item is tested - every item's own current value at that moment, so
        // the admin page can render the WHOLE table, fully populated, immediately (including every
        // field that hasn't started yet), instead of a blank "pending" row until each one's own turn
        // comes up. Read (and left alone) by handleGetWriteLearnProgressMessage(); reset to [] again
        // by the next handleStartWriteLearnTestMessage(). Klaus, 2026-12-13: "value before kann ja
        // gleich angezeigt werden".
        /** @type {Array<{ label: string, function: number, currentValue: number|null }>} */
        this.writeLearnInitialValues = [];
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
        // identifies a field - see lib/read-verify.js's own ReadVerifyField typedef):
        //   - 'pending'     - not yet confirmed (or reset back to this - see resetReadVerifyField)
        //   - 'confirmed'   - a "setting" (writable field): one deliberately-set value matched
        //   - 'reviewed'    - a "sensor" (read-only field): at least 2 DIFFERENT observed values have
        //                     each matched - a single coincidental match (e.g. both still reading 0)
        //                     would prove far less for a value nobody deliberately set
        //   - 'investigate' - a "setting" test's decoded value did NOT match what was entered, AND a
        //                     baseline snapshot was available to diff against (see baselineSnapshot
        //                     below) - `investigation` holds what the diff search turned up
        //   - 'ignored'     - Klaus explicitly chose to skip this field for now (see
        //                     handleIgnoreReadVerifyFieldMessage/handleUnignoreReadVerifyFieldMessage)
        // This in-memory bookkeeping itself is NOT persisted across an adapter restart (a whole
        // evening's worth of panel visits should accumulate into one report, so it's deliberately
        // NOT cleared by a single test either - only a restart resets it). The terminal outcomes
        // 'confirmed'/'reviewed' ARE persisted though - Klaus, 2026-12-25: "es soll persitiert
        // werden ob ein datenpunkt in ordnung ist, damit wir nicht immer das gleiche wieder manuell
        // nachstellen versuchen" - every time a field reaches one of those two statuses, it's
        // written straight onto that field's own entry in the data blocks file (see
        // idm-protocol.js's markFieldConfirmed(), called right where the status transition happens
        // below), the same place a human would otherwise have folded a downloaded report's findings
        // in "by hand" (see the "volatile" flag's own 2.4.9 addition for that precedent). A fresh
        // run then seeds its in-memory entry straight from that persisted confirmation the first
        // time the field is listed (handleListReadVerifyFieldsMessage()) instead of starting back
        // at 'pending' - 'investigate'/'ignored'/'pending' remain session-only triage states and
        // are never written to disk, only the two durable "this field is right" outcomes are.
        /** @type {Record<number, {
         *   status: 'pending'|'confirmed'|'reviewed'|'investigate'|'ignored',
         *   observations: Array<{value: number, at: string}>,
         *   lastOutcome: { matches: boolean, enteredValue: number, decodedValue: number|null, at: string } | null,
         *   baselineSnapshot: Object<string,string> | null,
         *   baselineSummary: { value: number|null, panelValue: number|null, matchesPanel: boolean|null, at: string } | null,
         *   investigation: { outcome: 'found'|'ambiguous'|'not-found'|'baseline-mismatch', searchedElsewhere: boolean, candidates: Array<object>, at: string } | null,
         *   ignoredAt: string | null,
         *   persistedAt: string | null,
         * }>} */
        this.readVerifyState = {};
        // Same role as this.blockScanResult / writeLearnRunning: true while one single-field test
        // (handleStartReadVerifyTestMessage()) is in flight, so a second one (or a baseline capture -
        // see readVerifyBaselineRunning below) can't be started concurrently, and
        // handleGetReadVerifyTestProgressMessage() knows whether to report "still running" or the
        // finished result.
        this.readVerifyRunning = false;
        /** @type {{ done: true, function: number, label: string, matches: boolean, decodedValue: number|null, rawHex: string|null, scanOutcome: string, status: string, observationsCount: number, investigation: object|null } | { done: true, error: string } | null} */
        this.readVerifyTestResult = null;
        // Same two-round-trip pattern, but for capturing a "baseline" snapshot (see
        // lib/read-verify.js's captureBaseline()) right before Klaus goes to change a setting at the
        // physical panel - deliberately a SEPARATE running flag/result slot from the test itself
        // (rather than reusing readVerifyRunning/readVerifyTestResult for both), since a baseline
        // capture and a test are conceptually different operations even though only one of any kind
        // of read-verify/block-scan/write-learn operation can ever be in flight against the
        // connected control at once (see the shared busy check in both start handlers).
        this.readVerifyBaselineRunning = false;
        /** @type {{ done: true, function: number, label: string, value: number|null, matchesPanel: boolean|null, at: string } | { done: true, error: string } | null} */
        this.readVerifyBaselineResult = null;
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    statesCreated;
    statesSubscribed;
    idmControlVersion;
    // Set alongside idmControlVersion (see the onVersion hook in onReady()): whether a bundled or
    // custom data block definition exists for it. false means the heat pump itself is talking to
    // us fine, but we have no idea how to decode its blocks - surfaced via getHealth() (see
    // handleGetHealthMessage()) as a config-lens finding, not just the one-off startup log
    // warning. undefined until the first onVersion.
    /** @type {boolean | undefined} */
    idmControlVersionSupported;
    connectedToIDM;
    stateNameMap = new Map();
    // Tracks which top-level state namespaces (the part of a statename before its first dot, e.g.
    // "Heizkreis-A" in "Heizkreis-A.Betriebsart") already have their own ioBroker `channel` object
    // created this run - see createIDMChannel()/createIDMState() below. Without this cache every
    // one of the (often 100+) states sharing a namespace would re-issue the same
    // setObjectNotExistsAsync() call for their shared parent channel.
    createdChannels = new Set();
    // Last value actually confirmed for a state - either read from the heat pump, or a write
    // to it that was accepted and enqueued. Used to restore the displayed value if a write is
    // rejected by sendValue() (out of range), so the UI doesn't keep showing a value that was
    // never actually sent.
    lastAckedValue = new Map();
    // Tracks state writes rejected by ioBroker core's own common.min/common.max object
    // validation - this fires even for setIDMState()'s plain read-back writes (polling), not
    // just user-initiated ones (see setIDMState() below). Surfaced via getHealth() (ioBroker's
    // "system health" feature - see handleGetHealthMessage()) instead of only ever showing up as
    // a repeating log warning, since a field whose real hardware values regularly fall outside
    // its declared min/max almost always means the data block definition's min/max (or the
    // field's whole identity) is wrong - exactly what happened with
    // Waermepumpe.Ueberhoehung/MaximaleSpreizung (see the 2.4.39 changelog entry and
    // OPEN_QUESTIONS.md). Keyed by stateName, one entry per field (latest rejection only - not a
    // counter, since even a single occurrence already means the schema is wrong). Not persisted
    // across restarts, same as the rest of this file's in-memory session bookkeeping.
    /** @type {Map<string, { value: any, message: string, at: string }>} */
    healthFieldWriteErrors = new Map();
    // Set by reportSentryTelemetry() once it has actually sent something, so it only ever reports
    // once per adapter run (onVersion can fire more than once, e.g. after a reconnect).
    sentryTelemetryReported = false;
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
        // Debug-only, and only logged when the value actually changes (not on every sweep's
        // re-confirmation of an unchanged field, which would be far too noisy) - added 2026-12-25
        // to chase down a reported symptom: changing a writable state (e.g.
        // Heizkreis-A.Nenntemperatur) directly in the Objects view sometimes "snaps back" to the
        // old value, then usually takes on a second try. Root cause, confirmed from this very log
        // line against real debug logs: not a race, just a slow write-queue drain rate - a queued
        // write used to only get a turn once an ENTIRE multi-block collection (sensor or settings)
        // either finished or gave up (lib/idm-session.js's handleMultiBlockDataReply()), which,
        // under re-ask backoff, could take the better part of a minute; several writes queued close
        // together (as happens while testing a field) then drained one at a time, each still fully
        // visible via this method in between - exactly the "reverts, then eventually shows the
        // right value" symptom, with nothing actually lost. Fixed the same day by having a queued
        // write make an in-progress collection give up on itself early instead of waiting out the
        // rest of it (see that method's own comment, including why an earlier same-day attempt that
        // instead paused and resumed the collection in place had to be reverted) - this debug line
        // is kept as a permanent, cheap way to see exactly when and in what order a state's value
        // actually changes from here.
        const previous = this.lastAckedValue.get(stateName);
        if (previous !== undefined && previous !== value) {
            this.log.debug(`setIDMState: ${stateName} ${previous} -> ${value}`);
        }
        this.lastAckedValue.set(stateName, value);
        this.setStateAsync(stateName, value, true).catch(e => {
            this.log.error('failed to set state ' + stateName + ': ' + e);
            this.healthFieldWriteErrors.set(stateName, { value, message: String(e), at: new Date().toISOString() });
        });
    }

    /**
     * Ensures the `channel` object grouping a state namespace (e.g. "Heizkreis-A" for
     * "Heizkreis-A.Betriebsart") exists, using CHANNEL_NAMES for a translated common.name when the
     * namespace is a known one, or the raw namespace string itself otherwise (e.g. a namespace
     * introduced only by a custom data block file). Cheap to call once per state: createdChannels
     * makes every call after the first one for a given namespace an immediate no-op.
     * @param {string} namespace the part of a statename before its first dot
     */
    async createIDMChannel(namespace) {
        if (this.createdChannels.has(namespace)) return;
        this.createdChannels.add(namespace);
        const names = CHANNEL_NAMES[namespace];
        await this.setObjectNotExistsAsync(namespace, {
            type: 'channel',
            common: {
                name: names || namespace,
            },
            native: {},
        });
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
     * @param {Record<string, string>} [statesMap] optional raw-value -> display-text mapping (see
     *   lib/datablocks/README.md's "states" field) - purely cosmetic, changes nothing about what
     *   value is actually stored or sent to the heat pump.
     */
    async createIDMState(stateName, writable = false, description, functionNr, length, factor, unitOfMeasure, minVal, maxVal, block, statesMap) {
        const dotIndex = stateName.indexOf('.');
        if (dotIndex > 0) {
            await this.createIDMChannel(stateName.slice(0, dotIndex));
        }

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
                states: statesMap,

            },
            native: {},
        });

        // setObjectNotExistsAsync above only creates the object the FIRST time a state is ever
        // seen - on every later adapter start (and every later adapter version) it is a no-op if
        // the object already exists, leaving a stale common.write/min/max/unit/states untouched
        // forever. That means a data block definition fix such as "this field actually is
        // writable" (e.g. the Kuehlung-A/B asymmetry fixed in 2.2.8) - or a newly-added display
        // mapping such as "this field's raw numbers now also show their German text" - would
        // otherwise only ever take effect for a state created fresh after the fix, never for an
        // existing installation's already-created objects. Explicitly re-sync just these
        // firmware-definition-driven fields on every start instead, via extendObject (a merge,
        // not a replace), so existing objects track the currently-installed definition without
        // touching anything else ioBroker or the user may have set on the object (custom name,
        // room assignment, icon, history settings, ...).
        await this.extendObjectAsync(stateName, {
            common: { write: writable, min: minVal, max: maxVal, unit: unitOfMeasure, states: statesMap },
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

        // Immediate, unambiguous feedback on the Sentry opt-in setting's actual persisted
        // state - added because the admin UI checkbox itself has been unreliable (see
        // CHANGELOG/README): logging it here reads straight from this.config, bypassing any
        // browser/admin-UI caching, so a quick look at the log after changing the setting and
        // waiting for the adapter restart tells you for certain whether the change actually
        // took effect, without needing to open the Objects view.
        this.log.info('Sentry telemetry opt-in: ' + (this.config.sentryTelemetry ? 'enabled' : 'disabled'));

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
                    this.idmControlVersionSupported = this.idm.dataDefinitions.has(version);
                    if (this.idmControlVersionSupported) {
                        const sourceKind = this.idm.isCustomDefinition(version) ? 'custom override' : 'bundled';
                        this.log.info('heat pump reports version "' + version + '" - using its ' + sourceKind + ' data block definition (' + this.idm.dataSources.get(version) + ')');
                    } else {
                        this.log.warn('heat pump reports version "' + version + '", but no data block definition is available for it (see the list logged above) - no sensor/settings data can be read or written');
                    }
                    this.setStateAsync('idm_control_version', version, true)
                        .catch(e => this.log.error('failed to set idm_control_version: ' + e));
                    this.CreateStates().catch(e => this.log.error('failed to create states: ' + e));
                    this.reportSentryTelemetry();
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
        if (obj.command === 'startReadVerifyBaseline') {
            this.handleStartReadVerifyBaselineMessage(obj);
            return;
        }
        if (obj.command === 'getReadVerifyBaselineProgress') {
            this.handleGetReadVerifyBaselineProgressMessage(obj);
            return;
        }
        if (obj.command === 'startReadVerifyTest') {
            this.handleStartReadVerifyTestMessage(obj);
            return;
        }
        if (obj.command === 'ignoreReadVerifyField') {
            this.handleIgnoreReadVerifyFieldMessage(obj);
            return;
        }
        if (obj.command === 'unignoreReadVerifyField') {
            this.handleUnignoreReadVerifyFieldMessage(obj);
            return;
        }
        if (obj.command === 'resetReadVerifyField') {
            this.handleResetReadVerifyFieldMessage(obj);
            return;
        }
        if (obj.command === 'getReadVerifyTestProgress') {
            this.handleGetReadVerifyTestProgressMessage(obj);
            return;
        }
        if (obj.command === 'getHealth') {
            this.handleGetHealthMessage(obj);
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
        // Reset for this run - see the constructor for what these hold and why.
        this.writeLearnCompleted = [];
        this.writeLearnInitialValues = [];
        this.writeLearnRunning = true;
        session.writeLearnActive = true;
        let userAbortedRun = false;
        runWriteLearnTest(session, this.idm, this.idmControlVersion, items, {
            // Use the adapter's own tracked delay rather than lib/write-learn.js's internal plain
            // setTimeout() default, so this run's waits get cleared automatically if the adapter is
            // stopped/unloaded mid-run instead of leaking a bare timer (flagged by the official
            // ioBroker repository checker, [E5005]/[W5051] - lib/write-learn.js itself still falls
            // back to plain setTimeout() when called without this option, which is intentional: it's
            // also used directly by main.test.js/write-learn.test.js with fake adapters that don't
            // have a real this.delay()).
            sleep: (ms) => this.delay(ms),
            onInitialValues: (values) => {
                this.writeLearnInitialValues = values.map((v) => ({ label: v.item.label, function: v.item.function, currentValue: v.currentValue }));
            },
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
                    // field's declared byte position is wrong, before the write even reveals more
                    // (see write-learn.js's own comment on outOfDeclaredRange). Logging the raw block
                    // hex alongside it (not just the already-decoded number) is what let exactly this
                    // be pinned down for real instead of guessed at from the outside - Klaus,
                    // 2026-12-13, currentValue -3583 for Heizkreis-C.Betriebsart (2 bytes, min:0/
                    // max:5), while normal polling read 0 moments apart: "wo kommt der initial wert
                    // her?". An "uninstalled Heizkreis C" theory was considered and then disproven by
                    // Klaus himself ("ich kann das am bedienteil einstellen... heizkreis D
                    // funktioniert, das ist unabhängig davon ob ich diese heizkreise habe"); a
                    // PANEL-driven before/after block scan (not a software write/readback, which can
                    // never tell a real register from an unused byte that merely accepts writes) then
                    // showed only offset 41 actually changes, not this field's declared offset 0 -
                    // see S_H726100.json and idm-protocol.test.js. Fixed in 2.4.18 by moving
                    // Betrieb_C to its real, panel-confirmed position; this warning (and its raw hex)
                    // stays in place for the next time a field's declared position turns out wrong.
                    if (p.block && p.rawBlockHex) {
                        line += ' (current value is already outside the declared range for this field; raw block ' +
                            p.block + ': ' + p.rawBlockHex + ')';
                    } else {
                        line += ' (current value is already outside the declared range for this field)';
                    }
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

                // This pause is the one genuinely unbounded wait in the whole run - every other
                // step (a probe write, a scan) finishes within seconds, but this one waits on a
                // person, who might be away at the physical panel for minutes. While it's open,
                // write-learn holds session.writeLearnActive, so request_data() does nothing and
                // NO traffic at all goes to the heat pump - and the connection's own "totally
                // silent connection" watchdog (see idm-session.js's setReconnectHandlerTimeout(),
                // only ever reset by actually RECEIVING data) then forces a reconnect after
                // this.config.reconnectinterval seconds of silence, same as it would for a
                // genuinely dead link. The run has no idea this happened, so the very next action
                // - continuing to the next field - fails with "not connected to the heat pump
                // control", which then pauses AGAIN, now looking like that next field has its own
                // problem. Klaus, 2026-12-13, after exactly this (log showed the reconnect watchdog
                // firing, then "not connected" on the next field 27s after he clicked continue):
                // "kann sein, dass wir da in ein timeout laufen wenn ich zu lange warte um da beim
                // write test was zu bestätigen". Confirmed by the code, not just a guess - fixed by
                // pinging one already-known block on an interval comfortably under
                // reconnectinterval for as long as this pause lasts, purely to keep the watchdog
                // reset; the reply is discarded, nothing here touches itemReport or any baseline.
                const keepaliveBlock = (
                    (this.idm.getSensorDataBlocks(this.idmControlVersion) || [])
                        .concat(this.idm.getDataBlocks(this.idmControlVersion) || [])
                )[0];
                let keepaliveTimer = null;
                if (keepaliveBlock) {
                    const keepaliveMs = Math.max(10, Math.floor((this.config.reconnectinterval || 90) / 2)) * 1000;
                    keepaliveTimer = this.setInterval(() => {
                        session.scanDataBlocks([keepaliveBlock], { quiet: true }).catch((e) => {
                            // Not connected (already mid-reconnect), or a manual recheck/another
                            // scan happens to be running right at this same moment - either way,
                            // nothing to do here; the existing reconnect machinery or the next tick
                            // handles it, this is purely best-effort.
                            this.log.debug('write-learn: keepalive ping while paused failed (harmless): ' + String((e && e.message) || e));
                        });
                    }, keepaliveMs);
                }
                const stopKeepalive = () => {
                    if (keepaliveTimer) { this.clearInterval(keepaliveTimer); keepaliveTimer = null; }
                };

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
                                stopKeepalive();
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
                        stopKeepalive();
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
                Object.assign({
                    running: true, completed: this.writeLearnCompleted, paused: this.writeLearnPaused,
                    initialValues: this.writeLearnInitialValues,
                }, this.writeLearnProgress), obj.callback);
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

    /** Gets (or creates, with all-default bookkeeping) this.readVerifyState's entry for a function
     * id - every read-verify handler below goes through this rather than inlining the default
     * shape, so that shape only needs to be right in one place. */
    getOrCreateReadVerifyEntry(functionId) {
        return this.readVerifyState[functionId] || (this.readVerifyState[functionId] = {
            status: 'pending', observations: [], lastOutcome: null,
            baselineSnapshot: null, baselineSummary: null, investigation: null, ignoredAt: null,
            persistedAt: null,
        });
    }

    /**
     * Replies with every field read-verify mode (lib/read-verify.js) can test for the connected
     * firmware, each merged with this.readVerifyState's own bookkeeping so far (status 'pending'
     * with no observations for a field never tested this session), plus its CURRENT value straight
     * from the adapter's own last-known state (no scan - this is whatever normal polling already put
     * there, so it can be a little stale, but it costs nothing and Klaus wanted it shown without
     * having to type anything in himself: "wäre es nicht gut den aktuellen wert aus dem adapter
     * direkt anzuzeigen"). The admin page uses this to draw its three tables - "still to confirm"
     * (pending), "already confirmed" (confirmed/reviewed/ignored) and "needs a look" (investigate) -
     * see admin/index_m.html's renderReadVerifyTables().
     * @param {ioBroker.Message} obj
     */
    async handleListReadVerifyFieldsMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        try {
            const allFields = readVerify.listFields(this.idm, this.idmControlVersion);
            const fields = await Promise.all(allFields.map(async (field) => {
                // Seed a field's bookkeeping from a PREVIOUS session's persisted confirmation (see
                // idm-protocol.js's markFieldConfirmed()) the first time it's seen this session,
                // instead of letting getOrCreateReadVerifyEntry() default it to 'pending' - Klaus,
                // 2026-12-25: "damit wir nicht immer das gleiche wieder manuell nachstellen
                // versuchen". Only applies the FIRST time (readVerifyState has no entry yet) - once
                // this session has its own bookkeeping for the field (even just from being listed
                // and left 'pending'), that takes precedence, so e.g. an explicit 'ignored' this
                // session is never clobbered by an older persisted confirmation on a later list.
                if (!this.readVerifyState[field.function] && field.persistedConfirmation) {
                    this.readVerifyState[field.function] = {
                        status: field.persistedConfirmation.status, observations: [], lastOutcome: null,
                        baselineSnapshot: null, baselineSummary: null, investigation: null, ignoredAt: null,
                        persistedAt: field.persistedConfirmation.at,
                    };
                }
                const state = this.getOrCreateReadVerifyEntry(field.function);
                /** @type {ioBroker.StateValue} */
                let currentValue = null;
                /** @type {string|null} */
                let currentValueAt = null;
                try {
                    const liveState = await this.getStateAsync(field.label);
                    if (liveState) {
                        currentValue = liveState.val;
                        currentValueAt = liveState.ts ? new Date(liveState.ts).toISOString() : null;
                    }
                } catch {
                    // Best-effort only - a missing/unreadable state must never break the whole list.
                }
                return Object.assign({}, field, {
                    status: state.status,
                    observationsCount: state.observations.length,
                    lastOutcome: state.lastOutcome,
                    currentValue, currentValueAt,
                    baseline: state.baselineSummary,
                    investigation: state.investigation,
                    ignoredAt: state.ignoredAt,
                    persistedAt: state.persistedAt || null,
                });
            }));
            if (obj.callback) this.sendTo(obj.from, obj.command, { fields, version: this.idmControlVersion }, obj.callback);
        } catch (e) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: String((e && e.message) || e) }, obj.callback);
        }
    }

    /** True while ANY read-verify/block-scan/write-learn operation already owns the connection - the
     * shared busy check every start handler below (and handleStartBlockScanMessage/
     * handleStartWriteLearnTestMessage) uses before kicking off another one. */
    anyScanOrTestInProgress() {
        return !!(this.session && this.session.blockScan) || this.writeLearnRunning ||
            this.readVerifyRunning || this.readVerifyBaselineRunning;
    }

    /**
     * Starts a "baseline" capture (see lib/read-verify.js's captureBaseline()) for a writable
     * "setting" field, right before Klaus goes to change it at the physical panel: `obj.message` is
     * `{ function, panelValue? }` - `panelValue`, if given, is what the panel shows RIGHT NOW before
     * any change, compared against the freshly-scanned decoded value, so a pre-existing mismatch
     * (Klaus' own "aktueller wert stimmt nicht überein" scenario) is caught immediately rather than
     * only discovered after the fact.
     *
     * Same two-round-trip pattern as the other scan/test starters - replies with `{ started: true }`
     * right away; the admin page then polls getReadVerifyBaselineProgress.
     * @param {ioBroker.Message} obj
     */
    handleStartReadVerifyBaselineMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        if (this.anyScanOrTestInProgress()) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a data block scan, write-learn test or read-verify operation is already in progress' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        const panelValue = message.panelValue === undefined || message.panelValue === null || message.panelValue === ''
            ? null : Number(message.panelValue);
        if (!Number.isFinite(functionId)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"function" must be a number' }, obj.callback);
            return;
        }
        const field = readVerify.listFields(this.idm, this.idmControlVersion).find((f) => f.function === functionId);
        if (!field) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'unknown function id ' + functionId + ' for firmware ' + this.idmControlVersion }, obj.callback);
            return;
        }
        if (!field.writable) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a baseline is only needed for a writable "setting" field, not a sensor' }, obj.callback);
            return;
        }

        this.log.info('read-verify baseline requested from the admin UI: "' + field.label + '" (function ' + functionId + ')' +
            (panelValue !== null ? ', panel currently shows ' + panelValue : ''));

        const session = this.session;
        this.readVerifyBaselineRunning = true;
        this.readVerifyBaselineResult = null;
        readVerify.captureBaseline(session, this.idm, this.idmControlVersion, field).then((result) => {
            if (result.scanOutcome !== 'ok') {
                this.readVerifyBaselineResult = { done: true, error: 'could not read block ' + field.block + ' (' + result.scanOutcome + ')' };
                return;
            }
            const tolerance = Math.max(Math.abs(field.factor) / 2, 1e-9);
            const matchesPanel = panelValue === null || result.value === null ? null : Math.abs(result.value - panelValue) <= tolerance;
            const at = new Date().toISOString();
            const entry = this.getOrCreateReadVerifyEntry(field.function);
            entry.baselineSnapshot = result.snapshot;
            entry.baselineSummary = { value: result.value, panelValue, matchesPanel, at };
            // A fresh baseline makes any earlier investigation stale - if this field had been parked
            // in "needs a look" from a previous attempt, a new baseline means Klaus is trying again.
            entry.investigation = null;
            if (entry.status === 'investigate') entry.status = 'pending';
            this.readVerifyBaselineResult = { done: true, function: field.function, label: field.label, value: result.value, matchesPanel, at };
        }).catch((e) => {
            this.readVerifyBaselineResult = { done: true, error: String((e && e.message) || e) };
        }).finally(() => {
            this.readVerifyBaselineRunning = false;
        });

        if (obj.callback) this.sendTo(obj.from, obj.command, { started: true }, obj.callback);
    }

    /** Replies with how a baseline capture started via handleStartReadVerifyBaselineMessage() is
     * doing - same shape convention as the other progress handlers. */
    handleGetReadVerifyBaselineProgressMessage(obj) {
        if (this.readVerifyBaselineRunning) {
            this.sendTo(obj.from, obj.command, { running: true }, obj.callback);
            return;
        }
        if (this.readVerifyBaselineResult) {
            this.sendTo(obj.from, obj.command, Object.assign({ running: false }, this.readVerifyBaselineResult), obj.callback);
            return;
        }
        this.sendTo(obj.from, obj.command, { error: 'no read-verify baseline capture has been started' }, obj.callback);
    }

    /**
     * Starts one read-verify test (see lib/read-verify.js) for a single field: `obj.message` is
     * `{ function, enteredValue }` - what the person says is actually set at the physical panel right
     * now (the value they just set, for a writable "setting" field, or simply what they currently
     * read there, for a read-only "sensor" field).
     *
     * For a "setting" field whose decoded value does NOT match `enteredValue`, and for which a
     * baseline was captured earlier (handleStartReadVerifyBaselineMessage()), this also searches for
     * where the expected change actually landed (see lib/read-verify.js's testField() for the
     * block-then-everywhere-else search order Klaus asked for) and parks the field in 'investigate'
     * instead of leaving it 'pending' with nothing more to go on. Without a baseline, a mismatch is
     * just a plain mismatch, exactly like the original, simpler version of this check.
     *
     * Same two-round-trip pattern as handleStartBlockScanMessage()/handleStartWriteLearnTestMessage()
     * (see handleStartBlockScanMessage()'s own comment for why) - replies with `{ started: true }`
     * right away; the admin page then polls getReadVerifyTestProgress.
     * @param {ioBroker.Message} obj
     */
    handleStartReadVerifyTestMessage(obj) {
        if (!this.session || !this.idmControlVersion) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'adapter is not connected to a known firmware yet' }, obj.callback);
            return;
        }
        if (this.anyScanOrTestInProgress()) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'a data block scan, write-learn test or read-verify operation is already in progress' }, obj.callback);
            return;
        }
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        const enteredValue = Number(message.enteredValue);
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
            '), entered value ' + enteredValue);

        const session = this.session;
        const entry = this.getOrCreateReadVerifyEntry(field.function);
        this.readVerifyRunning = true;
        this.readVerifyTestResult = null;
        readVerify.testField(session, this.idm, this.idmControlVersion, field, {
            enteredValue, baselineSnapshot: entry.baselineSnapshot,
        }).then((result) => {
            if (result.scanOutcome !== 'ok') {
                this.readVerifyTestResult = { done: true, error: 'could not read block ' + field.block + ' (' + result.scanOutcome + ')' };
                return;
            }
            const at = new Date().toISOString();
            entry.lastOutcome = { matches: result.matches, enteredValue, decodedValue: result.value, at };
            if (result.matches) {
                if (field.writable) {
                    // A "setting" field: Klaus deliberately set this exact value at the panel just
                    // now - one matching read-back is as good a confirmation as write-learn mode's
                    // own write-then-read-back round trip, just done by hand instead of by the
                    // adapter itself. UNLESS the baseline captured just before the change already
                    // disagreed with what the panel showed back then - that's still suspicious even
                    // though the final value happens to be right (could be a coincidence/wrong field
                    // that only looks correct by chance), so it goes to 'investigate' for a look
                    // instead of being auto-confirmed.
                    if (entry.baselineSummary && entry.baselineSummary.matchesPanel === false) {
                        entry.status = 'investigate';
                        entry.investigation = { outcome: 'baseline-mismatch', searchedElsewhere: false, candidates: [], at };
                    } else {
                        entry.status = 'confirmed';
                        entry.investigation = null;
                        this.idm.markFieldConfirmed(this.idmControlVersion, field.function, 'confirmed', (m) => this.log.warn(m));
                    }
                } else {
                    // A "sensor"/status field: nobody set this value on purpose, so a single match
                    // could just as easily be coincidence (e.g. both happen to read 0 right now) -
                    // only count it once at least 2 DIFFERENT values have each been confirmed this
                    // way. Klaus, 2026-12-12: "da approven wir erst, wenn wir mindestens 2
                    // verschiedene werte verglichen haben".
                    const tolerance = Math.max(Math.abs(field.factor) / 2, 1e-9);
                    const alreadyHaveThisValue = entry.observations.some((o) => Math.abs(o.value - enteredValue) <= tolerance);
                    if (!alreadyHaveThisValue) entry.observations.push({ value: enteredValue, at });
                    if (entry.observations.length >= 2 && entry.status !== 'reviewed') {
                        entry.status = 'reviewed';
                        this.idm.markFieldConfirmed(this.idmControlVersion, field.function, 'reviewed', (m) => this.log.warn(m));
                    }
                }
            } else if (result.investigation) {
                // A baseline was available and the diff search ran (see testField()) - whatever it
                // found (or didn't) goes to the admin UI's "needs a look" table for Klaus to work
                // through, rather than leaving the field simply 'pending' with nothing more to try.
                entry.status = 'investigate';
                entry.investigation = Object.assign({}, result.investigation, { at });
            }
            // else: a plain mismatch with no baseline to diff against - stays 'pending', same as the
            // original, simpler version of this check; lastOutcome above already records it.
            this.readVerifyTestResult = {
                done: true, function: field.function, label: field.label, matches: result.matches,
                decodedValue: result.value, rawHex: result.rawHex, scanOutcome: result.scanOutcome,
                status: entry.status, observationsCount: entry.observations.length, investigation: entry.investigation,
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

    /**
     * Sends the one-time, opt-in usage ping described in the admin UI's "Send anonymous usage info
     * to Sentry" setting (see README's "Sentry error reporting and usage info" section): the
     * adapter version, the detected heat pump firmware, and whether this adapter actually knows how
     * to read/write that firmware's data (reusing idmControlVersionSupported - the same signal
     * buildHealthFindings() above already uses for its "unsupportedFirmwareVersion" finding: a
     * supported firmware means both read and write are expected to work, an unsupported one means
     * neither is). No sensor or setting VALUES are ever included - only these three pieces of
     * metadata, matching exactly what the checkbox's own label promises. A no-op whenever
     * `sentryTelemetry` is off (the default), before the firmware is known yet, or after it has
     * already reported once this run. Call it again (safely - the already-reported guard only
     * blocks resending, not rechecking) after onVersion fires, since a reconnect can call onVersion
     * more than once per run.
     */
    reportSentryTelemetry() {
        if (!this.config.sentryTelemetry) return;
        if (this.sentryTelemetryReported) return;
        if (!this.idmControlVersion) return;

        let sentryInstance;
        try {
            const sentryPlugin = typeof this.getPluginInstance === 'function' && this.getPluginInstance('sentry');
            sentryInstance = sentryPlugin && typeof sentryPlugin.getSentryObject === 'function' && sentryPlugin.getSentryObject();
        } catch (e) {
            this.log.debug('Sentry telemetry: could not access the Sentry plugin (' + e + ') - skipping');
            return;
        }
        if (!sentryInstance) {
            // e.g. Sentry disabled instance-wide, or the plugin/SDK isn't available for some other
            // reason - opting in has no effect in that case, there's simply nothing to send through.
            this.log.debug('Sentry telemetry is opted in, but the Sentry plugin is not available - nothing sent');
            return;
        }

        const working = this.idmControlVersionSupported === true;
        try {
            sentryInstance.setTags({
                idmAdapterVersion: ADAPTER_VERSION,
                idmFirmware: this.idmControlVersion,
            });
            sentryInstance.captureMessage(
                'idm-multitalent telemetry: adapter ' + ADAPTER_VERSION + ', firmware ' + this.idmControlVersion +
                ', read/write ' + (working ? 'working' : 'not working (unsupported firmware)'),
                'info',
            );
            this.sentryTelemetryReported = true;
            this.log.debug('Sentry telemetry sent (opted in): adapter ' + ADAPTER_VERSION + ', firmware ' +
                this.idmControlVersion + ', working=' + working);
        } catch (e) {
            this.log.debug('Sentry telemetry: sending failed (' + e + ') - will retry after the next reconnect');
        }
    }

    /**
     * Builds the array ioBroker's "system health" feature expects back from a `getHealth` message
     * (see handleGetHealthMessage() below) - `common.supportedMessages.health: true` in
     * io-package.json advertises that we answer it. Each entry is a `HealthFinding`: `check` (a
     * stable id so a user can silence just this one), `severity` ('error'/'warning'/'info'),
     * `lens` (which area of admin's health score it counts against - 'config' for both of ours,
     * since both point at a wrong/missing data block definition rather than something currently
     * broken at runtime), `title`/`message` (localized, `en`/`de` - the only languages this
     * adapter's own UI ships), and an optional `subject`/`link`. Returns `[]` when nothing is
     * wrong - never null/undefined, so a caller can always treat the result as an array. Klaus,
     * 2026-12-29: "maybe we can also use this new feature of iobroker" - this deliberately starts
     * with just the two findings we already have the bookkeeping for (see
     * idmControlVersionSupported and healthFieldWriteErrors above); a checksum/retry-rate finding
     * was also discussed but needs a sensible threshold worked out first, so it's left for later.
     * @returns {Array<object>}
     */
    buildHealthFindings() {
        const findings = [];

        if (this.idmControlVersion && this.idmControlVersionSupported === false) {
            findings.push({
                check: 'unsupportedFirmwareVersion',
                severity: 'error',
                lens: 'config',
                subject: this.idmControlVersion,
                title: {
                    en: 'Unsupported heat pump firmware',
                    de: 'Nicht unterstützte Wärmepumpen-Firmware',
                },
                message: {
                    en: 'The heat pump reports version "' + this.idmControlVersion + '", for which no data ' +
                        'block definition is bundled with this adapter - no sensor or settings data can be ' +
                        'read or written. See the README ("Unsupported or not fully working firmware?") for ' +
                        'how to supply a custom data block definition.',
                    de: 'Die Wärmepumpe meldet die Version "' + this.idmControlVersion + '", für die keine ' +
                        'Datenblock-Definition im Adapter enthalten ist - es können keine Sensor- oder ' +
                        'Einstellungsdaten gelesen oder geschrieben werden. Siehe README ("Unsupported or not ' +
                        'fully working firmware?") zum Hinterlegen einer eigenen Datenblock-Definition.',
                },
            });
        }

        for (const [stateName, info] of this.healthFieldWriteErrors) {
            findings.push({
                check: 'fieldWriteRejected',
                severity: 'warning',
                lens: 'config',
                subject: stateName,
                title: {
                    en: 'Field value rejected by ioBroker',
                    de: 'Feldwert von ioBroker abgelehnt',
                },
                message: {
                    en: '"' + stateName + '" received a value (' + info.value + ') from the heat pump that ' +
                        'ioBroker rejected (' + info.message + ') - this field\'s declared min/max (or its ' +
                        'whole identity) in the data block definition is likely wrong.',
                    de: '"' + stateName + '" hat von der Wärmepumpe einen Wert (' + info.value + ') erhalten, ' +
                        'den ioBroker abgelehnt hat (' + info.message + ') - die hinterlegte min/max-Grenze ' +
                        '(oder die Zuordnung selbst) für dieses Feld ist vermutlich falsch.',
                },
                link: '#tab-objects/select/' + this.namespace + '.' + stateName,
            });
        }

        return findings;
    }

    /**
     * Answers a `getHealth` message (see buildHealthFindings() above) - admin's "system health"
     * page sends this once it's opened, nothing else triggers it.
     * @param {ioBroker.Message} obj
     */
    handleGetHealthMessage(obj) {
        if (obj.callback) this.sendTo(obj.from, obj.command, this.buildHealthFindings(), obj.callback);
    }

    /**
     * Klaus, 2026-12-12: lets a field in the "still to confirm" table be set aside for now without
     * losing track of it - it moves down into the "already confirmed" table with an explicit
     * "ignored" note, and handleUnignoreReadVerifyFieldMessage() below brings it back. Purely local
     * bookkeeping - no scan, no connection needed. `obj.message` is `{ function }`.
     * @param {ioBroker.Message} obj
     */
    handleIgnoreReadVerifyFieldMessage(obj) {
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        if (!Number.isFinite(functionId)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"function" must be a number' }, obj.callback);
            return;
        }
        const entry = this.getOrCreateReadVerifyEntry(functionId);
        if (entry.status !== 'pending') {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'only a still-pending field can be ignored (this one is "' + entry.status + '")' }, obj.callback);
            return;
        }
        entry.status = 'ignored';
        entry.ignoredAt = new Date().toISOString();
        if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
    }

    /** Undoes handleIgnoreReadVerifyFieldMessage() - moves the field back up into "still to confirm".
     * `obj.message` is `{ function }`.
     * @param {ioBroker.Message} obj
     */
    handleUnignoreReadVerifyFieldMessage(obj) {
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        if (!Number.isFinite(functionId)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"function" must be a number' }, obj.callback);
            return;
        }
        const entry = this.readVerifyState[functionId];
        if (!entry || entry.status !== 'ignored') {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'this field is not currently ignored' }, obj.callback);
            return;
        }
        entry.status = 'pending';
        entry.ignoredAt = null;
        if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
    }

    /** Clears a field's "needs a look" state (baseline, investigation result) so Klaus can start a
     * clean baseline/test cycle over for it, moving it back up into "still to confirm". `obj.message`
     * is `{ function }`.
     * @param {ioBroker.Message} obj
     */
    handleResetReadVerifyFieldMessage(obj) {
        const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
        const functionId = Number(message.function);
        if (!Number.isFinite(functionId)) {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: '"function" must be a number' }, obj.callback);
            return;
        }
        const entry = this.readVerifyState[functionId];
        if (!entry || entry.status !== 'investigate') {
            if (obj.callback) this.sendTo(obj.from, obj.command, { error: 'this field is not currently under investigation' }, obj.callback);
            return;
        }
        entry.status = 'pending';
        entry.baselineSnapshot = null;
        entry.baselineSummary = null;
        entry.investigation = null;
        if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
    }

}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    module.exports = (options) => new IdmMultitalent(options);
} else {
    // otherwise start the instance directly
    new IdmMultitalent();
}
