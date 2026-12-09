const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const harness = require('./helpers/booking-harness.cjs');
const { installMockServices, pdfFixture, pptxFixture, zipStore } = require('./helpers/mock-services.cjs');

const A = 'presenter-a@henricostudents.org', B = 'presenter-b@henricostudents.org';
function upload(bytes = pdfFixture(), name = 'slides.pdf', mimeType = 'application/pdf') {
  return { name, mimeType, base64: bytes.toString('base64') };
}
function setup() {
  const h = harness(), drive = installMockServices(h);
  for (const file of ['Feedback.gs', 'SchoolSetup.gs'])
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../booking', file), 'utf8'), h.c);
  // Feedback uses the presenter module's small read contract; legacy fallback is intentional.
  if (!h.c.presenters_) {
    h.c.presenters_ = r => r.presenters || [{ name: r.name, email: r.email }];
    h.c.presenterEmails_ = r => h.c.presenters_(r).map(p => p.email);
    h.c.isPresenter_ = (r, email) => h.c.presenterEmails_(r).includes(email);
  }
  h.setTime('2026-09-30T17:00:00Z');
  h.c.setupPresentationFeedback();
  const booking = {
    id: 'mock-approved-presentation', date: '2026-09-30', status: 'booked',
    name: 'Mock Presenter A, Mock Presenter B', email: A, topic: 'Mock computing topic',
    presenters: [{ name: 'Mock Presenter A', email: A }, { name: 'Mock Presenter B', email: B }],
    createdAt: '2026-09-24T16:00:00Z', approvedAt: '2026-09-25T16:00:00Z'
  };
  h.c.save_(booking);
  const a = h.login(A), b = h.login(B);
  const outsider = h.login('outsider@henricostudents.org');
  const manager = h.login('manager@henricostudents.org');
  h.props.set('dashboard-access:manager@henricostudents.org', JSON.stringify({ role: 'manager' }));
  function answer(token = a) {
    return { token, bookingId: booking.id, requestId: crypto.randomUUID(), rating: 4,
      wentWell: 'The examples helped.\nEveryone joined the activity.', improveNextTime: 'Allow more time for questions.',
      preparationHours: 2.5, learned: 'How a tree is traversed.', cow: 'not_applicable', file: upload() };
  }
  return Object.assign(h, { drive, booking, a, b, outsider, manager, answer });
}
function deck(h) {
  h.c.submitPresentationFeedback(h.answer());
  return h.c.presentationReviewQueue(h.owner())[0];
}
function approve(h, entry) {
  return h.c.reviewPresentation({ token: h.owner(), id: entry.id, revision: entry.revision,
    decision: 'approved', notes: 'Reviewed every slide. Appropriate for the school archive.' });
}

test('each presenter sees only their own reflection and the group slide status', () => {
  const h = setup();
  assert.equal(h.c.feedbackDashboard(h.a).bookings.length, 1);
  assert.equal(h.c.feedbackDashboard(h.b).bookings.length, 1);
  assert.equal(h.c.feedbackDashboard(h.outsider).bookings.length, 0);
  assert.equal(h.c.feedbackDashboard(h.owner()).bookings.length, 1);
  assert.equal(h.c.feedbackDashboard(h.owner()).bookings[0].canSubmit, false);
  const result = h.c.submitPresentationFeedback(h.answer());
  assert.equal(result.saved, true);
  const second = h.c.feedbackDashboard(h.b).bookings[0];
  assert.equal(second.feedback, null);
  assert.equal(second.hasSlides, true);
  assert.equal(JSON.stringify(second).includes('The examples helped'), false);
  assert.equal(JSON.stringify(second).includes(A), false);
  const answerB = h.answer(h.b); delete answerB.file;
  assert.equal(h.c.submitPresentationFeedback(answerB).saved, true);
  assert.equal(h.drive.files.size, 1);
  assert.equal(h.c.presenterFeedbackForOwner(h.owner(), h.booking.id).length, 2);
});

test('unrelated students and managers cannot read reflections or publish', () => {
  const h = setup(), entry = deck(h);
  for (const token of [h.a, h.b, h.outsider, h.manager]) {
    assert.throws(() => h.c.presentationReviewQueue(token), /Only Shlok/);
    assert.throws(() => h.c.presenterFeedbackForOwner(token, h.booking.id), /Only Shlok/);
    assert.throws(() => h.c.feedbackDeliveryStatus(token), /Only Shlok/);
    assert.throws(() => h.c.reviewPresentation({ token, id: entry.id, revision: entry.revision, decision: 'approved', notes: 'Looks fine' }), /Only Shlok/);
    assert.throws(() => h.c.publishPresentation(token, entry.id, entry.revision), /Only Shlok/);
    assert.throws(() => h.c.unpublishPresentation(token, entry.id), /Only Shlok/);
  }
  assert.throws(() => h.c.submitPresentationFeedback(h.answer(h.outsider)), /not available/);
  assert.throws(() => h.c.ownerUploadPresentation({ token: h.manager, bookingId: h.booking.id, requestId: crypto.randomUUID(), file: upload() }), /Only Shlok/);
});

test('future, cancelled, and closed presentations cannot collect feedback', () => {
  const h = setup();
  h.setTime('2026-09-30T15:40:00Z');
  assert.throws(() => h.c.submitPresentationFeedback(h.answer()), /after your presentation/);
  h.setTime('2026-09-30T17:00:00Z');
  h.c.save_({ ...h.booking, status: 'cancelled' });
  assert.throws(() => h.c.submitPresentationFeedback(h.answer()), /not available/);
  h.c.save_(h.booking); h.props.set('DATE_OVERRIDES', JSON.stringify({ '2026-09-30': 'Closed' }));
  assert.throws(() => h.c.submitPresentationFeedback(h.answer()), /closed/);
  assert.equal(h.drive.files.size, 0);
});

test('answers and file types are validated before creating uploads', () => {
  const h = setup();
  for (const patch of [{ rating: 6 }, { rating: 1.5 }, { preparationHours: '' }, { preparationHours: Infinity },
    { preparationHours: -1 }, { preparationHours: 201 }, { cow: 'maybe' }, { learned: '' },
    { wentWell: '<script>bad</script>' }, { wentWell: '漢'.repeat(1200), learned: '漢'.repeat(1200), improveNextTime: '漢'.repeat(1200) }])
    assert.throws(() => h.c.submitPresentationFeedback({ ...h.answer(), ...patch }));
  for (const file of [upload(Buffer.from('not PDF')), upload(pdfFixture(), '../slides.pdf'),
    upload(pdfFixture(), 'slides.exe'), upload(pdfFixture(), 'slides.pdf', 'text/html'),
    { name: 'slides.pdf', base64: 'not_base64' }, upload(Buffer.alloc(10 * 1024 * 1024 + 1))])
    assert.throws(() => h.c.submitPresentationFeedback({ ...h.answer(), file }));
  assert.equal(h.drive.files.size, 0);
  assert.equal(h.c.feedbackRecords_('feedback:').length, 0);
});

test('real PDF and PPTX fixtures pass validation; renamed ZIP and macro package fail', () => {
  const h = setup();
  assert.equal(h.c.feedbackFile_(upload()).mimeType, 'application/pdf');
  const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  assert.equal(h.c.feedbackFile_(upload(pptxFixture(), 'slides.pptx', mime)).mimeType, mime);
  assert.throws(() => h.c.feedbackFile_(upload(zipStore({ 'hello.txt': 'hello' }), 'slides.pptx', mime)), /not another ZIP/);
  const bad = zipStore({ '[Content_Types].xml': '', 'ppt/presentation.xml': '', '_rels/.rels': '', 'ppt/vbaProject.bin': 'macro' });
  assert.throws(() => h.c.feedbackFile_(upload(bad, 'slides.pptx', mime)), /not supported/);
  assert.throws(() => h.c.feedbackFile_(upload(pdfFixture(), 'slides.ppt', 'application/vnd.ms-powerpoint')), /not a PowerPoint/);
});

test('submission retries do not duplicate reflections or files', () => {
  const h = setup(), input = h.answer();
  const result = h.c.submitPresentationFeedback(input);
  assert.deepEqual(h.c.submitPresentationFeedback(input), result);
  assert.equal(h.drive.files.size, 1);
  assert.equal(h.c.feedbackRecords_('feedback:').length, 1);
  assert.throws(() => h.c.submitPresentationFeedback({ ...input, learned: 'Different answer' }), /already been saved/);
  assert.throws(() => h.c.submitPresentationFeedback(h.answer()), /already submitted/);
});

test('lost Drive creation response is recovered by stable upload identity', () => {
  const h = setup(), folder = [...h.drive.folders.values()][0], create = folder.createFile.bind(folder);
  let fail = true;
  folder.createFile = (blob) => { const file = create(blob); if (fail) { fail = false; throw Error('Lost response'); } return file; };
  const input = h.answer();
  assert.throws(() => h.c.submitPresentationFeedback(input), /Lost response/);
  assert.equal(h.drive.files.size, 1);
  assert.equal(h.c.submitPresentationFeedback(input).saved, true);
  assert.equal(h.drive.files.size, 1);
});

test('a saved reflection survives an interrupted final receipt write', () => {
  const h = setup(), input = h.answer(), set = h.props.set.bind(h.props);
  let fail = true;
  h.props.set = (key, value) => { if (fail && key.startsWith('feedback-request:')) { fail = false; throw Error('Lost receipt'); } return set(key, value); };
  assert.throws(() => h.c.submitPresentationFeedback(input), /Lost receipt/);
  assert.equal(h.c.feedbackDashboard(h.a).bookings[0].feedback.rating, 4);
  assert.equal(h.c.submitPresentationFeedback(input).saved, true);
  assert.equal(h.drive.files.size, 1);
});

test('owner review is required and public archive never includes private reflections or email', () => {
  const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
  assert.equal(file.access, 'PRIVATE');
  assert.equal(h.c.publishedPresentations().length, 0);
  assert.throws(() => h.c.publishPresentation(h.owner(), entry.id, entry.revision), /Review the actual slides/);
  approve(h, entry);
  h.c.publishPresentation(h.owner(), entry.id, entry.revision);
  assert.equal(file.access, 'DOMAIN_WITH_LINK');
  const published = h.c.publishedPresentations();
  assert.equal(published.length, 1);
  for (const hidden of [A, B, 'The examples helped', 'sha256', 'reviewedBy', 'uploadedBy'])
    assert.equal(JSON.stringify(published).includes(hidden), false);
  h.c.publishPresentation(h.owner(), entry.id, entry.revision);
  assert.equal(h.c.publishedPresentations().length, 1);
});

test('published PDF and PowerPoint decks use canonical embedded Drive previews without changing school sharing', () => {
  for (const [bytes, name, mime] of [
    [pdfFixture(), 'slides.pdf', 'application/pdf'],
    [pptxFixture(), 'slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ]) {
    const h = setup();
    const entry = h.c.ownerUploadPresentation({ token: h.owner(), bookingId: h.booking.id,
      requestId: crypto.randomUUID(), file: upload(bytes, name, mime) });
    const file = [...h.drive.files.values()][0];
    file.resourceKey = '0-test_resource-key';
    assert.equal(h.c.publishedPresentations().length, 0);
    approve(h, entry); h.c.publishPresentation(h.owner(), entry.id, entry.revision);
    const published = h.c.publishedPresentations()[0];
    assert.equal(published.embedUrl, 'https://drive.google.com/file/d/' + file.id + '/preview?resourcekey=0-test_resource-key');
    assert.equal(published.mimeType, mime);
    assert.equal(file.access, 'DOMAIN_WITH_LINK');
    assert.equal(published.uploadedBy, undefined);
    file.resourceKey = null;
    assert.equal(h.c.publishedPresentations()[0].embedUrl, 'https://drive.google.com/file/d/' + file.id + '/preview');
    h.c.unpublishPresentation(h.owner(), entry.id);
    assert.equal(h.c.publishedPresentations().length, 0);
    assert.equal(file.access, 'PRIVATE');
  }
});

test('embedded preview URLs reject malformed Drive identifiers or resource keys', () => {
  const h = setup();
  assert.throws(() => h.c.feedbackEmbedUrl_({ getId: () => '../outside' }), /valid Drive preview/);
  assert.throws(() => h.c.feedbackEmbedUrl_({ getId: () => 'valid-id', getResourceKey: () => 'bad&url=outside' }), /valid Drive preview/);
  assert.equal(h.c.feedbackEmbedUrl_({ getId: () => 'legacy-file-id' }), 'https://drive.google.com/file/d/legacy-file-id/preview');
});

test('changes to reviewed bytes or session metadata prevent publication', () => {
  const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
  approve(h, entry);
  const bytes = file.bytes; file.bytes = Buffer.from('changed');
  assert.throws(() => h.c.publishPresentation(h.owner(), entry.id, entry.revision), /file changed/);
  file.bytes = bytes;
  assert.throws(() => h.c.publishPresentation(h.owner(), entry.id, 'stale'), /upload changed/);
  h.c.save_({ ...h.booking, topic: 'Changed topic' });
  assert.throws(() => h.c.publishPresentation(h.owner(), entry.id, entry.revision), /session details changed/);
  assert.equal(file.access, 'PRIVATE');
});

test('corrected slides can be resubmitted after feedback without changing the reflection', () => {
  const h = setup(), original = deck(h);
  h.c.reviewPresentation({ token: h.owner(), id: original.id, revision: original.revision, decision: 'needs_changes', notes: 'Remove personal contact information from slide two.' });
  assert.match(h.c.feedbackDashboard(h.a).bookings[0].slides[0].reviewNotes, /slide two/);
  const result = h.c.submitPresenterSlides({ token: h.a, bookingId: h.booking.id, requestId: crypto.randomUUID(), file: upload(pptxFixture(), 'updated.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation') });
  assert.equal(result.saved, true);
  assert.equal(h.c.presentationReviewQueue(h.owner()).length, 2);
  assert.equal(h.c.feedbackRecords_('feedback:').length, 1);
  assert.equal(h.c.feedbackDashboard(h.a).bookings[0].feedback.rating, 4);
});

test('owner may supply missing slides, but only one deck is published per session', () => {
  const h = setup(), first = h.c.ownerUploadPresentation({ token: h.owner(), bookingId: h.booking.id, requestId: crypto.randomUUID(), file: upload() });
  approve(h, first); h.c.publishPresentation(h.owner(), first.id, first.revision);
  const next = h.c.ownerUploadPresentation({ token: h.owner(), bookingId: h.booking.id, requestId: crypto.randomUUID(), file: upload() });
  approve(h, next);
  assert.throws(() => h.c.publishPresentation(h.owner(), next.id, next.revision), /already has a published deck/);
});

test('unpublish hides the row even if Drive revocation needs a retry', () => {
  const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
  approve(h, entry); h.c.publishPresentation(h.owner(), entry.id, entry.revision);
  const setSharing = file.setSharing.bind(file);
  file.setSharing = () => { throw Error('Drive offline'); };
  assert.throws(() => h.c.unpublishPresentation(h.owner(), entry.id), /Drive offline/);
  assert.equal(h.c.publishedPresentations().length, 0);
  assert.equal(h.c.presentationReviewQueue(h.owner())[0].status, 'unpublishing');
  file.setSharing = setSharing;
  h.c.unpublishPresentation(h.owner(), entry.id);
  assert.equal(file.access, 'PRIVATE');
});

test('unexpected explicit sharing blocks uploads and publication', () => {
  const h = setup(), folder = [...h.drive.folders.values()][0];
  folder.editors.push({ getEmail: () => B });
  assert.throws(() => h.c.submitPresentationFeedback(h.answer()), /folder must be private/);
  assert.equal(h.drive.files.size, 0);
  folder.editors = [];
  const entry = deck(h), file = [...h.drive.files.values()][0];
  file.viewers.push({ getEmail: () => B });
  assert.throws(() => approve(h, entry), /unexpected sharing/);
});

test('storage byte limits protect against multi-byte property overflow', () => {
  const h = setup();
  assert.throws(() => h.c.feedbackStore_('test', { value: '漢'.repeat(2800) }), /Storage is nearly full/);
  assert.equal(h.props.has('test'), false);
});

test('survey emails are opt-in and sent once to every presenter at or after 1pm Eastern', () => {
  const h = setup(); h.mail.length = 0;
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0);
  h.c.enablePresentationFeedback();
  h.setTime('2026-09-30T16:59:59Z'); h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0);
  h.setTime('2026-09-30T17:00:00Z'); h.c.runPresentationFeedback_();
  assert.deepEqual(h.mail.map(args => args[0].to).sort(), [A, B]);
  assert.match(h.mail[0][0].body, /csw-feedback\.html\?booking=mock-approved-presentation/);
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 2);
});

test('cancelled, closed, conflicting, or late-approved sessions do not send surveys', () => {
  for (const mode of ['cancelled', 'closed', 'conflict', 'late']) {
    const h = setup(); h.c.enablePresentationFeedback(); h.mail.length = 0;
    if (mode === 'cancelled') h.c.save_({ ...h.booking, status: 'cancelled' });
    if (mode === 'closed') h.props.set('DATE_OVERRIDES', JSON.stringify({ '2026-09-30': 'Closed' }));
    if (mode === 'late') h.c.save_({ ...h.booking, approvedAt: '2026-09-30T16:45:00Z' });
    if (mode === 'conflict') h.events.push({ start: new Date('2026-09-30T15:30:00Z'), end: new Date('2026-09-30T16:15:00Z'), getDescription: () => 'Unrelated event' });
    h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0, mode);
  }
});

test('no retroactive email after activation, and no next-day backfill', () => {
  const h = setup(); h.props.set('FEEDBACK_ENABLED', 'true'); h.props.set('FEEDBACK_START_DATE', '2026-10-01'); h.mail.length = 0;
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0);
  h.props.set('FEEDBACK_START_DATE', '2026-09-30'); h.setTime('2026-10-01T17:00:00Z');
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0);
  const status = h.c.feedbackDeliveryStatus(h.owner());
  assert.equal(status.filter(row => row.status === 'missed').length, 2);
});

test('quota-delayed mail retries safely, while ambiguous send outcomes require review', () => {
  const h = setup(); h.c.enablePresentationFeedback(); const owner = h.owner(); h.mail.length = 0;
  h.c.MailApp.getRemainingDailyQuota = () => 0;
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 0);
  assert.equal(h.c.feedbackDeliveryStatus(owner).filter(row => row.status === 'pending').length, 2);
  h.mail.length = 0; h.c.MailApp.getRemainingDailyQuota = () => 100;
  h.c.MailApp.sendEmail = (mail) => { h.mail.push([mail]); throw Error('Response lost after send'); };
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 2);
  h.c.runPresentationFeedback_(); assert.equal(h.mail.length, 2);
  assert.equal(h.c.feedbackDeliveryStatus(owner).filter(row => row.status === 'unknown').length, 2);
});

test('a presenter who already submitted receives no survey reminder', () => {
  const h = setup(); h.c.submitPresentationFeedback(h.answer()); h.c.enablePresentationFeedback(); h.mail.length = 0;
  h.c.runPresentationFeedback_(); assert.deepEqual(h.mail.map(args => args[0].to), [B]);
});

test('published files fail closed after content, session, or sharing changes', () => {
  for (const change of ['bytes', 'cancelled', 'topic', 'sharing', 'closed']) {
    const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
    approve(h, entry); h.c.publishPresentation(h.owner(), entry.id, entry.revision);
    if (change === 'bytes') file.bytes = Buffer.from('Unreviewed replacement');
    if (change === 'cancelled') h.c.save_({ ...h.booking, status: 'cancelled' });
    if (change === 'topic') h.c.save_({ ...h.booking, topic: 'Unreviewed topic' });
    if (change === 'sharing') file.access = 'ANYONE_WITH_LINK';
    if (change === 'closed') h.props.set('DATE_OVERRIDES', JSON.stringify({ '2026-09-30': 'Cancelled by school' }));
    assert.equal(h.c.publishedPresentations().length, 0, change);
    // Public reads hide unsafe entries but cannot mutate Drive access as an anonymous caller.
    assert.equal(file.access, change === 'sharing' ? 'ANYONE_WITH_LINK' : 'DOMAIN_WITH_LINK');
  }
});

test('one missing file does not break the public archive or owner recovery queue', () => {
  const h = setup(), entry = deck(h);
  approve(h, entry); h.c.publishPresentation(h.owner(), entry.id, entry.revision);
  const missing = [...h.drive.files.values()][0]; h.drive.files.delete(missing.id);
  const secondBooking = { ...h.booking, id: 'second-mock-presentation', date: '2026-09-23', topic: 'Other mock topic' };
  h.c.save_(secondBooking);
  const second = h.c.ownerUploadPresentation({ token: h.owner(), bookingId: secondBooking.id, requestId: crypto.randomUUID(), file: upload() });
  approve(h, second); h.c.publishPresentation(h.owner(), second.id, second.revision);
  assert.equal(h.c.publishedPresentations().length, 1);
  assert.equal(h.c.publishedPresentations()[0].id, second.id);
  const rows = h.c.presentationReviewQueue(h.owner());
  assert.equal(rows.length, 2);
  const recovery = rows.find(row => row.id === entry.id);
  assert.equal(recovery.unavailable, true);
  assert.equal(recovery.storedStatus, 'published');
  assert.equal(recovery.previewUrl, null);
  assert.match(recovery.integrityIssue, /missing or inaccessible/);
  assert.throws(() => h.c.unpublishPresentation(h.owner(), entry.id), /not found/);
  assert.equal(h.c.presentationReviewQueue(h.owner()).find(row => row.id === entry.id).storedStatus, 'unpublishing');
});

test('trashed files and closed or not-yet-ended sessions cannot be reviewed or published', () => {
  for (const reason of ['trashed', 'closed', 'future']) {
    const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
    approve(h, entry);
    if (reason === 'trashed') file.trashed = true;
    if (reason === 'closed') h.props.set('DATE_OVERRIDES', JSON.stringify({ '2026-09-30': 'School closure' }));
    if (reason === 'future') h.setTime('2026-09-30T15:30:00Z');
    assert.throws(() => h.c.publishPresentation(h.owner(), entry.id, entry.revision), /Trash|closed|not ended/);
    assert.throws(() => approve(h, entry), /Trash|closed|not ended/);
    assert.equal(file.access, 'PRIVATE');
  }
});

test('a trashed published file can be unpublished without pretending its preview is available', () => {
  const h = setup(), entry = deck(h), file = [...h.drive.files.values()][0];
  approve(h, entry); h.c.publishPresentation(h.owner(), entry.id, entry.revision);
  file.trashed = true;
  assert.equal(h.c.publishedPresentations().length, 0);
  const result = h.c.unpublishPresentation(h.owner(), entry.id);
  assert.equal(result.unavailable, true);
  assert.equal(result.storedStatus, 'ready_to_publish');
  assert.equal(file.access, 'PRIVATE');
});
