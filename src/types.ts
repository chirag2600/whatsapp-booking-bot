export type Lang = 'en' | 'hi';
export type Bi = { en: string; hi: string };
export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

export interface Service {
  id: string;
  name: Bi;
  price?: string;
}

export interface BusinessWords {
  book: string; // menu row: "Book appointment"
  prices: string; // menu row: "Fees"
  pickService: string; // "Which treatment is the visit for?"
  askName: string; // "Please type the patient's name."
  visit: string; // "dental visit"
  pricesHead: string;
  pricesTail: string;
  place: string; // "clinic"
}

export interface Faq {
  keywords: string[]; // used when no LLM is configured
  q: string;
  a: Bi;
}

export interface Business {
  id: string;
  kind: string;
  name: string;
  phoneNumberId?: string; // WhatsApp Cloud API phone number id that serves this business
  ownerPhone?: string; // gets an alert for each new, moved or cancelled booking
  ownerLang?: Lang;
  utcOffset: string; // "+05:30"
  address: Bi;
  mapsUrl?: string;
  hoursText: Bi;
  openingHours: Partial<Record<Weekday, [string, string][]>>;
  slotMinutes: number;
  capacity: number; // bookings allowed per slot (chairs, stylists, tables)
  daysAhead: number;
  minLeadMinutes: number;
  reminderHoursBefore: number;
  services: Service[];
  prices: { name: Bi; price: string }[];
  faqs: Faq[];
  urgentServiceId?: string; // e.g. "tooth pain" for a clinic
  words: Record<Lang, BusinessWords>;
}

export type Out =
  | { kind: 'text'; text: string }
  | { kind: 'buttons'; body: string; buttons: { id: string; title: string }[] }
  | {
      kind: 'list';
      body: string;
      button: string;
      rows: { id: string; title: string; description?: string }[];
    }
  | {
      kind: 'template';
      name: string;
      lang: string;
      bodyParams: string[];
      buttonPayloads: string[];
    };

export interface Outgoing {
  to: string;
  phoneNumberId?: string;
  message: Out;
}

export interface Inbound {
  messageId: string;
  from: string; // customer's WhatsApp id (phone number, digits only)
  profileName?: string;
  phoneNumberId?: string;
  kind: 'text' | 'choice' | 'other';
  text?: string;
  choiceId?: string;
}

export type Step = 'idle' | 'service' | 'day' | 'slot' | 'name' | 'confirm';

export interface Session {
  step: Step;
  serviceId?: string;
  day?: string; // YYYY-MM-DD, business local date
  slot?: string; // ISO UTC start
  name?: string;
  rescheduleId?: number;
}

export interface Customer {
  businessId: string;
  waId: string;
  lang: Lang;
  name?: string;
  session: Session;
  isNew: boolean;
}

export interface Booking {
  id: number;
  businessId: string;
  waId: string;
  name: string;
  serviceId: string;
  startUtc: string;
  status: 'booked' | 'cancelled';
  reminder: 'pending' | 'sent' | 'confirmed';
  lang: Lang;
  createdAt: string;
}
