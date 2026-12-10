const http = require('http');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const geoip = require('geoip-lite');
const { Pool } = require('pg');
const regions = new Intl.DisplayNames(['en'], { type: 'region' });

const PORT = process.env.PORT || 3000;
// Header holding the visitor's real IP. cf-connecting-ip suits Render.
const IP_HEADER = process.env.IP_HEADER || 'cf-connecting-ip';
const BAD_WORDS = ['nude', 'nudes', 'sext']; // add your own
const BAN_AFTER = 3;               // reports from different people
const BAN_MS = 24 * 60 * 60 * 1000;
const GRACE_MS = Number(process.env.GRACE_MS) || 3 * 60 * 1000; // time to rejoin
const IDLE_DAYS = 3;               // accounts unused this long are deleted
const KEEP = 50;                   // recent messages kept (in memory) per chat

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Add your database connection string in Render > Environment.');
  process.exit(1);
}
const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 10000 });
db.on('error', e => console.error('Database error:', e.message));

const hash = (code, salt) => new Promise((ok, no) =>
  crypto.scrypt(code, salt, 32, (e, key) => e ? no(e) : ok(key)));
const signups = new Map(); // ip -> times of new accounts

// Checks the code for a username, creating the account if the name is new.
async function account(name, code, ip) {
  const key = name.toLowerCase();
  const read = () => db.query('SELECT name, salt, hash FROM accounts WHERE key = $1', [key]);
  await db.query('DELETE FROM accounts WHERE key = $1 AND last_seen < now() - make_interval(days => $2)', [key, IDLE_DAYS]);
  let row = (await read()).rows[0];
  if (!row) {
    const now = Date.now();
    const recent = (signups.get(ip) || []).filter(t => now - t < 60 * 60 * 1000);
    if (recent.length >= 20) return { error: 'Too many new accounts. Try again later.' };
    const salt = crypto.randomBytes(16).toString('hex');
    const made = await db.query('INSERT INTO accounts (key, name, salt, hash) VALUES ($1, $2, $3, $4) ON CONFLICT (key) DO NOTHING',
      [key, name, salt, (await hash(code, salt)).toString('hex')]);
    if (made.rowCount) {
      signups.set(ip, [...recent, now]);
      bump('signups');
      return { key, name, created: true };
    }
    row = (await read()).rows[0];
  }
  const good = crypto.timingSafeEqual(await hash(code, row.salt), Buffer.from(row.hash, 'hex'));
  if (good) await db.query('UPDATE accounts SET last_seen = now() WHERE key = $1', [key]);
  return good ? { key, name: row.name } : { error: 'Wrong code, or that username is taken. Try again or pick another name.', wrong: true };
}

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
#gate svg{width:150px;height:125px;flex-shrink:0}
#gate p{margin:8px 0}
#gate h1{margin:8px 0}
#gate input{flex:none;width:100%;max-width:280px;text-align:center;margin-bottom:10px}
button{padding:10px 14px;border:0;border-radius:8px;background:#6c5ce7;color:#fff;font:inherit}
button:disabled{opacity:.4}
#log{flex:1;overflow-y:auto;padding:10px}
#log p{margin:6px 0;overflow-wrap:anywhere}
#err{color:#ff8a8a;margin:0 0 8px}
.me{color:#a99cff}.sys{color:#999;font-style:italic}
input{flex:1;min-width:0;padding:10px;border-radius:8px;border:1px solid #444;background:#1b1b1b;color:#eee;font:inherit}
#gate{position:fixed;inset:0;z-index:1;background:#111;display:flex;flex-direction:column;justify-content:safe center;align-items:center;padding:24px;text-align:center;overflow-y:auto}
[hidden]{display:none!important}

#gate{justify-content:safe center;gap:0;background:radial-gradient(circle at 50% 18%,#3b2f7d 0,#17132b 38%,#0b0a12 75%)}
#gate>*{flex-shrink:0}
.ghosts{animation:float 4s ease-in-out infinite;filter:drop-shadow(0 0 28px #8b7cf6aa)}
@keyframes float{50%{transform:translateY(-10px)}}
@media (prefers-reduced-motion:reduce){.ghosts{animation:none}}
#gate h1{margin:6px 0 0;font-size:52px;letter-spacing:-1px;background:linear-gradient(90deg,#fff,#a99cff);-webkit-background-clip:text;background-clip:text;color:transparent}
#gate .tag{margin:2px 0 20px;color:#c9c2f5;font-size:17px}
#gate svg path[stroke]{stroke:#2d255c;stroke-width:2.5}
.card{width:100%;max-width:320px;padding:18px;border-radius:22px;background:#ffffff0d;border:1px solid #ffffff1f;display:flex;flex-direction:column;gap:10px}
#gate .card input{max-width:none;margin:0;padding:14px;border-radius:14px;border:1px solid #ffffff1f;background:#0006}
#gate .card input:focus{outline:2px solid #8b7cf6}
#enter{padding:14px;border-radius:14px;font-weight:700;background:linear-gradient(90deg,#6c5ce7,#a855f7);box-shadow:0 8px 24px #6c5ce766}
#gate .hint{margin:4px 0 0;font-size:13px;line-height:1.6;color:#b7b3cc}
.hint b{color:#fff}
#gate #err{margin:0;font-size:14px}
#err:empty{display:none}
details{margin-top:16px;max-width:320px;font-size:13px;color:#9d99b5}
summary{cursor:pointer;text-decoration:underline;padding:6px}
</style></head><body>
<form id="gate">
<div class="ghosts">${LOGO}</div>
<h1>Anon</h1>
<p class="tag">Talk to a stranger. Stay a ghost.</p>
<div class="card">
<input id="name" required minlength="2" maxlength="20" autocomplete="off" aria-label="Username" placeholder="Username">
<input id="code" type="password" required minlength="6" maxlength="40" autocomplete="off" aria-label="Secret code" placeholder="Secret code (6+ characters)">
<p id="err" role="alert"></p>
<button id="enter">I'm 18+, let me in</button>
<p class="hint">New or coming back, start here.<br><b>Don't lose your code. We can't recover it.</b><br>Away ${IDLE_DAYS} days? Your account is deleted.</p>
</div>
<details><summary>By entering, you agree to the rules</summary>
<p>Adults only. No sexual content involving minors, threats or harassment.</p>
<p>You are responsible for what you send. Nobody reviews messages before they are delivered and don't endorse what users say. Chat at your own risk, and use Report &amp; block on anyone who breaks the rules.</p>
<p>Don't share your real name or personal details. Strangers see your username and country.</p>
<p>We save your username, a scrambled copy of your code and when you last signed in. Don't reuse a password.</p>
<p>We count visits and chats using a random ID saved in your browser. We don't save your messages in the database.</p>
</details>
</form>
<header>${LOGO}<b>Anon</b><span id="online"></span></header>
<div id="log" aria-live="polite"></div>
<div id="bar"><button id="next">Next</button><button id="stop">Stop</button><button id="report">Report &amp; block</button></div>
<form id="f"><input id="msg" maxlength="500" autocomplete="off" placeholder="Message"><button id="send">Send</button></form>
<script>
const $ = id => document.getElementById(id);
let ws, me = '', code = '', peer = 'Stranger', joined = false, tries = 0;
function add(text, cls) {
  const p = document.createElement('p');
  p.textContent = text; p.className = cls;
  $('log').append(p); $('log').scrollTop = 1e9;
}
function state(chatting) {
  $('msg').disabled = $('send').disabled = $('report').disabled = !chatting;
}
function post(type, text, extra) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, text, code: extra, v: vid })); }
// A random ID for counting visitors. It holds nothing about the person.
let vid = '';
try { vid = localStorage.getItem('anonv') || ''; } catch {}
if (!vid) {
  vid = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
  try { localStorage.setItem('anonv', vid); } catch {}
}
function hit(stayed) { fetch('/hit', { method: 'POST', body: JSON.stringify({ v: vid, stayed }), keepalive: true }).catch(() => {}); }
hit(false);
let seconds = 0;
const clock = setInterval(() => {
  if (!document.hidden && ++seconds >= 300) { hit(true); clearInterval(clock); }
}, 1000);
function keep() { try { sessionStorage.setItem('anon', JSON.stringify([me, code])); } catch {} }
function intro(m) {
  return 'You are chatting with ' + m.name + ', a stranger from ' + (m.country ? 'somewhere in ' + m.country : 'an unknown place') + '.';
}
function gate(text) {
  $('gate').hidden = false; $('err').textContent = text;
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
}
function connect() {
  const sock = ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  sock.onopen = () => { tries = 0; post('login', me, code); };
  sock.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'online') $('online').textContent = m.count + ' online';
    if (m.type === 'named') {
      me = m.name; keep();
      if (joined) { state(false); add('Reconnected. Your old chat has ended. Tap Next.', 'sys'); }
      else { joined = true; if (m.created) alert('Account created. Don\\'t forget your code. We cannot recover it. Sign in at least every ${IDLE_DAYS} days to keep your account.'); post('next'); }
    }
    if (m.type === 'badname') gate(m.text);
    if (m.type === 'resumed') {
      me = m.name_self; joined = true; keep(); $('log').textContent = '';
      if (m.chatting) {
        peer = m.name; state(true); add('Reconnected. ' + intro(m), 'sys');
        m.log.forEach(l => add((l.mine ? me : peer) + ': ' + l.text, l.mine ? 'me' : ''));
        if (m.away) add(peer + ' lost connection. Waiting for them...', 'sys');
      } else { state(false); add('Reconnected. Tap Next to find someone.', 'sys'); }
    }
    if (m.type === 'waiting') { $('log').textContent = ''; state(false); add('Looking for a stranger...', 'sys'); }
    if (m.type === 'matched') { peer = m.name; state(true); add(intro(m) + ' Say hi!', 'sys'); }
    if (m.type === 'msg') add(peer + ': ' + m.text, '');
    if (m.type === 'own') add(me + ': ' + m.text, 'me');
    if (m.type === 'sys') add(m.text, 'sys');
    if (m.type === 'ended') { state(false); add(m.text, 'sys'); }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    state(false);
    if (!tries) add('Connection lost. Reconnecting...', 'sys');
    if (tries++ < 60) setTimeout(() => { if (ws === sock) connect(); }, 3000);
    else add('Could not reconnect. Tap Next to try again.', 'sys');
  };
}
state(false);
try { const [n, c] = JSON.parse(sessionStorage.getItem('anon')); $('name').value = n; $('code').value = c; } catch {}
$('gate').onsubmit = e => {
  e.preventDefault();
  me = $('name').value.trim(); code = $('code').value; joined = false; tries = 0;
  if (me.length < 2 || code.length < 6) return;
  $('err').textContent = ''; $('gate').hidden = true; connect();
};
$('next').onclick = () => { if (ws && ws.readyState === 1) post('next'); else { tries = 0; connect(); } };
$('stop').onclick = () => post('stop');
$('report').onclick = () => post('report');
$('f').onsubmit = e => {
  e.preventDefault();
  const t = $('msg').value.trim();
  if (t && ws && ws.readyState === 1) { post('msg', t); $('msg').value = ''; }
};
</script></body></html>`;

const server = http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/stats') {
    return stats(req, res).catch(e => {
      console.error('Stats failed:', e.message);
      res.writeHead(500); res.end('Could not load stats. Try again.');
    });
  }
  if (path === '/hit' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 200) req.destroy(); });
    req.on('end', () => {
      try {
        const m = JSON.parse(body), v = validId(m.v);
        if (v) {
          if (!m.stayed) bump('views');
          mark(v, m.stayed ? 'stayed' : '');
        }
      } catch {}
      res.writeHead(204); res.end();
    });
    return;
  }
  if (path !== '/') { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
let waiting = [];
const reports = new Map(); // ip -> Set of reporter ips
const bans = new Map();    // ip -> expiry time

const sessions = new Map(); // username (lower case) -> live session
const fails = new Map();    // ip -> times of wrong codes

const send = (ws, data) => ws && ws.readyState === 1 && ws.send(JSON.stringify(data));
const broadcastCount = () => wss.clients.forEach(c => send(c, { type: 'online', count: wss.clients.size }));
const banned = ip => (bans.get(ip) || 0) > Date.now();

// Ends this person's current chat (or place in the queue).
function leave(me) {
  waiting = waiting.filter(w => w !== me);
  me.queued = false;
  const other = me.partner;
  if (!other) return;
  me.partner = other.partner = null;
  me.log = other.log = null;
  send(other.ws, { type: 'ended', text: me.name + ' left the chat. Tap Next.' });
}

function find(me) {
  leave(me);
  send(me.ws, { type: 'waiting' });
  me.queued = true;
  const i = waiting.findIndex(w => !w.blocked.has(me.ip) && !me.blocked.has(w.ip));
  if (i === -1) return waiting.push(me);
  const other = waiting.splice(i, 1)[0];
  me.queued = other.queued = false;
  me.partner = other; other.partner = me;
  me.log = other.log = [];
  bump('chats');
  mark(me.vid, 'matched');
  mark(other.vid, 'matched');
  send(me.ws, { type: 'matched', name: other.name, country: other.country });
  send(other.ws, { type: 'matched', name: me.name, country: me.country });
}

function drop(me) {
  clearTimeout(me.timer);
  leave(me);
  sessions.delete(me.key);
}

async function login(ws, rawName, code) {
  const refuse = text => send(ws, { type: 'badname', text });
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length < 2 || name.length > 20 || clean(name) !== name) return refuse('Pick a different username (2 to 20 characters).');
  if (typeof code !== 'string' || code.length < 6 || code.length > 40) return refuse('Your code must be 6 to 40 characters.');
  const now = Date.now();
  const recent = (fails.get(ws.ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= 5) return refuse('Too many wrong tries. Wait 10 minutes.');
  const who = await account(name, code, ws.ip);
  if (who.wrong) fails.set(ws.ip, [...recent, now]);
  if (who.error) return refuse(who.error);
  if (ws.readyState !== 1) return;

  let me = sessions.get(who.key);
  if (!me) {
    me = { vid: ws.vid, key: who.key, name: who.name, ip: ws.ip, country: ws.country, ws, blocked: new Set(), partner: null, log: null, queued: false };
    sessions.set(me.key, me);
    ws.session = me;
    return send(ws, { type: 'named', name: me.name, created: !!who.created });
  }

  // Already signed in (refresh, network drop or second device): move here.
  clearTimeout(me.timer);
  const old = me.ws;
  if (old) {
    old.session = null;
    send(old, { type: 'badname', text: 'Your account was opened somewhere else.' });
    old.close();
  }
  me.vid = ws.vid;
  me.ws = ws; ws.session = me; me.ip = ws.ip; me.country = ws.country;
  const other = me.partner;
  send(ws, {
    type: 'resumed', name_self: me.name, chatting: !!other,
    name: other?.name, country: other?.country, away: !!other && !other.ws,
    log: other ? me.log.map(l => ({ mine: l.from === me.key, text: l.text })) : []
  });
  if (other) send(other.ws, { type: 'sys', text: me.name + ' is back.' });
  else if (me.queued) find(me);
}

// Deletes unused accounts. People still connected count as active.
async function cleanup() {
  const online = [...sessions.values()].filter(x => x.ws).map(x => x.key);
  await db.query('UPDATE accounts SET last_seen = now() WHERE key = ANY($1)', [online]);
  await db.query('DELETE FROM visits WHERE day < current_date - 90');
  await db.query('DELETE FROM accounts WHERE last_seen < now() - make_interval(days => $1)', [IDLE_DAYS]);
}
const sweep = () => cleanup().catch(e => console.error('Cleanup failed:', e.message));
setInterval(sweep, 6 * 60 * 60 * 1000);

// ---- Stats. Counted in memory, written to the database now and then.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
const validId = v => typeof v === 'string' && /^[a-z0-9]{8,32}$/.test(v) ? v : '';
let seen = new Map();   // day|visitor -> what they did
let totals = new Map(); // day -> counters

function mark(vid, what) {
  if (!vid) return;
  const day = today(), key = day + '|' + vid;
  let row = seen.get(key);
  if (!row) {
    if (seen.size >= 20000) return;
    seen.set(key, row = { day, vid, stayed: false, matched: false, texted: false });
  }
  if (what) row[what] = true;
}

function total(day) {
  if (!totals.has(day)) totals.set(day, { views: 0, signups: 0, chats: 0, messages: 0, peak: 0 });
  return totals.get(day);
}
const bump = what => { total(today())[what]++; };

async function save() {
  const rows = [...seen.values()], days = [...totals];
  seen = new Map(); totals = new Map();
  if (rows.length) await db.query(`INSERT INTO visits (day, vid, stayed, matched, texted)
    SELECT * FROM unnest($1::date[], $2::text[], $3::boolean[], $4::boolean[], $5::boolean[])
    ON CONFLICT (day, vid) DO UPDATE SET stayed = visits.stayed OR excluded.stayed,
      matched = visits.matched OR excluded.matched, texted = visits.texted OR excluded.texted`,
    ['day', 'vid', 'stayed', 'matched', 'texted'].map(f => rows.map(r => r[f])));
  for (const [day, t] of days) {
    await db.query(`INSERT INTO daily (day, views, signups, chats, messages, peak) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (day) DO UPDATE SET views = daily.views + excluded.views, signups = daily.signups + excluded.signups,
        chats = daily.chats + excluded.chats, messages = daily.messages + excluded.messages,
        peak = GREATEST(daily.peak, excluded.peak)`, [day, t.views, t.signups, t.chats, t.messages, t.peak]);
  }
}
let saving = Promise.resolve();
const flush = () => saving = saving.then(save).catch(e => console.error('Stats not saved:', e.message));
setInterval(flush, 15 * 60 * 1000);
process.on('SIGTERM', () => flush().finally(() => process.exit(0)));

async function statsPage() {
  await flush();
  const { rows } = await db.query(`
    WITH v AS (SELECT day, count(*) AS visitors, count(*) FILTER (WHERE stayed) AS stayed,
      count(*) FILTER (WHERE matched) AS matched, count(*) FILTER (WHERE texted) AS texted FROM visits GROUP BY day)
    SELECT to_char(day, 'YYYY-MM-DD') AS day, coalesce(visitors, 0) AS visitors, coalesce(stayed, 0) AS stayed,
      coalesce(matched, 0) AS matched, coalesce(texted, 0) AS texted, coalesce(views, 0) AS views,
      coalesce(signups, 0) AS signups, coalesce(chats, 0) AS chats, coalesce(messages, 0) AS messages, coalesce(peak, 0) AS peak
    FROM v FULL JOIN daily USING (day) ORDER BY day DESC LIMIT 30`);
  const accounts = (await db.query('SELECT count(*) AS n FROM accounts')).rows[0].n;
  const now = [...sessions.values()].filter(x => x.ws);
  const t = rows.find(r => r.day === today()) || {};
  const names = { visitors: 'Visitors', stayed: 'Stayed 5+ minutes', matched: 'Got matched', texted: 'Sent a message',
    signups: 'New sign-ups', chats: 'Chats started', messages: 'Messages sent', peak: 'Most online at once', views: 'Page opens' };
  const card = (label, value) => '<div><b>' + Number(value || 0) + '</b>' + label + '</div>';
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Anon stats</title>'
    + '<style>body{margin:0;padding:16px;background:#0b0a12;color:#eee;font:15px system-ui,sans-serif}h2{margin:20px 0 10px;font-size:17px}'
    + '.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.grid div{background:#1b1830;border-radius:12px;padding:12px;color:#b7b3cc}'
    + 'b{display:block;font-size:28px;color:#fff}section{overflow-x:auto}table{border-collapse:collapse;white-space:nowrap}td,th{padding:8px 10px;border-bottom:1px solid #2a2540;text-align:right}</style>'
    + '<h2>Right now</h2><div class="grid">' + card('Online (signed in)', now.length) + card('In a chat', now.filter(x => x.partner).length)
    + card('Accounts', accounts) + '</div><h2>Today</h2><div class="grid">' + Object.keys(names).map(k => card(names[k], t[k])).join('') + '</div>'
    + '<h2>Last 30 days</h2><section><table><tr><th>Day</th>' + Object.values(names).map(n => '<th>' + n + '</th>').join('') + '</tr>'
    + rows.map(r => '<tr><td>' + r.day + '</td>' + Object.keys(names).map(k => '<td>' + Number(r[k]) + '</td>').join('') + '</tr>').join('')
    + '</table></section><p>Times are Lagos time. A visitor is one browser per day. Refresh to update.</p>';
}

const wrong = new Map(); // ip -> times of wrong stats passwords
async function stats(req, res) {
  const key = process.env.STATS_KEY;
  if (!key) { res.writeHead(404); return res.end('Not found'); }
  const ip = String(req.headers[IP_HEADER] || req.socket.remoteAddress);
  const now = Date.now();
  const recent = (wrong.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= 5) { res.writeHead(429); return res.end('Too many wrong tries. Wait 10 minutes.'); }
  const sent = Buffer.from((req.headers.authorization || '').split(' ')[1] || '', 'base64').toString();
  const given = sent.slice(sent.indexOf(':') + 1);
  const digest = v => crypto.createHash('sha256').update(v).digest();
  if (!sent || !crypto.timingSafeEqual(digest(given), digest(key))) {
    if (sent) wrong.set(ip, [...recent, now]);
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Anon stats"' });
    return res.end('Password needed');
  }
  const html = await statsPage();
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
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
  ws.country = countryOf(ws.ip, req.headers);
  ws.session = null;
  ws.times = [];
  ws.alive = true;
  const day = total(today());
  day.peak = Math.max(day.peak, wss.clients.size);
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
    const me = ws.session;

    if (!me) {
      if (m.type !== 'login' || ws.busy) return;
      ws.busy = true;
      ws.vid = validId(m.v);
      return login(ws, m.text, m.code)
        .catch(e => {
          console.error('Login failed:', e.message);
          send(ws, { type: 'badname', text: 'Could not sign you in. Please try again.' });
        })
        .finally(() => { ws.busy = false; });
    }

    if (m.type === 'next') find(me);
    else if (m.type === 'stop') {
      leave(me);
      send(ws, { type: 'ended', text: 'Chat stopped.' });
    } else if (m.type === 'msg' && me.partner && typeof m.text === 'string') {
      const text = clean(m.text.trim().slice(0, 500));
      if (!text) return;
      me.log.push({ from: me.key, text });
      if (me.log.length > KEEP) me.log.shift();
      bump('messages');
      mark(me.vid, 'texted');
      send(ws, { type: 'own', text });
      send(me.partner.ws, { type: 'msg', text });
    } else if (m.type === 'report' && me.partner) {
      const bad = me.partner;
      me.blocked.add(bad.ip);
      const who = reports.get(bad.ip) || new Set();
      who.add(me.ip);
      reports.set(bad.ip, who);
      console.log('REPORT', new Date().toISOString(), 'count=' + who.size);
      leave(me);
      send(ws, { type: 'ended', text: 'Reported and blocked. Tap Next.' });
      if (who.size >= BAN_AFTER) {
        bans.set(bad.ip, now + BAN_MS);
        reports.delete(bad.ip);
        const sock = bad.ws;
        drop(bad);
        if (sock) { sock.session = null; send(sock, { type: 'sys', text: 'You are temporarily banned.' }); sock.close(); }
      }
    }
  });

  // A lost connection keeps the chat open for a while so they can rejoin.
  ws.on('close', () => {
    broadcastCount();
    const me = ws.session;
    if (!me || me.ws !== ws) return;
    me.ws = null;
    waiting = waiting.filter(w => w !== me);
    send(me.partner?.ws, { type: 'sys', text: me.name + ' lost connection. Waiting for them to come back, or tap Next.' });
    me.timer = setTimeout(() => drop(me), GRACE_MS);
  });
});

// drop dead connections
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false;
  ws.ping();
}), 30000);

db.query('CREATE TABLE IF NOT EXISTS accounts (key text PRIMARY KEY, name text NOT NULL, salt text NOT NULL, hash text NOT NULL, created timestamptz DEFAULT now())')
  .then(() => db.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_seen timestamptz NOT NULL DEFAULT now()'))
  .then(() => db.query('CREATE TABLE IF NOT EXISTS visits (day date, vid text, stayed boolean, matched boolean, texted boolean, PRIMARY KEY (day, vid))'))
  .then(() => db.query('CREATE TABLE IF NOT EXISTS daily (day date PRIMARY KEY, views int, signups int, chats int, messages int, peak int)'))
  .then(sweep)
  .then(() => server.listen(PORT, () => console.log('Anon running on port ' + PORT)))
  .catch(e => { console.error('Could not connect to the database:', e.message); process.exit(1); });
