# Setup: from your laptop to a real WhatsApp number

Steps 1 and 2 need no accounts. Steps 3 onward create accounts and accept Meta's and n8n's terms, which only the owner of those accounts can do. Meta's screens change often; if a button has moved, the [WhatsApp Cloud API docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform) are the source of truth.

## 1. Run it locally

```bash
git clone <this repo> && cd whatsapp-booking-bot
npm install
npm test
npm run chat
```

## 2. Test the n8n workflows locally (optional)

```bash
npm install -g n8n        # n8n 2.x needs Node 24
N8N_BIN=$(which n8n) tools/e2e-n8n.sh
```

## 3. Meta app and a test number

1. Sign in at developers.facebook.com with a Facebook account and create a developer account.
2. **Create app**, choose the business use case for WhatsApp, and connect or create a Meta Business portfolio.
3. In the app, open **WhatsApp > API Setup**. Meta gives you a free **test phone number**, a **temporary access token** (valid about 24 hours) and the number's **Phone number ID**.
4. Under "To", add your own WhatsApp number as a test recipient and confirm the code Meta sends. The test number can only message numbers added here.
5. From **App settings > Basic**, copy the **App secret** (used for the signature check in standalone mode).

For anything beyond a demo, make a permanent token: in Business settings, create a **System user**, give it the app and the WhatsApp account, and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`.

## 4. The reminder template

Reminders go out when the 24-hour chat window may be closed, so WhatsApp requires an approved template.

In **WhatsApp Manager > Message templates**, create:

- Name: `appointment_reminder`, category **Utility**, language **English**
- Body: `Hi {{1}}, a reminder of your visit at {{2}}: {{3}}.`
- Buttons: two **Quick reply** buttons, `Confirm visit` and `Reschedule`

Add a **Hindi** language version of the same template, for example
`नमस्ते {{1}}, {{2}} में आपकी विज़िट याद दिला रहे हैं: {{3}}।` with buttons `पक्का` and `समय बदलें`.

The bot fills `{{1}}` with the customer's name, `{{2}}` with the business name and `{{3}}` with the time, and attaches its own payload to each button so the reply comes back to the right booking. If you choose another name, set `REMINDER_TEMPLATE`.

## 5. Host the bot service

Any host that runs Node 22 and gives an HTTPS address works: a small VPS, Render, Railway, Fly.io. The SQLite file needs a persistent disk.

```bash
cp .env.example .env    # fill it in
npm start
```

For a quick test from your laptop, a tunnel such as `cloudflared tunnel --url http://localhost:3000` or ngrok gives a temporary public HTTPS address.

`docker-compose.yml` runs the bot and n8n together if you self-host.

## 6a. Connect through n8n

1. Use n8n Cloud, or self-host n8n (the compose file, or `npx n8n`). It needs a public HTTPS address.
2. **Import** `n8n/whatsapp-messages.json` and `n8n/whatsapp-reminders.json`.
3. Create two credentials of type **Header Auth**:
   - `Booking bot API key`: name `x-api-key`, value = your `BOT_API_KEY`
   - `WhatsApp Cloud API token`: name `Authorization`, value `Bearer <your Meta token>`

   Open each HTTP Request node and pick the matching credential if n8n asks.
4. In both workflows, open the **Settings** node and set `botUrl` to your bot's address (keep `http://bot:3000` with the compose file).
5. **Publish** (activate) both workflows.
6. In the Meta app, **WhatsApp > Configuration > Webhook**: callback URL `https://<your-n8n>/webhook/whatsapp`, verify token = your `WHATSAPP_VERIFY_TOKEN`. Click **Verify and save**, then subscribe to the **messages** field.
7. The bot's `.env` needs `BOT_API_KEY`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and optionally `OWNER_PHONE`. It does not need the Meta token in this mode.

## 6b. Or connect the service directly

Set `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` and `REMINDER_EVERY_MINUTES=10`, then use `https://<your-bot>/webhook` as Meta's callback URL.

## 7. Optional: an LLM for free-text questions

Set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` for any OpenAI-compatible API with function calling (examples in `.env.example`). Typed messages then go to the agent, which checks availability, prepares bookings and answers from the business's documents in `businesses/docs/<id>/`. Add your own policies and FAQs there as Markdown. A small, fast model is usually enough; run `npm run eval -- --live` to see how a model does before you switch. Without an LLM, the keyword rules handle the common questions. How the agent works is in [agent.md](agent.md).

## 8. Try it

Send "hi" to the test number from your WhatsApp. Book a slot, then open `https://<your-bot>/desk?key=<DESK_KEY>`.

## 9. For a real business's own number

The business (not you) has to own and verify its WhatsApp Business account: Meta business verification, a display name approval, the business's own phone number (one not already used in the WhatsApp app, or migrated from it) and a payment method for template messages. Then put that number's Phone number ID in `.env` and its details in `businesses/<name>.json`.
