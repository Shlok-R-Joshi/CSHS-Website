// Synthetic demo scenarios only. All writes run against the in-memory Google mocks.
const crypto = require('node:crypto');
const { pdfFixture, pptxFixture } = require('../tests/helpers/mock-services.cjs');

const EXTRA_IDENTITIES = {
  principlesTutor: 'mock-maya@henricostudents.org',
  appTutor: 'mock-jordan@henricostudents.org',
  introTutor: 'mock-sam@henricostudents.org',
  principlesStudent: 'mock-avery@henricostudents.org',
  appStudent: 'mock-riley@henricostudents.org',
  unmatchedStudent: 'mock-casey@henricostudents.org',
  introStudent: 'mock-noah@henricostudents.org',
  historyStudent: 'mock-emma@henricostudents.org',
  archivePresenter: 'mock-cameron@henricostudents.org',
};

function populateDemo(h, identities, now) {
  const ids = {};
  function register(key, name, courses, availability) {
    const row = h.c.tutoringSubmit({ kind: 'tutor', token: h.login(identities[key]),
      requestId: crypto.randomUUID(), name, courses, completed: true, availability });
    ids[key] = row.id;
    return row.id;
  }
  function request(key, account, name, course, dates, availability, details) {
    const row = h.c.tutoringSubmit({ kind: 'request', token: h.login(identities[account]),
      requestId: crypto.randomUUID(), name, course,
      ...(Array.isArray(dates) ? { dates } : { date: dates }), availability, details: 'MOCK: ' + details });
    ids[key] = row.id;
    return row.id;
  }
  function approve(id, tutorId, date, period, start, end) {
    h.c.tutoringApprove({ token: h.owner(), id, tutorId, date, period, start, end,
      schoolDayConfirmed: true });
  }
  register('principlesTutor', 'Maya Patel (demo)', ['AP Computer Science Principles'], ['2:0', '4:0']);
  register('appTutor', 'Jordan Lee (demo)', ['Application Development'], ['3:3', '5:3']);
  register('introTutor', 'Sam Rivera (demo)', ['Intro to Programming'], ['1:2', '5:2']);

  request('principlesPending', 'principlesStudent', 'Avery Chen (demo)', 'AP Computer Science Principles',
    ['2026-12-15', '2026-12-17'], ['2:0', '4:0'], 'Understand binary numbers and how images are encoded. Either preferred date works.');
  request('appPending', 'appStudent', 'Riley Brooks (demo)', 'Application Development',
    ['2026-12-11', '2026-12-16', '2026-12-18'], ['3:3', '5:3'], 'Connect my form to JavaScript and validate an empty input. Any of these three dates works.');
  request('unmatchedPending', 'unmatchedStudent', 'Casey Morgan (demo)', 'Application Development',
    '2026-12-15', ['2:2'], 'Debug a navigation menu. I am only free Tuesday before school.');
  request('introPending', 'introStudent', 'Noah Park (demo)', 'Intro to Programming',
    '2026-12-11', ['1:2', '5:2'], 'Practice variables, input, and a simple if/else statement.');

  approve(request('principlesUpcoming', 'principlesStudent', 'Avery Chen (demo)', 'AP Computer Science Principles',
    '2026-12-10', ['2:0', '4:0'], 'Review a practice data-compression problem.'),
    ids.principlesTutor, '2026-12-10', '0', '11:55', '12:25');
  approve(request('appUpcoming', 'appStudent', 'Riley Brooks (demo)', 'Application Development',
    '2026-12-11', ['3:3', '5:3'], 'Fix the click handler in my quiz app.'),
    ids.appTutor, '2026-12-11', '3', '16:00', '16:45');

  const historyAvailability = ['1:2', '5:2'];
  approve(request('historyCompleted', 'historyStudent', 'Emma Taylor (demo)', 'Intro to Programming',
    '2026-12-04', historyAvailability, 'Trace a loop together and explain where it stops.'),
    ids.introTutor, '2026-12-04', '2', '08:00', '08:30');
  approve(request('historyMissed', 'historyStudent', 'Emma Taylor (demo)', 'Intro to Programming',
    '2026-12-07', historyAvailability, 'Review functions and return values.'),
    ids.introTutor, '2026-12-07', '2', '08:00', '08:30');
  h.setTime(now);
  h.c.tutoringClose(h.owner(), ids.historyCompleted, 'complete', { minutes: 20 });
  h.c.tutoringClose(h.owner(), ids.historyMissed, 'not-attended');
  const cancelled = request('historyCancelled', 'historyStudent', 'Emma Taylor (demo)', 'Intro to Programming',
    '2026-12-14', historyAvailability, 'Cancelled example: student no longer needs help with this topic.');
  h.c.tutoringClose(h.owner(), cancelled, 'cancel');

  function book(key, date, topic, approved = true) {
    const token = h.login(identities.archivePresenter);
    const row = h.c.bookSlot({ ...h.input(token, date), topic: 'MOCK: ' + topic,
      details: 'A fictional demo session for trying the CSHS website.',
      activity: 'Work through a small example together.',
      presenters: [{ name: 'Cameron Ellis (demo)', email: identities.archivePresenter }] });
    if (approved) h.c.organizerApproveBooking(h.owner(), row.id);
    ids[key] = row.id;
    return row.id;
  }
  h.setTime('2026-11-02T15:00:00Z');
  book('publishedBooking', '2026-11-04', 'How search engines find pages');
  h.setTime('2026-11-09T15:00:00Z');
  book('reviewBooking', '2026-11-11', 'Building a tiny weather app');
  h.setTime('2026-11-16T15:00:00Z');
  book('revisionBooking', '2026-11-18', 'A beginner guide to neural networks');
  h.setTime(now);
  book('pendingBooking', '2027-01-06', 'Making games with JavaScript', false);
  book('futureBooking', '2027-01-13', 'Sorting algorithms you can act out');

  function slides(key, bookingId, name, powerPoint = false) {
    const bytes = powerPoint ? pptxFixture() : pdfFixture();
    const result = h.c.submitPresentationFeedback({ token: h.login(identities.archivePresenter), bookingId,
      requestId: crypto.randomUUID(), rating: 4, preparationHours: 2,
      wentWell: 'The group followed the demo and asked useful questions.',
      improveNextTime: 'Use a larger font and leave more time for the activity.',
      learned: 'A concrete example makes a new concept easier to explain.', cow: 'not_applicable',
      file: { name, mimeType: powerPoint ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/pdf',
        base64: bytes.toString('base64') } });
    const entry = h.c.presentationReviewQueue(h.owner()).find(row => row.id === result.presentationId);
    ids[key] = entry.id;
    return entry;
  }
  const published = slides('publishedDeck', ids.publishedBooking, 'MOCK-search-engines.pdf');
  h.c.reviewPresentation({ token: h.owner(), id: published.id, revision: published.revision,
    decision: 'approved', notes: 'Seeded demo: checked the generated sample slide, which contains only a mock label and no student data.' });
  h.c.publishPresentation(h.owner(), published.id, published.revision);
  slides('pendingDeck', ids.reviewBooking, 'MOCK-weather-app.pptx', true);
  const revision = slides('revisionDeck', ids.revisionBooking, 'MOCK-neural-networks-revision.pdf');
  h.c.reviewPresentation({ token: h.owner(), id: revision.id, revision: revision.revision,
    decision: 'needs_changes', notes: 'Demo revision request: replace the placeholder with your full slides and include sources before publishing.' });
  return ids;
}

module.exports = { EXTRA_IDENTITIES, populateDemo };
