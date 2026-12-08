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
function page(h, sessionStorage, overrides = {}) {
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
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    window, google, sessionStorage, crypto, Date: h.c.Date, setTimeout, clearTimeout,
    location: { hostname: '127.0.0.1' },
    document: { getElementById: $, createElement: tag => new Element(tag), createTextNode: text => text,
      querySelectorAll: () => [...elements.values()], documentElement: { scrollHeight: 800 }, body: new Element() }
  });
  return { $, calls, events, async click(id) { $(id).onclick(); await pause(); }, async submit(id) { $(id).onsubmit({ preventDefault() {} }); await pause(); } };
}

function saved(h, email = 'hcps-joshisr1@henricostudents.org') {
  return { token: h.login(email), email, expiresAt: h.c.Date.now() + 1800000 };
}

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
  const h = backend(), auth = { ...saved(h, 'student@henricostudents.org'), role: 'owner' };
  const store = storage(auth), p = page(h, store); await pause();
  assert.equal(p.$('moderation').hidden, true);
  assert.equal(p.$('verification').hidden, false);
  assert.equal(p.$('queue').children.length, 0);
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
