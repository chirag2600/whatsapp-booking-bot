"""Writes the two n8n workflow files in ../n8n. Edit here, then run: python3 tools/build_workflows.py"""
import json, pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "n8n"
BOT_CRED = {"httpHeaderAuth": {"id": "bookingBotApiKey", "name": "Booking bot API key"}}
WA_CRED = {"httpHeaderAuth": {"id": "whatsappCloudToken", "name": "WhatsApp Cloud API token"}}
S = "$('Settings').first().json"

def settings(pos):
    return {
        "id": "settings", "name": "Settings", "type": "n8n-nodes-base.set", "typeVersion": 3.4, "position": pos,
        "notes": "Edit these three values once. botUrl is where the booking bot service runs.",
        "parameters": {
            "mode": "manual", "includeOtherFields": True, "include": "all", "options": {},
            "assignments": {"assignments": [
                {"id": "a1", "name": "botUrl", "value": "http://bot:3000", "type": "string"},
                {"id": "a2", "name": "graphBaseUrl", "value": "https://graph.facebook.com", "type": "string"},
                {"id": "a3", "name": "graphVersion", "value": "v26.0", "type": "string"},
            ]},
        },
    }

def split(pos):
    return {"id": "split", "name": "One item per reply", "type": "n8n-nodes-base.splitOut", "typeVersion": 1, "position": pos,
            "parameters": {"fieldToSplitOut": "messages", "options": {}}}

def send(pos):
    return {
        "id": "send", "name": "Send on WhatsApp", "type": "n8n-nodes-base.httpRequest", "typeVersion": 4.2, "position": pos,
        "notes": "Sends one message through the WhatsApp Cloud API. Items go one at a time so replies arrive in order.",
        "parameters": {
            "method": "POST",
            "url": f"={{{{ {S}.graphBaseUrl }}}}/{{{{ {S}.graphVersion }}}}/{{{{ $json.phoneNumberId }}}}/messages",
            "authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth",
            "sendBody": True, "specifyBody": "json", "jsonBody": "={{ JSON.stringify($json.payload) }}",
            "options": {"batching": {"batch": {"batchSize": 1, "batchInterval": 250}}},
        },
        "credentials": WA_CRED,
    }

def bot_call(id_, name, method, path, pos, extra=None):
    p = {"method": method, "url": f"={{{{ {S}.botUrl }}}}{path}", "authentication": "genericCredentialType",
         "genericAuthType": "httpHeaderAuth", "options": {}}
    p.update(extra or {})
    return {"id": id_, "name": name, "type": "n8n-nodes-base.httpRequest", "typeVersion": 4.2, "position": pos,
            "parameters": p, "credentials": BOT_CRED}

def conn(*pairs):
    c = {}
    for a, b, *rest in pairs:
        out = rest[0] if rest else 0
        c.setdefault(a, {"main": []})
        while len(c[a]["main"]) <= out:
            c[a]["main"].append([])
        c[a]["main"][out].append({"node": b, "type": "main", "index": 0})
    return c

inbound = {
    "name": "WhatsApp booking bot: messages",
    "nodes": [
        {"id": "hook-get", "name": "Meta verification", "type": "n8n-nodes-base.webhook", "typeVersion": 2, "position": [0, 0],
         "webhookId": "b6a3c1d2-7e4f-4b8a-9c0d-1e2f3a4b5c6d",
         "parameters": {"httpMethod": "GET", "path": "whatsapp", "responseMode": "responseNode", "options": {}}},
        {"id": "hook-post", "name": "WhatsApp message", "type": "n8n-nodes-base.webhook", "typeVersion": 2, "position": [0, 220],
         "webhookId": "c7b4d2e3-8f5a-4c9b-8d1e-2f3a4b5c6d7e",
         "parameters": {"httpMethod": "POST", "path": "whatsapp", "responseMode": "responseNode", "options": {}}},
        {"id": "ack", "name": "Tell Meta we got it", "type": "n8n-nodes-base.respondToWebhook", "typeVersion": 1.1, "position": [110, 330],
         "notes": "Answers Meta with 200 at once, so it doesn't retry. The reply is worked out after this.",
         "parameters": {"respondWith": "noData", "options": {"responseCode": 200}}},
        settings([220, 110]),
        {"id": "is-verify", "name": "Is it Meta's check?", "type": "n8n-nodes-base.if", "typeVersion": 2, "position": [440, 110],
         "parameters": {"options": {}, "conditions": {
             "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
             "combinator": "and",
             "conditions": [{"id": "c1", "leftValue": "={{ $json.query?.['hub.mode'] ?? '' }}", "rightValue": "subscribe",
                             "operator": {"type": "string", "operation": "equals"}}]}}},
        bot_call("verify", "Check verify token", "GET", "/api/verify", [660, 0], {
            "sendQuery": True, "specifyQuery": "keypair",
            "queryParameters": {"parameters": [
                {"name": "hub.mode", "value": "={{ $json.query['hub.mode'] }}"},
                {"name": "hub.verify_token", "value": "={{ $json.query['hub.verify_token'] }}"},
                {"name": "hub.challenge", "value": "={{ $json.query['hub.challenge'] }}"},
            ]}}),
        {"id": "respond", "name": "Answer Meta", "type": "n8n-nodes-base.respondToWebhook", "typeVersion": 1.1, "position": [880, 0],
         "parameters": {"respondWith": "text", "responseBody": "={{ $json.ok ? $json.challenge : 'forbidden' }}",
                        "options": {"responseCode": "={{ $json.ok ? 200 : 403 }}"}}},
        bot_call("inbound", "Ask the booking bot", "POST", "/api/inbound", [660, 220], {
            "sendBody": True, "specifyBody": "json", "jsonBody": "={{ JSON.stringify($json.body) }}"}),
        split([880, 220]),
        send([1100, 220]),
    ],
    "connections": conn(
        ("Meta verification", "Settings"), ("WhatsApp message", "Tell Meta we got it"), ("Tell Meta we got it", "Settings"), ("Settings", "Is it Meta's check?"),
        ("Is it Meta's check?", "Check verify token", 0), ("Is it Meta's check?", "Ask the booking bot", 1),
        ("Check verify token", "Answer Meta"), ("Ask the booking bot", "One item per reply"),
        ("One item per reply", "Send on WhatsApp"),
    ),
    "settings": {"executionOrder": "v1"},
    "pinData": {},
}

reminders = {
    "name": "WhatsApp booking bot: reminders",
    "nodes": [
        {"id": "every10", "name": "Every 10 minutes", "type": "n8n-nodes-base.scheduleTrigger", "typeVersion": 1.2, "position": [0, 0],
         "parameters": {"rule": {"interval": [{"field": "minutes", "minutesInterval": 10}]}}},
        settings([220, 0]),
        bot_call("claim", "Get due reminders", "POST", "/api/reminders/claim", [440, 0]),
        split([660, 0]),
        send([880, 0]),
    ],
    "connections": conn(("Every 10 minutes", "Settings"), ("Settings", "Get due reminders"),
                        ("Get due reminders", "One item per reply"), ("One item per reply", "Send on WhatsApp")),
    "settings": {"executionOrder": "v1"},
    "pinData": {},
}

for fname, wf, wid in [("whatsapp-messages.json", inbound, "WaBookingMsgs01"), ("whatsapp-reminders.json", reminders, "WaBookingRemi01")]:
    wf = {"id": wid, **wf, "active": False}
    (OUT / fname).write_text(json.dumps(wf, indent=2, ensure_ascii=False) + "\n")
    print("wrote", OUT / fname)
