#!/usr/bin/env node
// Local-only preview: all Google services are replaced by in-memory test doubles.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const harness = require('../tests/helpers/booking-harness.cjs');
const { installMockServices, pdfFixture, pptxFixture } = require('../tests/helpers/mock-services.cjs');
const { EXTRA_IDENTITIES, populateDemo } = require('./mock-fixtures.cjs');
const { mockSlidePreview } = require('./mock-slide-preview.cjs');
const ROOT = path.resolve(__dirname, '..');
const NOW = '2026-12-09T18:05:00.000Z';
const MAX_BODY = 15 * 1024 * 1024;
const PUBLIC_METHODS = new Set([
  'getAvailability', 'getClubCalendar', 'requestCode', 'verifyCode', 'bookSlot', 'myBookings',
  'editBooking', 'cancelBooking', 'dashboardAccess', 'setDashboardAccess', 'calendarSettings',
  'saveCalendarSettings', 'updateCalendarEvents', 'organizerApproveBooking', 'organizerEditBooking',
  'organizerCancelBooking', 'organizerBookings', 'tutoringSubmit', 'tutoringDashboard',
  'tutoringApprove', 'tutoringClose', 'feedbackDashboard', 'submitPresentationFeedback',
  'submitPresenterSlides', 'ownerUploadPresentation', 'presentationReviewQueue',
  'presenterFeedbackForOwner', 'feedbackDeliveryStatus', 'ownerPresentationBookings',
  'reviewPresentation', 'publishPresentation', 'unpublishPresentation', 'publishedPresentations',
  'getSchoologyReminder',
]);
const IDENTITIES = {
  owner: 'hcps-joshisr1@henricostudents.org', presenter: 'mock-presenter@henricostudents.org',
  copresenter: 'mock-copresenter@henricostudents.org', student: 'mock-student@henricostudents.org',
  tutor: 'mock-tutor@henricostudents.org', manager: 'mock-manager@henricostudents.org',
  viewer: 'mock-viewer@henricostudents.org', outsider: 'mock-new-student@henricostudents.org',
  ...EXTRA_IDENTITIES,
};
function seedState(origin) {
  const h = harness(), services = installMockServices(h, { origin: origin + '/mock-app' });
  for (const name of ['Tutoring.gs', 'SchoolSetup.gs', 'Feedback.gs', 'Schoology.gs']) {
    const filename = path.join(ROOT, 'booking', name);
    if (fs.existsSync(filename)) vm.runInContext(fs.readFileSync(filename, 'utf8'), h.c, { filename });
  }
  h.props.set('SITE_URL', 'https://mock.cshs.local/html/CSW.html');
  h.props.set('CONTACT_EMAIL', IDENTITIES.owner);
  h.props.set('LUNCH_START', '11:55'); h.props.set('LUNCH_END', '12:25'); h.props.set('ROOM', 'MOCK SC2');
  h.props.set('dashboard-access:' + IDENTITIES.manager, JSON.stringify({ role: 'manager' }));
  h.props.set('dashboard-access:' + IDENTITIES.viewer, JSON.stringify({ role: 'viewer' }));
  h.setTime('2026-12-01T15:00:00Z');
  const token = h.login(IDENTITIES.presenter);
  const completed = h.c.bookSlot({ ...h.input(token, '2026-12-09'),
    topic: 'MOCK: Digital twins', activity: 'Build a tiny simulated system together.',
    presenters: [{ name: 'Mock Presenter', email: IDENTITIES.presenter }, { name: 'Mock Co-Presenter', email: IDENTITIES.copresenter }],
  });
  h.c.organizerApproveBooking(h.owner(), completed.id);
  const upcoming = h.c.bookSlot({ ...h.input(token, '2026-12-16'), topic: 'MOCK: Exploring trees',
    presenters: [{ name: 'Mock Presenter', email: IDENTITIES.presenter }],
  });
  h.c.organizerApproveBooking(h.owner(), upcoming.id);
  const availability = Array.from({ length: 5 }, (_, day) => [0, 1, 2, 3].map(period => `${day + 1}:${period}`)).flat();
  const tutor = h.c.tutoringSubmit({ kind: 'tutor', token: h.login(IDENTITIES.tutor), requestId: crypto.randomUUID(),
    name: 'Alex Kim (demo)', courses: ['AP Computer Science A'], completed: true, availability });
  const studentToken = h.login(IDENTITIES.student);
  function request(date, details) { return h.c.tutoringSubmit({ kind: 'request', token: studentToken,
    requestId: crypto.randomUUID(), name: 'Jamie Wilson (demo)', course: 'AP Computer Science A', details, date, availability }); }
  const attendance = request('2026-12-08', 'MOCK: Review arrays and loop boundaries.');
  h.c.tutoringApprove({ token: h.owner(), id: attendance.id, tutorId: tutor.id, date: '2026-12-08',
    period: '0', start: '11:55', end: '12:25', schoolDayConfirmed: true });
  const pending = request('2026-12-10', 'MOCK: Practice recursive methods.\nBring a short example.');
  h.c.setupPresentationFeedback(); h.c.enablePresentationFeedback();
  const examples = populateDemo(h, IDENTITIES, NOW);
  // Keep a useful starter inbox instead of every historical fixture-creation notice.
  const upcomingRecipients = [IDENTITIES.principlesStudent, IDENTITIES.principlesTutor, IDENTITIES.appStudent, IDENTITIES.appTutor];
  const starterMail = h.mail.filter(args => {
    const message = typeof args[0] === 'object' ? args[0] : { to: args[0], subject: args[1] };
    return String(message.subject || '').endsWith('Tutoring session approved') && upcomingRecipients.includes(message.to);
  });
  h.mail.splice(0, h.mail.length, ...starterMail);
  h.setTime(NOW); h.cache.clear();
  h.c.runEmailReminders();
  return { h, services, ids: { completed: completed.id, upcoming: upcoming.id, tutor: tutor.id, attendance: attendance.id, pending: pending.id, ...examples } };
}
function escape(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} — local mock</title><style>body{font:16px system-ui;max-width:1100px;margin:32px auto;padding:0 24px;color:#172435;background:#f5f7fb}nav,section,article{background:white;padding:20px;margin:16px 0;border:1px solid #d1d9e4;border-radius:12px}a{color:#184fa3}nav a{display:inline-block;margin:6px 14px 6px 0}code,pre{overflow-wrap:anywhere;white-space:pre-wrap}table{border-collapse:collapse;width:100%}td,th{text-align:left;border-bottom:1px solid #ddd;padding:8px}button{padding:10px;margin:5px}small{color:#526170}</style></head><body><h1>${escape(title)}</h1><p><strong>LOCAL MOCK ONLY.</strong> No Google connection, real emails, deployment, or permanent storage. Restart or reset erases all mock records.</p><nav><a href="/__mock">Dashboard</a><a href="/__mock/inbox">Mock inbox</a><a href="/__mock/storage">Mock uploads</a><a href="/__mock/calendar">Mock calendar</a></nav>${body}</body></html>`;
}
function mailSnapshot(mail, origin) {
  return mail.map((args, index) => {
    const message = typeof args[0] === 'object' ? args[0] : { to: args[0], subject: args[1], body: args[2] };
    return { index, ...message, body: String(message.body || '').replaceAll('https://mock.cshs.local', origin) };
  });
}
function rewriteHTML(html, now) {
  html = html.replace(/https:\/\/script\.google\.com\/(?:a\/macros\/henricostudents\.org\/s|macros\/s)\/[\w-]+\/exec/g, '/mock-app');
  html = html.replace(/\b(src|href)=(['"])(https?:\/\/[^'"\s]+|mailto:[^'"\s]+)\2/gi,
    (_, attribute, quote, url) => `${attribute}=${quote}/__mock/external?target=${encodeURIComponent(url)}${quote}`);
  const injection = `<meta name="csw-mock-now" content="${now}"><script src="/__mock/bridge.js"></script>`;
  return html.replace(/<head([^>]*)>/i, `<head$1>${injection}`);
}
function createMockServer(options = {}) {
  let origin = options.origin || 'http://127.0.0.1:8769', state = seedState(origin);
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
  };
  function send(response, code, value, type = 'text/html; charset=utf-8', extra = {}) {
    response.writeHead(code, { ...headers, 'Content-Type': type, ...extra }); response.end(value);
  }
  function json(response, code, value) {
    const output = JSON.stringify(value, (key, item) => {
      if (key === 'embedUrl' && typeof item === 'string') {
        const match = item.match(/^https:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)\/preview(?:\?resourcekey=[A-Za-z0-9_-]+)?$/);
        if (match && state.services.files.has(match[1])) return '/__mock/preview/' + match[1];
      }
      return item;
    });
    send(response, code, output, 'application/json; charset=utf-8');
  }
  function snapshot() {
    return { now: new state.h.c.Date().toISOString(), identities: IDENTITIES, ids: state.ids,
      mail: mailSnapshot(state.h.mail, origin),
      files: [...state.services.files.values()].map(f => ({ id: f.id, name: f.name, bytes: f.bytes.length, access: f.access, url: f.getUrl() })),
      calendar: state.h.events.map(e => ({ title: e.title, start: e.start, end: e.end, location: e.location, description: e.description })),
      invitations: [...state.h.invites.values()],
    };
  }
  async function body(request) {
    if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw Object.assign(Error('Use application/json.'), { status: 415 });
    if (Number(request.headers['content-length']) > MAX_BODY) throw Object.assign(Error('Request exceeds the 15 MB mock limit.'), { status: 413 });
    let length = 0; const chunks = [];
    for await (const chunk of request) { length += chunk.length; if (length > MAX_BODY) throw Object.assign(Error('Request exceeds the 15 MB mock limit.'), { status: 413 }); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Object.assign(Error('Invalid JSON.'), { status: 400 }); }
  }
  const server = http.createServer(async (request, response) => {
    try {
      if (!/^127\.0\.0\.1(?::\d+)?$/.test(request.headers.host || '')) return json(response, 403, { ok: false, error: 'Use the 127.0.0.1 loopback URL.' });
      if (request.headers.origin && request.headers.origin !== origin) return json(response, 403, { ok: false, error: 'Cross-origin mock requests are blocked.' });
      const url = new URL(request.url, origin), route = url.pathname;
      if (request.method === 'POST') {
        if (request.headers['x-cshs-mock'] !== '1') return json(response, 403, { ok: false, error: 'Missing local mock request header.' });
        const data = await body(request);
        if (route === '/__mock/rpc') {
          if (!data || !PUBLIC_METHODS.has(data.method) || !Array.isArray(data.args) || data.args.length > 8 || typeof state.h.c[data.method] !== 'function')
            return json(response, 400, { ok: false, error: 'Unsupported public mock method.' });
          state.h.c.__mockArgs = data.args;
          let value;
          try { value = vm.runInContext(`${data.method}(...__mockArgs)`, state.h.c, { timeout: 10000 }); }
          finally { delete state.h.c.__mockArgs; }
          return json(response, 200, { ok: true, value: value === undefined ? null : value, now: new state.h.c.Date().toISOString() });
        }
        if (route === '/__mock/reset') { state = seedState(origin); return json(response, 200, { ok: true }); }
        if (route === '/__mock/tick') { state.h.c.runEmailReminders(); return json(response, 200, { ok: true, mailCount: state.h.mail.length }); }
        if (route === '/__mock/advance') {
          const minutes = Number(data.minutes);
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) return json(response, 400, { ok: false, error: 'Advance 1 to 10080 minutes.' });
          state.h.setTime(new state.h.c.Date(state.h.c.Date.now() + minutes * 60000).toISOString());
          return json(response, 200, { ok: true, now: new state.h.c.Date().toISOString() });
        }
        return json(response, 404, { ok: false, error: 'Unknown mock action.' });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return send(response, 405, 'Method not allowed.', 'text/plain');
      if (route === '/__mock/state') return json(response, 200, snapshot());
      if (route === '/__mock/bridge.js') return send(response, 200, fs.readFileSync(path.join(__dirname, 'mock-browser-bridge.js')), 'text/javascript; charset=utf-8');
      if (route === '/js/csw-booking-config.js') return send(response, 200,
        "window.CSW_BOOKING={mockMode:true,webAppUrl:location.origin+'/mock-app',feedbackEnabled:true,archiveEnabled:true,tutoringEnabled:true,calendarId:''};", 'text/javascript; charset=utf-8');
      if (route === '/__mock' || route === '/__mock/') {
        return send(response, 200, page('CSHS first iteration preview', `<p>Frozen clock: <strong>${escape(snapshot().now)}</strong> (Wednesday, Dec 9, 1:05 PM Eastern).</p><nav><a href="/">Full CSHS website</a><a href="/html/CSW.html">Website signup</a><a href="/mock-app">Signup app</a><a href="/html/csw-feedback.html?booking=${state.ids.completed}">Presenter reflection</a><a href="/html/CSW.html#cs-wednesday">Presentations archive</a><a href="/html/tutoring.html">Tutoring</a><a href="/mock-app?view=calendar">CS Wednesday calendar</a><a href="/mock-app?view=reminder">Schoology draft</a></nav><section><h2>Test identities</h2><p>Use one of these emails in the real form, then read its verification code in the <a href="/__mock/inbox" target="_blank">mock inbox</a>. Each identity has real backend permissions; the owner alone approves bookings and publishes slides.</p><table><tr><th>Role</th><th>Email</th></tr>${Object.entries(IDENTITIES).map(([role, email]) => `<tr><td>${role}</td><td><code>${email}</code></td></tr>`).join('')}</table></section><section><h2>Seeded scenarios</h2><p><strong>Tutoring:</strong> Four tutors cover all four courses. Eleven requests include five needing a match (one without shared availability), two upcoming sessions, one needing attendance, and completed, missed, and cancelled examples. Avery lists two preferred dates and Riley lists three, so you can try choosing an alternative date when matching.</p><p><strong>CS Wednesdays:</strong> Today has two presenters with untouched reflections and 1 PM survey emails. Dec 16 and Jan 13 are approved; Jan 6 awaits approval. Three older presentations show published slides, a deck awaiting review, and a revision request.</p><p>Upload examples: <a href="/__mock/fixtures/mock-slides.pdf" download>PDF slides</a> · <a href="/__mock/fixtures/mock-slides.pptx" download>PowerPoint slides</a>.</p><p>Try owner for matching, attendance and slide review; student for Jamie’s pending request and attendance; tutor for Alex’s assignments; principlesStudent or appStudent for an upcoming session; unmatchedStudent for a request with no shared availability; historyStudent for completed/missed/cancelled history; archivePresenter for saved reflections and the slide revision request. The main presenter and copresenter accounts still have today’s reflection to complete. All scenario names and records are fictional; the owner account address identifies your local test role. All file links and messages stay local.</p></section><section><h2>Local controls</h2><button data-action="tick">Run reminder tick</button><button data-action="advance">Advance clock one hour</button><button data-action="reset">Reset all mock data</button><p id="result" role="status"></p></section><script>document.querySelectorAll('[data-action]').forEach(b=>b.onclick=async()=>{if(b.dataset.action==='reset'&&!confirm('Erase all local mock changes?'))return;b.disabled=true;try{const r=await fetch('/__mock/'+b.dataset.action,{method:'POST',headers:{'Content-Type':'application/json','X-CSHS-Mock':'1'},body:JSON.stringify({minutes:60})});document.getElementById('result').textContent=JSON.stringify(await r.json());if(b.dataset.action!=='tick')location.reload();}finally{b.disabled=false;}});</script>`));
      }
      if (route === '/__mock/inbox') return send(response, 200, page('Mock inbox', `<p>Only test messages generated by the real handlers appear here. Refresh after requesting a code.</p><button onclick="location.reload()">Refresh inbox</button>${snapshot().mail.slice().reverse().map(m => `<article><strong>${escape(m.subject)}</strong><p>To: ${escape(m.to)}</p><pre>${escape(m.body)}</pre></article>`).join('') || '<p>No messages yet.</p>'}`));
      if (route === '/__mock/storage') return send(response, 200, page('Mock uploads', `<p>This test-only inspector can see private uploads; normal students only see their own submissions and published archive entries.</p>${snapshot().files.map(f => `<article><a href="${f.url}">${escape(f.name)}</a><p>${f.bytes} bytes · ${escape(f.access)}</p></article>`).join('') || '<p>No files uploaded yet.</p>'}`));
      if (route === '/__mock/calendar') return send(response, 200, page('Mock calendar', `<p>Public availability and private invitations below are isolated test data.</p><pre>${escape(JSON.stringify({ publicEvents: snapshot().calendar, privateInvitations: snapshot().invitations }, null, 2))}</pre>`));
      if (route === '/__mock/external') return send(response, 200, page('External navigation blocked', `<p>The local preview does not contact external websites or send email.</p><p>Blocked target: <code>${escape(url.searchParams.get('target') || '')}</code></p>`));
      if (route === '/__mock/fixtures/mock-slides.pdf' || route === '/__mock/fixtures/mock-slides.pptx') {
        const pdf = route.endsWith('.pdf');
        return send(response, 200, pdf ? pdfFixture() : pptxFixture(), pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation', { 'Content-Disposition': `attachment; filename="mock-slides.${pdf ? 'pdf' : 'pptx'}"` });
      }
      if (route.startsWith('/__mock/preview/')) {
        const file = state.services.files.get(route.slice('/__mock/preview/'.length));
        if (!file || file.trashed) return send(response, 404, 'Mock file not found.', 'text/plain');
        return send(response, 200, mockSlidePreview(file));
      }
      if (route.startsWith('/__mock/files/')) {
        const file = state.services.files.get(route.slice('/__mock/files/'.length));
        if (!file || file.trashed) return send(response, 404, 'Mock file not found.', 'text/plain');
        return send(response, 200, file.bytes, file.mimeType, { 'Content-Disposition': `${url.searchParams.has('download') ? 'attachment' : 'inline'}; filename="${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}"` });
      }
      if (route === '/mock-app') {
        const views = { feedback: 'FeedbackPage.html', archive: 'Archive.html', tutoring: 'TutoringPage.html', calendar: 'Calendar.html', reminder: 'SchoologyReminder.html' };
        const view = url.searchParams.get('view');
        if (view && !Object.prototype.hasOwnProperty.call(views, view)) return send(response, 404, 'Unknown mock app view.', 'text/plain');
        return send(response, 200, rewriteHTML(fs.readFileSync(path.join(ROOT, 'booking', views[view] || 'Widget.html'), 'utf8'), snapshot().now));
      }
      let pathname;
      try { pathname = decodeURIComponent(route === '/' ? '/index.html' : route); } catch { return send(response, 400, 'Invalid path.', 'text/plain'); }
      const allowed = /^(?:\/index\.html|\/(?:html|css|js|images|img|data|fonts|media|assets|presentations)\/[A-Za-z0-9_./ %()-]+)$/;
      const filename = path.resolve(ROOT, '.' + pathname), extension = path.extname(filename).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
      if (!allowed.test(pathname) || pathname.split('/').includes('..') || !filename.startsWith(ROOT + path.sep) || !types[extension] || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) return send(response, 404, 'Local preview file not found.', 'text/plain');
      const content = fs.readFileSync(filename);
      return send(response, 200, extension === '.html' ? rewriteHTML(content.toString('utf8'), snapshot().now) : content, types[extension]);
    } catch (error) {
      if (!response.headersSent) json(response, error.status || 400, { ok: false, error: error.message || 'Local mock request failed.' });
      else response.end();
    }
  });
  return {
    server, get state() { return state; }, snapshot,
    async listen(port = 8769) {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      origin = 'http://127.0.0.1:' + server.address().port;
      state.h.c.ScriptApp.getService = () => ({ getUrl: () => origin + '/mock-app' });
      return origin;
    },
    close: () => new Promise((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections?.(); }),
  };
}
if (require.main === module) {
  const preview = createMockServer();
  preview.listen(Number(process.env.CSHS_MOCK_PORT || 8769)).then(origin => {
    console.log(`CSHS local mock preview: ${origin}/__mock\nNo live Google services. State is erased on restart.`);
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { createMockServer, PUBLIC_METHODS, NOW, MAX_BODY, IDENTITIES, rewriteHTML };
