import type { Business } from './types.ts';

export type IntentName =
  | 'greet' | 'book' | 'hours' | 'prices' | 'location' | 'staff' | 'mine' | 'cancel'
  | 'urgent' | 'thanks' | 'faq' | 'lang_en' | 'lang_hi' | 'unknown';

export interface Intent {
  name: IntentName;
  serviceId?: string;
  day?: 'today' | 'tomorrow' | string; // or YYYY-MM-DD
  answer?: string; // for faq
}

const norm = (s: string) => s.toLowerCase().normalize('NFC');
const words = (s: string) => norm(s).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** Keyword rules in English, Hindi and Hinglish. Used when no LLM is set, and as the LLM's fallback. */
export function ruleIntent(text: string, biz: Business, lang: 'en' | 'hi'): Intent {
  const t = norm(text);
  const w = new Set(words(text));
  const any = (...k: string[]) => k.some((x) => (x.includes(' ') || /[^\x00-\x7F]/.test(x) ? t.includes(x) : w.has(x)));
  const starts = (...k: string[]) => k.some((x) => [...w].some((y) => y.startsWith(x)));

  let day: Intent['day'];
  if (any('today', 'aaj', 'आज', 'abhi')) day = 'today';
  else if (any('tomorrow', 'tmrw', 'kal', 'कल')) day = 'tomorrow';

  const service = biz.services.find((s) =>
    [s.id, s.name.en, s.name.hi].some((n) => n.length > 2 && t.includes(norm(n))),
  );

  if (biz.kind === 'restaurant' && any('menu', 'मेन्यू', 'dishes', 'khana', 'खाना')) return { name: 'prices' };
  if (any('english', 'अंग्रेज़ी', 'अंग्रेजी')) return { name: 'lang_en' };
  if (any('hindi', 'हिंदी', 'हिन्दी')) return { name: 'lang_hi' };
  if (biz.urgentServiceId && any('pain', 'ache', 'swelling', 'swollen', 'bleeding', 'dard', 'दर्द', 'emergency', 'sujan', 'सूजन'))
    return { name: 'urgent', serviceId: biz.urgentServiceId, day: 'today' };
  if (any('cancel', 'radd', 'रद्द', 'cancellation')) return { name: 'cancel' };
  if (any('reschedule', 'postpone', 'prepone', 'my booking', 'my bookings', 'मेरी बुकिंग', 'meri booking')) return { name: 'mine' };
  if (starts('book', 'appoint', 'reserv') || any('slot', 'table', 'trial', 'बुक', 'अपॉइंटमेंट', 'टेबल', 'ट्रायल', 'slot milega'))
    return { name: 'book', serviceId: service?.id, day };
  if (any('timing', 'timings', 'time', 'open', 'close', 'closed', 'hours', 'sunday', 'kab', 'kitne baje', 'समय', 'खुल', 'बंद'))
    return { name: 'hours' };
  if (any('fee', 'fees', 'price', 'prices', 'rate', 'rates', 'cost', 'charge', 'charges', 'menu card', 'kitna', 'kitne', 'paise', 'फीस', 'रेट', 'कितना', 'कितने', 'खर्च', 'दाम'))
    return { name: 'prices' };
  if (any('where', 'address', 'location', 'map', 'directions', 'kaha', 'kahan', 'पता', 'कहाँ', 'कहां'))
    return { name: 'location' };
  if (any('staff', 'doctor', 'manager', 'owner', 'human', 'person', 'call me', 'baat', 'बात', 'डॉक्टर'))
    return { name: 'staff' };
  if (any('thanks', 'thank', 'thx', 'dhanyavad', 'dhanyawad', 'shukriya', 'धन्यवाद', 'शुक्रिया')) return { name: 'thanks' };
  const faq = biz.faqs.find((f) => f.keywords.some((k) => (/[^\x00-\x7F]/.test(k) ? t.includes(norm(k)) : w.has(norm(k)))));
  if (faq) return { name: 'faq', answer: faq.a[lang] };
  if (any('hi', 'hii', 'hello', 'hey', 'namaste', 'namaskar', 'नमस्ते', 'नमस्कार', 'start', 'menu', 'मेन्यू', 'help'))
    return { name: 'greet' };
  if (service) return { name: 'book', serviceId: service.id, day };
  return { name: 'unknown' };
}
