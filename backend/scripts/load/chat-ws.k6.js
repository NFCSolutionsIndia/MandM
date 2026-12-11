/**
 * Load test for chats in real time (Backend-37).
 *
 *   k6 run -e BASE=https://staging-api.example.com -e TOKENS=tokens.txt \
 *          -e CHAT_ID=<a chat every token is a member of> scripts/load/chat-ws.k6.js
 *
 * `tokens.txt`: one access token per line, for STAGING users made for this.
 * Never run it against production. A group holds at most 50 people and the
 * server allows 10 sockets per user, so keep VUS ≤ 10 × the number of tokens
 * (500 for a full group), or use several chats.
 *
 * Each virtual user keeps one socket open, sends a typing frame now and then
 * and, every few seconds, a text message over REST — the way the app does.
 * Thresholds are the card's targets: a message reaches the other sockets
 * in under a second at p95, and almost no socket fails to connect.
 */
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Trend, Rate, Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://localhost:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');
const CHAT_ID = __ENV.CHAT_ID;
const tokens = new SharedArray('tokens', () =>
  open(__ENV.TOKENS || 'tokens.txt').split('\n').map((t) => t.trim()).filter(Boolean),
);

const fanoutMs = new Trend('chat_fanout_ms', true);
const connectFailed = new Rate('chat_ws_connect_failed');
const received = new Counter('chat_messages_received');

export const options = {
  scenarios: {
    sockets: {
      executor: 'ramping-vus',
      stages: [
        { duration: '1m', target: Number(__ENV.VUS || 500) },
        { duration: '3m', target: Number(__ENV.VUS || 500) },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    chat_fanout_ms: ['p(95)<1000'],
    chat_ws_connect_failed: ['rate<0.01'],
    http_req_failed: ['rate<0.01'],
  },
};

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export default function () {
  const token = tokens[(__VU - 1) % tokens.length];
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const res = ws.connect(`${WS_BASE}/api/v1/ws`, { headers }, (socket) => {
    socket.on('message', (raw) => {
      const frame = JSON.parse(raw);
      if (frame.type !== 'message.new' || !frame.message || !frame.message.text) return;
      received.add(1);
      // The sender put its send time in the text: "load <epoch ms>".
      const sentAt = Number(String(frame.message.text).split(' ')[1]);
      if (sentAt) fanoutMs.add(Date.now() - sentAt);
    });

    socket.setInterval(() => socket.send(JSON.stringify({ type: 'typing', chatId: CHAT_ID })), 7000);

    socket.setInterval(() => {
      http.post(
        `${BASE}/api/v1/chats/${CHAT_ID}/messages`,
        JSON.stringify({ clientId: uuid(), kind: 'text', body: `load ${Date.now()}` }),
        { headers, tags: { name: 'send' } },
      );
    }, 5000 + Math.random() * 5000);

    socket.setTimeout(() => socket.close(), 60_000);
  });

  connectFailed.add(!res || res.status !== 101);
  check(res, { 'socket opened': (r) => r && r.status === 101 });
  sleep(1);
}
