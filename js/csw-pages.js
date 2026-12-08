(() => {
  const config = window.CSW_BOOKING || {};
  const live = /^https:\/\/script\.google\.com\/(?:a\/macros\/henricostudents\.org\/s|macros\/s)\/[\w-]+\/exec$/.test(config.webAppUrl || '');
  const mock = config.mockMode === true && ['localhost', '127.0.0.1'].includes(location.hostname) && config.webAppUrl === location.origin + '/mock-app';
  if (!live && !mock) return;
  document.querySelectorAll('[data-csw-view]').forEach(section => {
    const view = section.dataset.cswView;
    if (!['feedback', 'archive'].includes(view) || config[view + 'Enabled'] !== true) return;
    const frame = section.querySelector('[data-csw-frame]');
    const link = section.querySelector('[data-csw-open]');
    const status = section.querySelector('[data-csw-status]');
    const url = new URL(config.webAppUrl);
    url.searchParams.set('view', view);
    const query = new URLSearchParams(location.search);
    const booking = query.get('booking') || '';
    if (/^[A-Za-z0-9_-]{1,100}$/.test(booking)) url.searchParams.set('booking', booking);
    if (query.get('manage') === '1') url.searchParams.set('manage', '1');
    link.href = url.href; link.hidden = false;
    const embedId = crypto.randomUUID(); url.searchParams.set('embedId', embedId);
    frame.src = url.href; frame.hidden = false;
    status.textContent = 'Loading…';
    const timeout = setTimeout(() => {
      frame.hidden = true; status.hidden = false;
      status.textContent = 'Use the link below to sign in with your HCPS Google account. You can complete this there, or return and refresh this page.';
    }, 12000);
    window.addEventListener('message', event => {
      const trusted = mock ? event.origin === location.origin : /^https:\/\/[a-z0-9-]+\.googleusercontent\.com$/.test(event.origin);
      if (!trusted || !event.data || event.data.embedId !== embedId || event.data.type !== 'csw:resize') return;
      const height = Number(event.data.height);
      if (!Number.isFinite(height)) return;
      clearTimeout(timeout); frame.hidden = false; status.hidden = true;
      frame.style.height = Math.min(12000, Math.max(640, height)) + 'px';
    });
  });
})();
