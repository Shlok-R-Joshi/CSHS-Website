const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const harness = require('./helpers/booking-harness.cjs');
const { installMockServices } = require('./helpers/mock-services.cjs');
const key = 'csw:verified-session:v1';
const pause = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

function storage(saved) {
  const values = new Map(saved ? [[key, JSON.stringify(saved)]] : []);
  return { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
}
function backend() {
  const h = harness(); installMockServices(h);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../booking/Feedback.gs'), 'utf8'), h.c);
  return h;
}

// Exercise the actual archive script against real Apps Script handlers and an in-memory Google environment.
function page(h, sessionStorage, overrides = {}, options = {}) {
  const html = fs.readFileSync(path.join(__dirname, '../booking/Archive.html'), 'utf8');
  const elements = new Map(), calls = [], events = {};
  class Element {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.value = ''; this.textContent = ''; this.hidden = false; this.files = []; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    focus() {}
    reset() { this.files = []; }
  }
  for (const match of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const e = new Element(); e.hidden = /\bhidden\b/.test(match[0]); elements.set(match[1], e);
  }
  const $ = id => elements.get(id);
  function runner(success, failure) {
    return new Proxy({}, { get(_, method) {
      if (method === 'withSuccessHandler') return fn => runner(fn, failure);
      if (method === 'withFailureHandler') return fn => runner(success, fn);
      return (...args) => {
        calls.push({ method, args });
        queueMicrotask(async () => {
          try { success(await (overrides[method] || h.c[method])(...args)); } catch (e) { failure(e); }
        });
      };
    } });
  }
  const google = { script: { run: runner(), url: { getLocation: fn => fn({ parameter: {} }) } } };
  const window = { google, addEventListener: (name, fn) => { events[name] = fn; } }; window.top = window;
  let finishFileRead;
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    window, google, sessionStorage, crypto, Date: h.c.Date, setTimeout, clearTimeout,
    location: { hostname: options.hostname || '127.0.0.1' },
    FileReader: class { readAsDataURL(file) { this.result = 'data:application/pdf;base64,c2xpZGVz'; if (options.deferFileRead) finishFileRead = () => this.onload(); else queueMicrotask(() => this.onload()); } },
    document: { getElementById: $, createElement: tag => new Element(tag), createTextNode: text => text,
      querySelectorAll: () => [...elements.values()], documentElement: { scrollHeight: 800 }, body: new Element() }
  });
  return { $, calls, events, finishFileRead: () => finishFileRead(), async click(id) { $(id).onclick(); await pause(); }, async submit(id) { $(id).onsubmit({ preventDefault() {} }); await pause(); } };
}

function saved(h, email = 'hcps-joshisr1@henricostudents.org') {
  return { token: h.login(email), email, expiresAt: h.c.Date.now() + 1800000 };
}

function descendants(element) {
  return [element, ...(element.children || []).flatMap(child => typeof child === 'object' ? descendants(child) : [])];
}
function publishedRow(overrides = {}) {
  return { date: '2026-09-23', topic: 'A mock presentation', presenters: ['Demo Student'],
    mimeType: 'application/pdf', embedUrl: 'https://drive.google.com/file/d/mock-file_1/preview',
    previewUrl: 'https://drive.google.com/file/d/mock-file_1/view',
    downloadUrl: 'https://drive.google.com/uc?export=download&id=mock-file_1', ...overrides };
}

function completedSession(h) {
  const booking = { id:'completed-mock-session', date:'2026-09-23', status:'booked', topic:'Mock computing topic',
    name:'Mock Presenter A, Mock Presenter B', email:'presenter-a@henricostudents.org',
    presenters:[{ name:'Mock Presenter A', email:'presenter-a@henricostudents.org' }, { name:'Mock Presenter B', email:'presenter-b@henricostudents.org' }],
    createdAt:'2026-09-20T16:00:00Z', approvedAt:'2026-09-21T16:00:00Z' };
  h.c.save_(booking);
  h.props.set('FEEDBACK_ENABLED','true');
  return booking;
}
function sendButtons(p) {
  return descendants(p.$('delivery')).filter(element => element.tag === 'button' && element.textContent === 'Send post-Wednesday form');
}

test('owner task selector shows one task and preserves it on refresh without sending or publishing', async () => {
  const h = backend(); completedSession(h);
  const p = page(h, storage(saved(h))); await pause();
  const panels = { forms:'forms-panel', review:'review-panel', upload:'owner-upload', published:'public-archive' };
  for (const task of Object.keys(panels)) {
    p.$('message').textContent = 'Previous task error';
    p.$('owner-task').value = task; p.$('owner-task').onchange();
    assert.equal(p.$('message').textContent, '', 'changing tasks clears the previous task message');
    for (const [name, id] of Object.entries(panels)) assert.equal(p.$(id).hidden, name !== task, id);
    await p.click('refresh-queue');
    assert.equal(p.$(panels[task]).hidden, false, 'refresh preserves the current task');
  }
  assert.equal(p.calls.some(call => ['sendPresentationFeedback','reviewPresentation','publishPresentation'].includes(call.method)), false);
  p.$('owner-task').value = 'forms'; p.$('owner-task').onchange();
  p.$('owner-tools').open = false; p.$('owner-tools').ontoggle();
  assert.equal(p.$('public-archive').hidden, false, 'closing owner controls returns to the public archive');
  await p.click('sign-out');
  assert.equal(p.$('public-archive').hidden, false);
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('owner-task').value, 'forms');
});

test('completed forms collapse into history while uncertain delivery stays visible', async () => {
  const h = backend(), bookings = [
    { id:'sent-session', date:'2026-09-23', topic:'Sent topic', names:['Presenter A'] },
    { id:'uncertain-session', date:'2026-09-30', topic:'Needs checking', names:['Presenter B'] },
  ];
  const p = page(h, storage(saved(h)), {
    feedbackDashboard: () => ({ feedbackEnabled:true, bookings }),
    feedbackDeliveryStatus: () => [
      { bookingId:'sent-session', email:'a@henricostudents.org', name:'Presenter A', status:'sent' },
      { bookingId:'uncertain-session', email:'b@henricostudents.org', name:'Presenter B', status:'unknown' },
    ],
  }); await pause();
  const history = p.$('delivery').children.find(element => element.tag === 'details');
  assert.match(history.children[0].textContent, /Sent forms & completed reflections \(1\)/);
  assert.notEqual(history.open, true);
  const active = p.$('delivery').children.filter(element => element.tag === 'article');
  assert.equal(active.length, 1);
  assert.ok(active[0].children.some(element => /Check the sent inbox/.test(element.textContent)));
  assert.equal(sendButtons(p).length, 0);
});

test('review queue keeps published history collapsed and integrity problems visible', async () => {
  const h = backend(), rows = [
    { ...publishedRow(), id:'published', status:'published', fileName:'published.pdf', size:100 },
    { ...publishedRow(), id:'broken', status:'changed', storedStatus:'published', fileName:'changed.pdf', size:100, integrityIssue:'The file changed.' },
  ];
  const p = page(h, storage(saved(h)), { presentationReviewQueue: () => rows }); await pause();
  const history = p.$('queue').children.find(element => element.tag === 'details');
  assert.match(history.children[0].textContent, /Published presentations \(1\)/);
  assert.notEqual(history.open, true);
  const active = p.$('queue').children.filter(element => element.tag === 'article');
  assert.equal(active.length, 1);
  assert.ok(active[0].children.some(element => /The file changed/.test(element.textContent)));
  assert.equal(descendants(active[0]).some(element => element.textContent === 'Approve and publish'), false);
});

test('collapsed review still requires both a review confirmation and notes before publishing', async () => {
  const h = backend(), row = { ...publishedRow(), id:'pending', revision:1, bookingId:'session', status:'pending_review', fileName:'slides.pdf', size:100 };
  const p = page(h, storage(saved(h)), { presentationReviewQueue: () => [row], reviewPresentation: () => ({}), publishPresentation: () => ({}) }); await pause();
  const review = p.$('queue').children[0].children.find(element => element.tag === 'details');
  assert.notEqual(review.open, true);
  const elements = descendants(review), button = elements.find(element => element.textContent === 'Approve and publish');
  const checkbox = elements.find(element => element.tag === 'input' && element.type === 'checkbox');
  const notes = elements.find(element => element.tag === 'textarea');
  button.onclick(); await pause();
  assert.equal(p.calls.some(call => call.method === 'reviewPresentation'), false);
  checkbox.checked = true; button.onclick(); await pause();
  assert.equal(p.calls.some(call => call.method === 'reviewPresentation'), false);
  notes.value = 'Reviewed all slides for school use.'; button.onclick(); await pause();
  assert.equal(p.calls.filter(call => call.method === 'reviewPresentation').length, 1);
  assert.equal(p.calls.filter(call => call.method === 'publishPresentation').length, 1);
});

test('owner signs in and explicitly sends the form once to both presenters, never on load or refresh', async () => {
  const h = backend(), booking = completedSession(h), store = storage(), p = page(h, store); await pause();
  assert.equal(sendButtons(p).length, 0);
  p.$('email').value = 'hcps-joshisr1@henricostudents.org';
  await p.submit('send-code');
  p.$('code').value = h.mail.at(-1)[2].match(/code is (\d{6})/)[1];
  await p.submit('verify-code');
  assert.equal(p.$('moderation').hidden, false);
  assert.equal(sendButtons(p).length, 1);
  for (const presenter of booking.presenters) {
    assert.ok(descendants(p.$('delivery')).some(element => element.textContent.includes(presenter.name) && element.textContent.includes(presenter.email)));
  }
  await p.click('refresh-queue');
  assert.equal(p.calls.some(call => call.method === 'sendPresentationFeedback'), false);
  h.mail.length = 0;
  const button = sendButtons(p)[0]; button.onclick(); button.onclick(); await pause();
  assert.equal(p.calls.filter(call => call.method === 'sendPresentationFeedback').length, 1, 'double click has one send request');
  assert.deepEqual(h.mail.map(args => args[0].to), booking.presenters.map(presenter => presenter.email));
  assert.equal(sendButtons(p).length, 0);
  assert.match(p.$('message').textContent, /Sent 2 form emails/);
  await p.click('refresh-queue');
  const reloaded = page(h, store); await pause();
  assert.equal(sendButtons(reloaded).length, 0);
  assert.equal(reloaded.calls.some(call => call.method === 'sendPresentationFeedback'), false);
  assert.equal(h.mail.length, 2);
});

test('owner sees setup status and no send control until form emailing is enabled', async () => {
  const h = backend(); completedSession(h); h.props.set('FEEDBACK_ENABLED','false');
  const p = page(h, storage(saved(h))); await pause();
  assert.equal(sendButtons(p).length, 0);
  assert.ok(descendants(p.$('delivery')).some(element => /not enabled yet/.test(element.textContent)));
  assert.equal(p.calls.some(call => call.method === 'sendPresentationFeedback'), false);
});

test('submitted and uncertain recipients are explained and skipped by the owner send button', async () => {
  const h = backend(), booking = completedSession(h);
  h.props.set(h.c.feedbackKey_(booking.id, booking.presenters[0].email), JSON.stringify({ rating:4 }));
  h.props.set('feedback-mail:' + h.c.digest_(booking.id + ':' + booking.presenters[1].email), JSON.stringify({ bookingId:booking.id, email:booking.presenters[1].email, status:'unknown', at:'2026-09-24T16:00:00Z' }));
  const p = page(h, storage(saved(h))); await pause();
  assert.equal(sendButtons(p).length, 0);
  const text = descendants(p.$('delivery')).map(element => element.textContent).join(' ');
  assert.match(text, /Reflection submitted/);
  assert.match(text, /Delivery uncertain/);
  assert.match(text, /Check the sent inbox/);
  assert.equal(p.calls.some(call => call.method === 'sendPresentationFeedback'), false);
});

test('quota-limited sends explain pending recipients and allow only the unsent recipient on retry', async () => {
  const h = backend(), booking = completedSession(h), p = page(h, storage(saved(h))); await pause();
  h.mail.length = 0;
  h.c.MailApp.getRemainingDailyQuota = () => h.mail.length ? 0 : 1;
  sendButtons(p)[0].onclick(); await pause();
  assert.equal(h.mail.length, 1);
  assert.match(p.$('message').textContent, /Sent 1 form email/);
  assert.match(p.$('message').textContent, /1 not sent because the email quota was reached/);
  assert.equal(sendButtons(p).length, 1);
  h.c.MailApp.getRemainingDailyQuota = () => 10;
  sendButtons(p)[0].onclick(); await pause();
  assert.deepEqual(h.mail.map(args => args[0].to), booking.presenters.map(presenter => presenter.email));
  assert.equal(sendButtons(p).length, 0);
});

test('an uncertain delivery refreshes status without offering a duplicate send', async () => {
  const h = backend(); completedSession(h);
  const p = page(h, storage(saved(h))); await pause();
  h.c.MailApp.sendEmail = () => { throw Error('Mail service response lost'); };
  sendButtons(p)[0].onclick(); await pause();
  assert.equal(sendButtons(p).length, 0);
  assert.match(p.$('message').textContent, /2 uncertain deliveries/);
  assert.equal(p.calls.filter(call => call.method === 'sendPresentationFeedback').length, 1);
});

test('a failed send refreshes delivery status and never automatically retries', async () => {
  const h = backend(); completedSession(h);
  const p = page(h, storage(saved(h)), { sendPresentationFeedback: () => { throw Error('Connection lost before sending'); } }); await pause();
  const before = p.calls.filter(call => call.method === 'feedbackDeliveryStatus').length;
  sendButtons(p)[0].onclick(); await pause();
  assert.equal(p.calls.filter(call => call.method === 'sendPresentationFeedback').length, 1);
  assert.equal(p.calls.filter(call => call.method === 'feedbackDeliveryStatus').length, before + 1);
  assert.match(p.$('message').textContent, /Connection lost before sending/);
  assert.equal(sendButtons(p).length, 1, 'the owner can explicitly retry a verified unsent recipient');
});

test('late send results cannot restore owner email information after signout', async () => {
  const h = backend(); completedSession(h); let finish;
  const store = storage(saved(h)), p = page(h, store, { sendPresentationFeedback: () => new Promise(resolve => { finish = resolve; }) }); await pause();
  sendButtons(p)[0].onclick(); await pause();
  const before = p.calls.filter(call => call.method === 'feedbackDeliveryStatus').length;
  const replacement = saved(h, 'student@henricostudents.org'); store.setItem(key, JSON.stringify(replacement));
  p.events.storage({ key, newValue: JSON.stringify(replacement) });
  finish({ sent:2, alreadySent:0, submitted:0, uncertain:0, pending:0 }); await pause();
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('delivery').children.length, 0);
  assert.equal(p.calls.filter(call => call.method === 'feedbackDeliveryStatus').length, before);
  assert.equal(store.getItem(key), JSON.stringify(replacement));
  assert.doesNotMatch(p.$('message').textContent, /Sent 2/);
});

test('published PDF and PowerPoint presentations render inline accessible viewers without public file buttons', async () => {
  const rows = [publishedRow(), publishedRow({ topic: 'PowerPoint slides',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    embedUrl: 'https://drive.google.com/file/d/mock-file_2/preview?resourcekey=0-aBc_123' }),
    publishedRow({ topic: 'Legacy PowerPoint', mimeType: 'application/vnd.ms-powerpoint',
      embedUrl: 'https://drive.google.com/file/d/mock-file_3/preview' })];
  const p = page(backend(), storage(), { publishedPresentations: () => rows }); await pause();
  const cards = p.$('published').children;
  assert.equal(cards.length, 3);
  cards.forEach((card, index) => {
    const all = descendants(card), frame = all.find(element => element.tag === 'iframe');
    assert.ok(frame);
    assert.equal(frame.src, rows[index].embedUrl);
    assert.equal(frame.title, rows[index].topic + ' — presentation slides');
    assert.equal(frame.className, 'slide-player');
    assert.equal(frame.loading, 'lazy');
    assert.equal(frame.allowFullscreen, true);
    assert.equal(frame.allow, 'fullscreen');
    assert.equal(all.some(element => element.tag === 'a'), false);
  });
});

test('public archive rejects unsafe or missing embed URLs and restricts local previews to localhost', async () => {
  const invalid = [undefined, 'javascript:alert(1)', 'https://drive.google.com.evil.example/file/d/x/preview',
    'https://drive.google.com/file/d/x/view', 'https://docs.google.com/file/d/x/preview',
    '//drive.google.com/file/d/x/preview', 'https://drive.google.com/file/d/x/preview?redirect=https://example.org',
    'https://drive.google.com/file/d/x/preview?resourcekey=key&extra=1', '/__mock/preview/x/../y'];
  const p = page(backend(), storage(), { publishedPresentations: () => invalid.map(embedUrl => publishedRow({ embedUrl })) }); await pause();
  assert.equal(descendants(p.$('published')).some(element => element.tag === 'iframe'), false);
  p.$('published').children.forEach(card => assert.ok(descendants(card).some(element => /embedded slides are currently unavailable/.test(element.textContent))));
  const localRow = publishedRow({ embedUrl: '/__mock/preview/mock-file-1' });
  const local = page(backend(), storage(), { publishedPresentations: () => [localRow] }); await pause();
  assert.equal(descendants(local.$('published')).find(element => element.tag === 'iframe').src, localRow.embedUrl);
  const production = page(backend(), storage(), { publishedPresentations: () => [localRow] }, { hostname: 'script.googleusercontent.com' }); await pause();
  assert.equal(descendants(production.$('published')).some(element => element.tag === 'iframe'), false);
});

test('owner review keeps private file actions separate from the published embedded archive', async () => {
  const h = backend(), row = { ...publishedRow(), id: 'private-submission', status: 'needs_changes',
    fileName: 'private-slides.pdf', size: 1024, integrityIssue: 'Private review fixture' };
  const p = page(h, storage(saved(h)), { presentationReviewQueue: () => [row], publishedPresentations: () => [] }); await pause();
  const review = descendants(p.$('queue'));
  assert.deepEqual(review.filter(element => element.tag === 'a').map(element => element.textContent), ['Open submitted slides', 'Download for review']);
  assert.equal(review.some(element => element.tag === 'iframe'), false);
  assert.equal(descendants(p.$('published')).some(element => element.tag === 'iframe'), false);
});

test('archive restores owner verification through the real protected APIs without extending expiry', async () => {
  const h = backend(), auth = saved(h), store = storage(auth), p = page(h, store); await pause();
  assert.equal(p.$('moderation').hidden, false);
  assert.equal(p.$('verification').hidden, true);
  assert.equal(p.calls.some(c => c.method === 'verifyCode'), false);
  assert.equal(p.calls.find(c => c.method === 'presentationReviewQueue').args[0], auth.token);
  assert.deepEqual(JSON.parse(store.getItem(key)), auth);
  await p.click('sign-out');
  assert.equal(store.getItem(key), null);
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('queue').children.length, 0);
  assert.equal(p.$('delivery').children.length, 0);
});

test('a student session cannot restore owner moderation even with a forged stored role', async () => {
  const h = backend(); completedSession(h);
  const auth = { ...saved(h, 'student@henricostudents.org'), role: 'owner' };
  const store = storage(auth), p = page(h, store); await pause();
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('verification').hidden, false);
  assert.equal(p.$('queue').children.length, 0);
  assert.equal(p.$('delivery').children.length, 0);
  assert.equal(sendButtons(p).length, 0);
  assert.match(p.$('message').textContent, /Only.*owner|Only Shlok/);
  assert.notEqual(store.getItem(key), null, 'permission denial must not erase a valid student session');
});

test('archive clears server-expired sessions but retains them on connection failure', async () => {
  const h = backend(), auth = saved(h);
  h.setTime(new Date(auth.expiresAt + 1).toISOString());
  const store = storage({ ...auth, expiresAt: h.c.Date.now() + 10000 });
  const p = page(h, store); await pause();
  assert.equal(store.getItem(key), null);
  assert.equal(p.$('moderation').hidden, true);
  assert.match(p.$('message').textContent, /Verification expired/);
  const next = saved(h), networkStore = storage(next);
  const failed = page(h, networkStore, { presentationReviewQueue: () => { throw Error('Connection unavailable'); } }); await pause();
  assert.equal(networkStore.getItem(key), JSON.stringify(next));
  assert.equal(failed.$('moderation').hidden, true);
});

test('late archive restoration cannot expose private data after signout', async () => {
  const h = backend(), store = storage(saved(h)); let finish;
  const p = page(h, store, { presentationReviewQueue: () => new Promise(resolve => { finish = resolve; }) }); await pause();
  await p.click('sign-out'); finish([]); await pause();
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('queue').children.length, 0);
  assert.equal(store.getItem(key), null);
});

test('signout from another embedded form hides archive data without removing a replacement login', async () => {
  const h = backend(), store = storage(saved(h)), p = page(h, store); await pause();
  const replacement = saved(h, 'student@henricostudents.org'); store.setItem(key, JSON.stringify(replacement));
  p.events.storage({ key, newValue: JSON.stringify(replacement) });
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('queue').children.length, 0);
  assert.equal(store.getItem(key), JSON.stringify(replacement));
});

test('a late restore failure cannot erase another form replacement sign-in', async () => {
  const h = backend(), store = storage(saved(h)); let fail;
  const p = page(h, store, { presentationReviewQueue: () => new Promise((resolve, reject) => { fail = reject; }) }); await pause();
  const replacement = saved(h, 'student@henricostudents.org'); store.setItem(key, JSON.stringify(replacement));
  p.events.storage({ key, newValue: JSON.stringify(replacement) });
  fail(Error('Verification expired')); await pause();
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(store.getItem(key), JSON.stringify(replacement));
});

test('archive discards invalid stored data and still permits normal sign-in when storage is unavailable', async () => {
  const h = backend(), invalid = storage({ ...saved(h), expiresAt: h.c.Date.now() + 86400000 });
  const p = page(h, invalid); await pause();
  assert.equal(invalid.getItem(key), null);
  assert.equal(p.calls.some(c => c.method === 'presentationReviewQueue'), false);
  const unavailable = { getItem() { throw Error('Blocked'); }, setItem() { throw Error('Blocked'); }, removeItem() { throw Error('Blocked'); } };
  const auth = saved(h), q = page(h, unavailable, { verifyCode: () => auth }); await pause();
  q.$('email').value = auth.email; await q.submit('verify-code');
  assert.equal(q.$('moderation').hidden, false);
});

test('owner upload retries preserve their identity until the file or booking changes', async () => {
  const h = backend(), p = page(h, storage(saved(h)), { ownerUploadPresentation: () => { throw Error('Connection lost'); } }); await pause();
  p.$('booking').value = 'first-booking'; p.$('slides').files = [{ name: 'first.pdf', size: 6 }];
  await p.submit('owner-upload'); await p.submit('owner-upload');
  p.$('slides').files = [{ name: 'second.pdf', size: 6 }]; p.$('slides').onchange(); await p.submit('owner-upload');
  p.$('booking').value = 'second-booking'; p.$('booking').onchange(); await p.submit('owner-upload');
  const uploads = p.calls.filter(c => c.method === 'ownerUploadPresentation').map(c => c.args[0]);
  assert.equal(uploads.length, 4);
  assert.equal(uploads[0].requestId, uploads[1].requestId);
  assert.notEqual(uploads[1].requestId, uploads[2].requestId);
  assert.notEqual(uploads[2].requestId, uploads[3].requestId);
  assert.equal(uploads[2].file.name, 'second.pdf');
  assert.equal(uploads[3].bookingId, 'second-booking');
});

test('signout from another form cancels an owner upload before its file read completes', async () => {
  const h = backend(), store = storage(saved(h)), p = page(h, store, {}, { deferFileRead: true }); await pause();
  p.$('booking').value = 'first-booking'; p.$('slides').files = [{ name: 'private.pdf', size: 6 }];
  await p.submit('owner-upload');
  assert.equal(p.$('booking').disabled, true);
  const replacement = saved(h, 'student@henricostudents.org'); store.setItem(key, JSON.stringify(replacement));
  p.events.storage({ key, newValue: JSON.stringify(replacement) });
  p.finishFileRead(); await pause();
  assert.equal(p.calls.some(c => c.method === 'ownerUploadPresentation'), false);
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(store.getItem(key), JSON.stringify(replacement));
});
