// A faithful local rendering of the generated sample fixtures, never a renderer
// for arbitrary uploads. Exact byte matching keeps changed files from acquiring
// a misleading sample preview. Production uses Google's authenticated viewer.
const { pdfFixture, pptxFixture } = require('../tests/helpers/mock-services.cjs');
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function mockSlidePreview(file) {
  let slide;
  if (file.mimeType === 'application/pdf' && file.bytes.equals(pdfFixture())) {
    // PDF text positions are measured from the bottom of its 612 x 792 page.
    slide = '<svg viewBox="0 0 612 792" role="img" aria-label="Sample PDF page 1"><rect width="612" height="792" fill="white"/><g fill="black" font-family="Arial, Helvetica, sans-serif"><text x="45" y="52" font-size="18">MOCK CS Wednesday slides</text><text x="45" y="87" font-size="12">Local testing only. No real student information.</text></g></svg>';
  } else if (file.mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' && file.bytes.equals(pptxFixture())) {
    slide = '<svg viewBox="0 0 1000 750" role="img" aria-label="Sample PowerPoint slide 1"><rect width="1000" height="750" fill="white"/><text x="54" y="82" fill="black" font-family="Arial, Helvetica, sans-serif" font-size="33.33">MOCK CS Wednesday: Local testing only</text></svg>';
  }
  const content = slide
    ? '<div class="slide">' + slide + '</div><footer>Slide 1 of 1 · Local sample preview</footer>'
    : '<main><h1>Local preview unavailable for this upload</h1><p>This demo can embed its generated sample PDF and PowerPoint files. It cannot render other uploaded files.</p><p>The deployed website uses Google Drive’s embedded viewer for the actual slides.</p></main>';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(file.name) + '</title><style>html,body{margin:0;height:100%;background:#222b38;color:#eaf0f9;font:14px system-ui}body{display:flex;flex-direction:column}.slide{min-height:0;flex:1;display:flex;justify-content:center;padding:12px}.slide svg{height:100%;width:100%;max-width:100%;object-fit:contain}footer{text-align:center;padding:8px;flex:none}main{max-width:620px;margin:auto;padding:24px}h1{font-size:22px}p{line-height:1.6}</style></head><body>' + content + '</body></html>';
}
module.exports = { mockSlidePreview };
