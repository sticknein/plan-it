// End-to-end checks on the event server: each test talks to a real server
// process whose home directory is a throwaway, so nothing here reads your
// transcripts or your Keychain.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 41000 + Math.floor(Math.random() * 2000);
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-it-test-'));
const PROJECTS = path.join(HOME, '.claude', 'projects');
const PROJECT = path.join(PROJECTS, '-tmp-demo');
let server, token, output = '';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// A stand-in `security` that finds no Keychain item, so the server never asks
// for a real token.
function fakeSecurityBin() {
  const bin = path.join(HOME, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  return bin;
}

before(async () => {
  fs.mkdirSync(PROJECT, { recursive: true });
  const env = {
    ...process.env, HOME, PLANIT_PORT: String(PORT),
    PATH: `${fakeSecurityBin()}${path.delimiter}${process.env.PATH}`
  };
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env });
  server.stdout.on('data', d => { output += d; });
  server.stderr.on('data', d => { output += d; });
  for (let i = 0; i < 100 && !output.includes('listening'); i++) await sleep(50);
  assert.match(output, /listening/, 'server did not start:\n' + output);
  token = fs.readFileSync(path.join(HOME, '.plan-it', 'token'), 'utf8').trim();
});

after(() => {
  server.kill();
  fs.rmSync(HOME, { recursive: true, force: true });
});

function connect({ origin, query = '' } = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/${query}`, origin === undefined ? {} : { origin });
    const messages = [];
    ws.on('message', d => messages.push(JSON.parse(d)));
    ws.on('open', () => resolve({ ok: true, ws, messages }));
    ws.on('error', () => resolve({ ok: false }));
  });
}

function request(method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const postEvent = (payload, headers = {}) => request('POST', '/event', {
  headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload)
});

async function waitFor(predicate, ms = 6000) {
  for (let t = 0; t < ms; t += 50) {
    if (predicate()) return true;
    await sleep(50);
  }
  return false;
}

test('the access token file is private to its owner', () => {
  assert.match(token, /^[0-9a-f]{48}$/);
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(HOME, '.plan-it', 'token')).mode & 0o777;
    assert.equal(mode, 0o600);
  }
});

test('WebSocket refuses pages that cannot prove they are ours', async () => {
  for (const origin of ['null', 'file://', 'https://evil.example', `http://evil.example:${PORT}`]) {
    const c = await connect({ origin });
    assert.equal(c.ok, false, `origin ${origin} was accepted`);
  }
  const wrongToken = await connect({ origin: 'null', query: '?token=' + 'f'.repeat(48) });
  assert.equal(wrongToken.ok, false);
});

test('WebSocket admits the desktop window, its own pages, and local scripts', async () => {
  for (const [origin, query] of [
    ['file://', `?token=${token}`],
    ['null', `?token=${token}`],
    [`http://127.0.0.1:${PORT}`, ''],
    [`http://localhost:${PORT}`, ''],
    [undefined, '']
  ]) {
    const c = await connect({ origin, query });
    assert.equal(c.ok, true, `origin ${origin} ${query ? 'with token ' : ''}was refused`);
    c.ws.close();
  }
});

test('POST /event refuses anything a browser sent', async () => {
  const res = await postEvent({ hook_event_name: 'SessionStart', session_id: 'x' },
    { Origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  const plain = await request('POST', '/event', {
    headers: { 'Content-Type': 'text/plain', Origin: 'null' }, body: '{}'
  });
  assert.equal(plain.status, 403);
});

test('hook events from Claude Code reach connected pages', async () => {
  const page = await connect();
  const res = await postEvent({
    hook_event_name: 'PreToolUse', session_id: 'hooked-1', tool_name: 'Bash', tool_input: { command: 'ls' }
  });
  assert.equal(res.status, 200);
  assert.ok(await waitFor(() => page.messages.some(m => m.kind === 'hook' && m.sessionId === 'hooked-1')));
  page.ws.close();
});

test('a hook cannot make the server read files outside Claude\'s transcripts', async () => {
  const page = await connect();
  const outside = path.join(HOME, 'secret.jsonl');
  fs.writeFileSync(outside, '');
  await postEvent({ hook_event_name: 'UserPromptSubmit', session_id: 'probe-1', transcript_path: outside });
  fs.appendFileSync(outside, JSON.stringify({
    message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET-CONTENTS' }] }
  }) + '\n');
  await sleep(1200);
  assert.ok(!page.messages.some(m => m.text === 'SECRET-CONTENTS'));
  page.ws.close();
});

test('non-string hook fields are dropped rather than broadcast', async () => {
  const page = await connect();
  await postEvent({ hook_event_name: 'PreToolUse', session_id: 'typed-1', tool_name: { x: 1 }, agent_type: 7 });
  assert.ok(await waitFor(() => page.messages.some(m => m.sessionId === 'typed-1')));
  const evt = page.messages.find(m => m.kind === 'hook' && m.sessionId === 'typed-1');
  assert.equal(evt.tool, null);
  assert.equal(evt.agentType, null);
  page.ws.close();
});

test('static serving is limited to the renderer directory', async () => {
  assert.equal((await request('GET', '/renderer/index.html')).status, 200);
  for (const p of ['/server.js', '/package.json', '/node_modules/ws/package.json',
    '/renderer/../server.js', '/renderer/%2e%2e/server.js']) {
    assert.equal((await request('GET', p)).status, 404, p);
  }
});

test('a malformed WebSocket frame does not take the server down', async () => {
  await new Promise(resolve => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write(
      'GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    s.once('data', () => {
      s.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
      setTimeout(() => { s.destroy(); resolve(); }, 300);
    });
    s.on('error', resolve);
  });
  await sleep(200);
  assert.equal(server.exitCode, null, 'server exited:\n' + output);
  const c = await connect();
  assert.equal(c.ok, true);
  c.ws.close();
});

const line = (o) => JSON.stringify({ timestamp: new Date().toISOString(), cwd: '/tmp/demo', ...o }) + '\n';
const assistant = (id, text, size) => line({
  message: {
    id, role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text }],
    usage: { input_tokens: size, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  }
});

test('discovers a new transcript, backfills its telemetry, then streams new lines in order', async () => {
  const page = await connect();
  const sid = 'disc-' + Date.now();
  const file = path.join(PROJECT, sid + '.jsonl');
  fs.writeFileSync(file, assistant('m1', 'already here', 1000) + assistant('m2', 'also old', 2000));
  assert.ok(await waitFor(() => page.messages.some(m => m.event === 'SessionStart' && m.sessionId === sid)),
    'session was not discovered');
  assert.ok(await waitFor(() => page.messages.some(m => m.kind === 'telemetry' && m.sessionId === sid
    && m.tel.context === 2000)), 'existing transcript was not primed');
  // Dialogue is live-only: lines already on disk are not replayed…
  assert.ok(!page.messages.some(m => m.kind === 'message' && m.text === 'already here'));

  // …new ones are, and a multi-byte character survives a write split inside it.
  const text = 'orbit 🪐 reached';
  const bytes = Buffer.from(assistant('m3', text, 3000));
  const cut = bytes.indexOf(Buffer.from('🪐')) + 2;
  fs.appendFileSync(file, bytes.subarray(0, cut));
  await sleep(700);
  fs.appendFileSync(file, bytes.subarray(cut));
  assert.ok(await waitFor(() => page.messages.some(m => m.kind === 'message' && m.text === text)),
    'streamed text was lost or garbled');
  assert.ok(await waitFor(() => page.messages.some(m => m.kind === 'telemetry' && m.sessionId === sid
    && m.tel.context === 3000)), 'the newest reading did not win');
  page.ws.close();
});

test('a subagent met through its dialogue is announced before it speaks', async () => {
  const page = await connect();
  const sid = 'sub-' + Date.now();
  fs.writeFileSync(path.join(PROJECT, sid + '.jsonl'), assistant('c1', 'coordinator', 500));
  assert.ok(await waitFor(() => page.messages.some(m => m.event === 'SessionStart' && m.sessionId === sid)));
  fs.appendFileSync(path.join(PROJECT, sid + '.jsonl'),
    line({ agentId: 'ghost7', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'hi from ghost' }] } }));
  assert.ok(await waitFor(() => page.messages.some(m => m.kind === 'message' && m.text === 'hi from ghost')));
  const seen = page.messages.findIndex(m => m.event === 'AgentSeen' && m.agentId === 'ghost7');
  const spoke = page.messages.findIndex(m => m.kind === 'message' && m.text === 'hi from ghost');
  assert.ok(seen >= 0 && seen < spoke, 'AgentSeen did not precede the dialogue');
  page.ws.close();
});
