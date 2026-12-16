// A phone: a touch screen with no hover, small one way or the other (a phone
// held sideways is one; a tablet, or a narrow desktop window with a mouse, is
// not). On a phone nobody edits a document, its owner included (product decision,
//  2026-12-15): opening a doc there is to browse it and maybe comment. The
// one definition for the shell (shell/src/phone.js), the doc frame
// (frame-probe.js, via frame-probe-source.js) and the sheets viewer
// (sheets-viewer.js, via sheets-source.js). CSS cannot import it:
// shell/src/ui/ui.css repeats it, and test/phone-read-only.test.js keeps
// the two the same.
export const PHONE_MQ = '(hover:none) and (pointer:coarse) and (max-width:640px),(hover:none) and (pointer:coarse) and (max-height:640px)';

export function isPhone(win = typeof window !== 'undefined' ? window : null) {
  return !!(win && typeof win.matchMedia === 'function' && win.matchMedia(PHONE_MQ).matches);
}
