import { useEffect, useState } from 'react';
import { PHONE_MQ, isPhone } from '../../shared/phone.mjs';

// A phone (shared/phone.mjs): a touch screen with no hover, small one way or
// the other. There nobody edits a document, its owner included: the doc page
// takes away Edit, the modeless page, rename, Restore and Accept on AI
// suggestions (document-shell.jsx, phoneReadOnly). Not the comment drawer's
// width breakpoint (comments/core/narrow.js), which a narrow desktop window
// with a mouse also crosses and which still edits.
export { PHONE_MQ, isPhone };

export function usePhone() {
  const [phone, setPhone] = useState(() => isPhone());
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(PHONE_MQ);
    const update = () => setPhone(list.matches);
    update();
    if (list.addEventListener) list.addEventListener('change', update);
    else list.addListener(update);
    return () => {
      if (list.removeEventListener) list.removeEventListener('change', update);
      else list.removeListener(update);
    };
  }, []);
  return phone;
}

// What a phone may do with a doc: everything but change it. The served
// config with the editing permissions taken off (canEdit: Edit mode, the
// modeless page, Markdown, Convert to Sheet, a sheet's widths; canRestore:
// Version history's Restore) and `phone` set: no rename (document-toolbar.jsx)
// and AI suggestions read-only, asked for and shown but not accepted
// (suggest-review-bar.jsx, suggestions.js readOnly). Comments, handing them
// to an agent, Share, history and the ⋯ menu stay.
export function phoneReadOnly(config) {
  return { ...config, phone: true, canEdit: false, canRestore: false };
}
