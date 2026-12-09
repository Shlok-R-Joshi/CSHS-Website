// Loaded only by scripts/mock-server.cjs, never by the deployed website.
(() => {
  if (location.hostname !== '127.0.0.1') throw new Error('Mock bridge requires the local preview.');
  const NativeDate = window.Date;
  let now = document.querySelector('meta[name="csw-mock-now"]')?.content;
  class MockDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [now || NativeDate.now()])); }
    static now() { return now ? NativeDate.parse(now) : NativeDate.now(); }
  }
  window.Date = MockDate;
  function chain(success, failure, userObject) {
    return new Proxy({}, { get(_, method) {
      if (method === 'withSuccessHandler') return fn => chain(fn, failure, userObject);
      if (method === 'withFailureHandler') return fn => chain(success, fn, userObject);
      if (method === 'withUserObject') return value => chain(success, failure, value);
      if (typeof method !== 'string' || method === 'then') return undefined;
      return (...args) => {
        fetch('/__mock/rpc', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSHS-Mock': '1' },
          body: JSON.stringify({ method, args }), credentials: 'same-origin',
        }).then(async response => {
          const result = await response.json();
          if (result.now) now = result.now;
          if (!response.ok || !result.ok) throw new Error(result.error || 'Local mock request failed.');
          if (success) success(result.value, userObject);
        }).catch(error => { if (failure) failure(error, userObject); else console.error(error); });
      };
    } });
  }
  window.google = { script: {
    run: chain(),
    url: { getLocation(callback) {
      const query = new URLSearchParams(location.search), parameter = {}, parameters = {};
      for (const [key, value] of query) { parameter[key] ??= value; (parameters[key] ||= []).push(value); }
      queueMicrotask(() => callback({ parameter, parameters, hash: location.hash.slice(1) }));
    } },
    host: { close() {}, setHeight() {}, setWidth() {} },
  } };
  // The CSP blocks remote resources; also intercept clicks constructed by the real UI.
  document.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[href]');
    if (!anchor) return;
    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin) {
      event.preventDefault();
      window.open('/__mock/external?target=' + encodeURIComponent(url.href), '_blank', 'noopener');
    }
  }, true);

  // Demo-only controls are deliberately absent from deployed pages and nested forms.
  async function addDemoControls() {
    if (window.top !== window) return;
    const sessionKey = 'csw:verified-session:v1';
    const node = (tag, text) => {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const style = node('style', `
      body { padding-bottom: 90px !important; }
      #cshs-demo-controls { position: fixed; z-index: 99999; bottom: 10px; right: 10px;
        width: min(430px, calc(100vw - 20px)); box-sizing: border-box; padding: 12px 16px;
        border: 2px solid #efbd55; border-radius: 12px; background: #172435; color: #fff;
        font: 14px/1.5 system-ui, sans-serif; box-shadow: 0 4px 20px #0005; }
      #cshs-demo-controls summary { cursor: pointer; font-weight: 700; }
      #cshs-demo-controls p { margin: 8px 0; }
      #cshs-demo-controls a { color: #b9dcff; display: inline-block; margin-right: 12px; }
      #cshs-demo-controls label { display: block; margin-top: 10px; }
      #cshs-demo-controls select, #cshs-demo-controls button { font: inherit; margin: 6px 6px 0 0;
        padding: 7px 10px; border-radius: 6px; background: #fff; color: #172435; }
      #cshs-demo-controls select { max-width: 100%; }
    `);
    document.head.append(style);
    const panel = node('details');
    panel.id = 'cshs-demo-controls';
    panel.append(node('summary', 'LOCAL MOCK ONLY · Demo controls'));
    const navigation = node('nav');
    for (const [label, href] of [['Full website', '/'], ['Tutoring', '/mock-app?view=tutoring'], ['CS Wednesday signup', '/mock-app'], ['Scenarios & reset', '/__mock'], ['Mock inbox', '/__mock/inbox']]) {
      const link = node('a', label);
      link.href = href;
      if (href.startsWith('/__mock')) { link.target = '_blank'; link.rel = 'noopener'; }
      navigation.append(link);
    }
    panel.append(navigation, node('p', 'Try a role below. Verification and all messages stay in this local demo.'));
    const status = node('p');
    status.id = 'cshs-demo-status';
    status.setAttribute('role', 'status');
    function showIdentity() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
        status.textContent = saved?.email && saved.expiresAt > window.Date.now()
          ? 'This tab: ' + saved.email : 'This tab is signed out.';
      } catch (_) { status.textContent = 'Use normal email verification if browser storage is unavailable.'; }
    }
    const label = node('label', 'Demo account '), select = node('select');
    select.id = 'cshs-demo-account';
    label.append(select);
    const signIn = node('button', 'Use this account');
    signIn.type = 'button'; signIn.id = 'cshs-demo-signin'; signIn.disabled = true;
    panel.append(label, signIn, status);
    panel.addEventListener('toggle', showIdentity);
    document.body.append(panel);
    showIdentity();
    const readState = async () => {
      const response = await fetch('/__mock/state', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Could not load the local demo accounts.');
      return response.json();
    };
    const call = (method, ...args) => new Promise((resolve, reject) => {
      window.google.script.run.withSuccessHandler(resolve).withFailureHandler(reject)[method](...args);
    });
    try {
      const state = await readState();
      for (const [role, email] of Object.entries(state.identities)) {
        const option = node('option', role + ' — ' + email);
        option.value = email;
        select.append(option);
      }
      try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
        if (saved?.expiresAt > window.Date.now() && Object.values(state.identities).includes(saved.email)) select.value = saved.email;
      } catch (_) {} // The normal verification form still works without session storage.
      signIn.disabled = false;
      signIn.onclick = async () => {
        signIn.disabled = true;
        status.textContent = 'Verifying this local demo account…';
        try {
          const email = select.value;
          await call('requestCode', email);
          const state = await readState();
          const message = state.mail.slice().reverse().find(item => item.to === email && /Your code is \d{6}/.test(item.body));
          const code = message?.body.match(/Your code is (\d{6})/)?.[1];
          if (!code) throw new Error('Open the mock inbox to find the verification code.');
          const verified = await call('verifyCode', email, code);
          sessionStorage.setItem(sessionKey, JSON.stringify({ token: verified.token, email: verified.email, expiresAt: verified.expiresAt }));
          location.reload();
        } catch (error) {
          status.textContent = error.message || 'Could not sign in. Use the email form and mock inbox.';
          signIn.disabled = false;
        }
      };
    } catch (error) { status.textContent = error.message; }
  }
  if (document.readyState === 'loading' || !document.readyState) document.addEventListener('DOMContentLoaded', addDemoControls);
  else addDemoControls();
})();
