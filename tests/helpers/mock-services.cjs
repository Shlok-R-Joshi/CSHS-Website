// In-memory services only. This module has no Google SDK, network client, or credentials.
const crypto = require('node:crypto');

function installMockServices(h, options = {}) {
  const ownerEmail = 'hcps-joshisr1@henricostudents.org';
  const files = new Map(), folders = new Map();
  let sequence = 0;
  const access = { PRIVATE: 'PRIVATE', DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' };
  const permission = { VIEW: 'VIEW', EDIT: 'EDIT' };
  const owner = { getEmail: () => ownerEmail };
  function blob(value, mimeType = 'application/octet-stream', name = 'untitled') {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value || []);
    return {
      getBytes: () => Array.from(bytes), getContentType: () => mimeType,
      getName: () => name, getDataAsString: () => bytes.toString('utf8'),
      setName(next) { name = next; return this; },
    };
  }
  function sharing(target) {
    Object.assign(target, {
      access: access.PRIVATE, permission: permission.VIEW, editors: [], viewers: [],
      getSharingAccess() { return this.access; }, getSharingPermission() { return this.permission; },
      getEditors() { return this.editors; }, getViewers() { return this.viewers; },
      getOwner: () => owner,
      setSharing(nextAccess, nextPermission) { this.access = nextAccess; this.permission = nextPermission; return this; },
    });
    return target;
  }
  function createFolder(name) {
    const folder = sharing({
      id: 'mock-folder-' + ++sequence, name, fileIds: [], trashed: false,
      isTrashed() { return this.trashed; },
      setTrashed(value) { this.trashed = value; return this; },
      getId() { return this.id; }, getName() { return this.name; },
      getUrl() { return '/__mock/storage#' + this.id; },
      getFilesByName(filename) {
        const matches = this.fileIds.map(id => files.get(id)).filter(file => file && file.name === filename && !file.trashed);
        let index = 0;
        return { hasNext: () => index < matches.length, next: () => matches[index++] };
      },
      createFile(source) {
        const file = sharing({
          id: 'mock-file-' + ++sequence, folderId: this.id, name: source.getName(),
          bytes: Buffer.from(source.getBytes()), mimeType: source.getContentType(), trashed: false,
          getId() { return this.id; }, getName() { return this.name; },
          isTrashed() { return this.trashed; },
          getBlob() { return blob(this.bytes, this.mimeType, this.name); },
          getSize() { return this.bytes.length; },
          getUrl() { return '/__mock/files/' + this.id; },
          getResourceKey() { return this.resourceKey || null; },
          getDownloadUrl() { return this.getUrl() + '?download=1'; },
          setTrashed(value) { this.trashed = value; return this; },
          setName(value) { this.name = value; return this; },
        });
        files.set(file.id, file); this.fileIds.push(file.id); return file;
      },
    });
    folders.set(folder.id, folder); return folder;
  }
  h.c.DriveApp = {
    Access: access, Permission: permission, createFolder,
    getFolderById(id) { if (!folders.has(id)) throw Error('Mock folder not found.'); return folders.get(id); },
    getFileById(id) { if (!files.has(id)) throw Error('Mock file not found.'); return files.get(id); },
  };
  Object.assign(h.c.Utilities, {
    newBlob: blob,
    base64Decode: value => Array.from(Buffer.from(value, 'base64')),
    base64Encode: value => Buffer.from(value).toString('base64'),
    computeDigest: (_, value) => Array.from(crypto.createHash('sha256').update(typeof value === 'string' ? value : Buffer.from(value)).digest()),
    formatDate(date, timezone, format = 'yyyy-MM-dd') {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).formatToParts(date).map(p => [p.type, p.value]));
      return format.replace(/yyyy|MM|dd|HH|mm|ss/g, key => ({ yyyy: parts.year, MM: parts.month, dd: parts.day, HH: parts.hour, mm: parts.minute, ss: parts.second })[key]);
    },
  });
  h.c.Session = { getActiveUser: () => owner, getEffectiveUser: () => owner };
  h.c.ScriptApp = { getService: () => ({ getUrl: () => options.origin || 'http://127.0.0.1:8769/mock-app' }) };
  h.c.console = { log() {}, error() {}, warn() {} };
  // Preserve all shared harness semantics; add the deletion operation used by feature setup.
  const getProperties = h.c.PropertiesService.getScriptProperties;
  h.c.PropertiesService.getScriptProperties = () => Object.assign(getProperties(), {
    deleteProperty(key) { h.props.delete(key); return this; },
  });
  return { files, folders, blob, ownerEmail };
}

function pdfFixture() {
  const text = 'BT /F1 18 Tf 45 740 Td (MOCK CS Wednesday slides) Tj 0 -35 Td /F1 12 Tf (Local testing only. No real student information.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
  ];
  let body = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const start = Buffer.byteLength(body);
  body += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(body + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

function zipStore(entries) {
  function crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    return (crc ^ 0xffffffff) >>> 0;
  }
  const local = [], central = []; let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(value), crc = crc32(data);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50); head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(filename.length, 26);
    local.push(head, filename, data);
    const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42);
    central.push(directory, filename); offset += head.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
function pptxFixture() {
  return zipStore({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    'ppt/presentation.xml': '<?xml version="1.0"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Mock title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="400000" y="400000"/><a:ext cx="8000000" cy="1500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2400"/><a:t>MOCK CS Wednesday: Local testing only</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>',
  });
}
module.exports = { installMockServices, pdfFixture, pptxFixture, zipStore };
