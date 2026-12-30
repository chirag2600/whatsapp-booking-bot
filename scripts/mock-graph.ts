// A stand-in for graph.facebook.com that prints every message it would have sent.
// Point GRAPH_API_BASE (or the n8n Config node's graphBaseUrl) at http://localhost:4000 to test
// the whole flow without a Meta account.   npm run mock-graph
import { createServer } from 'node:http';

const port = Number(process.env.MOCK_GRAPH_PORT ?? 4000);
const sent: unknown[] = [];
createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/sent') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(sent));
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body: any = raw;
    try {
      body = JSON.parse(raw);
    } catch {}
    sent.push({ url: req.url, auth: req.headers.authorization ? 'Bearer …' : null, body });
    const preview = body?.text?.body ?? body?.interactive?.body?.text ?? `[template ${body?.template?.name}]`;
    console.log(`→ ${req.url}  to +${body?.to}: ${String(preview).replace(/\n/g, ' / ')}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: `wamid.mock${sent.length}` }] }));
  });
}).listen(port, () => console.log(`Mock WhatsApp Cloud API on http://localhost:${port} (GET /sent lists messages)`));
