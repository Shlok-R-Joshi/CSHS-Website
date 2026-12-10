const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMockServer, NOW, MAX_BODY, IDENTITIES, rewriteHTML } = require('../scripts/mock-server.cjs');
const { pdfFixture, pptxFixture } = require('./helpers/mock-services.cjs');

async function setup(t, options = {}) {
  const preview = createMockServer(options), origin = await preview.listen(0);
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

test('default preview starts empty, keeps normal verification tools and resets to empty', async t => {
  const { preview, origin, post, call, login } = await setup(t);
  function assertEmpty() {
    const state = preview.snapshot();
    assert.equal(state.seedDemo, false);
    assert.deepEqual(state.identities, {});
    assert.deepEqual(state.ids, {});
    for (const key of ['mail', 'files', 'calendar', 'invitations']) assert.deepEqual(state[key], [], key);
    assert.equal([...preview.state.h.props.keys()].some(key => /^(booking:|tutoring:|feedback:|presentation:|feedback-mail:|dashboard-access:)/.test(key)), false);
  }
  assertEmpty();
  const dashboard = await (await fetch(origin + '/__mock')).text();
  assert.match(dashboard, /preview starts empty by default/);
  assert.match(dashboard, /local inbox/);
  assert.doesNotMatch(dashboard, /Test identities|Seeded scenarios|Mock Presenter|mock-presenter|Jamie|Avery|Four tutors|Today has two presenters|Demo account/);
  assert.doesNotMatch(dashboard, /booking=undefined/);
  for (const ext of ['pdf', 'pptx']) assert.equal((await fetch(origin + '/__mock/fixtures/mock-slides.' + ext)).status, 404);
  await post('/__mock/tick', {});
  assertEmpty();
  const owner = await login(IDENTITIES.owner);
  assert.deepEqual((await call('tutoringDashboard', owner)).records, []);
  assert.deepEqual((await call('feedbackDashboard', owner)).bookings, []);
  assert.deepEqual(await call('presentationReviewQueue', owner), []);
  assert.deepEqual(await call('publishedPresentations'), []);
  assert.deepEqual(await call('feedbackDeliveryStatus', owner), []);
  const entry = await call('bookSlot', { token:owner, date:'2026-12-16', name:'Temporary preview entry',
    topic:'A local test', activity:'Try a short example together.', details:'Created through the normal signup.',
    agree:true, requestId:crypto.randomUUID() });
  assert.ok(entry.id);
  assert.ok(preview.snapshot().mail.length > 0, 'verification remains in the local inbox');
  assert.equal((await post('/__mock/reset', {})).ok, true);
  assertEmpty();
});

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

test('survey emails require an owner click and reminder ticks never send them', async t => {
  const { preview, post, call, rpc, login } = await setup(t, { seedDemo:true });
  const start = preview.snapshot();
  const surveys = () => preview.snapshot().mail.filter(m => m.subject === 'CS Wednesday: your reflection and slides');
  assert.equal(surveys().length, 0);
  assert.equal(start.invitations[0].attendees.length, 2);
  assert.equal((await post('/__mock/tick', {})).ok, true);
  assert.equal(surveys().length, 0, 'scheduled work cannot send a reflection email');
  const token = await login(IDENTITIES.copresenter);
  assert.equal((await rpc('sendPresentationFeedback', token, start.ids.completed)).ok, false);
  const owner = await login(IDENTITIES.owner);
  assert.equal((await call('feedbackDeliveryStatus', owner)).filter(row => row.bookingId === start.ids.completed && row.status === 'ready').length, 2);
  assert.equal(surveys().length, 0, 'owner sign-in and reading status cannot send');
  assert.equal((await call('sendPresentationFeedback', owner, start.ids.completed)).sent, 2);
  assert.deepEqual(surveys().map(m => m.to).sort(), [IDENTITIES.presenter, IDENTITIES.copresenter].sort());
  assert.ok(surveys().every(m => m.body.includes('/html/csw-feedback.html?booking=' + start.ids.completed)));
  assert.equal((await call('sendPresentationFeedback', owner, start.ids.completed)).sent, 0);
  assert.equal((await post('/__mock/tick', {})).ok, true);
  assert.equal(surveys().length, 2, 'repeat clicks and scheduled work must not duplicate forms');
  const own = (await call('feedbackDashboard', token)).bookings;
  assert.equal(own.length, 1); assert.equal(own[0].id, start.ids.completed);
  const dates = await call('getAvailability');
  assert.equal(dates.slots.find(s => s.date === '2026-12-16').status, 'booked');
  assert.equal(dates.slots.find(s => s.date === '2026-12-23').status, 'closed');
});

test('real reflection upload remains private until only the owner reviews and publishes', async t => {
  const { preview, origin, call, rpc, login } = await setup(t, { seedDemo:true });
  const presenter = await login(IDENTITIES.presenter), copresenter = await login(IDENTITIES.copresenter);
  const outsider = await login(IDENTITIES.outsider), owner = await login(IDENTITIES.owner), manager = await login(IDENTITIES.manager);
  const previousPublished = await call('publishedPresentations');
  const previousFiles = preview.snapshot().files.length;
  const input = reflection(presenter, preview.state.ids.completed);
  const submitted = await call('submitPresentationFeedback', input);
  assert.equal(submitted.saved, true);
  assert.deepEqual(await call('submitPresentationFeedback', input), submitted, 'same retry is idempotent');
  assert.equal(preview.snapshot().files.length, previousFiles + 1);
  assert.deepEqual(await call('publishedPresentations'), previousPublished);
  const other = reflection(copresenter, preview.state.ids.completed); delete other.file;
  assert.equal((await call('submitPresentationFeedback', other)).saved, true);
  const invalid = await rpc('submitPresentationFeedback', reflection(outsider, preview.state.ids.completed));
  assert.equal(invalid.ok, false); assert.match(invalid.error, /not available/);
  const entry = (await call('presentationReviewQueue', owner)).find(row => row.id === submitted.presentationId);
  const file = preview.snapshot().files.find(file => file.url === entry.previewUrl);
  assert.equal(file.access, 'PRIVATE');
  for (const unauthorized of [presenter, manager, outsider]) {
    assert.equal((await rpc('presentationReviewQueue', unauthorized)).ok, false);
    assert.equal((await rpc('publishPresentation', unauthorized, entry.id, entry.revision)).ok, false);
  }
  assert.equal((await rpc('publishPresentation', owner, entry.id, entry.revision)).ok, false, 'owner must review before publishing');
  await call('reviewPresentation', { token: owner, id: entry.id, revision: entry.revision, decision: 'approved', notes: 'Checked all mock slides.' });
  await call('publishPresentation', owner, entry.id, entry.revision);
  const published = await call('publishedPresentations');
  assert.equal(published.length, previousPublished.length + 1);
  const publishedEntry = published.find(row => row.id === entry.id);
  assert.equal(preview.snapshot().files.find(row => row.id === file.id).access, 'DOMAIN_WITH_LINK');
  assert.equal(publishedEntry.uploadedBy, undefined); assert.equal(publishedEntry.review, undefined);
  assert.match(publishedEntry.previewUrl, /^\/__mock\/files\//);
  assert.equal(publishedEntry.embedUrl, '/__mock/preview/' + file.id);
  const bytes = Buffer.from(await (await fetch(origin + publishedEntry.previewUrl)).arrayBuffer());
  assert.deepEqual(bytes, pdfFixture());
  await call('unpublishPresentation', owner, entry.id);
  assert.deepEqual(await call('publishedPresentations'), previousPublished);
  assert.equal(preview.snapshot().files.find(row => row.id === file.id).access, 'PRIVATE');
});

test('local embedded previews display exact sample PDF and PowerPoint content without faking other uploads', async t => {
  const { preview, origin, call, login } = await setup(t, { seedDemo:true });
  const owner = await login(IDENTITIES.owner);
  const entries = await call('presentationReviewQueue', owner);
  for (const [mime, text] of [
    ['application/pdf', 'MOCK CS Wednesday slides'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'MOCK CS Wednesday: Local testing only'],
  ]) {
    const entry = entries.find(row => row.mimeType === mime);
    assert.match(entry.embedUrl, /^\/__mock\/preview\/mock-file-\d+$/);
    const response = await fetch(origin + entry.embedUrl), html = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.ok(html.includes(text));
    assert.match(html, /<svg viewBox=/);
    assert.match(html, /Slide 1 of 1/);
    assert.doesNotMatch(html, /(?:src|href)=["']https?:|Download slides|View PDF/);
    const file = [...preview.state.services.files.values()].find(file => file.getUrl() === entry.previewUrl);
    file.bytes = Buffer.from('different uploaded content');
    const unavailable = await (await fetch(origin + entry.embedUrl)).text();
    assert.match(unavailable, /Local preview unavailable for this upload/);
    assert.doesNotMatch(unavailable, /<svg|MOCK CS Wednesday slides|Slide 1 of 1/);
    file.trashed = true;
    assert.equal((await fetch(origin + entry.embedUrl)).status, 404);
  }
  assert.equal((await fetch(origin + '/__mock/preview/not-a-file')).status, 404);
});

test('generated PowerPoint upload passes real structure validation and altered files fail review', async t => {
  const { preview, origin, call, rpc, login } = await setup(t, { seedDemo:true });
  const owner = await login(IDENTITIES.owner);
  const bytes = Buffer.from(await (await fetch(origin + '/__mock/fixtures/mock-slides.pptx')).arrayBuffer());
  assert.deepEqual(bytes, pptxFixture());
  const entry = await call('ownerUploadPresentation', { token: owner, bookingId: preview.state.ids.completed, requestId: crypto.randomUUID(),
    file: { name: 'mock-slides.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', base64: bytes.toString('base64') } });
  const file = [...preview.state.services.files.values()].find(file => file.getUrl() === entry.previewUrl); file.bytes = Buffer.from('Changed content');
  const review = await rpc('reviewPresentation', { token: owner, id: entry.id, revision: entry.revision, decision: 'approved', notes: 'Test.' });
  assert.equal(review.ok, false); assert.match(review.error, /changed after upload/);
});

test('real tutoring permissions, pending match, attendance and partial hours work through HTTP', async t => {
  const { preview, call, rpc, login } = await setup(t, { seedDemo:true });
  const student = await login(IDENTITIES.student), tutor = await login(IDENTITIES.tutor);
  const owner = await login(IDENTITIES.owner), manager = await login(IDENTITIES.manager), viewer = await login(IDENTITIES.viewer);
  const ids = preview.state.ids;
  assert.equal((await call('tutoringDashboard', student)).records.length, 2);
  assert.equal((await call('tutoringDashboard', tutor)).records.length, 2);
  assert.equal((await call('tutoringDashboard', manager)).records.length, 15);
  for (const token of [student, tutor, viewer]) assert.equal((await rpc('tutoringClose', token, ids.attendance, 'complete', { minutes: 20 })).ok, false);
  await call('tutoringClose', manager, ids.attendance, 'complete', { minutes: 20 });
  const attended = (await call('tutoringDashboard', student)).records.find(r => r.id === ids.attendance);
  assert.equal(attended.status, 'completed'); assert.equal(attended.actualMinutes, 20); assert.equal(attended.hours, 1 / 3);
  const match = { token: manager, id: ids.pending, tutorId: ids.tutor, date: '2026-12-10', period: '0', start: '11:55', end: '12:25', schoolDayConfirmed: true };
  assert.equal((await rpc('tutoringApprove', match)).ok, false, 'manager cannot approve matches');
  await call('tutoringApprove', { ...match, token: owner });
  assert.equal((await call('tutoringDashboard', student)).records.find(r => r.id === ids.pending).status, 'approved');
});

test('participants submit private post-session forms through HTTP without awarding attendance', async t => {
  const { preview, call, rpc, login } = await setup(t, { seedDemo:true });
  const student = await login(IDENTITIES.student), tutor = await login(IDENTITIES.tutor);
  const owner = await login(IDENTITIES.owner), viewer = await login(IDENTITIES.viewer);
  const id = preview.state.ids.attendance;
  const answer = { token:student, id, attended:true, minutes:20, rating:5, covered:'Practiced tracing loops.', notes:'Private student comment.' };
  const beforeMail = preview.snapshot().mail.length;
  assert.equal((await call('tutoringSubmitFeedback', answer)).saved, true);
  assert.equal((await call('tutoringSubmitFeedback', answer)).saved, true);
  assert.equal((await rpc('tutoringSubmitFeedback', { ...answer, token:owner })).ok, false);
  let session = (await call('tutoringDashboard', tutor)).records.find(r => r.id === id);
  assert.equal(session.feedback.status, 'waiting');
  assert.equal(session.feedback.mine, null);
  assert.doesNotMatch(JSON.stringify(session.feedback), /Private student comment|Practiced tracing loops/);
  await call('tutoringSubmitFeedback', { ...answer, token:tutor, rating:4, notes:'Private tutor comment.' });
  session = (await call('tutoringDashboard', owner)).records.find(r => r.id === id);
  assert.equal(session.feedback.status, 'confirmed');
  assert.equal(session.feedback.reports.length, 2);
  assert.equal(session.status, 'approved');
  assert.equal(session.hours, undefined);
  assert.equal(preview.snapshot().mail.length, beforeMail);
  const visible = (await call('tutoringDashboard', viewer)).records.find(r => r.id === id);
  assert.equal(visible.feedback.status, 'confirmed');
  assert.equal(visible.feedback.reports, undefined);
  await call('tutoringClose', owner, id, 'complete', { minutes:20 });
  assert.equal((await call('tutoringDashboard', student)).records.find(r => r.id === id).hours, 1/3);
});

test('clock advance expires actual authentication and reset restores clean mock fixtures', async t => {
  const { preview, call, rpc, post, login } = await setup(t, { seedDemo:true });
  const token = await login(IDENTITIES.owner), before = preview.state.ids.completed;
  const seededFiles = preview.snapshot().files.length;
  await call('presentationReviewQueue', token);
  assert.equal((await post('/__mock/advance', { minutes: 61 })).ok, true);
  assert.equal((await rpc('presentationReviewQueue', token)).ok, false);
  assert.equal((await post('/__mock/reset', {})).ok, true);
  assert.equal(preview.snapshot().now, NOW); assert.notEqual(preview.state.ids.completed, before);
  assert.equal(preview.snapshot().mail.filter(m => m.subject === 'CS Wednesday: your reflection and slides').length, 0);
  assert.equal(preview.snapshot().files.length, seededFiles);
});

test('populated demo offers matchable and unmatched requests, history, and private review examples', async t => {
  const { preview, call, login } = await setup(t, { seedDemo:true });
  const owner = await login(IDENTITIES.owner), ids = preview.state.ids;
  const records = (await call('tutoringDashboard', owner)).records;
  const tutors = records.filter(row => row.kind === 'tutor' && row.status === 'active');
  assert.equal(tutors.length, 4);
  assert.deepEqual([...new Set(tutors.flatMap(row => row.courses))].sort(),
    ['AP Computer Science A', 'AP Computer Science Principles', 'Application Development', 'Intro to Programming']);
  const pending = records.filter(row => row.status === 'pending');
  assert.equal(pending.length, 5);
  function canMatch(request) {
    return tutors.some(tutor => tutor.email !== request.email && tutor.courses.includes(request.course) &&
      tutor.availability.some(slot => request.availability.includes(slot)));
  }
  assert.equal(canMatch(records.find(row => row.id === ids.unmatchedPending)), false);
  assert.equal(canMatch(records.find(row => row.id === ids.appPending)), true);
  const principlesRequest = records.find(row => row.id === ids.principlesPending);
  const appRequest = records.find(row => row.id === ids.appPending);
  assert.deepEqual(principlesRequest.requestedDates, ['2026-12-15', '2026-12-17']);
  assert.deepEqual(appRequest.requestedDates, ['2026-12-11', '2026-12-16', '2026-12-18']);
  assert.equal(principlesRequest.requestedDate, principlesRequest.requestedDates[0]);
  assert.equal(appRequest.requestedDate, appRequest.requestedDates[0]);
  assert.equal(records.find(row => row.id === ids.historyCompleted).actualMinutes, 20);
  assert.equal(records.find(row => row.id === ids.historyMissed).hours, 0);
  assert.equal(records.find(row => row.id === ids.historyCancelled).status, 'cancelled');
  assert.equal(records.find(row => row.id === ids.attendance).status, 'approved');
  for (const id of [ids.principlesUpcoming, ids.appUpcoming]) {
    const session = records.find(row => row.id === id);
    assert.equal(session.status, 'approved');
    assert.equal(session.inviteStatus, 'sent');
    assert.equal(session.room || '', '');
  }
  const queue = await call('presentationReviewQueue', owner);
  assert.equal(queue.find(row => row.id === ids.publishedDeck).status, 'published');
  assert.equal(queue.find(row => row.id === ids.pendingDeck).status, 'pending_review');
  assert.equal(queue.find(row => row.id === ids.revisionDeck).status, 'needs_changes');
  assert.deepEqual((await call('publishedPresentations')).map(row => row.id), [ids.publishedDeck]);
  for (const id of [ids.pendingDeck, ids.revisionDeck]) {
    const deck = queue.find(row => row.id === id);
    assert.equal(preview.snapshot().files.find(file => file.url === deck.previewUrl).access, 'PRIVATE');
  }
  const history = (await call('tutoringDashboard', await login(IDENTITIES.historyStudent))).records;
  assert.deepEqual(history.map(row => row.status).sort(), ['cancelled', 'completed', 'not-attended']);
  const revision = await call('feedbackDashboard', await login(IDENTITIES.archivePresenter));
  assert.ok(revision.bookings.some(row => row.id === ids.revisionBooking));
  const availability = await call('getAvailability');
  assert.equal(availability.slots.find(row => row.date === '2027-01-06').status, 'pending');
  assert.equal(availability.slots.find(row => row.date === '2027-01-13').status, 'booked');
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
