const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const { pdfFixture } = require('./helpers/mock-services.cjs');

// Run the real form script with a small DOM and a fake Google transport.
function page(options = {}) {
  const html = fs.readFileSync(path.join(__dirname, '../booking/FeedbackPage.html'), 'utf8');
  const elements = new Map();
  class Element {
    constructor(id = '') { this.id = id; this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.files = []; this.children = []; this.listeners = {}; this.style = {}; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    append(item) { this.children.push(item); }
    replaceChildren() { this.children = []; }
    focus() { focused = this.id; }
    reset() {
      const fields = this.id === 'reflection' ? ['rating', 'went-well', 'improve', 'hours', 'learned', 'cow', 'slides'] : ['replacement'];
      fields.forEach(id => { elements.get(id).value = ''; elements.get(id).files = []; });
    }
    async event(name) { return this.listeners[name]?.({ preventDefault() {} }); }
  }
  for (const match of html.matchAll(/id="([^"]+)"/g)) elements.set(match[1], new Element(match[1]));
  let focused = '', verified = 0, finishFileRead;
  const events = {};
  const calls = [], state = { expired: false, saved: false, loseResponse: false, hasSlides: false, slides: [], ...options.state };
  const selectedFile = { name: 'slides.pdf', type: 'application/pdf', size: pdfFixture().length, bytes: pdfFixture() };
  const handlers = {
    requestCode: () => ({}),
    verifyCode: () => { state.expired = false; return { token: 'verified-' + ++verified, email: 'presenter@henricostudents.org', expiresAt: Date.now() + 1800000 }; },
    feedbackDashboard: () => {
      if (state.expired) throw Error('Verification expired. Verify your school email again.');
      return { email: 'presenter@henricostudents.org', role: 'presenter', feedbackEnabled: true, bookings: [{ id: 'mock-booking', date: '2026-09-30', topic: 'Mock topic', names: ['Mock presenter'], feedback: state.saved ? { rating: 4 } : null, hasSlides: state.hasSlides, slides: state.slides }] };
    },
    submitPresentationFeedback: (input) => {
      if (state.expired) throw Error('Verification expired. Verify your school email again.');
      state.saved = true; state.hasSlides = true;
      if (state.loseResponse) { state.loseResponse = false; throw Error('Lost response'); }
      return { saved: true, bookingId: input.bookingId, presentationId: 'mock-deck' };
    },
    submitPresenterSlides: (input) => {
      if (state.expired) throw Error('Verification expired. Verify your school email again.');
      state.slides.push({ id: 'mock-deck-new', fileName: input.file.name, status: 'pending_review' });
      return { saved: true, presentationId: 'mock-deck-new', bookingId: input.bookingId };
    }, ...options.handlers
  };
  function runner(success, failure) {
    return new Proxy({}, { get(_, method) {
      if (method === 'withSuccessHandler') return fn => runner(fn, failure);
      if (method === 'withFailureHandler') return fn => runner(success, fn);
      return (...args) => {
        calls.push({ method, args: structuredClone(args) });
        queueMicrotask(() => { try { success(structuredClone(handlers[method](...args))); } catch (e) { failure(e); } });
      };
    } });
  }
  const google = { script: { run: runner(), url: { getLocation: callback => callback({ parameter: { booking: 'mock-booking' } }) } } };
  const window = { google, location: { search: '?booking=mock-booking' }, addEventListener: (name, handler) => { events[name] = handler; } }; window.top = window;
  const context = vm.createContext({
    document: { getElementById: id => elements.get(id), createElement: () => new Element(), querySelectorAll: () => [...elements.values()], documentElement: { scrollHeight: 800 }, body: {} },
    window, google, URLSearchParams, crypto, setTimeout, clearTimeout, console, sessionStorage: options.storage,
    FileReader: class { readAsDataURL(file) { this.result = 'data:' + file.type + ';base64,' + file.bytes.toString('base64'); if (options.deferFileRead) finishFileRead = () => this.onload(); else queueMicrotask(() => this.onload()); } }
  });
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  vm.runInContext(script, context);
  const $ = id => elements.get(id);
  async function verify() {
    $('email').value = 'presenter@henricostudents.org'; $('code').value = '123456';
    await $('verify-form').event('submit');
  }
  function fill() {
    for (const [id, value] of Object.entries({ rating: '4', 'went-well': 'Everyone took part.', improve: 'Add more examples.', hours: '2.5', learned: 'How trees work.', cow: 'no' })) $(id).value = value;
    $('slides').files = [selectedFile];
  }
  return { $, verify, fill, state, calls, selectedFile, handlers, events, finishFileRead: () => finishFileRead(), focused: () => focused };
}

const pause = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function authStorage(saved) {
  const values = new Map(saved ? [['csw:verified-session:v1', JSON.stringify(saved)]] : []);
  return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('feedback restores a verified tab session with private data fetched again and fixed expiry', async () => {
  const storage = authStorage();
  const first = page({ storage }); await first.verify();
  const saved = JSON.parse(storage.getItem('csw:verified-session:v1'));
  assert.deepEqual(Object.keys(saved).sort(), ['email', 'expiresAt', 'token']);
  const restored = page({ storage, state: { saved: true, hasSlides: true, slides: [{ fileName: 'private.pdf', status: 'needs_changes' }] } });
  await pause();
  assert.equal(restored.calls.some(c => c.method === 'verifyCode'), false);
  assert.equal(restored.calls.find(c => c.method === 'feedbackDashboard').args[0], saved.token);
  assert.equal(restored.$('verification').hidden, true);
  assert.equal(restored.$('already-saved').hidden, false);
  assert.equal(storage.getItem('csw:verified-session:v1'), JSON.stringify(saved));
  await restored.$('sign-out').event('click');
  assert.equal(storage.getItem('csw:verified-session:v1'), null);
  assert.equal(restored.$('slide-status').hidden, true);
  assert.equal(restored.$('slides-list').children.length, 0);
});

test('feedback clears expired saved sessions and does not reveal private data', async () => {
  const expired = { token: 'expired', email: 'presenter@henricostudents.org', expiresAt: Date.now() - 1 };
  const storage = authStorage(expired), local = page({ storage }); await pause();
  assert.equal(storage.getItem('csw:verified-session:v1'), null);
  assert.equal(local.calls.some(c => c.method === 'feedbackDashboard'), false);
  storage.setItem('csw:verified-session:v1', JSON.stringify({ ...expired, expiresAt: Date.now() + 10000 }));
  const server = page({ storage, state: { expired: true } }); await pause();
  assert.equal(storage.getItem('csw:verified-session:v1'), null);
  assert.equal(server.$('verification').hidden, false);
  assert.equal(server.$('slides-list').children.length, 0);
});

test('feedback preserves a stored session after a transient restore failure', async () => {
  const saved = { token: 'saved', email: 'presenter@henricostudents.org', expiresAt: Date.now() + 10000 };
  const storage = authStorage(saved);
  const p = page({ storage, handlers: { feedbackDashboard: () => { throw Error('Connection unavailable'); } } }); await pause();
  assert.equal(storage.getItem('csw:verified-session:v1'), JSON.stringify(saved));
  assert.equal(p.$('slides-list').children.length, 0);
  assert.match(p.$('status').textContent, /Connection unavailable/);
});

test('feedback verification still works when tab storage is blocked', async () => {
  const storage = { getItem() { throw Error('Blocked'); }, setItem() { throw Error('Blocked'); }, removeItem() { throw Error('Blocked'); } };
  const p = page({ storage }); await p.verify();
  assert.equal(p.$('verification').hidden, true);
  assert.equal(p.$('reflection').hidden, false);
});

test('expired feedback verification preserves answers, file, and request ID across re-verification', async () => {
  const p = page(); await p.verify(); p.fill(); p.state.expired = true;
  await p.$('reflection').event('submit');
  assert.equal(p.$('verification').hidden, false);
  assert.equal(p.$('went-well').value, 'Everyone took part.');
  assert.equal(p.$('slides').files[0], p.selectedFile);
  assert.match(p.$('status').textContent, /answers and chosen file are still here/);
  const first = p.calls.find(call => call.method === 'submitPresentationFeedback').args[0];
  await p.verify();
  await p.$('reflection').event('submit');
  const attempts = p.calls.filter(call => call.method === 'submitPresentationFeedback');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].args[0].requestId, first.requestId);
  assert.notEqual(attempts[1].args[0].token, first.token);
  assert.equal(p.$('already-saved').hidden, false);
  assert.match(p.$('status').textContent, /has been saved/);
});

test('lost save response retries the same submission rather than duplicating the upload', async () => {
  const p = page(); await p.verify(); p.fill(); p.state.loseResponse = true;
  await p.$('reflection').event('submit');
  assert.equal(p.$('submit').textContent, 'Retry this submission');
  await p.$('reflection').event('submit');
  const attempts = p.calls.filter(call => call.method === 'submitPresentationFeedback');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].args[0].requestId, attempts[1].args[0].requestId);
  assert.equal(p.$('reflection').hidden, true);
});

test('refresh cannot carry an unavailable presentation draft or retry into another presentation', async () => {
  let bookings = ['mock-booking', 'second-booking'];
  const p = page({ handlers: {
    feedbackDashboard: () => ({ email: 'presenter@henricostudents.org', bookings: bookings.map(id => ({
      id, date: '2026-09-30', topic: id, names: ['Mock presenter'], feedback: null, hasSlides: false, slides: []
    })) }),
    submitPresentationFeedback: () => { throw Error('Connection lost'); }
  } });
  await p.verify(); p.fill(); await p.$('reflection').event('submit');
  const first = p.calls.find(call => call.method === 'submitPresentationFeedback').args[0];
  bookings = ['second-booking'];
  await p.$('refresh').event('click');
  assert.equal(p.$('session').value, 'second-booking');
  assert.equal(p.$('went-well').value, '');
  assert.equal(p.$('slides').files.length, 0);
  p.fill(); await p.$('reflection').event('submit');
  const attempts = p.calls.filter(call => call.method === 'submitPresentationFeedback');
  assert.equal(attempts[1].args[0].bookingId, 'second-booking');
  assert.notEqual(attempts[1].args[0].requestId, first.requestId);
});

test('reflection without new slides thanks the presenter and refreshes the existing published deck', async () => {
  const p = page(); p.state.hasSlides = true;
  p.state.slides = [{ fileName: 'group-slides.pdf', status: 'ready_to_publish' }];
  await p.verify(); p.fill(); p.$('slides').files = [];
  p.state.slides[0].status = 'published';
  await p.$('reflection').event('submit');
  assert.equal(p.$('status').textContent, 'Your reflection has been saved. Thank you!');
  assert.equal(p.calls.filter(call => call.method === 'feedbackDashboard').length, 2);
  assert.equal(p.calls.find(call => call.method === 'submitPresentationFeedback').args[0].file, null);
  assert.equal(p.$('slides-list').children[0].textContent, 'group-slides.pdf — Published');
});

test('confirmed reflection stays saved when the slide-status refresh fails', async () => {
  const p = page(); await p.verify(); p.fill();
  p.handlers.feedbackDashboard = () => { throw Error('Connection lost'); };
  await p.$('reflection').event('submit');
  assert.equal(p.$('already-saved').hidden, false);
  assert.equal(p.$('reflection').hidden, true);
  assert.equal(p.$('status').className, 'success');
  assert.match(p.$('status').textContent, /Your reflection has been saved/);
  assert.match(p.$('status').textContent, /Refresh to see the latest slide status/);
  assert.doesNotMatch(p.$('status').textContent, /Retry|same submission/);
  assert.equal(p.$('submit').textContent, 'Submit reflection and slides');
  assert.equal(p.calls.filter(call => call.method === 'submitPresentationFeedback').length, 1);
});

test('confirmed corrected slides do not request another upload if the status refresh fails', async () => {
  const p = page(); p.state.saved = true; p.state.hasSlides = true; await p.verify();
  p.$('replacement').files = [p.selectedFile];
  p.handlers.feedbackDashboard = () => { throw Error('Connection lost'); };
  await p.$('replacement-form').event('submit');
  assert.equal(p.$('status').className, 'success');
  assert.match(p.$('status').textContent, /Updated slides uploaded for owner review/);
  assert.doesNotMatch(p.$('status').textContent, /Retry/);
  assert.equal(p.$('replacement').files.length, 0);
  assert.equal(p.calls.filter(call => call.method === 'submitPresenterSlides').length, 1);
});

test('oversized file errors do not send a backend upload or discard answers', async () => {
  const p = page(); await p.verify(); p.fill(); p.$('slides').files = [{ ...p.selectedFile, size: 11 * 1024 * 1024 }];
  await p.$('reflection').event('submit');
  assert.equal(p.calls.some(call => call.method === 'submitPresentationFeedback'), false);
  assert.match(p.$('status').textContent, /no larger than 10 MB/);
  assert.equal(p.$('went-well').value, 'Everyone took part.');
  assert.equal(p.$('submit').disabled, false);
});

test('submitted feedback offers corrected slide upload and displays review notes as text', async () => {
  const p = page(); p.state.saved = true; p.state.hasSlides = true;
  p.state.slides = [{ fileName: 'slides.pdf', status: 'needs_changes', reviewNotes: 'Remove contact info; <script> is ordinary text.' }];
  await p.verify();
  assert.equal(p.$('reflection').hidden, true);
  assert.equal(p.$('slide-status').hidden, false);
  assert.match(p.$('slides-list').children[0].textContent, /Remove contact info/);
  p.$('replacement').files = [p.selectedFile];
  await p.$('replacement-form').event('submit');
  assert.equal(p.calls.filter(call => call.method === 'submitPresenterSlides').length, 1);
  assert.equal(p.calls.filter(call => call.method === 'submitPresentationFeedback').length, 0);
  assert.match(p.$('status').textContent, /Updated slides uploaded/);
});

test('expired corrected-slide upload can be resumed without losing the chosen file', async () => {
  const p = page(); p.state.saved = true; p.state.hasSlides = true; await p.verify();
  p.$('replacement').files = [p.selectedFile]; p.state.expired = true;
  await p.$('replacement-form').event('submit');
  assert.equal(p.$('replacement').files[0], p.selectedFile);
  assert.equal(p.$('verification').hidden, false);
  await p.verify(); await p.$('replacement-form').event('submit');
  const attempts = p.calls.filter(call => call.method === 'submitPresenterSlides');
  assert.equal(attempts[0].args[0].requestId, attempts[1].args[0].requestId);
  assert.match(p.$('status').textContent, /Updated slides uploaded/);
});

test('signout in another form cancels a pending file read without uploading or restoring its draft', async () => {
  for (const replacement of [false, true]) {
    const options = { deferFileRead: true };
    const p = page(options); p.state.saved = replacement; p.state.hasSlides = replacement;
    await p.verify(); p.fill(); p.$('replacement').files = [p.selectedFile];
    const submitted = p.$(replacement ? 'replacement-form' : 'reflection').event('submit');
    await pause();
    p.events.storage({ key: 'csw:verified-session:v1', newValue: null });
    p.finishFileRead(); await submitted;
    assert.equal(p.calls.some(call => ['submitPresentationFeedback', 'submitPresenterSlides'].includes(call.method)), false);
    assert.equal(p.$('signed-in').textContent, '');
    assert.equal(p.$('slides').files.length, 0);
    assert.equal(p.$('replacement').files.length, 0);
    options.deferFileRead = false;
    await p.verify(); p.fill(); p.$('replacement').files = [p.selectedFile];
    await p.$(replacement ? 'replacement-form' : 'reflection').event('submit');
    assert.equal(p.calls.filter(call => ['submitPresentationFeedback', 'submitPresenterSlides'].includes(call.method)).length, 1);
  }
});
