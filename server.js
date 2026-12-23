// Plan-It — local event server
//
// Three jobs:
//   1. POST /event        ← Claude Code HTTP hooks send lifecycle JSON here
//   2. WebSocket (same port) → broadcasts events + dialogue to the visualizer
//   3. Static files        → serves the visualizer to a plain browser too
//
// Dialogue: hook events don't carry message text, but they DO carry
// transcript_path (a JSONL file Claude Code appends to live). We tail every
// transcript we learn about and stream new assistant/user text per agent.

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { WebSocketServer } = require('ws');

const DEBUG = process.env.PLANIT_DEBUG === '1';
const RENDERER = path.join(__dirname, 'renderer');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2'
};

// Hook payloads are untrusted JSON: anything rendered or used as a key must be
// a string, or it's treated as absent.
const str = v => (typeof v === 'string' && v ? v : null);

// ---------------------------------------------------------------- state ----
const clients = new Set();
// transcript path -> { offset, agentId, sessionId, timer, partial, busy }
const tails = new Map();
// session id -> { id, cwd, lastSeen, agents: Map<agentId, {...}>, dirtyAgents }
// Kept so a page that connects (or refreshes) mid-session can rebuild state.
// Holds LIVE sessions only — ended ones are removed (see removeSession).
const sessions = new Map();
// session id -> when it ended. Tombstones stop the disk scanner (and straggler
// hook events) from resurrecting a session we just removed; cleared when the
// transcript shows genuinely new activity.
const endedSessions = new Map();
// remembers which subagents are live, for sidechain attribution fallback
let lastSubagentId = null;
// sessions covered by real Claude Code hooks — for these we do NOT synthesize
// lifecycle/tool events from transcripts (the hooks provide exact ones)
const hookedSessions = new Set();

// Telemetry accumulated from hooks + transcript usage, for the HUD console.
// One per session (the whole system, aggregated) and one per subagent, so the
// console can scope its instruments to whichever body is selected.
function makeTel() {
  return {
    model: null, version: null, gitBranch: null, permissionMode: null, effort: null,
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, contextPeak: 0,
    msgs: 0, thinking: 0, toolCalls: 0, turns: 0,
    lastTool: null, lastToolMs: null, toolCounts: {},
    startedAt: Date.now(),
    // Compaction. `contextPeak` is the lifetime high-water mark, but a
    // compaction throws away the context it measured, so window PRESSURE reads
    // `contextPeakSince` — the peak since the last boundary — instead.
    contextPeakSince: 0, compactions: 0, droppedTokens: 0, lastCompactAt: null,
    // The gauge's denominator and where the number came from, so the HUD can
    // admit when it's a guess. See resolveWindow.
    window: null, windowSource: null,
    // context over time as [unixSeconds, tokens] — the growth curve, which is
    // what tells you whether a subagent's slice of work was sized right
    history: []
  };
}

// One API message spans several JSONL lines, each repeating the same usage, so
// usage counts once per message id. A session's aggregate is fed by several
// transcripts whose lines interleave, so it remembers a window of recent ids
// rather than only the last. Kept off the tel object, which is broadcast.
const USAGE_IDS_KEPT = 256;
const usageSeen = new WeakMap();   // tel -> Set of recent message ids
function firstSighting(tel, id) {
  let seen = usageSeen.get(tel);
  if (!seen) usageSeen.set(tel, seen = new Set());
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > USAGE_IDS_KEPT) seen.delete(seen.values().next().value);
  return true;
}

// Samples are one per API message, so a long session would grow unbounded.
// At the cap we halve the resolution across the whole series, which keeps the
// shape (and both ends) while making room.
const CTX_HISTORY_MAX = 96;
function pushContextSample(tel, ts, ctx) {
  const sec = Math.round((ts && !isNaN(ts) ? ts : Date.now()) / 1000);
  const h = tel.history;
  const last = h[h.length - 1];
  if (last && last[0] === sec) {          // same second: keep the larger reading
    last[1] = Math.max(last[1], ctx);
    return;
  }
  h.push([sec, ctx]);
  if (h.length > CTX_HISTORY_MAX) {
    tel.history = h.filter((_, i) => i % 2 === 0 || i === h.length - 1);
  }
}

// ------------------------------------------------------- context window ----
// The gauge needs a denominator and the transcript never records one: a 1M
// session and a 200k session both log `claude-opus-5`. Three sources, in
// descending confidence — an explicit override, the model Claude Code itself
// resolves from settings.json (`"model": "opus[1m]"`), and finally a reading no
// narrow window could have produced. Guessing from the reading alone is what we
// must avoid: it can't tell a 1M session apart from a full 200k one until it is
// already past 200k, which is exactly when the gauge matters.
const WINDOW_200K = 200000;
const WINDOW_1M = 1000000;
// Claude Code compacts a 200k session before it can log this much, so any
// reading above it proves a wide window whatever the config says.
const WINDOW_1M_EVIDENCE = 210000;
const WIDE_MODEL = /\[1m\]/i;

const windowCache = new Map();      // cwd -> { win, source, at }
const WINDOW_TTL_MS = 30000;        // /model mid-session should be picked up

function settingsModel(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const m = d.model || (d.env && d.env.ANTHROPIC_MODEL);
    return typeof m === 'string' ? m : null;
  } catch { return null }
}

// Claude Code's own precedence: local project settings beat project settings,
// which beat user settings; the environment beats all three.
function resolveWindow(cwd) {
  const override = Number(process.env.PLANIT_CONTEXT_WINDOW);
  if (override > 0) return { win: override, source: 'override' };
  const key = cwd || '';
  const hit = windowCache.get(key);
  if (hit && Date.now() - hit.at < WINDOW_TTL_MS) return hit;

  const files = [];
  if (cwd) {
    files.push(path.join(cwd, '.claude', 'settings.local.json'));
    files.push(path.join(cwd, '.claude', 'settings.json'));
  }
  files.push(path.join(os.homedir(), '.claude', 'settings.json'));
  let model = process.env.ANTHROPIC_MODEL || null;
  let source = model ? 'env' : null;
  for (const f of files) {
    if (model) break;
    model = settingsModel(f);
    if (model) source = 'settings';
  }
  // A configured model with no width marker is a statement that the window is
  // the standard one; no configured model at all is an assumption, and the HUD
  // marks it as one.
  const out = {
    win: model && WIDE_MODEL.test(model) ? WINDOW_1M : WINDOW_200K,
    source: model ? source : 'default',
    at: Date.now()
  };
  windowCache.set(key, out);
  return out;
}

// Returns whether the reading changed, so callers know to re-send it.
function applyWindow(tel, cwd) {
  if (!tel || tel.windowSource === 'observed') return false;   // evidence outranks config
  const { win, source } = resolveWindow(cwd);
  if (tel.window === win && tel.windowSource === source) return false;
  tel.window = win;
  tel.windowSource = source;
  return true;
}

// A reading (or a pre-compaction total) that no standard window could hold
// settles the question for the rest of this agent's life.
function noteWideWindow(tel) {
  tel.window = WINDOW_1M;
  tel.windowSource = 'observed';
}

// A compaction discards most of the window and restarts the curve. Fold the
// boundary in so the gauge stops reporting pressure that no longer exists, and
// keep what was discarded as an instrument of its own — over a long session the
// dropped total says more about how the work was sized than the peak does.
function applyCompactBoundary(tel, entry, ts) {
  const meta = entry.compactMetadata || {};
  tel.compactions++;
  tel.lastCompactAt = ts;
  // Claude Code tracks the running total itself; fall back to this boundary's
  // own delta on older transcripts that don't carry it.
  if (typeof meta.cumulativeDroppedTokens === 'number') {
    tel.droppedTokens = Math.max(tel.droppedTokens, meta.cumulativeDroppedTokens);
  } else if (typeof meta.preTokens === 'number') {
    tel.droppedTokens += Math.max(0, meta.preTokens - (meta.postTokens || 0));
  }
  if (typeof meta.preTokens === 'number') {
    // The pre-compaction size is real history: it stays in the lifetime peak
    // and on the curve. Only the pressure reading resets.
    tel.contextPeak = Math.max(tel.contextPeak, meta.preTokens);
    if (meta.preTokens > WINDOW_1M_EVIDENCE) noteWideWindow(tel);
  }
  const post = typeof meta.postTokens === 'number' ? meta.postTokens : 0;
  tel.context = post;
  tel.contextPeakSince = post;
  pushContextSample(tel, ts, post);
}

// Compaction arrives as a message-less `system` line, so both transcript paths
// have to catch it before their "no message, nothing to do" guard.
function isCompactBoundary(entry) {
  return entry.type === 'system' && entry.subtype === 'compact_boundary';
}

function touchSession(payload) {
  const sid = payload.session_id;
  if (!sid) return null;
  // Most callers mean "right now", but discovery adopts transcripts that have
  // been sitting quiet for minutes. Dating those from now would restart the
  // end-of-life clock on a session that is already over, so a caller that knows
  // when the activity really happened says so.
  const seenAt = payload.lastSeenAt || Date.now();
  let s = sessions.get(sid);
  if (!s) {
    s = {
      id: sid, cwd: payload.cwd || '', lastSeen: seenAt, agents: new Map(),
      tel: makeTel(),
      // subagents whose instruments changed since the last telemetry broadcast
      dirtyAgents: new Set()
    };
    sessions.set(sid, s);
    applyWindow(s.tel, s.cwd);
  }
  s.lastSeen = Math.max(s.lastSeen, seenAt);
  // A hook reports the cwd of the tool call that fired it, which wanders every
  // time the session shells somewhere else — so it may only fill a blank. The
  // transcript's first line records where the session was launched, which is
  // the project it actually belongs to, and that reading always wins: it is
  // both the label a human identifies the session by and the path its context
  // window is resolved against.
  if (payload.cwd && payload.cwd !== s.cwd && (payload.cwdFromTranscript || !s.cwd)) {
    s.cwd = payload.cwd;
    applyWindow(s.tel, s.cwd);
  }
  return s;
}

// One record per subagent, created by whichever source notices it first — a
// SubagentStart hook, transcript discovery, or its first dialogue line. Later
// sources only fill in blanks, so an agent never loses telemetry it has
// already banked to a re-announcement. Sources that announce the agent
// themselves pass announce=false; for the rest, pages hear of it here, before
// any of its dialogue or telemetry arrives.
function ensureAgent(sess, agentId, fields = {}, announce = true) {
  if (!sess || !agentId || agentId === 'coordinator') return null;
  let a = sess.agents.get(agentId);
  const created = !a;
  if (created) {
    a = { id: agentId, type: null, label: null, parentId: null, active: true, tel: makeTel() };
    sess.agents.set(agentId, a);
    sess.dirtyAgents.add(agentId);
    // A subagent inherits the session's window as a starting assumption. It can
    // legitimately run a different model with a different window, so its own
    // readings override this the moment they prove wider.
    applyWindow(a.tel, sess.cwd);
  }
  if (fields.type) a.type = fields.type;
  if (fields.label) a.label = fields.label;
  if (fields.parentId) a.parentId = fields.parentId;
  if (fields.active !== undefined) a.active = fields.active;
  if (created && announce) {
    broadcast({
      kind: 'hook', event: 'AgentSeen', agentId, sessionId: sess.id,
      agentType: a.type, description: a.label, parentId: a.parentId, ts: Date.now()
    });
  }
  return a;
}

// A session is over: stop tailing its transcripts and forget it, so the
// snapshot handed to (re)connecting pages only ever lists live sessions.
function removeSession(sid) {
  if (!sessions.delete(sid)) return;
  for (const [p, state] of tails) {
    if (state.sessionId === sid) {
      clearInterval(state.timer);
      if (state.prime) state.prime.destroy();
      tails.delete(p);
    }
  }
  const timer = telTimers.get(sid);
  if (timer) { clearTimeout(timer); telTimers.delete(sid); }
  hookedSessions.delete(sid);
  endedSessions.set(sid, Date.now());
}

// Throttled per-session telemetry broadcast so a busy session doesn't spam.
// Carries the session's own instruments plus those of every subagent whose
// instruments changed; pages keep the rest from earlier messages.
const telTimers = new Map();
// /model can change the window mid-session, so re-resolve whenever a session's
// instruments are about to be read. resolveWindow caches its file reads behind a
// TTL, so this costs nothing on the hot path.
function refreshWindows(s) {
  applyWindow(s.tel, s.cwd);
  for (const a of s.agents.values()) {
    if (applyWindow(a.tel, s.cwd)) s.dirtyAgents.add(a.id);
  }
}
function scheduleTelemetry(s) {
  if (!s || telTimers.has(s.id)) return;
  telTimers.set(s.id, setTimeout(() => {
    telTimers.delete(s.id);
    refreshWindows(s);
    const agents = {};
    for (const id of s.dirtyAgents) {
      const a = s.agents.get(id);
      if (a) agents[id] = a.tel;
    }
    s.dirtyAgents.clear();
    broadcast({ kind: 'telemetry', sessionId: s.id, tel: s.tel, agents, ts: Date.now() });
  }, 400));
}

function sessionSnapshot() {
  return [...sessions.values()]
    .sort((a, b) => a.lastSeen - b.lastSeen)
    // scheduleTelemetry only fires on activity, so a page connecting to a
    // session that has been quiet since its model changed needs this too.
    .map(s => {
      refreshWindows(s);
      return {
        id: s.id, cwd: s.cwd, lastSeen: s.lastSeen,
        agents: [...s.agents.values()], tel: s.tel
      };
    });
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

// ------------------------------------------------------- transcript tail ----
// Transcripts are read as bytes and split on the newline byte, which never
// occurs inside a multi-byte UTF-8 character — so text is only decoded in
// whole lines, and a character split across two reads survives intact.
function splitLines(buf) {
  const nl = buf.lastIndexOf(0x0a);
  if (nl < 0) return { lines: [], rest: buf };
  return {
    lines: buf.toString('utf8', 0, nl).split('\n'),
    rest: Buffer.from(buf.subarray(nl + 1))   // copy: don't pin the whole read
  };
}

// Only these files are ever tailed: a hook payload names its transcript, and
// the payload is no reason to read a file anywhere else on the disk.
function claudeTranscript(p) {
  if (typeof p !== 'string' || !p) return null;
  const abs = path.resolve(p);
  if (!abs.startsWith(CLAUDE_PROJECTS + path.sep) || !transcriptIdentity(abs)) return null;
  return abs;
}

function watchTranscript(filePath, agentId, sessionId) {
  // Ownership is a property of the path and never changes for one, so a path
  // is armed once. Without a session there is nothing to attribute it to, and
  // nothing that would ever end the tail.
  if (!filePath || !sessionId || tails.has(filePath)) return;
  const state = {
    offset: 0, agentId: agentId || 'coordinator', sessionId,
    timer: null, partial: Buffer.alloc(0),
    // a read (or the priming pass) is in flight; polls wait for it to finish
    busy: true, prime: null
  };
  // Start from current end of file so we stream only NEW dialogue.
  try { state.offset = fs.statSync(filePath).size; } catch { /* not yet created */ }
  tails.set(filePath, state);
  if (DEBUG) console.log(`[tail] armed ${filePath} offset=${state.offset} session=${sessionId}`);
  state.timer = setInterval(() => pollTranscript(filePath, state), 400);
  // ...but the instruments must account for what the file ALREADY holds. A
  // subagent that finished before we found it (the common case — they're short)
  // has no lines left to stream, and would read as a world that never spent a
  // token. Dialogue stays live-only; only telemetry is backfilled. Polling waits
  // for this, so live lines always land after the history they follow.
  primeTelemetry(filePath, state).then(() => { state.busy = false; });
}

function pollTranscript(filePath, state) {
  if (state.busy) return;
  let size;
  try { size = fs.statSync(filePath).size; } catch { return; }
  if (size < state.offset) { state.offset = 0; state.partial = Buffer.alloc(0); } // truncated/rotated
  if (size <= state.offset) return;

  state.busy = true;
  const stream = fs.createReadStream(filePath, { start: state.offset, end: size - 1 });
  const chunks = [state.partial];
  stream.on('data', d => chunks.push(d));
  stream.on('end', () => {
    state.busy = false;
    if (tails.get(filePath) !== state) return;   // the session ended mid-read
    state.offset = size;
    const { lines, rest } = splitLines(Buffer.concat(chunks));
    state.partial = rest;                         // hold back any half-written line
    if (DEBUG) console.log(`[tail] read → ${lines.length} lines from ${filePath.slice(-30)}`);
    for (const line of lines) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { if (DEBUG) console.log('[tail] unparseable line'); continue; }
      emitDialogue(entry, state.agentId, state.sessionId);
    }
  });
  stream.on('error', e => {
    state.busy = false;
    if (DEBUG) console.log('[tail] read error', e.message);
  });
}

// Fold a transcript's existing contents into its owner's instruments, so a
// session or subagent we discover mid-flight (or after it finished) reports the
// context and tokens it actually used rather than zeros. Runs once per file,
// before its tail starts, and streams the file so a long transcript neither
// blocks the event loop nor has to fit in memory as one string.
function primeTelemetry(filePath, state) {
  return new Promise(resolve => {
    const { agentId, sessionId } = state;
    const sess = sessions.get(sessionId);
    if (!sess || !state.offset) return resolve();
    const agent = agentId !== 'coordinator' ? ensureAgent(sess, agentId) : null;
    const tel = agent ? agent.tel : sess.tel;
    let lines = 0, firstTs = null, carry = Buffer.alloc(0);

    const take = line => {
      if (!line.trim()) return;
      let entry; try { entry = JSON.parse(line); } catch { return }
      if (isCompactBoundary(entry)) {
        const ts = entry.timestamp ? Date.parse(entry.timestamp) : Date.now();
        applyCompactBoundary(tel, entry, ts);
        return;
      }
      const msg = entry.message;
      if (!msg || !msg.role) return;
      if (firstTs === null && entry.timestamp) {
        const ts = Date.parse(entry.timestamp);
        if (!isNaN(ts)) firstTs = ts;
      }
      const parts = entryParts(msg, sessionId);
      applyEntryTelemetry(sess.tel, entry, msg, parts, !agent);
      if (agent) applyEntryTelemetry(agent.tel, entry, msg, parts, true);
      lines++;
    };

    const stream = fs.createReadStream(filePath, {
      start: 0, end: state.offset - 1, highWaterMark: 1 << 20
    });
    state.prime = stream;
    stream.on('data', d => {
      const { lines: whole, rest } = splitLines(carry.length ? Buffer.concat([carry, d]) : d);
      carry = rest;
      for (const line of whole) take(line);
    });
    const finish = () => {
      state.prime = null;
      // A line still being written when we armed the tail: leave it to the
      // tail, which will read it whole once its newline lands.
      if (carry.length) state.offset -= carry.length;
      if (tails.get(filePath) !== state) return resolve();   // ended meanwhile
      if (lines) {
        // uptime should date from the transcript's first line, not from our discovery
        if (firstTs) tel.startedAt = Math.min(tel.startedAt, firstTs);
        if (agent) sess.dirtyAgents.add(agent.id);
        if (DEBUG) console.log(`[prime] ${agentId} ${lines} lines ctx=${tel.context} peak=${tel.contextPeak}`);
        scheduleTelemetry(sess);
      }
      resolve();
    };
    stream.on('end', finish);
    stream.on('error', finish);
    stream.on('close', () => { if (state.prime === stream) finish(); });   // destroyed
  });
}

// The dialogue an entry contains, split into the pieces the UI and the
// telemetry both work from.
function entryParts(msg, sid) {
  const parts = [];
  const content = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: String(msg.content || '') }];
  for (const block of content) {
    if (!block) continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push({ kind: 'text', text: block.text.trim() });
    } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
      // the live "what is this agent thinking" stream
      parts.push({ kind: 'thinking', text: block.thinking.trim() });
    } else if (block.type === 'tool_use' && !hookedSessions.has(sid)) {
      // Hooked sessions get tool calls from the PreToolUse hook (exact
      // attribution); emitting from the transcript too would double-print.
      // For zero-setup (hookless) sessions, the transcript is the only source.
      let detail = null;
      try {
        if (block.input && Object.keys(block.input).length) detail = JSON.stringify(block.input, null, 1);
      } catch { /* unserializable */ }
      parts.push({ kind: 'tool', text: str(block.name) || 'tool', detail });
    }
  }
  return parts;
}

function emitDialogue(entry, defaultAgentId, sessionId) {
  // Attribution: prefer an explicit agent id on the line, then sidechain
  // heuristics, then whoever this transcript belongs to.
  let agentId = str(entry.agentId) || str(entry.agent_id);
  if (!agentId) {
    agentId = entry.isSidechain ? (lastSubagentId || defaultAgentId) : defaultAgentId;
  }
  const sidForEntry = str(entry.sessionId) || str(entry.session_id) || sessionId;
  const sess = sessions.get(sidForEntry);

  // A compaction has no message of its own, so fold it before the guard below
  // drops the line as undialogue.
  if (isCompactBoundary(entry)) {
    if (sess) {
      const agent = agentId !== 'coordinator' ? ensureAgent(sess, agentId) : null;
      applyCompactBoundary(agent ? agent.tel : sess.tel, entry,
        entry.timestamp ? Date.parse(entry.timestamp) : Date.now());
      if (agent) sess.dirtyAgents.add(agent.id);
      scheduleTelemetry(sess);
    }
    if (DEBUG) console.log(`[dialogue] compact boundary for ${agentId}`);
    return;
  }

  const msg = entry.message;
  if (!msg || !msg.role) { if (DEBUG) console.log(`[dialogue] skip type=${entry.type}`); return; }
  if (DEBUG) console.log(`[dialogue] entry type=${entry.type} role=${msg.role}`);

  const parts = entryParts(msg, sidForEntry);
  // Telemetry: token usage, model, environment — straight from the transcript.
  // A subagent's line lands in both its own instruments and the session's
  // aggregate; the coordinator's lands in the session's only.
  if (sess) {
    sess.lastSeen = Date.now();
    const agent = agentId !== 'coordinator' ? ensureAgent(sess, agentId) : null;
    applyEntryTelemetry(sess.tel, entry, msg, parts, !agent);
    if (agent) {
      applyEntryTelemetry(agent.tel, entry, msg, parts, true);
      sess.dirtyAgents.add(agent.id);
    }
    scheduleTelemetry(sess);
  }

  // Full verbosity: no truncation short of a sanity cap that protects the page.
  const CAP = 50000;
  const clamp = s => (s && s.length > CAP ? s.slice(0, CAP) + ' …' : s);
  for (const p of parts) {
    broadcast({
      kind: 'message',
      agentId,
      sessionId: sidForEntry || null,
      role: String(msg.role),
      textKind: p.kind,
      text: clamp(p.text),
      detail: clamp(p.detail) || null,
      ts: Date.now()
    });
  }

  // hookless sessions: turn boundaries come from the transcript itself
  synthesizeFromEntry(entry, agentId, sidForEntry);
}

// Fold one transcript line into a telemetry accumulator. `ownsContext` guards
// the context gauge: it reads the LATEST context size, so only the transcript
// the accumulator belongs to may move it — otherwise a chatty subagent's small
// window would overwrite the session's reading.
function applyEntryTelemetry(tel, entry, msg, parts, ownsContext) {
  if (str(entry.version)) tel.version = entry.version;
  if (str(entry.gitBranch)) tel.gitBranch = entry.gitBranch;
  if (str(msg.model)) {
    tel.model = msg.model;
    // Transcripts log the bare id today, but if a width marker ever shows up
    // there it's better evidence than any settings file.
    if (WIDE_MODEL.test(msg.model)) noteWideWindow(tel);
  }
  const u = msg.usage;
  if (u && msg.id && firstSighting(tel, msg.id)) {
    tel.input += u.input_tokens || 0;
    tel.output += u.output_tokens || 0;
    tel.cacheRead += u.cache_read_input_tokens || 0;
    tel.cacheWrite += u.cache_creation_input_tokens || 0;
    if (ownsContext) {
      const size = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0)
        + (u.cache_creation_input_tokens || 0);
      // A synthetic message — a rate-limit notice, an out-of-credits warning, an
      // API error — carries an all-zero usage block. That's the absence of a
      // measurement, not a measurement of an empty window, so it must not touch
      // the gauge: reading it drops CTX RESERVE to 0 and spikes the curve to the
      // floor while the real context sits untouched.
      if (size > 0) {
        tel.context = size;
        // Two high-water marks. The lifetime one is history (what this agent
        // ever demanded); the since-compaction one is pressure (what's actually
        // at stake in the window it's living in now).
        tel.contextPeak = Math.max(tel.contextPeak, size);
        tel.contextPeakSince = Math.max(tel.contextPeakSince, size);
        if (size > WINDOW_1M_EVIDENCE) noteWideWindow(tel);
        // Timestamps come from the transcript, so a backfilled history plots on
        // the real clock rather than bunching at the moment we read the file.
        pushContextSample(tel, entry.timestamp ? Date.parse(entry.timestamp) : Date.now(), size);
      }
    }
  }
  for (const p of parts) {
    if (p.kind === 'thinking') tel.thinking++;
    else if (p.kind === 'text') tel.msgs++;
    else if (p.kind === 'tool') {
      // Only hookless sessions emit tool parts (hooked ones count them in
      // handleHookEvent), so this is the sole tool counter for zero-setup runs.
      tel.toolCalls++;
      tel.toolCounts[p.text] = (tel.toolCounts[p.text] || 0) + 1;
      tel.lastTool = p.text;
    }
  }
}

// ------------------------------------------------------- usage aggregation ----
// Rolling token totals across ALL Claude Code sessions on this machine, read
// from the transcript JSONL files under ~/.claude/projects (same data source
// tools like ccusage read). Windows: session (5h), daily (24h), weekly (7d).
// Note: these are token totals, not Anthropic's official rate-limit meters —
// pages show them only while the real meters (below) are unavailable.
const CLAUDE_PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const WEEK_MS = 7 * 864e5;
const usageFileCache = new Map(); // path -> { mtime, size, offset, entries, seen }
let usageTotals = null;
let usageScanning = false;

function listJsonlFiles(dir, out = []) {
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) listJsonlFiles(p, out);
    else if (it.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

async function listJsonlFilesAsync(dir, out = []) {
  let items;
  try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) await listJsonlFilesAsync(p, out);
    else if (it.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function collectUsage(text, entries, seen) {
  for (const line of text.split('\n')) {
    // Most of a transcript's bytes are tool output, on lines that carry no
    // usage block; skipping them before the parse is most of this scan's cost.
    if (!line.includes('"usage"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const u = e.message && e.message.usage;
    if (!u || !e.timestamp) continue;
    const ts = Date.parse(e.timestamp);
    if (isNaN(ts)) continue;
    const id = e.message.id || e.requestId;
    if (id) {
      if (seen.has(id)) continue;   // one API message spans several lines; count once
      seen.add(id);
    }
    entries.push({
      ts,
      in: u.input_tokens || 0, out: u.output_tokens || 0,
      cache: (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)
    });
  }
}

// Transcripts are append-only and the live one grows all session, so re-reading
// it whole every minute is the one avoidable cost here: pick up where the last
// pass stopped and parse only the new bytes. A shrunken file was rotated —
// start over. Reads go in chunks of whole lines, so a half-written final line
// stays out of the parse (and out of the offset) until it is complete.
const USAGE_CHUNK = 4 << 20;
async function parseUsageFile(p, st) {
  const cached = usageFileCache.get(p);
  if (cached && cached.mtime === st.mtimeMs && cached.size === st.size) return cached.entries;
  const grew = cached && st.size >= cached.offset;
  const entries = grew ? cached.entries : [];
  const seen = grew ? cached.seen : new Set();
  let pos = grew ? cached.offset : 0;     // start of the first unparsed line
  let carry = Buffer.alloc(0);            // bytes read past pos with no newline yet
  let fh;
  try {
    fh = await fs.promises.open(p, 'r');
    while (pos + carry.length < st.size) {
      const want = Math.min(USAGE_CHUNK, st.size - pos - carry.length);
      const buf = Buffer.allocUnsafe(want);
      const { bytesRead } = await fh.read(buf, 0, want, pos + carry.length);
      if (!bytesRead) break;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const nl = data.lastIndexOf(0x0a);
      if (nl < 0) { carry = data; continue; }   // one line longer than a chunk
      collectUsage(data.toString('utf8', 0, nl), entries, seen);
      pos += nl + 1;
      carry = Buffer.from(data.subarray(nl + 1));
    }
  } catch { /* unreadable: keep what we have */ }
  finally { if (fh) await fh.close().catch(() => {}); }
  usageFileCache.set(p, { mtime: st.mtimeMs, size: st.size, offset: pos, entries, seen });
  return entries;
}

async function computeUsage() {
  const now = Date.now();
  const cutoffs = { session: now - 5 * 36e5, daily: now - 864e5, weekly: now - WEEK_MS };
  const totals = {
    session: { in: 0, out: 0, cache: 0, msgs: 0 },
    daily: { in: 0, out: 0, cache: 0, msgs: 0 },
    weekly: { in: 0, out: 0, cache: 0, msgs: 0 }
  };
  const live = new Set();
  for (const p of await listJsonlFilesAsync(CLAUDE_PROJECTS)) {
    let st;
    try { st = await fs.promises.stat(p); } catch { continue; }
    // mtime = last append; an untouched-for-a-week file has nothing in-window
    if (now - st.mtimeMs > WEEK_MS) continue;
    live.add(p);
    for (const en of await parseUsageFile(p, st)) {
      if (en.ts <= cutoffs.weekly) continue;
      for (const w of ['weekly', 'daily', 'session']) {
        if (en.ts > cutoffs[w]) {
          const t = totals[w];
          t.in += en.in; t.out += en.out; t.cache += en.cache; t.msgs++;
        }
      }
    }
  }
  // Drop cache for transcripts that aged out of the window (or were deleted) —
  // otherwise a long-running instance holds every file it has ever scanned.
  for (const p of usageFileCache.keys()) {
    if (!live.has(p)) usageFileCache.delete(p);
  }
  return totals;
}

const hasOfficialMeters = () => !!(officialUsage && officialUsage.limits.length);

async function refreshUsage() {
  // Real meters, once they exist, are what every page shows from then on (see
  // below), so the local estimate — a scan of a week of transcripts — would be
  // computed only to go unread.
  if (hasOfficialMeters()) { usageFileCache.clear(); return; }
  if (usageScanning) return;
  usageScanning = true;
  try {
    const totals = await computeUsage();
    if (hasOfficialMeters()) return;   // the real meters arrived mid-scan
    usageTotals = totals;
    broadcastUsage();
  } catch (e) {
    if (DEBUG) console.log('[usage] scan failed:', e.message);
  } finally {
    usageScanning = false;
  }
}

function broadcastUsage() {
  broadcast({ kind: 'usage', usage: usageTotals, official: officialUsage, ts: Date.now() });
}

// --------------------------------------------------- official rate limits ----
// The real usage meters the Claude app shows, from the same OAuth endpoint
// Claude Code's /usage command hits. It is not a documented public API, so it
// may change shape without notice; anything we don't recognise is treated as a
// failed fetch. The local token totals above are a fallback used ONLY until the
// first real meters arrive: the endpoint blips routinely (token expired until
// Claude Code next refreshes it, transient 401/5xx), so failures keep the
// last-known-good data — slightly stale real meters beat fresh guesses. Cached
// on disk so restarts start from data too; every successful fetch overwrites it.
// Auth reuses Claude Code's own OAuth token: macOS Keychain item
// "Claude Code-credentials", or ~/.claude/.credentials.json elsewhere.
const PLANIT_DIR = path.join(os.homedir(), '.plan-it');
const OFFICIAL_CACHE = path.join(PLANIT_DIR, 'official-usage.json');
let officialUsage = null; // { limits: [{kind, percent, resets_at, scope, ...}], ts }
try {
  const cached = JSON.parse(fs.readFileSync(OFFICIAL_CACHE, 'utf8'));
  if (cached && Array.isArray(cached.limits)) officialUsage = cached;
} catch { /* first run or unreadable cache */ }

function saveOfficialUsage() {
  fs.mkdir(PLANIT_DIR, { recursive: true }, err => {
    if (err) return;
    fs.writeFile(OFFICIAL_CACHE, JSON.stringify(officialUsage), () => {});
  });
}

function parseOauthCreds(text) {
  try {
    const oauth = JSON.parse(text).claudeAiOauth;
    if (oauth && oauth.accessToken && (!oauth.expiresAt || oauth.expiresAt > Date.now()))
      return { token: oauth.accessToken, expiresAt: oauth.expiresAt || null };
  } catch { /* malformed or expired — fall through */ }
  return null;
}

// Reading the Keychain spawns a process, so the token is kept until it expires
// or the endpoint rejects it — Claude Code refreshes it on its own schedule.
let oauthCache = null;   // { token, expiresAt }
function readOauthToken(cb) {
  if (oauthCache && (!oauthCache.expiresAt || oauthCache.expiresAt > Date.now() + 60e3)) {
    return cb(oauthCache.token);
  }
  oauthCache = null;
  const done = creds => { oauthCache = creds; cb(creds && creds.token); };
  execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
    (err, stdout) => {
      const creds = err ? null : parseOauthCreds(stdout);
      if (creds) return done(creds);
      fs.readFile(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8',
        (e, text) => done(e ? null : parseOauthCreds(text)));
    });
}

function refreshOfficialUsage() {
  readOauthToken(token => {
    if (!token) {
      if (DEBUG) console.log('[usage] no usable oauth token — keeping last meters');
      return;
    }
    const req = https.get('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        'Authorization': `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'Content-Type': 'application/json'
      },
      timeout: 10000
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          // a rejected token is stale: read a fresh one next time
          if (res.statusCode === 401 || res.statusCode === 403) oauthCache = null;
          if (DEBUG) console.log('[usage] oauth endpoint HTTP', res.statusCode, '— keeping last meters');
          return;
        }
        try {
          const d = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!d || !Array.isArray(d.limits)) throw new Error('no limits in response');
          officialUsage = { limits: d.limits, ts: Date.now() };
          broadcastUsage();
          saveOfficialUsage();
        } catch (e) {
          if (DEBUG) console.log('[usage] oauth response unusable — keeping last meters:', e.message);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', e => { if (DEBUG) console.log('[usage] oauth fetch failed:', e.message); });
  });
}

// ------------------------------------------------------- auto-discovery ----
// Zero-setup mode: instead of waiting for hooks to announce transcript paths,
// watch ~/.claude/projects for any .jsonl modified recently and tail it
// directly. Layout on disk:
//   <project-slug>/<session-id>.jsonl                    — main session
//   <project-slug>/<session-id>/subagents/<agent>.jsonl  — one per subagent
// Sessions that ALSO have hooks installed get exact lifecycle events from
// them; for everything else we synthesize SessionStart/SubagentStart from
// file appearance and Stop/SubagentStop from stop_reason in the transcript.
const DISCOVER_WINDOW_MS = 5 * 60e3;   // "active" = modified in last 5 min
// Live means "has done something recently", measured from real activity rather
// than from when we noticed it. Retiring is recoverable — a session that writes
// again is re-adopted by the next discovery pass — so this errs toward a board
// that shows the windows actually in use over one that remembers every session
// the machine has run. One-shot `claude -p` runs, which exit without ever
// announcing themselves as finished when nothing is listening, clear on it too.
const SESSION_END_MS = 15 * 60e3;      // quiet this long -> mark ended
// A hooked session says when it ends, so quiet only means it is waiting on
// you; this limit is just for one that died without a SessionEnd.
const HOOKED_SESSION_END_MS = 4 * 36e5;
// With a file watcher running, passes only look at the files it reported; a
// full walk still runs now and then in case it missed one.
const FULL_SCAN_MS = 60e3;

// The one place a transcript path is turned into an identity, so every source
// of agent ids agrees. Subagent FILENAMES carry an `agent-` prefix that the
// hook payloads and the transcript lines inside them do not, so it is stripped
// here — an id that keeps it names a second, empty twin of a real agent.
function transcriptIdentity(p) {
  const parts = path.relative(CLAUDE_PROJECTS, p).split(path.sep);
  if (parts.length === 2 && parts[1].endsWith('.jsonl')) {
    return { sessionId: path.basename(parts[1], '.jsonl'), agentId: null };
  }
  if (parts.length === 4 && parts[2] === 'subagents' && parts[3].endsWith('.jsonl')) {
    return {
      sessionId: parts[1],
      agentId: path.basename(parts[3], '.jsonl').replace(/^agent-/, '')
    };
  }
  return null;   // some other file (e.g. history, todos) — ignore
}

// cwd lives on nearly every line; peek at the head of the file for it
function transcriptCwd(p) {
  try {
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      try {
        const o = JSON.parse(line);
        if (str(o.cwd)) return o.cwd;
      } catch { /* partial last line */ }
    }
  } catch { /* unreadable */ }
  return '';
}

// Claude Code writes a sidecar next to each subagent transcript:
//   subagents/agent-X.meta.json → { agentType, description, toolUseId, spawnDepth }
// description is the coordinator-authored title for the task ("Map auth flow").
function readAgentMeta(p) {
  try {
    const meta = JSON.parse(fs.readFileSync(p.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return { type: str(meta.agentType), label: str(meta.description) };
  } catch { return null; }
}

// The sidecar can land a beat after the transcript (or after a hook announced
// the agent without a description) — backfill and tell the UI.
function enrichAgentMeta(p) {
  const id = transcriptIdentity(p);
  if (!id || !id.agentId) return;
  const sess = sessions.get(id.sessionId);
  const a = sess && sess.agents.get(id.agentId);
  if (!a || (a.type && a.label)) return;
  const meta = readAgentMeta(p);
  if (!meta || !(meta.type || meta.label)) return;
  a.type = a.type || meta.type;
  a.label = a.label || meta.label;
  broadcast({
    kind: 'hook', event: 'AgentMeta', agentId: id.agentId,
    sessionId: id.sessionId, agentType: a.type, description: a.label, ts: Date.now()
  });
}

// Paths the watcher has seen change since the last pass. Walking the whole
// projects tree every few seconds costs real CPU on a machine with months of
// transcripts; the watcher narrows each pass to the handful of files in play.
const changedPaths = new Set();
let watcher = null;
let lastFullScan = 0;

function startWatcher() {
  try {
    watcher = fs.watch(CLAUDE_PROJECTS, { recursive: true }, (_type, name) => {
      if (!name) { lastFullScan = 0; return; }   // events dropped: walk next pass
      const p = path.join(CLAUDE_PROJECTS, name.toString());
      if (p.endsWith('.jsonl')) changedPaths.add(p);
      else if (p.endsWith('.meta.json')) changedPaths.add(p.replace(/\.meta\.json$/, '.jsonl'));
    });
    watcher.on('error', () => {
      if (watcher) watcher.close();
      watcher = null;          // fall back to walking until it can be rearmed
    });
  } catch {
    watcher = null;            // no projects dir yet, or no recursive watch here
  }
}

function considerTranscript(p, now) {
  if (tails.has(p)) { enrichAgentMeta(p); return; }
  let st;
  try { st = fs.statSync(p); } catch { return; }
  if (now - st.mtimeMs > DISCOVER_WINDOW_MS) return;
  const id = transcriptIdentity(p);
  if (!id) return;
  // A just-ended session's transcript is still "recent" by mtime. Only writes
  // landing clearly AFTER the end mean the session came back to life; the
  // few seconds of slack absorb Claude Code's final flushes at exit.
  const endedAt = endedSessions.get(id.sessionId);
  if (endedAt) {
    if (st.mtimeMs <= endedAt + 5000) return;
    endedSessions.delete(id.sessionId);
  }

  const sess = touchSession({
    session_id: id.sessionId,
    cwd: id.agentId ? '' : transcriptCwd(p),
    cwdFromTranscript: !id.agentId,
    lastSeenAt: st.mtimeMs
  });
  if (!id.agentId) {
    if (!sess.announced) {
      sess.announced = true;
      broadcast({
        kind: 'hook', event: 'SessionStart', agentId: 'coordinator',
        sessionId: id.sessionId, cwd: sess.cwd, ts: Date.now()
      });
    }
    watchTranscript(p, 'coordinator', id.sessionId);
  } else {
    if (!sess.agents.has(id.agentId)) {
      const meta = readAgentMeta(p) || {};
      ensureAgent(sess, id.agentId, { type: meta.type, label: meta.label }, false);
      broadcast({
        kind: 'hook', event: 'SubagentStart', agentId: id.agentId,
        sessionId: id.sessionId, agentType: meta.type || null,
        description: meta.label || null, ts: Date.now()
      });
    }
    watchTranscript(p, id.agentId, id.sessionId);
  }
}

function discoverTranscripts() {
  const now = Date.now();
  if (!watcher) startWatcher();
  let paths;
  if (!watcher || now - lastFullScan > FULL_SCAN_MS) {
    lastFullScan = now;
    changedPaths.clear();
    paths = listJsonlFiles(CLAUDE_PROJECTS);
  } else {
    paths = [...changedPaths];
    changedPaths.clear();
  }
  for (const p of paths) considerTranscript(p, now);

  // sessions that went quiet for a long time are over — tell pages, then drop
  for (const s of [...sessions.values()]) {
    const limit = hookedSessions.has(s.id) ? HOOKED_SESSION_END_MS : SESSION_END_MS;
    if (now - s.lastSeen > limit) {
      broadcast({ kind: 'hook', event: 'SessionEnd', agentId: 'coordinator', sessionId: s.id, ts: now });
      removeSession(s.id);
    }
  }

  // tombstones only need to outlive the discovery window
  for (const [sid, ts] of endedSessions) {
    if (now - ts > DISCOVER_WINDOW_MS * 2) endedSessions.delete(sid);
  }
}

// Synthetic lifecycle from transcript content, for sessions without hooks:
// an assistant message with stop_reason=end_turn means "done, waiting on you".
function synthesizeFromEntry(entry, agentId, sid) {
  if (!sid || hookedSessions.has(sid)) return;
  const msg = entry.message;
  if (!msg || msg.role !== 'assistant' || msg.stop_reason !== 'end_turn') return;
  if (!agentId || agentId === 'coordinator') {
    broadcast({ kind: 'hook', event: 'Stop', agentId: 'coordinator', sessionId: sid, ts: Date.now() });
  } else {
    const s = sessions.get(sid);
    const a = s && s.agents.get(agentId);
    if (a) a.active = false;
    broadcast({ kind: 'hook', event: 'SubagentStop', agentId, sessionId: sid, ts: Date.now() });
  }
}

// ------------------------------------------------------------ hook intake ----
function handleHookEvent(raw) {
  if (!raw || typeof raw !== 'object') return;
  const payload = {
    ...raw,
    session_id: str(raw.session_id), agent_id: str(raw.agent_id),
    agent_type: str(raw.agent_type), description: str(raw.description),
    tool_name: str(raw.tool_name), prompt: str(raw.prompt), cwd: str(raw.cwd),
    permission_mode: str(raw.permission_mode),
    parent_agent_id: str(raw.parent_agent_id) || str(raw.parentAgentId)
  };
  const event = str(raw.hook_event_name) || 'Unknown';
  if (DEBUG) {
    console.log(`[hook] ${event} keys=${Object.keys(payload).join(',')}`
      + ` transcript=${raw.transcript_path || 'NONE'}`);
  }
  // Hooks are async HTTP — a trailing PostToolUse/Stop can arrive after the
  // SessionEnd that removed its session. Don't let it resurrect the session;
  // only a fresh start or a new prompt means it's genuinely alive again.
  if (endedSessions.has(payload.session_id)) {
    if (event !== 'SessionStart' && event !== 'UserPromptSubmit') return;
    endedSessions.delete(payload.session_id);
  }
  const agentId = payload.agent_id;
  const session = touchSession(payload);
  if (payload.session_id) {
    hookedSessions.add(payload.session_id);   // exact events available — no synthesis
    if (session) session.announced = true;
  }

  if (event === 'SubagentStart') {
    lastSubagentId = agentId || `sub-${Date.now()}`;
    // the hook itself, broadcast below, is this agent's announcement
    ensureAgent(session, agentId, {
      type: payload.agent_type,
      label: payload.description,   // filled from meta.json if absent
      parentId: payload.parent_agent_id,
      active: true
    }, false);
  }
  if (event === 'SubagentStop' && session && agentId) {
    const a = session.agents.get(agentId);
    if (a) a.active = false;
  }
  if (session) {
    const tel = session.tel;
    if (payload.permission_mode) tel.permissionMode = payload.permission_mode;
    if (payload.effort) {
      // arrives as {"level":"high"} on current Claude Code versions
      tel.effort = typeof payload.effort === 'object'
        ? String(payload.effort.level || JSON.stringify(payload.effort))
        : String(payload.effort);
    }
    if (event === 'UserPromptSubmit') tel.turns++;
    // Tool activity counts for the session AND for the subagent that did it.
    const agent = agentId ? ensureAgent(session, agentId) : null;
    for (const t of agent ? [tel, agent.tel] : [tel]) {
      if (event === 'PreToolUse' && payload.tool_name) {
        t.toolCalls++;
        t.toolCounts[payload.tool_name] = (t.toolCounts[payload.tool_name] || 0) + 1;
      }
      if (event === 'PostToolUse') {
        t.lastTool = payload.tool_name || t.lastTool;
        if (typeof payload.duration_ms === 'number') t.lastToolMs = payload.duration_ms;
      }
    }
    if (agent) session.dirtyAgents.add(agent.id);
    scheduleTelemetry(session);
  }

  // Learn about transcripts as they appear. A hook payload always names the
  // MAIN session transcript — a subagent's own events included — so its
  // agent_id says who acted, never whose file this is. Ownership comes from
  // the path: attributing a subagent's hook to it would hand that subagent the
  // coordinator's dialogue and its context gauge for the rest of the session.
  const transcript = claudeTranscript(raw.transcript_path);
  if (transcript) {
    const id = transcriptIdentity(transcript);
    watchTranscript(transcript, id.agentId || 'coordinator', payload.session_id);
  }

  let toolInput = null;
  try {
    if (payload.tool_input && typeof payload.tool_input === 'object'
      && Object.keys(payload.tool_input).length) {
      toolInput = JSON.stringify(payload.tool_input, null, 1);
      if (toolInput.length > 50000) toolInput = toolInput.slice(0, 50000) + ' …';
    }
  } catch { /* unserializable input */ }

  broadcast({
    kind: 'hook',
    event,
    agentId: agentId || 'coordinator',
    // Best-effort nesting: forwarded when the hook payload names a parent
    // agent; the visualizer falls back to the coordinator otherwise.
    parentId: payload.parent_agent_id,
    agentType: payload.agent_type,
    description: payload.description,
    tool: payload.tool_name,
    toolInput,
    prompt: payload.prompt,   // UserPromptSubmit carries the query text
    sessionId: payload.session_id,
    cwd: payload.cwd,
    ts: Date.now()
  });

  // After the event is on the wire: the session is closed, stop tracking it.
  if (event === 'SessionEnd' && payload.session_id) removeSession(payload.session_id);
}

// ----------------------------------------------------------------- server ----
// Binds to loopback only: nothing here is meant for other machines.
const HOST = '127.0.0.1';

// A per-user secret in ~/.plan-it/token. The desktop window presents it to the
// WebSocket; a web page can't read the file, so it can't present it. Every Plan-It on this account shares the one file, so a window
// can attach to a server another instance started.
const TOKEN_FILE = path.join(PLANIT_DIR, 'token');
let accessTokenValue = null;
function accessToken() {
  if (accessTokenValue) return accessTokenValue;
  const read = () => {
    try {
      const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      return /^[0-9a-f]{48}$/.test(t) ? t : null;
    } catch { return null; }
  };
  let t = read();
  if (!t) {
    t = crypto.randomBytes(24).toString('hex');
    try {
      fs.mkdirSync(PLANIT_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600, flag: 'wx' });
    } catch (e) {
      // Another instance created it first: use theirs. If what's there is
      // unusable, replace it. If the disk refuses, this process alone uses t.
      const theirs = e.code === 'EEXIST' ? read() : null;
      if (theirs) t = theirs;
      else if (e.code === 'EEXIST') {
        try { fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 }); } catch { /* in-memory only */ }
      }
    }
  }
  accessTokenValue = t;
  return t;
}

function tokenMatches(given, token) {
  if (typeof given !== 'string' || given.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

const isLoopback = a => !!a && (a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.'));

// A browser page this server itself served on this machine.
function ownPageOrigin(origin, port) {
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const p = u.port || (u.protocol === 'https:' ? '443' : '80');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return p === String(port) && (host === 'localhost' || host === '127.0.0.1' || host === '::1');
}

// Any web page you visit can open a WebSocket to localhost — the same-origin
// policy doesn't cover them — and would then receive every broadcast, session
// dialogue included. So a connection needs one of:
//   - the access token (the desktop window);
//   - a browser page this server served (browser mode);
//   - no Origin at all, from this machine: not a browser (scripts, curl), so
//     nothing that could have been tricked into connecting.
// `Origin: null` (sandboxed iframes, file:// pages) is a browser that won't say
// who it is, and gets nothing without the token.
function wsAllowed(req, port, token) {
  const given = new URL(req.url, 'http://localhost').searchParams.get('token');
  if (given && tokenMatches(given, token)) return true;
  if (!isLoopback(req.socket.remoteAddress)) return false;
  const origin = req.headers.origin;
  return origin === undefined || ownPageOrigin(origin, port);
}

function startServer(port = 4477) {
  const token = accessToken();
  const server = http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'POST' && req.url === '/event') {
      // Hooks are local programs, not browsers: they send no Origin and come
      // from loopback. Browsers attach an Origin to every POST, so refusing one
      // that carries it shuts out every web page, DNS rebinding included.
      if (req.headers.origin !== undefined || !isLoopback(req.socket.remoteAddress)) {
        res.writeHead(403); res.end(); req.resume();
        return;
      }
      const chunks = [];
      let bytes = 0;
      req.on('data', d => {
        bytes += d.length;
        if (bytes > 1e6) { req.destroy(); return; }
        chunks.push(d);
      });
      req.on('end', () => {
        try { handleHookEvent(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { /* ignore malformed */ }
        // Empty 200 = "no decision", never interferes with Claude Code.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      return;
    }

    // Static serving (browser fallback: http://localhost:4477) — the renderer
    // directory only; nothing else in the app is anyone's business.
    if (req.method === 'GET') {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/') {
        res.writeHead(302, { Location: '/renderer/index.html' });
        res.end();
        return;
      }
      const filePath = path.join(RENDERER, path.normalize(url.pathname.replace(/^\/renderer\//, '/')));
      if (!url.pathname.startsWith('/renderer/') || !filePath.startsWith(RENDERER + path.sep)) {
        res.writeHead(404); res.end('not found');
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
        res.end(data);
      });
      return;
    }
    res.writeHead(405); res.end();
  });

  const wss = new WebSocketServer({
    server,
    maxPayload: 4096,   // pages only ever listen
    verifyClient: info => wsAllowed(info.req, port, token)
  });
  // ws re-emits the underlying server's errors (EADDRINUSE included) — an
  // unhandled 'error' event here would crash the process
  wss.on('error', () => { /* logged by the http server handler above */ });
  wss.on('connection', ws => {
    // A malformed frame surfaces as an 'error' on the socket; unhandled, it
    // would take the whole server down. ws closes the socket itself.
    ws.on('error', () => {});
    clients.add(ws);
    ws.send(JSON.stringify({ kind: 'hello', ts: Date.now() }));
    // Let late joiners rebuild the current constellation of sessions.
    ws.send(JSON.stringify({ kind: 'sessions', sessions: sessionSnapshot(), ts: Date.now() }));
    if (usageTotals || officialUsage) {
      ws.send(JSON.stringify({ kind: 'usage', usage: usageTotals, official: officialUsage, ts: Date.now() }));
    }
    ws.on('close', () => clients.delete(ws));
  });

  // The local estimate only matters until real meters exist; refreshUsage
  // skips it once they do, and reads in the background when it does run.
  setTimeout(refreshUsage, 0);
  setInterval(refreshUsage, 60000);     // keep the windows rolling

  refreshOfficialUsage();               // real account meters via OAuth
  setInterval(refreshOfficialUsage, 60000);

  discoverTranscripts();                // zero-setup: find live sessions on disk
  setInterval(discoverTranscripts, 2500);

  // A second instance (or a zombie from a previous run) already owns the
  // port. Don't crash the app over it — the window that's about to open will
  // simply attach to whichever server is listening.
  server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.log(`[plan-it] port ${port} already in use — attaching to the existing server`);
    } else {
      console.error('[plan-it] server error:', err.message);
    }
  });

  server.listen(port, HOST, () => {
    console.log(`[plan-it] listening on http://${HOST}:${port}  (POST /event for hooks)`);
  });
  return server;
}

if (require.main === module) startServer(Number(process.env.PLANIT_PORT) || 4477);
module.exports = { startServer, accessToken };
