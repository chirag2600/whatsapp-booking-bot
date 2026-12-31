import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Booking, Customer, Lang, Session } from './types.ts';

type Row = Record<string, unknown>;

function toBooking(r: Row): Booking {
  return {
    id: Number(r.id),
    businessId: String(r.business_id),
    waId: String(r.wa_id),
    name: String(r.name),
    serviceId: String(r.service_id),
    startUtc: String(r.start_utc),
    status: r.status as Booking['status'],
    reminder: r.reminder as Booking['reminder'],
    lang: r.lang as Lang,
    createdAt: String(r.created_at),
  };
}

/** SQLite persistence (Node's built-in node:sqlite, so no native dependency). */
export class Store {
  readonly db: DatabaseSync;

  constructor(path = ':memory:') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS processed_messages (
        message_id TEXT PRIMARY KEY,
        at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS customers (
        business_id TEXT NOT NULL,
        wa_id TEXT NOT NULL,
        lang TEXT NOT NULL DEFAULT 'en',
        name TEXT,
        session TEXT NOT NULL DEFAULT '{"step":"idle"}',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (business_id, wa_id)
      );
      CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        business_id TEXT NOT NULL,
        wa_id TEXT NOT NULL,
        name TEXT NOT NULL,
        service_id TEXT NOT NULL,
        start_utc TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'booked',
        reminder TEXT NOT NULL DEFAULT 'pending',
        lang TEXT NOT NULL DEFAULT 'en',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bookings_slot ON bookings (business_id, start_utc, status);
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        business_id TEXT NOT NULL,
        wa_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_customer ON history (business_id, wa_id, at);
    `);
  }

  /** Records a WhatsApp message id; returns true if it was already processed (Meta retries webhooks). */
  alreadyProcessed(messageId: string, now: Date): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO processed_messages (message_id, at) VALUES (?, ?)')
      .run(messageId, now.toISOString());
    return Number(r.changes) === 0;
  }

  /** Adds one line of conversation memory (the customer's text or the bot's reply). */
  remember(businessId: string, waId: string, role: 'user' | 'assistant', content: string, now: Date): void {
    this.db
      .prepare('INSERT INTO history (business_id, wa_id, role, content, at) VALUES (?, ?, ?, ?, ?)')
      .run(businessId, waId, role, Array.from(content).slice(0, 1000).join(''), now.toISOString());
  }

  /**
   * The last few lines of conversation within a time window, oldest first. WhatsApp itself treats
   * 24 hours as one conversation, so older lines are left out of the prompt and deleted.
   */
  recall(businessId: string, waId: string, now: Date, limit = 12, windowHours = 24): { role: 'user' | 'assistant'; content: string }[] {
    const since = new Date(now.getTime() - windowHours * 3_600_000).toISOString();
    this.db.prepare('DELETE FROM history WHERE at < ?').run(since);
    const rows = this.db
      .prepare('SELECT role, content FROM history WHERE business_id = ? AND wa_id = ? AND at >= ? ORDER BY id DESC LIMIT ?')
      .all(businessId, waId, since, limit) as Row[];
    return rows.reverse().map((r) => ({ role: r.role as 'user' | 'assistant', content: String(r.content) }));
  }

  getCustomer(businessId: string, waId: string): Customer {
    const r = this.db
      .prepare('SELECT * FROM customers WHERE business_id = ? AND wa_id = ?')
      .get(businessId, waId) as Row | undefined;
    if (!r) return { businessId, waId, lang: 'en', session: { step: 'idle' }, isNew: true };
    return {
      businessId,
      waId,
      lang: r.lang as Lang,
      name: (r.name as string | null) ?? undefined,
      session: JSON.parse(String(r.session)) as Session,
      isNew: false,
    };
  }

  saveCustomer(c: Customer, now: Date): void {
    this.db
      .prepare(
        `INSERT INTO customers (business_id, wa_id, lang, name, session, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (business_id, wa_id) DO UPDATE SET
           lang = excluded.lang, name = excluded.name, session = excluded.session, updated_at = excluded.updated_at`,
      )
      .run(c.businessId, c.waId, c.lang, c.name ?? null, JSON.stringify(c.session), now.toISOString());
  }

  /** Number of live bookings per slot start, for a time range. */
  countsBetween(businessId: string, fromUtc: string, toUtc: string): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT start_utc, COUNT(*) AS n FROM bookings
         WHERE business_id = ? AND status = 'booked' AND start_utc >= ? AND start_utc < ?
         GROUP BY start_utc`,
      )
      .all(businessId, fromUtc, toUtc) as Row[];
    return new Map(rows.map((r) => [String(r.start_utc), Number(r.n)]));
  }

  /**
   * Creates a booking only if the slot still has room. The check and the insert run in one
   * transaction, so two customers racing for the last seat can't both get it.
   */
  createBooking(
    b: Omit<Booking, 'id' | 'status' | 'reminder' | 'createdAt'>,
    capacity: number,
    now: Date,
  ): Booking | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const { n } = this.db
        .prepare(`SELECT COUNT(*) AS n FROM bookings WHERE business_id = ? AND start_utc = ? AND status = 'booked'`)
        .get(b.businessId, b.startUtc) as { n: number };
      if (Number(n) >= capacity) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const r = this.db
        .prepare(
          `INSERT INTO bookings (business_id, wa_id, name, service_id, start_utc, lang, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(b.businessId, b.waId, b.name, b.serviceId, b.startUtc, b.lang, now.toISOString());
      this.db.exec('COMMIT');
      return this.getBooking(Number(r.lastInsertRowid))!;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Moves a booking to a new slot if that slot has room. Resets its reminder. */
  moveBooking(id: number, newStartUtc: string, capacity: number): Booking | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const b = this.getBooking(id);
      if (!b || b.status !== 'booked') {
        this.db.exec('ROLLBACK');
        return null;
      }
      const { n } = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookings WHERE business_id = ? AND start_utc = ? AND status = 'booked' AND id != ?`,
        )
        .get(b.businessId, newStartUtc, id) as { n: number };
      if (Number(n) >= capacity) {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db.prepare(`UPDATE bookings SET start_utc = ?, reminder = 'pending' WHERE id = ?`).run(newStartUtc, id);
      this.db.exec('COMMIT');
      return this.getBooking(id);
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  getBooking(id: number): Booking | null {
    const r = this.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id) as Row | undefined;
    return r ? toBooking(r) : null;
  }

  cancelBooking(id: number): void {
    this.db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`).run(id);
  }

  setReminder(id: number, reminder: Booking['reminder']): void {
    this.db.prepare('UPDATE bookings SET reminder = ? WHERE id = ?').run(reminder, id);
  }

  upcomingFor(businessId: string, waId: string, now: Date): Booking[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bookings WHERE business_id = ? AND wa_id = ? AND status = 'booked' AND start_utc > ?
         ORDER BY start_utc`,
      )
      .all(businessId, waId, now.toISOString()) as Row[];
    return rows.map(toBooking);
  }

  listBookings(businessId: string | undefined, fromUtc: string, limit = 200): Booking[] {
    const rows = (
      businessId
        ? this.db
            .prepare(`SELECT * FROM bookings WHERE business_id = ? AND start_utc >= ? ORDER BY start_utc LIMIT ?`)
            .all(businessId, fromUtc, limit)
        : this.db.prepare(`SELECT * FROM bookings WHERE start_utc >= ? ORDER BY start_utc LIMIT ?`).all(fromUtc, limit)
    ) as Row[];
    return rows.map(toBooking);
  }

  /**
   * Returns bookings whose reminder is due and marks them sent in the same transaction,
   * so a reminder goes out at most once even if two schedulers run.
   */
  claimDueReminders(businessId: string, now: Date, hoursBefore: number): Booking[] {
    const until = new Date(now.getTime() + hoursBefore * 3_600_000).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db
        .prepare(
          `SELECT * FROM bookings WHERE business_id = ? AND status = 'booked' AND reminder = 'pending'
           AND start_utc > ? AND start_utc <= ? ORDER BY start_utc`,
        )
        .all(businessId, now.toISOString(), until) as Row[];
      const mark = this.db.prepare(`UPDATE bookings SET reminder = 'sent' WHERE id = ?`);
      for (const r of rows) mark.run(Number(r.id));
      this.db.exec('COMMIT');
      return rows.map(toBooking);
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}
