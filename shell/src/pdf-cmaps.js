// The CMaps pdf.js needs to read CJK text in fonts the PDF does not embed
// (a composite font with a predefined CMap such as UniGB-UCS2-H or
// GBK-EUC-H, or Identity-H on Adobe-GB1/CNS1/Japan1/Korea1 without a
// ToUnicode map). Without them pdf.js drops that text from both the page
// image and the text layer. Used by pdf-import.js only.
//
// The files ship as JS chunks, each a data: URI loaded only when a PDF asks
// for that CMap: the runtime serves .js/.css/.woff2 (server/runtime-assets.js),
// never a raw .bcmap, and nothing is fetched from another origin. The set:
// every Simplified and Traditional Chinese CMap (and the vertical variants,
// which chain to them) except the UTF-8/16/32 Unicode ones (rare in PDFs,
// and the largest: Worker size), plus the Japanese and Korean UCS-2 ones. A PDF that
// asks for one outside it fails that font, and the import says some text
// could not be read.
const FILES = import.meta.glob([
  '../../node_modules/pdfjs-dist/cmaps/UniGB-UCS2-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/GBK*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/GB-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/GBpc-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/GBT*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/UniCNS-UCS2-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/ETen*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/ETHK-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/HKscs-*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/B5*.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/Adobe-CNS1-UCS2.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/Adobe-Japan1-UCS2.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/Adobe-Korea1-UCS2.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/UniJIS-UCS2-H.bcmap',
  '../../node_modules/pdfjs-dist/cmaps/UniKS-UCS2-H.bcmap',
], { query: '?inline', import: 'default' });

const BY_NAME = new Map(Object.entries(FILES).map(([file, load]) => [file.split('/').pop(), load]));

export const CMAP_NAMES = Object.freeze([...BY_NAME.keys()].sort());

function dataUriBytes(uri) {
  const comma = uri.indexOf(',');
  const bin = atob(uri.slice(comma + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// pdf.js's BinaryDataFactory (getDocument({ BinaryDataFactory, cMapUrl,
// cMapPacked: true })): asked for { kind, filename }. Only CMaps; standard
// font data is not shipped, so pdf.js falls back to system fonts there.
export class BundledCMaps {
  constructor() {}

  async fetch({ kind, filename }) {
    if (kind !== 'cMapUrl') throw new Error(`no ${kind} data is bundled`);
    const load = BY_NAME.get(String(filename));
    if (!load) throw new Error(`CMap ${filename} is not bundled`);
    return dataUriBytes(await load());
  }
}
