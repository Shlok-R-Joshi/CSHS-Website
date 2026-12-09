const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createMockServer, NOW, IDENTITIES } = require('../scripts/mock-server.cjs');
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
  return { callbacks, saved, elements, location, requests, get reloads() { return reloads; },
    find: id => elements.find(item => item.id === id),
  };
}

test('local role controls verify a real mock OTP and preserve normal backend permissions', async t => {
  const preview = createMockServer(), origin = await preview.listen(0);
  t.after(() => preview.close());
  const page = browser(origin);
  await page.callbacks.DOMContentLoaded();
  const picker = page.find('cshs-demo-account'), submit = page.find('cshs-demo-signin');
  assert.ok(page.find('cshs-demo-controls'));
  assert.ok(picker.children.some(option => option.value === IDENTITIES.owner));
  assert.equal(submit.disabled, false);
  picker.value = IDENTITIES.student;
  await submit.onclick();
  assert.equal(page.reloads, 1);
  const session = JSON.parse(page.saved.get('csw:verified-session:v1'));
  assert.equal(session.email, IDENTITIES.student);
  assert.equal(session.expiresAt, Date.parse(NOW) + 1800000);
  assert.equal(preview.state.h.c.identity_(session.token), IDENTITIES.student);
  assert.equal(preview.state.h.c.tutoringDashboard(session.token).role, '');
  assert.ok(preview.snapshot().mail.some(item => item.to === IDENTITIES.student && /Your code is \d{6}/.test(item.body)));
  assert.deepEqual(page.requests.filter(item => item.url === '/__mock/rpc').map(item => JSON.parse(item.init.body).method), ['requestCode', 'verifyCode']);
  // Visiting the same-tab forms retains this tab's ordinary verified identity.
  const tutoring = page.elements.find(item => item.tag === 'a' && item.href === '/mock-app?view=tutoring');
  assert.equal(tutoring.target, undefined);
  page.saved.delete('csw:verified-session:v1');
  page.find('cshs-demo-controls').listeners.toggle();
  assert.equal(page.find('cshs-demo-status').textContent, 'This tab is signed out.');
  assert.equal(page.saved.has('csw:verified-session:v1'), false);
});

test('local controls do not duplicate in iframes and failed verification does not replace identity', async t => {
  const preview = createMockServer(), origin = await preview.listen(0);
  t.after(() => preview.close());
  const frame = browser(origin, { iframe: true });
  await frame.callbacks.DOMContentLoaded();
  assert.equal(frame.find('cshs-demo-controls'), undefined);
  assert.equal(frame.requests.length, 0);
  const page = browser(origin);
  await page.callbacks.DOMContentLoaded();
  page.find('cshs-demo-account').value = 'not-a-school-email';
  await page.find('cshs-demo-signin').onclick();
  assert.equal(page.reloads, 0);
  assert.equal(page.saved.size, 0);
  assert.equal(page.find('cshs-demo-signin').disabled, false);
  assert.match(page.find('cshs-demo-status').textContent, /school email/);
});
