const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMockServer, NOW, MAX_BODY, IDENTITIES, rewriteHTML } = require('../scripts/mock-server.cjs');
const { pdfFixture, pptxFixture } = require('./helpers/mock-services.cjs');

async function setup(t) {
  const preview = createMockServer(), origin = await preview.listen(0);
  t.after(() => preview.close());
  async function post(route, data) {
    const response = await fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSHS-Mock': '1' }, body: JSON.stringify(data) });
    return { status: response.status, ...await response.json() };
  }
  async function rpc(method, ...args) { return post('/__mock/rpc', { method, args }); }
  async function call(method, ...args) {
    const result = await rpc(method, ...args);
    assert.equal(result.ok, true, `${method}: ${result.error}`); return result.value;
  }
  async function login(email) {
    await call('requestCode', email);
    const message = preview.snapshot().mail.findLast(m => m.to === email && /code is \d{6}/.test(m.body));
    assert.ok(message, 'OTP must come from the actual mocked MailApp handler');
    return (await call('verifyCode', email, message.body.match(/code is (\d{6})/)[1])).token;
  }
  return { preview, origin, post, rpc, call, login };
}
function reflection(token, bookingId, bytes = pdfFixture(), name = 'mock-slides.pdf') {
  return { token, bookingId, requestId: crypto.randomUUID(), rating: 4, preparationHours: 1.5,
    wentWell: 'The demo ran successfully.\nWe answered questions.', improveNextTime: 'Leave more time for questions.',
    learned: 'How to explain a model clearly.', cow: 'not_applicable',
    file: { name, mimeType: name.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation', base64: bytes.toString('base64') } };
}

test('loopback preview uses actual pages, bridge, isolated config and local external links', async t => {
  const { origin, preview } = await setup(t);
  assert.equal(preview.server.address().address, '127.0.0.1');
  assert.equal(preview.snapshot().now, NOW);
  for (const view of ['', 'feedback', 'archive', 'tutoring', 'calendar', 'reminder']) {
    const response = await fetch(origin + '/mock-app' + (view ? '?view=' + view : ''));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'; frame-src 'self'/);
    const html = await response.text();
    assert.match(html, /<script src="\/__mock\/bridge.js"><\/script>/);
    assert.ok(html.indexOf('/__mock/bridge.js') < html.indexOf('<script>'));
    assert.doesNotMatch(html, /\b(?:href|src)=["'](?:https?:|mailto:)/i);
  }
  const config = await (await fetch(origin + '/js/csw-booking-config.js')).text();
  assert.match(config, /mockMode:true/); assert.match(config, /location.origin\+'\/mock-app'/);
  assert.doesNotMatch(config, /script.google.com/);
  const dashboard = await (await fetch(origin + '/__mock')).text();
  assert.match(dashboard, /LOCAL MOCK ONLY/); assert.match(dashboard, /\/html\/CSW.html#cs-wednesday/);
  assert.match(dashboard, /\/mock-app\?view=reminder/);
  for (const view of ['schoology', 'constructor', '__proto__', 'toString']) {
    assert.equal((await fetch(origin + '/mock-app?view=' + view)).status, 404);
  }
  for (const route of ['/', '/__mock/inbox', '/__mock/storage', '/__mock/calendar', '/html/csw-feedback.html', '/html/tutoring.html', '/presentations/2026-september/viewer.html', '/presentations/2026-september/slide-01.png']) assert.equal((await fetch(origin + route)).status, 200);
  const deck = await fetch(origin + '/presentations/2026-september/2026-CSHS-September-Meeting.pptx');
  assert.equal(deck.status, 200);
  assert.equal(deck.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  assert.match(dashboard, /href="\/">Full CSHS website/);
});

test('HTTP RPC denies private helpers, maintenance, arbitrary globals and cross-origin requests', async t => {
  const { origin, rpc } = await setup(t);
  for (const name of ['identity_', 'runPresentationFeedback_', 'setupPresentationFeedback', 'enablePresentationFeedback', 'runEmailReminders', 'eval', 'constructor', '__proto__', 'Date']) {
    const result = await rpc(name); assert.equal(result.ok, false, name); assert.equal(result.status, 400);
  }
  const originAttack = await fetch(origin + '/__mock/state', { headers: { Origin: 'https://unrelated.example' } });
  assert.equal(originAttack.status, 403);
  const hostStatus = await new Promise((resolve, reject) => {
    http.get(origin + '/__mock/state', { headers: { Host: 'unrelated.example' } }, response => {
      response.resume(); response.on('end', () => resolve(response.statusCode));
    }).on('error', reject);
  });
  assert.equal(hostStatus, 403);
  const noMarker = await fetch(origin + '/__mock/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noMarker.status, 403);
  for (const route of ['/booking/Code.gs', '/tests/helpers/booking-harness.cjs', '/.git/config', '/scripts/mock-server.cjs', '/html/%2e%2e%2fbooking/Code.gs']) assert.equal((await fetch(origin + route)).status, 404);
});

test('HTTP RPC validates JSON content and rejects oversized bodies before execution', async t => {
  const { origin } = await setup(t);
  const invalid = await fetch(origin + '/__mock/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSHS-Mock': '1' }, body: '{' });
  assert.equal(invalid.status, 400);
  const content = await fetch(origin + '/__mock/rpc', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-CSHS-Mock': '1' }, body: '{}' });
  assert.equal(content.status, 415);
  const oversized = await new Promise((resolve, reject) => {
    const request = http.request(origin + '/__mock/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSHS-Mock': '1', 'Content-Length': MAX_BODY + 1 } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    request.on('error', reject); request.end('{}');
  });
  assert.equal(oversized, 413);
});

test('seeded sessions, group survey delivery and repeat reminder ticks use actual handlers', async t => {
  const { preview, post, call, login } = await setup(t);
  const start = preview.snapshot();
  assert.equal(start.mail.length, 2);
  assert.deepEqual(start.mail.map(m => m.to).sort(), [IDENTITIES.presenter, IDENTITIES.copresenter].sort());
  assert.equal(start.invitations[0].attendees.length, 2);
  assert.equal((await post('/__mock/tick', {})).ok, true);
  assert.equal(preview.snapshot().mail.length, 2, 'sent surveys must not be duplicated');
  const token = await login(IDENTITIES.copresenter);
  const own = (await call('feedbackDashboard', token)).bookings;
  assert.equal(own.length, 1); assert.equal(own[0].id, start.ids.completed);
  const dates = await call('getAvailability');
  assert.equal(dates.slots.find(s => s.date === '2026-12-16').status, 'booked');
  assert.equal(dates.slots.find(s => s.date === '2026-12-23').status, 'closed');
});

test('real reflection upload remains private until only the owner reviews and publishes', async t => {
  const { preview, origin, call, rpc, login } = await setup(t);
  const presenter = await login(IDENTITIES.presenter), copresenter = await login(IDENTITIES.copresenter);
  const outsider = await login(IDENTITIES.outsider), owner = await login(IDENTITIES.owner), manager = await login(IDENTITIES.manager);
  const input = reflection(presenter, preview.state.ids.completed);
  const submitted = await call('submitPresentationFeedback', input);
  assert.equal(submitted.saved, true);
  assert.deepEqual(await call('submitPresentationFeedback', input), submitted, 'same retry is idempotent');
  assert.equal(preview.snapshot().files.length, 1); assert.equal(preview.snapshot().files[0].access, 'PRIVATE');
  assert.deepEqual(await call('publishedPresentations'), []);
  const other = reflection(copresenter, preview.state.ids.completed); delete other.file;
  assert.equal((await call('submitPresentationFeedback', other)).saved, true);
  const invalid = await rpc('submitPresentationFeedback', reflection(outsider, preview.state.ids.completed));
  assert.equal(invalid.ok, false); assert.match(invalid.error, /not available/);
  const [entry] = await call('presentationReviewQueue', owner);
  for (const unauthorized of [presenter, manager, outsider]) {
    assert.equal((await rpc('presentationReviewQueue', unauthorized)).ok, false);
    assert.equal((await rpc('publishPresentation', unauthorized, entry.id, entry.revision)).ok, false);
  }
  assert.equal((await rpc('publishPresentation', owner, entry.id, entry.revision)).ok, false, 'owner must review before publishing');
  await call('reviewPresentation', { token: owner, id: entry.id, revision: entry.revision, decision: 'approved', notes: 'Checked all mock slides.' });
  await call('publishPresentation', owner, entry.id, entry.revision);
  const published = await call('publishedPresentations');
  assert.equal(published.length, 1); assert.equal(preview.snapshot().files[0].access, 'DOMAIN_WITH_LINK');
  assert.equal(published[0].uploadedBy, undefined); assert.equal(published[0].review, undefined);
  assert.match(published[0].previewUrl, /^\/__mock\/files\//);
  const bytes = Buffer.from(await (await fetch(origin + published[0].previewUrl)).arrayBuffer());
  assert.deepEqual(bytes, pdfFixture());
  await call('unpublishPresentation', owner, entry.id);
  assert.deepEqual(await call('publishedPresentations'), []); assert.equal(preview.snapshot().files[0].access, 'PRIVATE');
});

test('generated PowerPoint upload passes real structure validation and altered files fail review', async t => {
  const { preview, origin, call, rpc, login } = await setup(t);
  const owner = await login(IDENTITIES.owner);
  const bytes = Buffer.from(await (await fetch(origin + '/__mock/fixtures/mock-slides.pptx')).arrayBuffer());
  assert.deepEqual(bytes, pptxFixture());
  const entry = await call('ownerUploadPresentation', { token: owner, bookingId: preview.state.ids.completed, requestId: crypto.randomUUID(),
    file: { name: 'mock-slides.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', base64: bytes.toString('base64') } });
  const file = [...preview.state.services.files.values()][0]; file.bytes = Buffer.from('Changed content');
  const review = await rpc('reviewPresentation', { token: owner, id: entry.id, revision: entry.revision, decision: 'approved', notes: 'Test.' });
  assert.equal(review.ok, false); assert.match(review.error, /changed after upload/);
});

test('real tutoring permissions, pending match, attendance and partial hours work through HTTP', async t => {
  const { preview, call, rpc, login } = await setup(t);
  const student = await login(IDENTITIES.student), tutor = await login(IDENTITIES.tutor);
  const owner = await login(IDENTITIES.owner), manager = await login(IDENTITIES.manager), viewer = await login(IDENTITIES.viewer);
  const ids = preview.state.ids;
  assert.equal((await call('tutoringDashboard', student)).records.length, 2);
  assert.equal((await call('tutoringDashboard', tutor)).records.length, 2);
  assert.equal((await call('tutoringDashboard', manager)).records.length, 3);
  for (const token of [student, tutor, viewer]) assert.equal((await rpc('tutoringClose', token, ids.attendance, 'complete', { minutes: 20 })).ok, false);
  await call('tutoringClose', manager, ids.attendance, 'complete', { minutes: 20 });
  const attended = (await call('tutoringDashboard', student)).records.find(r => r.id === ids.attendance);
  assert.equal(attended.status, 'completed'); assert.equal(attended.actualMinutes, 20); assert.equal(attended.hours, 1 / 3);
  const match = { token: manager, id: ids.pending, tutorId: ids.tutor, date: '2026-12-10', period: '0', start: '11:55', end: '12:25', room: 'MOCK SC2', schoolDayConfirmed: true };
  assert.equal((await rpc('tutoringApprove', match)).ok, false, 'manager cannot approve matches');
  await call('tutoringApprove', { ...match, token: owner });
  assert.equal((await call('tutoringDashboard', student)).records.find(r => r.id === ids.pending).status, 'approved');
});

test('clock advance expires actual authentication and reset restores clean mock fixtures', async t => {
  const { preview, call, rpc, post, login } = await setup(t);
  const token = await login(IDENTITIES.owner), before = preview.state.ids.completed;
  await call('presentationReviewQueue', token);
  assert.equal((await post('/__mock/advance', { minutes: 61 })).ok, true);
  assert.equal((await rpc('presentationReviewQueue', token)).ok, false);
  assert.equal((await post('/__mock/reset', {})).ok, true);
  assert.equal(preview.snapshot().now, NOW); assert.notEqual(preview.state.ids.completed, before);
  assert.equal(preview.snapshot().mail.length, 2); assert.equal(preview.snapshot().files.length, 0);
});

test('browser bridge preserves handler chains, query parameters, errors and blocks outside clicks', async () => {
  const callbacks = {}, requests = [], opened = [];
  const location = { hostname: '127.0.0.1', origin: 'http://127.0.0.1:8769', href: 'http://127.0.0.1:8769/mock-app?view=feedback&booking=x&booking=y', search: '?view=feedback&booking=x&booking=y', hash: '#test' };
  const window = { Date, open: (...args) => opened.push(args) };
  const context = { window, location, URL, URLSearchParams, Date, console, queueMicrotask,
    document: { querySelector: () => ({ content: NOW }), addEventListener: (name, fn) => { callbacks[name] = fn; } },
    fetch: async (url, options) => { requests.push({ url, options }); const { method } = JSON.parse(options.body); return { ok: true, json: async () => method === 'bad' ? { ok: false, error: 'Actual backend rejection' } : { ok: true, value: { saved: true }, now: NOW } }; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/mock-browser-bridge.js'), 'utf8'), context);
  assert.equal(window.Date.now(), Date.parse(NOW));
  const locationResult = await new Promise(resolve => window.google.script.url.getLocation(resolve));
  assert.equal(locationResult.parameter.booking, 'x'); assert.equal(locationResult.parameters.booking.length, 2);
  const result = await new Promise((resolve, reject) => window.google.script.run.withUserObject('same').withFailureHandler(reject).withSuccessHandler((value, user) => resolve({ value, user })).submitPresentationFeedback({ mock: true }));
  assert.equal(result.value.saved, true); assert.equal(result.user, 'same');
  assert.equal(requests[0].url, '/__mock/rpc'); assert.equal(requests[0].options.headers['X-CSHS-Mock'], '1');
  const error = await new Promise(resolve => window.google.script.run.withFailureHandler(resolve).bad());
  assert.equal(error.message, 'Actual backend rejection');
  let prevented = false;
  callbacks.click({ target: { closest: () => ({ href: 'https://drive.google.com/file/mock' }) }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.match(opened[0][0], /^\/__mock\/external/);
});

test('served HTML rewrites existing deployment URLs while preserving view parameters', () => {
  const html = rewriteHTML('<html><head></head><body><a href="https://script.google.com/macros/s/abc/exec?view=tutoring">Open</a><iframe src="https://docs.google.com/forms/mock"></iframe></body></html>', NOW);
  assert.match(html, /href="\/mock-app\?view=tutoring"/);
  assert.match(html, /src="\/__mock\/external\?target=https%3A%2F%2Fdocs/);
});
