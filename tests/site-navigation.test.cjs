const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const page of ['index', 'about', 'media']) {
  test(`${page} menu opens on one click and closes on the next without a hero ID`, () => {
    function element() {
      const classes = new Set(), handlers = {};
      return { style: {}, textContent: '', handlers,
        classList: { add: c => classes.add(c), remove: c => classes.delete(c),
          toggle(c) { if (classes.has(c)) classes.delete(c); else classes.add(c); }, contains: c => classes.has(c) },
        addEventListener(type, callback) { (handlers[type] ||= []).push(callback); } };
    }
    const menu = element(), nav = element(), hero = element(), arrow = element();
    const ids = {'menu-toggle': menu, 'nav-menu': nav, 'scroll-arrow': arrow, typewriter: element(), subtitle: element()};
    let observed;
    const context = {
      document: {getElementById: id => ids[id] || null, querySelector: selector => ({'.menu-toggle':menu, '.nav':nav, '.hero':hero})[selector], addEventListener() {}},
      window: {innerHeight: 700, scrollBy() {}}, setTimeout() {}, setInterval() {},
      IntersectionObserver: class {observe(target) { assert.ok(target, 'observation must receive an existing element'); observed = target; }}
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, `../js/${page}.js`), 'utf8'), context);
    for (const callback of menu.handlers.click) callback();
    assert.equal(nav.classList.contains('show'), true);
    for (const callback of menu.handlers.click) callback();
    assert.equal(nav.classList.contains('show'), false);
    assert.equal(observed, hero);
  });
}
