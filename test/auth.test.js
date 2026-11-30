// Unit tests for lib/auth.js: password sessions and credential checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'um-auth-'));
function makeAuth(dir, password) {
  process.env.ADMIN_PASSWORD = password;
  delete require.cache[require.resolve('../lib/auth')];
  const { Auth } = require('../lib/auth');
  return new Auth(dir);
}
const reqWith = (headers) => ({ headers });
const cookieReq = token => reqWith({ cookie: `um_session=${token}` });

test('password sessions end when ADMIN_PASSWORD changes; Google sessions stay', () => {
  const dir = fresh();
  let auth = makeAuth(dir, 'first-password-123');
  const pw = auth.createSession({ method: 'password', name: 'Admin' });
  const g = auth.createSession({ method: 'google', email: 'a@example.com', name: 'A' });
  assert.equal(auth.user(cookieReq(pw)).method, 'password');

  auth = makeAuth(dir, 'first-password-123');           // restart, same password: still signed in
  assert.equal(auth.user(cookieReq(pw)).method, 'password');

  auth = makeAuth(dir, 'second-password-456');           // restart with a new password
  assert.equal(auth.user(cookieReq(pw)), null);
  assert.equal(auth.revokedOnStart, 1);
  assert.equal(auth.user(cookieReq(g)).email, 'a@example.com');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8'));
  assert.equal(Object.keys(saved).length, 1, 'revoked session removed from disk');
  assert.ok(!JSON.stringify(saved).includes('second-password-456'), 'password never stored');
});

test('sessions saved before the upgrade are kept, then follow later password changes', () => {
  const dir = fresh();
  const crypto = require('crypto');
  const token = crypto.randomBytes(32).toString('hex');
  const key = crypto.createHash('sha256').update(token).digest('hex');
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify({ [key]: { exp: Date.now() + 3600e3, user: { method: 'password', name: 'Admin' } } }));
  let auth = makeAuth(dir, 'unchanged-password');
  assert.equal(auth.user(cookieReq(token)).method, 'password', 'nobody is signed out by the upgrade');
  auth = makeAuth(dir, 'changed-password!');
  assert.equal(auth.user(cookieReq(token)), null);
});

test('the correct API token works even from an address over its guess limit', () => {
  const auth = makeAuth(fresh(), 'the-real-token-xyz');
  const ip = '203.0.113.7';
  for (let i = 0; i < 15; i++) assert.equal(auth.user(reqWith({ authorization: 'Bearer guess' + i }), ip), null);
  assert.equal(auth.loginBlocked(ip), true);
  assert.equal(auth.user(reqWith({ authorization: 'Bearer the-real-token-xyz' }), ip).method, 'token');
  assert.equal(auth.user(reqWith({ authorization: 'Bearer still-wrong' }), ip), null);
  assert.equal(auth.loginBlocked(ip), true, 'wrong guesses keep counting');
});

test('short admin passwords are flagged, generated ones are not', () => {
  assert.equal(makeAuth(fresh(), 'short').weakPassword, true);
  assert.equal(makeAuth(fresh(), 'a-long-enough-password').weakPassword, false);
  assert.equal(makeAuth(fresh(), '').weakPassword, false);
});
