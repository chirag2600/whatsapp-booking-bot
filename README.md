# WhatsApp Booking Bot

A WhatsApp assistant that books appointments for local businesses in India: clinics, salons, gyms and restaurants. Customers chat in **English, Hindi or Hinglish**, see real free slots, book with a few taps, get a **reminder** before the visit, and can **reschedule or cancel** themselves. The owner gets an alert for every booking and has a simple **front desk page**.

Typed messages are handled by a **tool-calling AI agent**: it checks availability, prepares bookings, moves and cancels them, and answers from the business's own documents with sources, while code keeps the guarantees (no double bookings, customers touch only their own bookings, no invented prices or times, nothing written without the customer's tap). How it works, why, and how it's evaluated: **[docs/agent.md](docs/agent.md)**.

It runs as a small TypeScript service with **n8n** handling WhatsApp and the reminder schedule, or on its own with no n8n at all.

```
Customer: hi
Bot:      Namaste! This is the assistant for Smile Demo Dental Clinic. How can I help?
          [Menu ▾] Book appointment · Timings · Fees · Location · My bookings · Talk to staff · हिंदी में बात करें
Customer: Can I book a cleaning tomorrow evening?
Bot:      Free times on Tomorrow:  [Pick a time ▾] 10:00 AM · 10:30 AM · … · More times
Customer: (taps 5:00 PM)
Bot:      Shall I book it as Priya Deshmukh?  [Use "Priya Deshmukh"]
Bot:      Please confirm: Priya Deshmukh · Cleaning · Tomorrow, 5:00 PM  [Confirm] [Change] [Cancel]
Bot:      Booked for Tomorrow, 5:00 PM. You'll get a reminder 3 hours before.
Owner:    New booking: Priya Deshmukh, Cleaning, Tomorrow, 5:00 PM. WhatsApp +9198…
… 3 hours before …
Bot:      Hi Priya Deshmukh, a reminder of your visit at Smile Demo Dental Clinic: Today, 5:00 PM.  [Confirm visit] [Reschedule]
```

## Features

- **Real availability.** Opening hours per weekday, slot length, and how many bookings fit in one slot (dentist chairs, stylists, tables). Lead time and booking window are set per business.
- **No double bookings.** The capacity check and the insert run in one SQLite transaction, so two customers racing for the last slot can't both get it (there's a test for it).
- **WhatsApp-native UI.** List messages and reply buttons, kept inside WhatsApp's limits (10 rows, 3 buttons, 20 and 24 character titles). Typing a number or a time works too.
- **English, Hindi and Hinglish.** Devanagari switches the chat to Hindi; keyword rules understand "kal appointment chahiye", "fees kitni hai", "दर्द" and so on.
- **AI agent with tools.** With an LLM configured (any OpenAI-compatible API: OpenAI, Gemini, Groq, Ollama), typed messages go to an agent loop with 7 tools: `check_availability`, `book_appointment`, `list_my_bookings`, `reschedule_booking`, `cancel_booking`, `search_business_info` and `handoff_to_staff`. Arguments are schema-checked, the loop is bounded (6 steps, 25 s), and any failure falls back to the keyword rules.
- **Human in the loop for changes.** The agent only *prepares* a booking, move or cancellation; the customer taps Confirm (or types "yes" / "haan"), and the same transactional code as the button flow commits it.
- **Answers from the business's documents.** Markdown policies and FAQs in `businesses/docs/<id>/` plus the profile, searched with BM25 and Hinglish synonyms, optionally fused with embeddings (RRF). Answers cite their source; questions the documents don't cover go to staff.
- **Grounding guard.** Any price or time in the agent's reply must appear in a tool result, or the reply is rejected.
- **Conversation memory** per customer for 24 hours, including taps, so follow-ups like "a cleaning" after "anything on Friday?" work.
- **Evals.** 22 scripted conversations with expected tool calls and outcomes, run offline (replaying model turns, including deliberately misbehaving ones) or live against a real model.
- **Reminders** through an approved WhatsApp template with Confirm and Reschedule quick-reply buttons. Each reminder is claimed in a transaction, so it is sent once even if two schedulers run.
- **Self-service changes**: "My bookings" lists upcoming visits to reschedule or cancel. Customers can only touch their own bookings.
- **Owner alerts** on WhatsApp for new, moved and cancelled bookings and "talk to staff" requests, plus a front desk web page.
- **Multi-business.** Each `businesses/*.json` is one business; incoming messages are routed by the WhatsApp phone number id. Four presets are included.
- **Safe webhook handling.** Meta's `X-Hub-Signature-256` check (standalone mode), idempotent processing of retried webhooks, a 200 answer before the work starts, and a body size limit.
- **Zero runtime dependencies.** Node 22's built-in `node:sqlite`, `node:http`, `fetch` and TypeScript type stripping.

## How it works

```mermaid
flowchart LR
  C[Customer on WhatsApp] <--> M[Meta WhatsApp Cloud API]
  M -- webhook --> N[n8n: messages workflow]
  N -- POST /api/inbound --> B[Booking bot service]
  B -- replies as Graph API payloads --> N
  N -- POST /messages --> M
  S[n8n: reminders workflow, every 10 min] -- POST /api/reminders/claim --> B
  S -- template messages --> M
  B <--> D[(SQLite)]
  B -. typed messages .-> L[Agent: LLM + tools + documents]
  O[Front desk browser] -- /desk --> B
```

The bot service is the "brain": it turns one parsed WhatsApp message into the messages to send back, and never talks to WhatsApp in n8n mode. That keeps every rule in tested code, while n8n does the plumbing it's good at (webhooks, retries, schedules, credentials) and stays easy for a business to extend, for example by adding a Google Sheets or Calendar node.

| Mode | Who talks to Meta | Use it when |
| --- | --- | --- |
| **n8n** | n8n workflows in `n8n/` | You already run n8n, or want to add more automations around bookings |
| **Standalone** | The service itself (`/webhook`) | You want one small process to host |

## Try it in 1 minute (no accounts)

Needs Node 22.6 or newer.

```bash
npm install          # dev tools only (TypeScript types)
npm run chat         # chat as a customer in your terminal; also: npm run chat -- salon | gym | restaurant
npm test             # 57 tests
npm run eval         # 22 agent eval cases, offline; report in evals/report.md
```

In the chat, type messages or the number of a button. `/remind` sends any due reminders. Set `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL` to chat with the agent, and add `--trace` (`npm run chat -- clinic --trace`) to see every tool call.

## Run it with n8n, end to end, without Meta

`tools/e2e-n8n.sh` starts a fresh n8n, imports both workflows and credentials, runs this service and a mock WhatsApp API (`npm run mock-graph`), then checks Meta's webhook verification, a full booking through n8n, webhook retry handling and a reminder sent by the schedule. It needs n8n installed and Node 24 for n8n:

```bash
N8N_BIN=$(which n8n) tools/e2e-n8n.sh
```

## Going live

See **[docs/setup.md](docs/setup.md)** for the Meta app, the phone number, the reminder template, hosting, and connecting n8n.

## Make it yours

Copy `businesses/clinic.json`, change the name, address, hours, services, prices and FAQs, and set `DEFAULT_BUSINESS` (or `phoneNumberId` for several businesses on one deployment). Fields:

| Field | Meaning |
| --- | --- |
| `openingHours` | Per weekday, a list of `["HH:MM", "HH:MM"]` windows in local time |
| `slotMinutes`, `capacity` | Slot length, and bookings allowed in one slot |
| `daysAhead`, `minLeadMinutes` | How far ahead customers can book, and how soon |
| `reminderHoursBefore` | When the reminder goes out |
| `services`, `prices`, `faqs` | What customers can book, the price list, and short Q&A (keywords are used when no LLM is set) |
| `businesses/docs/<id>/*.md` | Longer documents the agent searches: policies, treatments, rules. One topic per `## ` section |
| `words` | Business-specific wording in English and Hindi ("patient" vs "guest", and so on) |
| `ownerPhone`, `ownerLang` | Who gets booking alerts, and in which language |

## API

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /webhook` | verify token | Meta's webhook check (standalone) |
| `POST /webhook` | Meta signature | Incoming messages (standalone) |
| `GET /api/verify` | `x-api-key` | Meta's webhook check, called by n8n |
| `POST /api/inbound` | `x-api-key` | Meta webhook body in, `{ messages: [{ to, phoneNumberId, payload }] }` out |
| `POST /api/reminders/claim` | `x-api-key` | Due reminders as ready-to-send template payloads |
| `GET /api/bookings` | `x-api-key` | Bookings from today on, as JSON |
| `GET /desk?key=…` | desk key | Front desk page |
| `GET /health` | none | Health check |

## Project layout

```
src/
  agent/
    agent.ts    agent loop, system prompt, grounding guard, citations
    tools.ts    the 7 tools with schemas and server-side checks
    schema.ts   small JSON Schema validator for tool arguments
    model.ts    OpenAI-compatible chat client with tool calling; scripted model for tests
    setup.ts    builds the agent and knowledge indexes from config
  rag/
    knowledge.ts  business profile + Markdown documents -> chunks
    search.ts     BM25 with Hinglish synonyms, optional embeddings, rank fusion
  bot.ts        conversation engine (state machine per customer), routes typed text to the agent
  intents.ts    English, Hindi and Hinglish keyword rules
  llm.ts        older intent-only LLM mode (LLM_MODE=classify)
  slots.ts      availability from opening hours and bookings
  store.ts      SQLite: customers, bookings, processed message ids
  whatsapp.ts   webhook parsing, Graph API payloads, signature check
  server.ts     HTTP routes for n8n mode and standalone mode
  desk.ts       front desk page
  time.ts       business-local time (Asia/Kolkata by default)
businesses/     clinic, salon, gym, restaurant presets; docs/ holds their documents
evals/          agent eval cases, runner, latest report
n8n/            importable workflows: messages, reminders
scripts/        terminal chat, mock WhatsApp API
test/           unit and HTTP tests (node --test)
tools/          workflow generator, n8n end-to-end test
```

## Design notes

- **Rules first, agent second.** Short common messages ("timings", "thanks", "hi") never cost an API call or add latency, and taps never reach the model. The agent handles everything open-ended. More in [docs/agent.md](docs/agent.md).
- **Times are stored in UTC** and shown in the business's zone, so reminders and "Today/Tomorrow" stay right on servers in any region.
- **WhatsApp's 24-hour rule.** Free-form replies are only allowed within 24 hours of the customer's last message, so reminders use an approved template. Owner alerts are free-form, so the owner should message the business number once a day or rely on the desk page.
- In **n8n mode** the n8n Webhook node does not check Meta's signature; standalone mode does. Keep the n8n webhook path private, or put the check in front of it.

## Roadmap

- Live eval results for a few models, to pick the cheapest one that passes
- Google Calendar sync for the owner's calendar
- Voice note transcription for Hindi and Marathi
- Owner commands over WhatsApp ("today", "block 3 to 5 PM")
- Postgres store for larger deployments

## License

MIT. Built by [Chirag Tekani](https://github.com/chirag2600) ([LinkedIn](https://www.linkedin.com/in/chiragtekani)).
