const http = require('http');
const { WebSocketServer } = require('ws');
const geoip = require('geoip-lite');
const regions = new Intl.DisplayNames(['en'], { type: 'region' });

const PORT = process.env.PORT || 3000;
// Header holding the visitor's real IP. cf-connecting-ip suits Render.
const IP_HEADER = process.env.IP_HEADER || 'cf-connecting-ip';
const BAD_WORDS = ['nude', 'nudes', 'sext']; // add your own
const BAN_AFTER = 3;               // reports from different people
const BAN_MS = 24 * 60 * 60 * 1000;

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 80"><path fill="#8b7cf6" d="M44 26a22 22 0 0 1 44 0v34q-5.5 -8 -11 0q-5.5 8 -11 0q-5.5 -8 -11 0q-5.5 8 -11 0z"/><g fill="#111"><ellipse cx="62" cy="28" rx="4" ry="5.5"/><ellipse cx="78" cy="28" rx="4" ry="5.5"/></g><path fill="#fff" stroke="#111" stroke-width="4" d="M8 34a22 22 0 0 1 44 0v34q-5.5 -8 -11 0q-5.5 8 -11 0q-5.5 -8 -11 0q-5.5 8 -11 0z"/><g fill="#111"><ellipse cx="20" cy="36" rx="4" ry="5.5"/><ellipse cx="36" cy="36" rx="4" ry="5.5"/></g></svg>';

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Anon</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(LOGO)}"><style>
*{box-sizing:border-box}
body{margin:0;height:100dvh;display:flex;flex-direction:column;background:#111;color:#eee;font:16px system-ui,sans-serif}
header,#f,#bar{display:flex;gap:8px;padding:10px;align-items:center}
header b{flex:1;font-size:20px}
header svg{width:36px;height:30px}
#gate svg{width:150px;height:125px}
#gate input{flex:none;width:100%;max-width:280px;text-align:center;margin-bottom:10px}
button{padding:10px 14px;border:0;border-radius:8px;background:#6c5ce7;color:#fff;font:inherit}
button:disabled{opacity:.4}
#log{flex:1;overflow-y:auto;padding:10px}
#log p{margin:6px 0;overflow-wrap:anywhere}
.me{color:#a99cff}.sys{color:#999;font-style:italic}
input{flex:1;min-width:0;padding:10px;border-radius:8px;border:1px solid #444;background:#1b1b1b;color:#eee;font:inherit}
#gate{position:fixed;inset:0;z-index:1;background:#111;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:24px;text-align:center;overflow-y:auto}
[hidden]{display:none!important}
</style></head><body>
<form id="gate">${LOGO}<h1>Anon</h1>
<p>Chat with a random stranger. Adults (18+) only.</p>
<p>Never share personal details. No sexual content involving minors, threats or harassment.</p>
<input id="name" required minlength="2" maxlength="20" autocomplete="off" placeholder="Pick a username">
<p><small>Don't use your real name. Strangers see your username and country.</small></p>
<button id="enter">I am 18+ and agree</button></form>
<header>${LOGO}<b>Anon</b><span id="online"></span></header>
<div id="log" aria-live="polite"></div>
<div id="bar"><button id="next">Next</button><button id="stop">Stop</button><button id="report">Report &amp; block</button></div>
<form id="f"><input id="msg" maxlength="500" autocomplete="off" placeholder="Message"><button id="send">Send</button></form>
<script>
const $ = id => document.getElementById(id);
let ws, me = '', peer = 'Stranger';
function add(text, cls) {
  const p = document.createElement('p');
  p.textContent = text; p.className = cls;
  $('log').append(p); $('log').scrollTop = 1e9;
}
function state(chatting) {
  $('msg').disabled = $('send').disabled = $('report').disabled = !chatting;
}
function post(type, text) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, text })); }
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => post('name', me);
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'online') $('online').textContent = m.count + ' online';
    if (m.type === 'waiting') { $('log').textContent = ''; state(false); add('Looking for a stranger...', 'sys'); }
    if (m.type === 'named') post('next');
    if (m.type === 'badname') { $('gate').hidden = false; ws.onclose = null; ws.close(); alert(m.text); }
    if (m.type === 'matched') { peer = m.name; state(true); add('You are chatting with ' + peer + ', a stranger from ' + (m.country ? 'somewhere in ' + m.country : 'an unknown place') + '. Say hi!', 'sys'); }
    if (m.type === 'msg') add(peer + ': ' + m.text, '');
    if (m.type === 'own') add(me + ': ' + m.text, 'me');
    if (m.type === 'sys') add(m.text, 'sys');
    if (m.type === 'ended') { state(false); add(m.text, 'sys'); }
  };
  ws.onclose = () => { state(false); add('Disconnected. Tap Next to reconnect.', 'sys'); };
}
state(false);
$('gate').onsubmit = e => { e.preventDefault(); me = $('name').value.trim(); if (me.length < 2) return; $('gate').hidden = true; connect(); };
$('next').onclick = () => ws.readyState === 1 ? post('next') : connect();
$('stop').onclick = () => post('stop');
$('report').onclick = () => post('report');
$('f').onsubmit = e => {
  e.preventDefault();
  const t = $('msg').value.trim();
  if (t) { post('msg', t); $('msg').value = ''; }
};
</script></body></html>`;

const server = http.createServer((req, res) => {
  if (req.url !== '/') { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
let waiting = [];
const reports = new Map(); // ip -> Set of reporter ips
const bans = new Map();    // ip -> expiry time

const send = (ws, data) => ws.readyState === 1 && ws.send(JSON.stringify(data));
const broadcastCount = () => wss.clients.forEach(c => send(c, { type: 'online', count: wss.clients.size }));
const banned = ip => (bans.get(ip) || 0) > Date.now();

function leave(ws, note) {
  waiting = waiting.filter(w => w !== ws);
  const other = ws.partner;
  if (!other) return;
  ws.partner = other.partner = null;
  send(other, { type: 'ended', text: note });
}

function find(ws) {
  leave(ws, 'Stranger left. Tap Next.');
  send(ws, { type: 'waiting' });
  const i = waiting.findIndex(w => !w.blocked.has(ws.ip) && !ws.blocked.has(w.ip));
  if (i === -1) return waiting.push(ws);
  const other = waiting.splice(i, 1)[0];
  ws.partner = other; other.partner = ws;
  send(ws, { type: 'matched', name: other.name, country: other.country });
  send(other, { type: 'matched', name: ws.name, country: ws.country });
}

// Country only: the IP address is never shown to other users.
function countryOf(ip, headers) {
  const code = headers['cf-ipcountry'] || geoip.lookup(ip.split(',')[0].trim())?.country;
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? regions.of(code) : '';
}

function clean(text) {
  text = text.replace(/(https?:\/\/|www\.)\S+/gi, '[link removed]');
  for (const w of BAD_WORDS) text = text.replace(new RegExp('\\b' + w + '\\b', 'gi'), '***');
  return text;
}

wss.on('connection', (ws, req) => {
  ws.ip = String(req.headers[IP_HEADER] || req.socket.remoteAddress);
  ws.blocked = new Set();
  ws.name = '';
  ws.country = countryOf(ws.ip, req.headers);
  ws.partner = null;
  ws.times = [];
  ws.alive = true;
  ws.on('error', () => {});
  ws.on('pong', () => { ws.alive = true; });
  if (banned(ws.ip)) {
    send(ws, { type: 'sys', text: 'You are temporarily banned.' });
    return ws.close();
  }
  broadcastCount();

  ws.on('message', raw => {
    const now = Date.now();
    ws.times = ws.times.filter(t => now - t < 5000);
    if (ws.times.length >= 10) return send(ws, { type: 'sys', text: 'Slow down.' });
    ws.times.push(now);
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || banned(ws.ip)) return;

    if (m.type === 'name' && !ws.name) {
      const name = typeof m.text === 'string' ? m.text.trim() : '';
      if (name.length < 2 || name.length > 20 || clean(name) !== name) return send(ws, { type: 'badname', text: 'Pick a different username (2 to 20 characters).' });
      ws.name = name;
      send(ws, { type: 'named' });
    }
    else if (!ws.name) return;
    else if (m.type === 'next') find(ws);
    else if (m.type === 'stop') {
      leave(ws, 'Stranger left. Tap Next.');
      send(ws, { type: 'ended', text: 'Chat stopped.' });
    } else if (m.type === 'msg' && ws.partner && typeof m.text === 'string') {
      const text = clean(m.text.trim().slice(0, 500));
      if (!text) return;
      send(ws, { type: 'own', text });
      send(ws.partner, { type: 'msg', text });
    } else if (m.type === 'report' && ws.partner) {
      const bad = ws.partner;
      ws.blocked.add(bad.ip);
      const who = reports.get(bad.ip) || new Set();
      who.add(ws.ip);
      reports.set(bad.ip, who);
      console.log('REPORT', new Date().toISOString(), 'count=' + who.size);
      leave(ws, 'Chat ended.');
      send(ws, { type: 'ended', text: 'Reported and blocked. Tap Next.' });
      if (who.size >= BAN_AFTER) {
        bans.set(bad.ip, now + BAN_MS);
        reports.delete(bad.ip);
        bad.close();
      }
    }
  });

  ws.on('close', () => { leave(ws, 'Stranger disconnected. Tap Next.'); broadcastCount(); });
});

// drop dead connections
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 30000);

server.listen(PORT, () => console.log('Anon running on port ' + PORT));
