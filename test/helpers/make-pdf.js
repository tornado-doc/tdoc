// A tiny PDF written by hand, for tests that need one without a download or
// a PDF library: pages of Helvetica text lines (a standard font, so nothing
// is embedded), or a blank page (a scan with no text layer).
//
//   makePdf([['Line one', 'Line two'], [], ['Page three']]) -> Buffer
//
// Each page is US Letter (612 x 792 pt) unless `size` says otherwise
// ({ width, height } in points); lines start at the top margin and step
// down 24 pt. Only ASCII; ( ) \ are escaped.
//
//   makeCjkPdf('UniGB-UCS2-H') -> Buffer: one page with 中文文档 in the
//   non-embedded STSong-Light (a Type0 font with that predefined CMap:
//   UniGB-UCS2-H, GBK-EUC-H or Identity-H; or 90ms-RKSJ-H, Japanese), then
//   "ascii line".
'use strict';

function esc(s) { return String(s).replace(/[\\()]/g, (c) => '\\' + c).replace(/[^\x20-\x7e]/g, '?'); }

function makePdf(pages, size = {}) {
  const W = size.width || 612;
  const H = size.height || 792;
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const lines of pages) {
    let ops = '';
    (lines || []).forEach((line, i) => {
      const fs = i === 0 ? 20 : 12;
      ops += `BT /F1 ${fs} Tf 72 ${H - 72 - i * 24} Td (${esc(line)}) Tj ET\n`;
    });
    const content = add(`<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  return serialize(objs, catalog);
}

function serialize(objs, catalog) {
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const CJK_TEXT = { 'UniGB-UCS2-H': '4E2D658765876863', 'GBK-EUC-H': 'D6D0CEC4CEC4B5B5', 'Identity-H': '0D3A0F8C0F8C1180', '90ms-RKSJ-H': '93FA967B8CEA' };
// 90ms-RKSJ-H (Shift-JIS 日本語, Adobe-Japan1): a CMap the browser import
// does not bundle, for its "couldn't be read" notice.
const CJK_ORDERING = { '90ms-RKSJ-H': 'Japan1' };

function makeCjkPdf(encoding = 'UniGB-UCS2-H') {
  const hex = CJK_TEXT[encoding];
  if (!hex) throw new Error(`no sample for ${encoding}`);
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const fd = add('<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>');
  const cid = add(`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (${CJK_ORDERING[encoding] || 'GB1'}) /Supplement 4 >> /FontDescriptor ${fd} 0 R /DW 1000 >>`);
  const f0 = add(`<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light-${encoding} /Encoding /${encoding} /DescendantFonts [${cid} 0 R] >>`);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const ops = `BT /F0 24 Tf 72 700 Td <${hex}> Tj ET\nBT /F1 12 Tf 72 650 Td (ascii line) Tj ET\n`;
  const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}endstream`);
  const page = add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F0 ${f0} 0 R /F1 ${f1} 0 R >> >> /Contents ${content} 0 R >>`);
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`;
  return serialize(objs, catalog);
}

module.exports = { makePdf, makeCjkPdf };
