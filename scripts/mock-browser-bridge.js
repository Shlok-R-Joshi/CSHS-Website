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
})();
