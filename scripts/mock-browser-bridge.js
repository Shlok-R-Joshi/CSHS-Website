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

  // Local inspection tools are absent from deployed pages and nested forms.
  function addPreviewTools() {
    if (window.top !== window) return;
    const sessionKey = 'csw:verified-session:v1';
    const node = (tag, text) => {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const style = node('style', `
      body { padding-bottom: 90px !important; }
      #cshs-preview-tools { position: fixed; z-index: 99999; bottom: 10px; right: 10px;
        width: min(430px, calc(100vw - 20px)); box-sizing: border-box; padding: 12px 16px;
        border: 2px solid #efbd55; border-radius: 12px; background: #172435; color: #fff;
        font: 14px/1.5 system-ui, sans-serif; box-shadow: 0 4px 20px #0005; }
      #cshs-preview-tools summary { cursor: pointer; font-weight: 700; }
      #cshs-preview-tools p { margin: 8px 0; }
      #cshs-preview-tools a { color: #b9dcff; display: inline-block; margin-right: 12px; }
    `);
    document.head.append(style);
    const panel = node('details');
    panel.id = 'cshs-preview-tools';
    panel.append(node('summary', 'Local preview tools'));
    const navigation = node('nav');
    for (const [label, href] of [['Full website', '/'], ['Tutoring', '/mock-app?view=tutoring'], ['CS Wednesday signup', '/mock-app'], ['Tools & reset', '/__mock'], ['Local inbox', '/__mock/inbox']]) {
      const link = node('a', label);
      link.href = href;
      if (href.startsWith('/__mock')) { link.target = '_blank'; link.rel = 'noopener'; }
      navigation.append(link);
    }
    panel.append(navigation, node('p', 'Use the normal sign-in form, then read your code in the local inbox. Nothing here sends real email.'));
    const status = node('p');
    status.id = 'cshs-preview-status';
    status.setAttribute('role', 'status');
    function showIdentity() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
        status.textContent = saved?.email && saved.expiresAt > window.Date.now()
          ? 'This tab: ' + saved.email : 'This tab is signed out.';
      } catch (_) { status.textContent = 'Use normal email verification if browser storage is unavailable.'; }
    }
    panel.append(status);
    panel.addEventListener('toggle', showIdentity);
    document.body.append(panel);
    showIdentity();
  }
  if (document.readyState === 'loading' || !document.readyState) document.addEventListener('DOMContentLoaded', addPreviewTools);
  else addPreviewTools();
})();
