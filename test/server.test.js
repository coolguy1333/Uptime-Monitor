// End-to-end tests: start the real server in a child process with its own data folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function start(env, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'um-srv-'))) {
  if (!fs.existsSync(path.join(dir, 'monitors.json'))) fs.writeFileSync(path.join(dir, 'monitors.json'), '[]'); // no example checks
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 50));
  }
  const stop = () => new Promise(r => { child.once('exit', r); child.kill('SIGTERM'); });
  return { base, dir, stop, output: () => out };
}
const login = (base, password, headers = {}) => fetch(base + '/api/login', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password }),
});

test('health, and the right password is never locked out by wrong guesses', async () => {
  const s = await start({ ADMIN_PASSWORD: 'correct-horse-battery' });
  try {
    assert.equal((await fetch(s.base + '/api/health')).status, 200);
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await login(s.base, 'wrong' + i)).status);
    assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
    assert.equal(codes[11], 429);
    const ok = await login(s.base, 'correct-horse-battery');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /um_session=/);
    // Bearer: wrong tokens over the limit get 429, the right one still works
    for (let i = 0; i < 11; i++) await fetch(s.base + '/api/settings', { headers: { authorization: 'Bearer nope' + i } });
    assert.equal((await fetch(s.base + '/api/settings', { headers: { authorization: 'Bearer nope' } })).status, 429);
    assert.equal((await fetch(s.base + '/api/settings', { headers: { authorization: 'Bearer correct-horse-battery' } })).status, 200);
  } finally { await s.stop(); }
});

test('changing ADMIN_PASSWORD signs out password sessions', async () => {
  let s = await start({ ADMIN_PASSWORD: 'first-password-abc' });
  const cookie = (await login(s.base, 'first-password-abc')).headers.get('set-cookie').split(';')[0];
  const status = async () => (await (await fetch(s.base + '/api/status', { headers: { cookie } })).json()).authed;
  assert.equal(await status(), true);
  await s.stop();
  s = await start({ ADMIN_PASSWORD: 'first-password-abc' }, s.dir);
  assert.equal(await status(), true, 'a plain restart keeps the session');
  await s.stop();
  s = await start({ ADMIN_PASSWORD: 'second-password-def' }, s.dir);
  try {
    assert.equal(await status(), false);
    assert.match(s.output(), /Signed out 1 password session/);
  } finally { await s.stop(); }
});

test('warns once when a private-address proxy is used with TRUST_PROXY off', async () => {
  const s = await start({ ADMIN_PASSWORD: 'a-long-admin-password', PUBLIC_URL: 'https://status.example.com' });
  try {
    assert.match(s.output(), /PUBLIC_URL is https:\/\/ but TRUST_PROXY is off/);
    await fetch(s.base + '/api/status', { headers: { 'x-forwarded-for': '198.51.100.4' } });
    await fetch(s.base + '/api/status', { headers: { 'x-forwarded-for': '198.51.100.5' } });
    await new Promise(r => setTimeout(r, 100));
    assert.equal((s.output().match(/arrive through a proxy/g) || []).length, 1);
  } finally { await s.stop(); }
});

test('no proxy warnings with TRUST_PROXY on, and a weak password warning', async () => {
  const s = await start({ ADMIN_PASSWORD: 'short', TRUST_PROXY: 'true', PUBLIC_URL: 'https://status.example.com' });
  try {
    await fetch(s.base + '/api/status', { headers: { 'x-forwarded-for': '198.51.100.4' } });
    await new Promise(r => setTimeout(r, 100));
    assert.doesNotMatch(s.output(), /TRUST_PROXY is off/);
    assert.match(s.output(), /shorter than 12 characters/);
  } finally { await s.stop(); }
});

test('webmanager.json lists no variables WebManager sets itself', () => {
  const wm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'webmanager.json'), 'utf8'));
  for (const e of wm.env) assert.ok(!['PORT', 'HOST', 'DATA_DIR', 'PUBLIC_URL', 'TRUST_PROXY', 'WEBMANAGER_APP_ID'].includes(e.name), e.name);
});
