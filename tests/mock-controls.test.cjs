const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createMockServer, NOW } = require('../scripts/mock-server.cjs');
const bridge = fs.readFileSync(path.join(__dirname, '../scripts/mock-browser-bridge.js'), 'utf8');

function browser(origin, options = {}) {
  const callbacks = {}, saved = new Map(), elements = [];
  function element(tag) {
    const item = { tag, children: [], listeners: {}, textContent: '', value: '',
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, callback) { this.listeners[name] = callback; },
    };
    elements.push(item);
    return item;
  }
  let reloads = 0, requests = [];
  const location = { hostname: '127.0.0.1', origin, href: origin + '/', search: '', hash: '', reload() { reloads++; } };
  const window = { Date, open() {} };
  window.top = options.iframe ? {} : window;
  const document = { readyState: 'loading', head: element('head'), body: element('body'),
    createElement: element, querySelector: () => ({ content: NOW }),
    addEventListener(name, callback) { callbacks[name] = callback; },
  };
  const sessionStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  const context = { window, document, location, sessionStorage, URL, URLSearchParams, queueMicrotask, console,
    fetch: (url, init) => { requests.push({ url, init }); return fetch(origin + url, init); },
  };
  vm.runInNewContext(bridge, context);
  return { callbacks, saved, elements, location, requests, window, get reloads() { return reloads; },
    find: id => elements.find(item => item.id === id),
  };
}

test('local tools retain navigation and verification guidance without fake accounts or automatic mail', async t => {
  const preview = createMockServer(), origin = await preview.listen(0);
  t.after(() => preview.close());
  const page = browser(origin);
  await page.callbacks.DOMContentLoaded();
  assert.ok(page.find('cshs-preview-tools'));
  assert.equal(page.find('cshs-demo-account'), undefined);
  assert.equal(page.find('cshs-demo-signin'), undefined);
  assert.equal(page.elements.some(element => element.tag === 'select' || element.tag === 'option'), false);
  assert.ok(page.elements.some(element => /normal sign-in form/.test(element.textContent)));
  assert.equal(page.reloads, 0);
  assert.equal(page.saved.size, 0);
  assert.equal(page.requests.length, 0);
  assert.deepEqual(preview.snapshot().mail, []);
  const tutoring = page.elements.find(item => item.tag === 'a' && item.href === '/mock-app?view=tutoring');
  assert.equal(tutoring.target, undefined);
  const inbox = page.elements.find(item => item.tag === 'a' && item.href === '/__mock/inbox');
  assert.equal(inbox.target, '_blank');
  // The normal forms still use the real mock OTP handlers; tools do not bypass them.
  const call = (method, ...args) => new Promise((resolve, reject) => page.window.google.script.run.withSuccessHandler(resolve).withFailureHandler(reject)[method](...args));
  const email = 'student@henricostudents.org';
  await call('requestCode', email);
  const message = preview.snapshot().mail.find(item => item.to === email && /Your code is \d{6}/.test(item.body));
  const session = await call('verifyCode', email, message.body.match(/Your code is (\d{6})/)[1]);
  assert.equal(preview.state.h.c.identity_(session.token), email);
  assert.equal(session.expiresAt, Date.parse(NOW) + 1800000);
  assert.equal(page.saved.size, 0, 'tools never write a session automatically');
  page.saved.set('csw:verified-session:v1', JSON.stringify(session));
  page.find('cshs-preview-tools').listeners.toggle();
  assert.equal(page.find('cshs-preview-status').textContent, 'This tab: ' + email);
  page.saved.delete('csw:verified-session:v1');
  page.find('cshs-preview-tools').listeners.toggle();
  assert.equal(page.find('cshs-preview-status').textContent, 'This tab is signed out.');
  assert.equal(page.saved.has('csw:verified-session:v1'), false);
});

test('local tools do not duplicate in iframes or replace a stored identity', async t => {
  const preview = createMockServer(), origin = await preview.listen(0);
  t.after(() => preview.close());
  const frame = browser(origin, { iframe: true });
  await frame.callbacks.DOMContentLoaded();
  assert.equal(frame.find('cshs-preview-tools'), undefined);
  assert.equal(frame.requests.length, 0);
  const page = browser(origin);
  const session = { email:'student@henricostudents.org', token:'existing-token', expiresAt:Date.parse(NOW) + 1800000 };
  page.saved.set('csw:verified-session:v1', JSON.stringify(session));
  await page.callbacks.DOMContentLoaded();
  assert.equal(page.reloads, 0);
  assert.equal(page.requests.length, 0);
  assert.deepEqual(JSON.parse(page.saved.get('csw:verified-session:v1')), session);
  assert.equal(page.find('cshs-preview-status').textContent, 'This tab: ' + session.email);
});
