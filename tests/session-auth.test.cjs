const { test } = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/booking-harness.cjs');

function verify(h, email) {
  h.c.requestCode(email);
  const code = h.mail.at(-1)[2].match(/code is (\d{6})/)[1];
  return h.c.verifyCode(email, code);
}

test('verification returns normalized email and the exact existing 30-minute expiry', () => {
  const h = harness(), issuedAt = h.c.Date.now();
  const result = verify(h, '  MOCK-STUDENT@henricostudents.org  ');
  assert.equal(result.email, 'mock-student@henricostudents.org');
  assert.equal(result.expiresAt, issuedAt + 1800000);
  assert.equal(h.cache.get('auth:' + h.c.digest_(result.token)).expires, result.expiresAt);
  assert.equal(h.c.identity_(result.token), result.email);
  assert.equal(result.organizer, false);
  assert.equal(result.role, '');
});

test('restoring and reading a token never extend its original server expiry', () => {
  const h = harness(), result = verify(h, 'mock-student@henricostudents.org');
  h.setTime(new Date(result.expiresAt - 600000).toISOString());
  assert.equal(h.c.dashboardAccess(result.token).role, '');
  h.c.myBookings(result.token);
  assert.equal(h.cache.get('auth:' + h.c.digest_(result.token)).expires, result.expiresAt);
  h.setTime(new Date(result.expiresAt - 1).toISOString());
  assert.equal(h.c.identity_(result.token), result.email);
  h.setTime(new Date(result.expiresAt).toISOString());
  assert.throws(() => h.c.dashboardAccess(result.token), /Verification expired/);
  assert.throws(() => h.c.myBookings(result.token), /Verification expired/);
});

test('client expiry metadata never bypasses early cache eviction or changed roles', () => {
  const h = harness(), email = 'mock-manager@henricostudents.org';
  h.props.set('dashboard-access:' + email, JSON.stringify({ role: 'manager' }));
  const result = verify(h, email);
  assert.equal(result.role, 'manager');
  h.props.delete('dashboard-access:' + email);
  assert.equal(h.c.dashboardAccess(result.token).role, '');
  assert.throws(() => h.c.organizerBookings(result.token), /permission/);
  h.cache.delete('auth:' + h.c.digest_(result.token));
  assert.ok(h.c.Date.now() < result.expiresAt);
  assert.throws(() => h.c.identity_(result.token), /Verification expired/);
});
