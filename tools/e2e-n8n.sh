#!/usr/bin/env bash
# End-to-end test: real n8n + this bot + a mock WhatsApp Cloud API, no Meta account needed.
# Needs Node 24 for n8n. Usage: N8N_BIN=/path/to/n8n tools/e2e-n8n.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
N8N_BIN="${N8N_BIN:-n8n}"
WORK="$(mktemp -d)"
BOT_PORT=3100; GRAPH_PORT=4100; N8N_PORT=5688
export N8N_USER_FOLDER="$WORK/n8n" N8N_PORT N8N_DIAGNOSTICS_ENABLED=false N8N_PERSONALIZATION_ENABLED=false \
  N8N_SECURE_COOKIE=false N8N_RUNNERS_ENABLED=false N8N_LISTEN_ADDRESS=127.0.0.1 N8N_ENCRYPTION_KEY=e2e-test-key-1234567890
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

echo "== starting mock Graph API and bot"
TS="node --experimental-strip-types --disable-warning=ExperimentalWarning"
cd "$ROOT"
MOCK_GRAPH_PORT=$GRAPH_PORT $TS scripts/mock-graph.ts > "$WORK/graph.log" 2>&1 & pids+=($!)
PORT=$BOT_PORT DB_PATH="$WORK/bot.db" BOT_API_KEY=n8n-key WHATSAPP_VERIFY_TOKEN=verify-me \
  WHATSAPP_PHONE_NUMBER_ID=PNID $TS src/main.ts > "$WORK/bot.log" 2>&1 & pids+=($!)

echo "== importing workflows and credentials into a fresh n8n"
cat > "$WORK/creds.json" <<JSON
[{"id":"bookingBotApiKey","name":"Booking bot API key","type":"httpHeaderAuth","data":{"name":"x-api-key","value":"n8n-key"}},
 {"id":"whatsappCloudToken","name":"WhatsApp Cloud API token","type":"httpHeaderAuth","data":{"name":"Authorization","value":"Bearer test-token"}}]
JSON
for f in whatsapp-messages whatsapp-reminders; do
  sed -e "s#http://bot:3000#http://127.0.0.1:$BOT_PORT#" -e "s#https://graph.facebook.com#http://127.0.0.1:$GRAPH_PORT#" \
    -e 's#"field": "minutes",#"field": "seconds",#' -e 's#"minutesInterval": 10#"secondsInterval": 5#' \
    "$ROOT/n8n/$f.json" > "$WORK/$f.json"
done
"$N8N_BIN" import:credentials --input="$WORK/creds.json" > "$WORK/import.log" 2>&1
"$N8N_BIN" import:workflow --input="$WORK/whatsapp-messages.json" >> "$WORK/import.log" 2>&1
"$N8N_BIN" import:workflow --input="$WORK/whatsapp-reminders.json" >> "$WORK/import.log" 2>&1
"$N8N_BIN" publish:workflow --id=WaBookingMsgs01 >> "$WORK/import.log" 2>&1
"$N8N_BIN" publish:workflow --id=WaBookingRemi01 >> "$WORK/import.log" 2>&1  # runs every 5 seconds in this test

echo "== starting n8n"
"$N8N_BIN" start > "$WORK/n8n.log" 2>&1 & pids+=($!)
for i in $(seq 1 90); do curl -sf "http://127.0.0.1:$N8N_PORT/healthz" >/dev/null && break; sleep 1; done
HOOK="http://127.0.0.1:$N8N_PORT/webhook/whatsapp"
for i in $(seq 1 60); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$HOOK?hub.mode=x")" != "404" ] && break; sleep 1; done

echo "== 1. Meta's verification request"
got=$(curl -s "$HOOK?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=4242")
[ "$got" = "4242" ] && echo "ok: challenge echoed" || { echo "FAIL: got '$got'"; cat "$WORK/n8n.log" | tail -20; exit 1; }
code=$(curl -s -o /dev/null -w '%{http_code}' "$HOOK?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1")
[ "$code" = "403" ] && echo "ok: wrong token refused" || { echo "FAIL: wrong token gave $code"; exit 1; }

msg() { # from id type json
  curl -s -o /dev/null -w '%{http_code}' -X POST "$HOOK" -H 'content-type: application/json' -d "{\"object\":\"whatsapp_business_account\",\"entry\":[{\"id\":\"WABA\",\"changes\":[{\"field\":\"messages\",\"value\":{\"messaging_product\":\"whatsapp\",\"metadata\":{\"phone_number_id\":\"PNID\"},\"contacts\":[{\"wa_id\":\"$1\",\"profile\":{\"name\":\"Priya Deshmukh\"}}],\"messages\":[{\"from\":\"$1\",\"id\":\"$2\",\"timestamp\":\"1\",$3}]}}]}]}"
}
tap() { msg 919800000001 "$1" "\"type\":\"interactive\",\"interactive\":{\"type\":\"list_reply\",\"list_reply\":{\"id\":\"$2\",\"title\":\"x\"}}"; }
sent() { curl -s "http://127.0.0.1:$GRAPH_PORT/sent"; }
last() { sent | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const a=JSON.parse(d);const m=a.at(-1);const i=m.body.interactive;console.log(JSON.stringify({n:a.length,url:m.url,auth:m.auth,text:m.body.text?.body??i?.body?.text??m.body.template?.name,ids:(i?.action?.buttons??[]).map(b=>b.reply.id).concat((i?.action?.sections?.[0]?.rows??[]).map(r=>r.id))}))})'; }
wait_n() { for i in $(seq 1 30); do [ "$(sent | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).length))')" -ge "$1" ] && return 0; sleep 0.5; done; echo "FAIL: expected $1 sent messages"; tail -30 "$WORK/n8n.log"; exit 1; }

echo "== 2. A customer says hi"
code=$(msg 919800000001 w1 '"type":"text","text":{"body":"hi"}'); echo "webhook answered $code"; [ "$code" = "200" ]
wait_n 1; last

echo "== 3. Book a cleaning tomorrow, through n8n"
tap w2 m:book; wait_n 2; last
tap w3 svc:cleaning; wait_n 3; DAY=$(last | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).ids[1]))'); echo "day: $DAY"
tap w4 "$DAY"; wait_n 4; SLOT=$(last | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).ids[0]))'); echo "slot: $SLOT"
tap w5 "$SLOT"; wait_n 5; last
tap w6 name:use; wait_n 6; last
tap w7 ok:book; wait_n 7; last

echo "== 4. Webhook retry with the same id sends nothing new"
tap w7 ok:book; sleep 3
[ "$(sent | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).length))')" = "7" ] && echo "ok: duplicate ignored"

echo "== 5. Bookings stored"
curl -s "http://127.0.0.1:$BOT_PORT/api/bookings" -H 'x-api-key: n8n-key'; echo

echo "== 6. Reminders workflow: move the visit to 90 minutes from now, the schedule picks it up"
node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('$WORK/bot.db');d.prepare('UPDATE bookings SET start_utc=?').run(new Date(Math.ceil((Date.now()+90*60000)/60000)*60000).toISOString())" 2>/dev/null
wait_n 8; last
sent | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.stringify(JSON.parse(d).at(-1).body.template)))'
sleep 8
[ "$(sent | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).length))')" = "8" ] && echo "ok: reminder sent once"
echo "== all n8n checks passed (logs in $WORK)"
