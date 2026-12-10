const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const harness = require('./helpers/booking-harness.cjs');
const STUDENT = 'student@henricostudents.org', TUTOR = 'tutor@henricostudents.org';
const plain = value => JSON.parse(JSON.stringify(value));

function setup() {
  const h = harness();
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../booking/Tutoring.gs'), 'utf8'), h.c);
  const availability = ['3:0'];
  const tutor = h.c.tutoringSubmit({ token: h.login(TUTOR), requestId: crypto.randomUUID(),
    kind: 'tutor', name: 'Tutor', courses: ['AP Computer Science A'], completed: true, availability });
  const request = h.c.tutoringSubmit({ token: h.login(STUDENT), requestId: crypto.randomUUID(),
    kind: 'request', name: 'Student', course: 'AP Computer Science A', details: 'Review arrays',
    date: '2026-10-07', availability });
  h.c.tutoringApprove({ token: h.owner(), id: request.id, tutorId: tutor.id, date: '2026-10-07',
    period: '0', start: '11:55', end: '12:25', schoolDayConfirmed: true });
  h.setTime('2026-10-07T16:25:00Z');
  h.student = h.login(STUDENT); h.tutor = h.login(TUTOR); h.owner();
  h.id = request.id; h.tutorId = tutor.id;
  h.answer = (token = h.student) => ({ token, id: h.id, attended: true, minutes: 20,
    rating: 4, covered: 'Array traversal\r\nLoop boundaries', notes: 'Useful practice.' });
  h.feedback = token => h.c.tutoringDashboard(token).records.find(r => r.id === h.id).feedback;
  h.mail.length = 0;
  return h;
}

test('each participant submits one private form without changing attendance, messages or calendar', () => {
  const h = setup(), session = h.props.get('tutoring:' + h.id), invitations = JSON.stringify([...h.invites]);
  const calls = h.inviteCalls.length;
  assert.equal(h.c.tutoringSubmitFeedback(h.answer()).saved, true);
  assert.equal(h.c.tutoringSubmitFeedback(h.answer(h.tutor)).saved, true);
  assert.equal(h.props.get('tutoring:' + h.id), session);
  assert.equal(JSON.stringify([...h.invites]), invitations);
  assert.equal(h.inviteCalls.length, calls);
  assert.equal(h.mail.length, 0);
  assert.equal(h.feedback(h.student).status, 'confirmed');
  assert.equal(h.feedback(h.student).mine.role, 'student');
  assert.equal(h.feedback(h.tutor).mine.role, 'tutor');
  assert.equal(h.feedback(h.tutor).mine.covered, 'Array traversal\nLoop boundaries');
  assert.equal(h.feedback(h.student).mine.token, undefined);
  assert.equal(h.feedback(h.student).mine.email, undefined);
  assert.equal(h.c.tutoringRead_(h.id).actualMinutes, undefined);
  assert.equal(h.c.tutoringRead_(h.id).status, 'approved');
});

test('participants see their own answers only; owner and managers can review both', () => {
  const h = setup();
  h.c.tutoringSubmitFeedback({ ...h.answer(), notes: 'Private student comment' });
  h.c.tutoringSubmitFeedback({ ...h.answer(h.tutor), notes: 'Private tutor comment' });
  const student = h.feedback(h.student), tutor = h.feedback(h.tutor);
  assert.equal(student.studentSubmitted, true); assert.equal(student.tutorSubmitted, true);
  assert.equal(student.reports, undefined); assert.equal(tutor.reports, undefined);
  assert.doesNotMatch(JSON.stringify(student), /Private tutor comment/);
  assert.doesNotMatch(JSON.stringify(tutor), /Private student comment/);
  const manager = h.login('manager@henricostudents.org'), viewer = h.login('viewer@henricostudents.org');
  h.props.set('dashboard-access:manager@henricostudents.org', JSON.stringify({ role: 'manager' }));
  h.props.set('dashboard-access:viewer@henricostudents.org', JSON.stringify({ role: 'viewer' }));
  for (const token of [h.owner(), manager]) {
    const result = h.feedback(token);
    assert.equal(result.mine, null); assert.equal(result.reports.length, 2);
    assert.deepEqual(plain(result.reports.map(r => r.role)), ['student', 'tutor']);
  }
  assert.equal(h.feedback(viewer).reports, undefined);
  assert.equal(h.feedback(viewer).mine, null);
  assert.doesNotMatch(JSON.stringify(h.feedback(viewer)), /Private .* comment/);
  h.props.delete('dashboard-access:manager@henricostudents.org');
  assert.equal(h.c.tutoringDashboard(manager).records.length, 0);
});

test('no report, waiting, matching, and conflicting participant confirmations have distinct statuses', () => {
  for (const variant of ['same', 'minutes', 'attendance']) {
    const h = setup();
    assert.deepEqual(plain(h.feedback(h.student)), { mine: null, studentSubmitted: false, tutorSubmitted: false, status: 'none' });
    h.c.tutoringSubmitFeedback(h.answer());
    assert.equal(h.feedback(h.tutor).status, 'waiting');
    assert.equal(h.feedback(h.tutor).mine, null);
    const partner = { ...h.answer(h.tutor), rating: 2, covered: 'Different summary' };
    if (variant === 'minutes') partner.minutes = 25;
    if (variant === 'attendance') Object.assign(partner, { attended: false, minutes: 0, rating: null, covered: '' });
    h.c.tutoringSubmitFeedback(partner);
    assert.equal(h.feedback(h.student).status, variant === 'same' ? 'confirmed' : 'disputed');
  }
});

test('both participants can report a missed session without creating service time', () => {
  const h = setup();
  for (const token of [h.student, h.tutor])
    h.c.tutoringSubmitFeedback({ token, id: h.id, attended: false, minutes: 0, notes: 'Could not meet' });
  assert.equal(h.feedback(h.student).status, 'confirmed');
  assert.equal(h.feedback(h.student).mine.rating, null);
  assert.equal(h.feedback(h.student).mine.covered, '');
  assert.equal(h.c.tutoringRead_(h.id).hours, undefined);
});

test('only the assigned student and tutor can submit even when a caller is an officer', () => {
  const h = setup(), outsider = h.login('outsider@henricostudents.org');
  h.props.set('dashboard-access:outsider@henricostudents.org', JSON.stringify({ role: 'manager' }));
  for (const token of [outsider, h.owner()])
    assert.throws(() => h.c.tutoringSubmitFeedback({ ...h.answer(token), role: 'student', email: STUDENT }), /not available/);
  assert.equal([...h.props.keys()].filter(key => key.startsWith('tutoring-feedback:')).length, 0);
  assert.equal(h.feedback(h.student).status, 'none');
});

test('cancelled, pending, missing and tutor registration records cannot accept reports', () => {
  for (const status of ['cancelled', 'pending', 'missing', 'tutor']) {
    const h = setup(); let id = h.id;
    if (status === 'missing') h.props.delete('tutoring:' + h.id);
    else if (status === 'tutor') id = h.tutorId;
    else h.c.tutoringSave_({ ...h.c.tutoringRead_(h.id), status });
    assert.throws(() => h.c.tutoringSubmitFeedback({ ...h.answer(h.tutor), id }), /not available/);
    assert.equal([...h.props.keys()].filter(key => key.startsWith('tutoring-feedback:')).length, 0);
  }
});

test('forms open exactly at session end in summer and winter Eastern time', () => {
  for (const [date, before, after] of [['2026-10-07', '2026-10-07T16:24:59Z', '2026-10-07T16:25:00Z'],
    ['2026-12-09', '2026-12-09T17:24:59Z', '2026-12-09T17:25:00Z']]) {
    const h = setup(); h.c.tutoringSave_({ ...h.c.tutoringRead_(h.id), date });
    h.setTime(before); const token = h.login(STUDENT);
    assert.throws(() => h.c.tutoringSubmitFeedback(h.answer(token)), /after the session ends/);
    h.setTime(after);
    assert.equal(h.c.tutoringSubmitFeedback(h.answer(token)).saved, true);
  }
});

test('an officer-recorded attendance outcome does not prevent late participant feedback or get overwritten', () => {
  for (const action of ['complete', 'not-attended']) {
    const h = setup(); h.c.tutoringClose(h.owner(), h.id, action, { minutes: 15 });
    const record = h.props.get('tutoring:' + h.id); h.mail.length = 0;
    h.c.tutoringSubmitFeedback(h.answer());
    assert.equal(h.props.get('tutoring:' + h.id), record);
    assert.equal(h.mail.length, 0);
  }
});

test('identical lost-response retries succeed once and altered reports cannot overwrite a saved response', () => {
  const h = setup(), answer = h.answer();
  const originalSet = h.props.set.bind(h.props); let fail = true;
  h.props.set = (key, value) => { originalSet(key, value); if (key.startsWith('tutoring-feedback:') && fail) { fail = false; throw Error('Response lost'); } return h.props; };
  assert.throws(() => h.c.tutoringSubmitFeedback(answer), /Response lost/);
  const saved = h.props.get('tutoring-feedback:' + h.id + ':student');
  assert.equal(h.c.tutoringSubmitFeedback(answer).saved, true);
  assert.equal(h.props.get('tutoring-feedback:' + h.id + ':student'), saved);
  assert.throws(() => h.c.tutoringSubmitFeedback({ ...answer, minutes: 21 }), /already submitted/);
  assert.throws(() => h.c.tutoringSubmitFeedback({ ...answer, notes: 'Changed comment' }), /already submitted/);
});

test('expired sessions and busy locks cannot submit or replay reports', () => {
  const h = setup(), input = h.answer();
  h.setLock(true);
  assert.throws(() => h.c.tutoringSubmitFeedback(input), /being processed/);
  h.setLock(false); h.c.tutoringSubmitFeedback(input);
  h.cache.delete('auth:' + h.c.digest_(input.token));
  assert.throws(() => h.c.tutoringSubmitFeedback(input), /expired/);
  assert.throws(() => h.c.tutoringDashboard(input.token), /expired/);
});

test('duration, attendance, rating and bounded text are validated before saving', () => {
  const invalid = [{ attended: 'yes' }, { attended: null }, { minutes: 0 }, { minutes: -1 }, { minutes: 31 },
    { minutes: 1.5 }, { minutes: '20' }, { minutes: NaN }, { minutes: Infinity }, { rating: 0 }, { rating: 6 },
    { rating: 2.5 }, { rating: '4' }, { rating: NaN }, { covered: '' }, { covered: 'a'.repeat(501) },
    { covered: '<script>' }, { covered: {} }, { notes: 'a'.repeat(501) }, { notes: '<private>' }, { notes: {} },
    { attended: false, minutes: 5, rating: null, covered: '' }, { attended: false, minutes: 0 }];
  const h = setup();
  for (const patch of invalid) assert.throws(() => h.c.tutoringSubmitFeedback({ ...h.answer(), ...patch }), undefined, JSON.stringify(patch));
  assert.equal([...h.props.keys()].filter(key => key.startsWith('tutoring-feedback:')).length, 0);
  assert.equal(h.c.tutoringSubmitFeedback({ ...h.answer(), minutes: 30, rating: 5, covered: '界'.repeat(500), notes: '界'.repeat(500) }).saved, true);
});

test('reports use their own bounded storage and failed storage leaves no submitted result', () => {
  const h = setup(), record = h.props.get('tutoring:' + h.id);
  h.props.set('unrelated-storage', 'a'.repeat(150000));
  assert.throws(() => h.c.tutoringSubmitFeedback(h.answer()), /storage is nearly full/);
  assert.equal(h.feedback(h.student).mine, null);
  h.props.delete('unrelated-storage');
  const originalSet = h.props.set.bind(h.props);
  h.props.set = (key, value) => { if (key.startsWith('tutoring-feedback:')) throw Error('Storage offline'); return originalSet(key, value); };
  assert.throws(() => h.c.tutoringSubmitFeedback(h.answer()), /Storage offline/);
  assert.equal(h.feedback(h.student).mine, null);
  h.props.set = originalSet;
  assert.equal(h.c.tutoringSubmitFeedback(h.answer()).saved, true);
  assert.equal(h.props.get('tutoring:' + h.id), record);
  assert.equal(h.c.tutoringRecords_().length, 2, 'private responses must not become tutoring sessions');
});

test('changing the assigned participant cannot expose or replace the previous person private response', () => {
  const h = setup(); h.c.tutoringSubmitFeedback(h.answer());
  const replacement = 'replacement@henricostudents.org', token = h.login(replacement);
  h.c.tutoringSave_({ ...h.c.tutoringRead_(h.id), email: replacement });
  assert.equal(h.feedback(token).mine, null);
  assert.equal(h.feedback(h.owner()).reports.length, 0);
  assert.equal(h.c.tutoringDashboard(h.student).records.length, 0);
  assert.throws(() => h.c.tutoringSubmitFeedback(h.answer(token)), /already submitted/);
});
