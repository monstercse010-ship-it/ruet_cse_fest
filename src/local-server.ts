import http from 'node:http';
import { handleDecideRaw, handleHealth } from './handler.js';
import { getDefaultStore } from './store.js';

const PORT = Number(process.env.PORT || 3000);
const store = getDefaultStore();

const server = http.createServer(async (req, res) => {
  const url = req.url?.split('?')[0] ?? '/';

  if (req.method === 'GET' && url === '/health') {
    const resp = await handleHealth();
    const text = await resp.text();
    res.writeHead(resp.status, { 'Content-Type': 'application/json' });
    res.end(text);
    return;
  }

  if (req.method === 'POST' && url === '/decide') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const { status, body } = await handleDecideRaw(rawBody, store);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'NOT_FOUND' }));
});

server.listen(PORT, () => {
  console.log(`Night Watch listening on http://localhost:${PORT}`);
});
