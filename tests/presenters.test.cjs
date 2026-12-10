const { test } = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/booking-harness.cjs');

const first = { name: 'Test Presenter', email: 'hcps-test@henricostudents.org' };
const second = { name: 'Partner Two', email: 'hcps-partner@henricostudents.org' };
const third = { name: 'Partner Three', email: 'hcps-third@henricostudents.org' };
const messages = (h, subject) => h.mail.map((args) => args[0]).filter((mail) => mail.subject?.includes(subject));
function group(h, people = [first, second], date) {
  return { ...h.input(h.login(), date), presenters: people };
}
function edit(h, record, people) {
  return h.c.organizerEditBooking({
    token: h.owner(), id: record.id, presenters: people,
    topic: record.topic, activity: record.activity, details: record.details
  });
}

test('group signup requires one school email per presenter and the verified submitter', () => {
  const h = harness(), input = group(h);
  for (const people of [[], [second], [first, { name: 'Missing email' }],
    [first, { ...second, email: 'partner@gmail.com' }],
    [first, { ...second, email: first.email.toUpperCase() }],
    [first, { ...second, name: '' }], [first, second, third, { name: 'Fourth', email: 'fourth@henricostudents.org' }]]) {
    assert.throws(() => h.c.bookSlot({ ...input, presenters: people }));
  }
  assert.equal(h.props.has('booking:' + input.date), false);
  const result = h.c.bookSlot({ ...input, presenters: [first, { ...second, email: '  HCPS-PARTNER@henricostudents.org ' }, third] });
  const record = h.c.bookingById_(result.id);
  assert.deepEqual(JSON.parse(JSON.stringify(record.presenters)), [first, second, third]);
  assert.equal(record.name, 'Test Presenter, Partner Two, Partner Three');
  assert.equal(record.email, first.email);
});

test('each presenter receives approval and invitation while public availability has no student email', () => {
  const h = harness(), input = group(h, [first, second, third]);
  const result = h.c.bookSlot(input);
  assert.equal(messages(h, 'Request submitted').length, 1);
  assert.equal(h.invites.size, 0);
  h.c.organizerApproveBooking(h.owner(), result.id);
  const approvals = messages(h, 'Request approved');
  assert.deepEqual(approvals.map((mail) => mail.to).sort(), [first.email, second.email, third.email].sort());
  assert(approvals.find((mail) => mail.to === second.email).body.startsWith('Dear Partner Two,'));
  const invitation = [...h.invites.values()][0];
  assert.deepEqual(Array.from(invitation.attendees, (person) => person.email).sort(), [first.email, second.email, third.email].sort());
  assert.equal(invitation.guestsCanSeeOtherGuests, false);
  const publicData = JSON.stringify(h.c.getAvailability());
  for (const person of [first, second, third]) assert(!publicData.includes(person.email));
  h.c.organizerApproveBooking(h.owner(), result.id);
  h.c.notificationsTick_();
  assert.equal(messages(h, 'Request approved').length, 3);
  assert.equal(h.invites.size, 1);
});

test('co-presenters can read their booking but unrelated students cannot', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  const partner = h.login(second.email), stranger = h.login('stranger@henricostudents.org');
  assert.equal(h.c.myBookings(partner)[0].id, result.id);
  assert.equal(h.c.myBookings(stranger).length, 0);
  assert.throws(() => h.c.organizerEditBooking({ token: partner, id: result.id }), /permission|organizer/i);
  assert.throws(() => h.c.cancelBooking(partner, result.id), /cannot cancel/);
});

test('group emails continue after a single ambiguous approval send without repeating that recipient', () => {
  const h = harness(), result = h.c.bookSlot(group(h, [first, second, third]));
  const send = h.c.MailApp.sendEmail;
  h.c.MailApp.sendEmail = (...args) => {
    send(...args);
    if (args[0]?.subject?.includes('Request approved') && args[0].to === second.email) throw Error('Reply lost');
  };
  h.c.organizerApproveBooking(h.owner(), result.id);
  assert.equal(messages(h, 'Request approved').length, 3);
  const job = JSON.parse(h.props.get('confirmation:' + result.id));
  assert.equal(job.status, 'unknown');
  assert.equal(job.recipients[second.email], 'unknown');
  assert.equal(job.recipients[third.email], 'sent');
  h.c.MailApp.sendEmail = send;
  h.c.notificationsTick_();
  assert.equal(messages(h, 'Request approved').length, 3);
});

test('quota interruption resumes only the remaining approval recipients', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  const owner = h.owner();
  let quota = 1;
  const send = h.c.MailApp.sendEmail;
  h.c.MailApp.getRemainingDailyQuota = () => quota;
  h.c.MailApp.sendEmail = (...args) => { send(...args); quota--; };
  h.c.organizerApproveBooking(owner, result.id);
  assert.equal(messages(h, 'Request approved').length, 1);
  quota = 10;
  h.c.notificationsTick_();
  assert.deepEqual(messages(h, 'Request approved').map((mail) => mail.to), [first.email, second.email]);
});

test('editing an approved group replaces invite guests and confirms only newly added presenters', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  h.c.organizerApproveBooking(h.owner(), result.id);
  const record = h.c.bookingById_(result.id);
  edit(h, record, [first, third]);
  const invitation = [...h.invites.values()][0];
  assert.deepEqual(Array.from(invitation.attendees, (person) => person.email), [first.email, third.email]);
  assert.equal(messages(h, 'Request approved').filter((mail) => mail.to === first.email).length, 1);
  assert.equal(messages(h, 'Request approved').filter((mail) => mail.to === third.email).length, 1);
  assert.equal(h.c.myBookings(h.login(second.email)).length, 0);
  assert.equal(h.c.myBookings(h.login(third.email))[0].id, result.id);
  edit(h, record, [first, third]);
  assert.equal(h.inviteCalls.filter((call) => call.type === 'patch').length, 1);
  assert.equal(messages(h, 'Request approved').length, 3);
});

test('pending approval jobs never email a presenter removed before successful delivery', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  h.setInviteFailure(true);
  h.c.organizerApproveBooking(h.owner(), result.id);
  edit(h, h.c.bookingById_(result.id), [first, third]);
  assert.equal(messages(h, 'Request approved').length, 0);
  h.setInviteFailure(false);
  h.c.notificationsTick_();
  assert.deepEqual(messages(h, 'Request approved').map((mail) => mail.to), [first.email, third.email]);
});

test('each group presenter receives reminders once and removed presenters stop receiving them', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  h.c.organizerApproveBooking(h.owner(), result.id);
  h.setTime('2026-09-29T15:40:00Z');
  h.c.notificationsTick_();
  h.c.notificationsTick_();
  assert.deepEqual(messages(h, 'tomorrow').map((mail) => mail.to), [first.email, second.email]);
  edit(h, h.c.bookingById_(result.id), [first, third]);
  h.setTime('2026-09-30T14:40:00Z');
  h.c.notificationsTick_();
  h.c.notificationsTick_();
  assert.deepEqual(messages(h, 'in about an hour').map((mail) => mail.to), [first.email, third.email]);
});

test('legacy bookings keep their one known contact and do not fabricate group email addresses', () => {
  const h = harness(), result = h.c.bookSlot(group(h));
  const record = h.c.bookingById_(result.id);
  delete record.presenters;
  record.name = 'Old Presenter and Partner';
  h.c.save_(record);
  assert.deepEqual(Array.from(h.c.presenterEmails_(record)), [first.email]);
  assert.equal(h.c.isPresenter_(record, second.email), false);
  assert.equal(h.c.presenters_(record)[0].name, record.name);
  h.c.organizerApproveBooking(h.owner(), result.id);
  assert.deepEqual(messages(h, 'Request approved').map((mail) => mail.to), [first.email]);
});

test('a co-presenter cannot bypass the two upcoming session limit by changing submitters', () => {
  const h = harness(), token = h.login();
  for (const date of ['2026-09-30', '2026-10-07'])
    h.c.bookSlot({ ...h.input(token, date), presenters: [first, second] });
  const partner = h.login(second.email);
  assert.throws(() => h.c.bookSlot({ ...h.input(partner, '2026-10-14'), presenters: [second, third] }), /two upcoming sessions/);
});

test('a reminder send with an uncertain response does not resend that presenter or block the others', () => {
  const h = harness(), result = h.c.bookSlot(group(h, [first, second, third]));
  h.c.organizerApproveBooking(h.owner(), result.id);
  const send = h.c.MailApp.sendEmail;
  h.c.MailApp.sendEmail = (...args) => {
    send(...args);
    if (args[0]?.subject?.includes('Reminder:') && args[0].to === first.email) throw Error('Lost reply');
  };
  h.setTime('2026-09-29T15:40:00Z');
  h.c.notificationsTick_();
  h.c.notificationsTick_();
  assert.deepEqual(messages(h, 'tomorrow').map((mail) => mail.to), [first.email, second.email, third.email]);
  const job = JSON.parse(h.props.get('reminder:' + result.id + ':24'));
  assert.equal(job.recipients[first.email], 'unknown');
  assert.equal(job.recipients[second.email], 'sent');
});

test('web app routes only recognized views, including reflection, archive, and reminder pages', () => {
  const h = harness();
  h.c.HtmlService = {
    XFrameOptionsMode: { ALLOWALL: 'allow' },
    createHtmlOutputFromFile(file) {
      return { file, setTitle(title) { this.title = title; return this; }, setXFrameOptionsMode() { return this; }, addMetaTag() { return this; } };
    }
  };
  for (const [view, file] of Object.entries({ tutoring: 'TutoringPage', calendar: 'Calendar', feedback: 'FeedbackPage', archive: 'Archive', reminder: 'SchoologyReminder' }))
    assert.equal(h.c.doGet({ parameter: { view } }).file, file);
  for (const view of ['', 'not-found', '__proto__', 'constructor', 'toString'])
    assert.equal(h.c.doGet({ parameter: { view } }).file, 'Widget');
});
