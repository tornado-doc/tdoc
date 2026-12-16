import { useEffect, useState } from 'react';
import { PHONE_MQ, isPhone } from '../phone.js';

// Whether this is a phone (shell/src/phone.js), kept current as the screen
// changes.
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
