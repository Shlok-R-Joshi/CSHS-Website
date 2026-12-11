(() => {
  const config = window.CSW_BOOKING || {};
  const live = /^https:\/\/script\.google\.com\/(?:a\/macros\/henricostudents\.org\/s|macros\/s)\/[\w-]+\/exec$/.test(config.webAppUrl || '');
  const mock = config.mockMode === true && ['localhost', '127.0.0.1'].includes(location.hostname) && config.webAppUrl === location.origin + '/mock-app';
  if (!live && !mock) return;
  document.querySelectorAll('[data-csw-view]').forEach(section => {
    const view = section.dataset.cswView;
    if (!['signup', 'tutoring', 'feedback', 'archive'].includes(view) ||
        (view !== 'signup' && config[view + 'Enabled'] !== true)) return;
    const frame = section.querySelector('[data-csw-frame]');
    const status = section.querySelector('[data-csw-status]');
    const help = section.querySelector('[data-csw-help]');
    const url = new URL(config.webAppUrl);
    if (view !== 'signup') url.searchParams.set('view', view);
    const query = new URLSearchParams(location.search);
    const booking = query.get('booking') || '';
    const date = query.get('date') || '';
    if (view === 'feedback' && /^[A-Za-z0-9_-]{1,100}$/.test(booking)) url.searchParams.set('booking', booking);
    if (view === 'signup' && /^\d{4}-\d{2}-\d{2}$/.test(date)) url.searchParams.set('date', date);
    if (['signup', 'archive'].includes(view) && query.get('manage') === '1') url.searchParams.set('manage', '1');
    const embedId = crypto.randomUUID(); url.searchParams.set('embedId', embedId);
    frame.src = url.href; frame.hidden = false;
    status.textContent = 'Loading…';
    const timeout = setTimeout(() => {
      frame.hidden = true; status.hidden = false;
      status.textContent = 'Sign in to your HCPS Google account and refresh this page.';
      if (help) help.hidden = false;
    }, 12000);
    window.addEventListener('message', event => {
      const trusted = mock ? event.origin === location.origin : /^https:\/\/[a-z0-9-]+\.googleusercontent\.com$/.test(event.origin);
      const type = view === 'tutoring' ? 'tutoring:resize' : 'csw:resize';
      if (!trusted || !event.data || event.data.embedId !== embedId || event.data.type !== type) return;
      const height = Number(event.data.height);
      if (!Number.isFinite(height)) return;
      clearTimeout(timeout); frame.hidden = false; status.hidden = true;
      if (help) help.hidden = true;
      frame.style.height = Math.min(12000, Math.max(220, height)) + 'px';
    });
  });
})();
