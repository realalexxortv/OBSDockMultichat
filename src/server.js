import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, mergeConfig, saveConfig, CONFIG_PATH } from './config.js';
import { EmoteBadgeRegistry } from './emotes.js';
import { TwitchChatClient } from './twitch.js';
import { YouTubeChatClient } from './youtube.js';
import { ActivityStore } from './activity.js';
import { TwitchEventSubClient } from './twitch_eventsub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = Number.parseInt(process.env.PORT || '4747', 10);
const HOST = process.env.HOST || '127.0.0.1';
const HISTORY_LIMIT = 200;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

let config = loadConfig();
const history = [];
const sseClients = new Set();

const emoteRegistry = new EmoteBadgeRegistry();
const twitch = new TwitchChatClient(emoteRegistry);
const youtube = new YouTubeChatClient();
const activityStore = new ActivityStore();
const twitchEventSub = new TwitchEventSubClient();

function getStatusSnapshot() {
  return {
    twitch: twitch.getStatus(),
    youtube: youtube.getStatus(),
    eventsub: twitchEventSub.getStatus(),
  };
}

function getTwitchRedirectUri() {
  return `http://localhost:${PORT}/auth/twitch/callback`;
}

function broadcast(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function pushActivity(item) {
  const saved = activityStore.add(item);
  if (saved) {
    broadcast('activity', saved);
  }
}

function pushMessage(msg) {
  history.push(msg);
  if (history.length > HISTORY_LIMIT) {
    history.splice(0, history.length - HISTORY_LIMIT);
  }
  broadcast('message', msg);

  const act = activityStore.fromChatMessage(msg);
  if (act) pushActivity(act);
}

function markDeletedById({ platform, messageId }) {
  for (const m of history) {
    if (m.platform === platform && m.id === messageId) {
      m.deleted = true;
    }
  }
  broadcast('delete', { platform, messageId });
}

function markDeletedByAuthor({ platform, authorKey }) {
  for (const m of history) {
    if (m.platform === platform && m.author?.key === authorKey) {
      m.deleted = true;
    }
  }
  broadcast('delete-author', { platform, authorKey });
}

twitch.on('message', pushMessage);
twitch.on('delete', markDeletedById);
twitch.on('delete-author', markDeletedByAuthor);
twitch.on('status', () => broadcast('status', getStatusSnapshot()));

youtube.on('message', pushMessage);
youtube.on('delete', markDeletedById);
youtube.on('delete-author', markDeletedByAuthor);
youtube.on('status', () => broadcast('status', getStatusSnapshot()));

twitchEventSub.on('activity', pushActivity);
twitchEventSub.on('status', () => {
  broadcast('status', getStatusSnapshot());
  broadcast('eventsub', twitchEventSub.getStatus());
});

function applyConnections(prevConfig, nextConfig, forceAll = false) {
  twitch.setOptions({ includeThirdParty: nextConfig.ui.showThirdPartyEmotes });

  if (forceAll || !prevConfig || prevConfig.twitchChannel !== nextConfig.twitchChannel) {
    twitch.connect(nextConfig.twitchChannel);
    twitchEventSub.start(nextConfig.twitchChannel);
  }
  if (
    forceAll
    || !prevConfig
    || prevConfig.youtubeChannel !== nextConfig.youtubeChannel
    || prevConfig.youtubeLiveOverride !== nextConfig.youtubeLiveOverride
  ) {
    youtube.connect(nextConfig.youtubeChannel, nextConfig.youtubeLiveOverride);
  }
}

function emitTestActivity() {
  const now = Date.now();
  const base = `test-act-${now}`;
  const items = [
    {
      id: `${base}-follow`,
      platform: 'twitch',
      category: 'follow',
      timestamp: now,
      author: { name: 'ValkyriePilot', color: '#00C7AC', avatar: null },
      title: 'New Follower',
      subtitle: '',
      amount: null,
      message: '',
      segments: [],
      accent: '#00C7AC',
      read: false,
    },
    {
      id: `${base}-points`,
      platform: 'twitch',
      category: 'points',
      timestamp: now + 60,
      author: { name: 'OrbitalScout', color: '#38BDF8', avatar: null },
      title: 'Hydrate Check!',
      subtitle: 'Channel Points',
      amount: '500 pts',
      message: 'Take a sip of water!',
      segments: [{ type: 'text', text: 'Take a sip of water!' }],
      accent: '#38BDF8',
      read: false,
    },
    {
      id: `${base}-raid`,
      platform: 'twitch',
      category: 'raid',
      timestamp: now + 120,
      author: { name: 'StarCommander', color: '#FF6B35', avatar: null },
      title: 'StarCommander is raiding with 42 viewers!',
      subtitle: '',
      amount: '42 viewers',
      message: '',
      segments: [],
      accent: '#FF6B35',
      read: false,
    },
    {
      id: `${base}-superchat`,
      platform: 'youtube',
      category: 'superchat',
      timestamp: now + 180,
      author: { name: '@OrbitBuilder', color: '#FECA57', avatar: null },
      title: 'Super Chat • €10.00',
      subtitle: '',
      amount: '€10.00',
      message: 'Awesome stream today!',
      segments: [{ type: 'text', text: 'Awesome stream today!' }],
      accent: '#E6A100',
      read: false,
    },
    {
      id: `${base}-sub`,
      platform: 'twitch',
      category: 'sub',
      timestamp: now + 240,
      author: { name: 'FreelancerFan', color: '#9146FF', avatar: null },
      title: 'FreelancerFan subscribed at Tier 1 (6 months)!',
      subtitle: '',
      amount: null,
      message: 'Hype for tonight!',
      segments: [{ type: 'text', text: 'Hype for tonight!' }],
      accent: '#9146FF',
      read: false,
    },
    {
      id: `${base}-member`,
      platform: 'youtube',
      category: 'member',
      timestamp: now + 300,
      author: { name: '@NebulaRunner', color: '#2BA640', avatar: null },
      title: 'Welcome to Crew Member!',
      subtitle: '',
      amount: null,
      message: 'Glad to join the crew!',
      segments: [{ type: 'text', text: 'Glad to join the crew!' }],
      accent: '#0F9D58',
      read: false,
    },
  ];
  items.forEach((item, idx) => {
    setTimeout(() => pushActivity(item), idx * 120);
  });
}

function emitTestEvents() {
  const now = Date.now();
  const baseId = `test-${now}`;
  const samples = [
    {
      id: `${baseId}-1`,
      platform: 'twitch',
      timestamp: now,
      author: {
        name: 'NovaPilot',
        key: 'novapilot',
        color: '#9146FF',
        avatar: null,
        badges: [{ title: 'Moderator', url: null, type: 'moderator' }],
        isMod: true,
        isOwner: false,
      },
      segments: [
        { type: 'text', text: 'Welcome to the multistream! ' },
        {
          type: 'emote',
          code: 'Kappa',
          url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0',
          provider: 'twitch',
          zeroWidth: false,
        },
        { type: 'text', text: ' Audio and video look super crisp!' },
      ],
      rawText: 'Welcome to the multistream! Kappa Audio and video look super crisp!',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: null,
    },
    {
      id: `${baseId}-2`,
      platform: 'youtube',
      timestamp: now + 50,
      author: {
        name: '@StarlightYT',
        key: 'starlightyt',
        color: '#48DBFB',
        avatar: null,
        badges: [{ title: 'Member', url: null, type: 'yt-member' }],
        isMod: false,
        isOwner: false,
      },
      segments: [{ type: 'text', text: 'Checking in from YouTube! Love seeing both chats unified.' }],
      rawText: 'Checking in from YouTube! Love seeing both chats unified.',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: null,
    },
    {
      id: `${baseId}-3`,
      platform: 'twitch',
      timestamp: now + 100,
      author: {
        name: 'SiriusAce',
        key: 'siriusace',
        color: '#FF9F43',
        avatar: null,
        badges: [{ title: 'Subscriber', url: null, type: 'subscriber' }],
        isMod: false,
        isOwner: false,
      },
      segments: [{ type: 'text', text: 'Cheer500 Keep up the awesome stream!' }],
      rawText: 'Cheer500 Keep up the awesome stream!',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'bits',
        title: 'Cheered 500 Bits',
        amount: '500 Bits',
        accent: '#9146FF',
      },
    },
    {
      id: `${baseId}-4`,
      platform: 'youtube',
      timestamp: now + 150,
      author: {
        name: '@OrbitBuilder',
        key: 'orbitbuilder',
        color: '#FECA57',
        avatar: null,
        badges: [],
        isMod: false,
        isOwner: false,
      },
      segments: [{ type: 'text', text: 'Grab a coffee on me! Great stream today!' }],
      rawText: 'Grab a coffee on me! Great stream today!',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'superchat',
        title: 'Super Chat • €10.00',
        amount: '€10.00',
        accent: '#E6A100',
      },
    },
    {
      id: `${baseId}-5`,
      platform: 'twitch',
      timestamp: now + 200,
      author: {
        name: 'FreelancerFan',
        key: 'freelancerfan',
        color: '#2ECC71',
        avatar: null,
        badges: [{ title: 'Subscriber', url: null, type: 'subscriber' }],
        isMod: false,
        isOwner: false,
      },
      segments: [{ type: 'text', text: '6 months and counting, hyped for tonight!' }],
      rawText: '6 months and counting, hyped for tonight!',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'sub',
        title: 'FreelancerFan subscribed at Tier 1. They\'ve subscribed for 6 months!',
        accent: '#9146FF',
      },
    },
    {
      id: `${baseId}-6`,
      platform: 'youtube',
      timestamp: now + 250,
      author: {
        name: '@NebulaRunner',
        key: 'nebularunner',
        color: '#2BA640',
        avatar: null,
        badges: [{ title: 'Member', url: null, type: 'yt-member' }],
        isMod: false,
        isOwner: false,
      },
      segments: [{ type: 'text', text: 'Just joined as a channel member!' }],
      rawText: 'Just joined as a channel member!',
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'member',
        title: 'Welcome to Crew Member!',
        accent: '#0F9D58',
      },
    },
  ];

  samples.forEach((sample, idx) => {
    setTimeout(() => pushMessage(sample), idx * 140);
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderOAuthPage(title, bodyHtml, isError = false) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#1d1f24; color:#e6e9ef; font-family:Inter,system-ui,sans-serif; }
    .card { max-width:440px; padding:24px 28px; border-radius:10px; background:#262931; border:1px solid ${isError ? '#ef4444' : '#2ecc71'}; text-align:center; }
    h1 { margin:0 0 10px; font-size:18px; color:${isError ? '#f87171' : '#4ade80'}; }
    p { margin:0; font-size:13.5px; line-height:1.5; color:#cfd5e2; }
  </style>
</head>
<body><div class="card"><h1>${escapeHtml(title)}</h1><p>${bodyHtml}</p></div></body>
</html>`;
}

function serveStatic(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, {
      config,
      status: getStatusSnapshot(),
      history,
      activity: activityStore.list(),
      emotes: emoteRegistry.getStats(),
      twitchRedirectUri: getTwitchRedirectUri(),
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    sseClients.add(res);

    res.write(`event: init\ndata: ${JSON.stringify({
      config,
      status: getStatusSnapshot(),
      history,
      activity: activityStore.list(),
      twitchRedirectUri: getTwitchRedirectUri(),
    })}\n\n`);

    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/config') {
    try {
      const patch = await readJsonBody(req);
      const prev = config;
      config = mergeConfig(prev, patch);
      saveConfig(config);
      applyConnections(prev, config, false);
      broadcast('config', config);
      sendJson(res, 200, { ok: true, config, status: getStatusSnapshot() });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/reconnect') {
    try {
      const body = await readJsonBody(req);
      const target = body.platform || 'all';
      if (target === 'all' || target === 'twitch') {
        twitch.connect(config.twitchChannel);
        twitchEventSub.start(config.twitchChannel);
      }
      if (target === 'all' || target === 'youtube') youtube.connect(config.youtubeChannel, config.youtubeLiveOverride);
      sendJson(res, 200, { ok: true, status: getStatusSnapshot() });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/clear') {
    history.length = 0;
    broadcast('clear', {});
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/test') {
    emitTestEvents();
    sendJson(res, 200, { ok: true });
    return;
  }

  // Activity Feed API
  if (req.method === 'GET' && pathname === '/api/activity') {
    sendJson(res, 200, {
      items: activityStore.list(),
      status: getStatusSnapshot(),
      twitchRedirectUri: getTwitchRedirectUri(),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/activity/read') {
    try {
      const body = await readJsonBody(req);
      const updated = activityStore.toggleRead(body.id, body.read);
      if (!updated) {
        sendJson(res, 404, { ok: false, error: 'Activity item not found' });
        return;
      }
      broadcast('activity-update', updated);
      sendJson(res, 200, { ok: true, item: updated });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/activity/read-all') {
    activityStore.markAllRead();
    broadcast('activity-read-all', {});
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/activity/clear') {
    activityStore.clear();
    broadcast('activity-clear', {});
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/activity/test') {
    emitTestActivity();
    sendJson(res, 200, { ok: true });
    return;
  }

  // Twitch EventSub OAuth API
  if (req.method === 'POST' && pathname === '/api/twitch-auth/credentials') {
    try {
      const body = await readJsonBody(req);
      twitchEventSub.saveCredentials({
        clientId: body.clientId,
        clientSecret: body.clientSecret,
      });
      sendJson(res, 200, { ok: true, eventsub: twitchEventSub.getStatus() });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/twitch-auth/start') {
    try {
      const authUrl = twitchEventSub.buildAuthorizeUrl(getTwitchRedirectUri());
      res.writeHead(302, { Location: authUrl });
      res.end();
    } catch (err) {
      sendHtml(res, 400, renderOAuthPage('Twitch Setup Incomplete', escapeHtml(err.message), true));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/auth/twitch/callback') {
    const errParam = url.searchParams.get('error');
    if (errParam) {
      const desc = url.searchParams.get('error_description') || errParam;
      sendHtml(res, 400, renderOAuthPage('Twitch Login Cancelled', escapeHtml(desc), true));
      return;
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (code) {
      if (!twitchEventSub.verifyState(state)) {
        sendHtml(res, 400, renderOAuthPage('Invalid OAuth State', 'Please start Twitch login again from the Activity dock.', true));
        return;
      }
      try {
        await twitchEventSub.exchangeCode(code, getTwitchRedirectUri());
        sendHtml(res, 200, renderOAuthPage(
          'Twitch Connected!',
          'Twitch EventSub is now active for Follows &amp; Channel Points. You can close this tab and return to OBS.',
        ));
      } catch (err) {
        sendHtml(res, 500, renderOAuthPage('Twitch Connection Failed', escapeHtml(err.message), true));
      }
      return;
    }

    // Implicit grant returns #access_token=... in the URL fragment
    sendHtml(res, 200, `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Completing Twitch Login…</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#1d1f24; color:#e6e9ef; font-family:Inter,system-ui,sans-serif; }
  .card { max-width:440px; padding:24px 28px; border-radius:10px; background:#262931; border:1px solid #353945; text-align:center; }
</style></head>
<body><div class="card"><h1 id="h" style="margin:0 0 10px;font-size:18px;">Connecting to Twitch…</h1><p id="p" style="margin:0;font-size:13.5px;color:#cfd5e2;">Please wait…</p></div>
<script>
  (async () => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const token = hash.get('access_token');
    const state = hash.get('state');
    const h = document.getElementById('h');
    const p = document.getElementById('p');
    if (!token) {
      h.textContent = 'Missing Twitch Token';
      h.style.color = '#f87171';
      p.textContent = 'No authorization code or token was returned by Twitch.';
      return;
    }
    const res = await fetch('/api/twitch-auth/implicit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: token, state }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      window.history.replaceState(null, '', '/auth/twitch/callback');
      h.textContent = 'Twitch Connected!';
      h.style.color = '#4ade80';
      p.textContent = 'Twitch EventSub is now active for Follows & Channel Points. You can close this tab and return to OBS.';
    } else {
      h.textContent = 'Connection Failed';
      h.style.color = '#f87171';
      p.textContent = data.error || 'Could not validate token.';
    }
  })();
</script></body></html>`);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/twitch-auth/implicit') {
    try {
      const body = await readJsonBody(req);
      await twitchEventSub.acceptImplicitToken(body.accessToken, body.state);
      sendJson(res, 200, { ok: true, eventsub: twitchEventSub.getStatus() });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/twitch-auth/disconnect') {
    twitchEventSub.disconnectAuth();
    sendJson(res, 200, { ok: true, eventsub: twitchEventSub.getStatus() });
    return;
  }

  if (req.method === 'GET') {
    if (pathname === '/' || pathname === '/dock') {
      serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }
    if (pathname === '/activity') {
      serveStatic(res, path.join(PUBLIC_DIR, 'activity.html'));
      return;
    }
    if (pathname === '/overlay') {
      serveStatic(res, path.join(PUBLIC_DIR, 'overlay.html'));
      return;
    }
    const safeRel = pathname.replace(/^\/+/, '');
    if (safeRel && !safeRel.includes('..')) {
      serveStatic(res, path.join(PUBLIC_DIR, safeRel));
      return;
    }
  }

  res.writeHead(404);
  res.end('Not found');
});

const heartbeat = setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25_000);

function shutdown() {
  clearInterval(heartbeat);
  twitch.stop();
  youtube.stop();
  twitchEventSub.stop();
  activityStore.flush();
  for (const res of sseClients) {
    try { res.end(); } catch { /* ignore */ }
  }
  sseClients.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`[obs-multichat] Listening on http://${HOST}:${PORT}`);
  console.log(`[obs-multichat] Activity URL: http://${HOST}:${PORT}/activity`);
  console.log(`[obs-multichat] Overlay URL: http://${HOST}:${PORT}/overlay`);
  console.log(`[obs-multichat] Config file: ${CONFIG_PATH}`);
  applyConnections(null, config, true);
});
