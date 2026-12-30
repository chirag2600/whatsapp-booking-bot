import { when } from './time.ts';
import type { Booking, Business } from './types.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A plain front desk page: every booking from today on, refreshed each minute. */
export function deskPage(biz: Business, bookings: Booking[], now: Date): string {
  const rows = bookings
    .map((b) => {
      const svc = biz.services.find((s) => s.id === b.serviceId)?.name.en ?? b.serviceId;
      const state = b.status === 'cancelled' ? 'Cancelled' : b.reminder === 'confirmed' ? 'Confirmed by customer' : b.reminder === 'sent' ? 'Reminder sent' : 'Booked';
      return `<tr class="${b.status}"><td>${esc(when(b.startUtc, biz, 'en', now))}</td><td>${esc(b.name)}</td><td>${esc(svc)}</td><td>+${esc(b.waId)}</td><td>${state}</td></tr>`;
    })
    .join('');
  const live = bookings.filter((b) => b.status === 'booked').length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="60"><title>${esc(biz.name)}: bookings</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f7fb;color:#13202f}header{background:#0b3d91;color:#fff;padding:20px 16px}
h1{margin:0;font-size:24px}main{max-width:960px;margin:0 auto;padding:16px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #dde5ef}th{font-size:13px;color:#56657a}tr.cancelled td{color:#8a95a3;text-decoration:line-through}
p{color:#56657a}</style></head><body><header><h1>${esc(biz.name)}</h1><div>${live} upcoming bookings</div></header>
<main><p>Bookings made on WhatsApp appear here. The page refreshes every minute.</p>
<table><thead><tr><th>When</th><th>Name</th><th>For</th><th>WhatsApp</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="5">No bookings yet.</td></tr>'}</tbody></table></main></body></html>`;
}
