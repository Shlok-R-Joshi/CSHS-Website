const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
let checked = 0;
for (const dir of ['booking', 'js', 'html']) {
  for (const name of fs.readdirSync(path.join(root, dir))) {
    const file = path.join(root, dir, name);
    if (!fs.statSync(file).isFile()) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (/\.(gs|js)$/.test(name)) { new vm.Script(source, {filename: dir+'/'+name}); checked++; }
    if (/\.html$/.test(name)) {
      for (const match of source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
        if (match[1].trim()) { new vm.Script(match[1], {filename: dir+'/'+name}); checked++; }
      }
    }
  }
}
JSON.parse(fs.readFileSync(path.join(root, 'booking/appsscript.json'), 'utf8'));
console.log(`Syntax checked ${checked} script sources and the Apps Script manifest.`);
