import { ensureReadableColor } from '/render.js';

const TWITCH_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4.3 2L2 5.6v14.8h5.1V23l3.1-2.6h2.9l6.9-6.9V2H4.3zm13.9 10.6l-3.1 3.1h-3.6l-2.6 2.2v-2.2H5.6V3.8h12.6v8.8z"/><path fill="currentColor" d="M15.1 6.7h1.7v4.9h-1.7zm-4.6 0h1.7v4.9h-1.7z"/></svg>`;
const YOUTUBE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>`;

const CATEGORY_ICONS = {
  follow: '♥',
  sub: '★',
  gift: '🎁',
  member: '★',
  bits: '💎',
  superchat: '💰',
  raid: '⚡',
  points: '🎯',
};

const els = {
  unreadBadge: document.getElementById('unread-badge'),
  pillEventsub: document.getElementById('pill-eventsub'),
  btnReadAll: document.getElementById('btn-read-all'),
  btnClear: document.getElementById('btn-clear'),
  btnSetup: document.getElementById('btn-setup'),
  setupDrawer: document.getElementById('setup-drawer'),
  esStatusText: document.getElementById('es-status-text'),
  redirectUri: document.getElementById('redirect-uri'),
  btnCopyRedirect: document.getElementById('btn-copy-redirect'),
  authForm: document.getElementById('auth-form'),
  inputClientId: document.getElementById('input-client-id'),
  inputClientSecret: document.getElementById('input-client-secret'),
  btnConnectTwitch: document.getElementById('btn-connect-twitch'),
  btnCopyLogin: document.getElementById('btn-copy-login'),
  btnDisconnectTwitch: document.getElementById('btn-disconnect-twitch'),
  btnTestActivity: document.getElementById('btn-test-activity'),
  setupToast: document.getElementById('setup-toast'),
  chipUnread: document.getElementById('chip-unread'),
  chipTw: document.getElementById('chip-tw'),
  chipYt: document.getElementById('chip-yt'),
  feedList: document.getElementById('feed-list'),
  emptyState: document.getElementById('empty-state'),
};

const state = {
  items: [],
  eventsub: null,
  redirectUri: 'http://localhost:4747/auth/twitch/callback',
  catFilter: 'all',
  platFilter: 'all',
  unreadOnly: false,
};

function showToast(msg) {
  els.setupToast.textContent = msg;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    els.setupToast.textContent = '';
  }, 3000);
}

function relativeTime(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return 'now';
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function matchesFilter(item) {
  if (state.unreadOnly && item.read) return false;
  if (state.platFilter !== 'all' && item.platform !== state.platFilter) return false;
  if (state.catFilter === 'all') return true;
  if (state.catFilter === 'follow') return item.category === 'follow';
  if (state.catFilter === 'sub') return ['sub', 'gift', 'member'].includes(item.category);
  if (state.catFilter === 'money') return ['bits', 'superchat'].includes(item.category);
  if (state.catFilter === 'raid') return item.category === 'raid';
  if (state.catFilter === 'points') return item.category === 'points';
  return true;
}

function updateUnreadCount() {
  const unread = state.items.filter((i) => !i.read).length;
  els.unreadBadge.textContent = String(unread);
  els.unreadBadge.classList.toggle('hidden', unread === 0);
}

function applyEventSubStatus(es) {
  if (!es) return;
  state.eventsub = es;
  els.pillEventsub.dataset.state = es.state || 'idle';
  els.pillEventsub.title = `Twitch EventSub: ${es.detail || 'Not connected'}`;
  els.esStatusText.textContent = es.detail || 'Not connected';

  if (es.clientId && document.activeElement !== els.inputClientId) {
    els.inputClientId.value = es.clientId;
  }
  if (es.hasSecret && document.activeElement !== els.inputClientSecret) {
    els.inputClientSecret.placeholder = 'Saved (leave blank to keep, or enter new)';
  }
  els.btnDisconnectTwitch.classList.toggle('hidden', !es.hasToken);
}

function renderCard(item) {
  const card = document.createElement('article');
  card.className = `act-card${item.read ? ' is-read' : ''}`;
  card.dataset.id = item.id;
  card.style.setProperty('--accent', item.accent || '#9146ff');
  card.title = item.read ? 'Handled (click to mark unread)' : 'Click to mark handled';

  const head = document.createElement('div');
  head.className = 'act-head';

  const plat = document.createElement('span');
  plat.className = `platform-badge platform-${item.platform}`;
  plat.innerHTML = item.platform === 'twitch' ? TWITCH_SVG : YOUTUBE_SVG;
  head.appendChild(plat);

  const icon = document.createElement('span');
  icon.className = 'act-icon';
  icon.textContent = CATEGORY_ICONS[item.category] || '★';
  head.appendChild(icon);

  const author = document.createElement('span');
  author.className = 'act-author';
  author.style.color = ensureReadableColor(item.author?.color);
  author.textContent = item.author?.name || 'Unknown';
  head.appendChild(author);

  if (item.amount) {
    const amt = document.createElement('span');
    amt.className = 'act-amount';
    amt.textContent = item.amount;
    head.appendChild(amt);
  }

  const time = document.createElement('span');
  time.className = 'act-time';
  time.dataset.ts = String(item.timestamp);
  time.textContent = relativeTime(item.timestamp);
  time.title = new Date(item.timestamp).toLocaleString();
  head.appendChild(time);

  if (item.read) {
    const chk = document.createElement('span');
    chk.className = 'act-check';
    chk.textContent = '✓';
    head.appendChild(chk);
  }

  card.appendChild(head);

  if (item.title) {
    const title = document.createElement('div');
    title.className = 'act-title';
    title.textContent = item.subtitle ? `${item.subtitle} — ${item.title}` : item.title;
    card.appendChild(title);
  }

  const hasMsg = (Array.isArray(item.segments) && item.segments.length > 0)
    || (item.message && item.message !== item.title);
  if (hasMsg) {
    const msgEl = document.createElement('div');
    msgEl.className = 'act-msg';
    if (Array.isArray(item.segments) && item.segments.length > 0) {
      for (const seg of item.segments) {
        if (seg.type === 'text') {
          msgEl.appendChild(document.createTextNode(seg.text || ''));
        } else if (seg.type === 'emote' && seg.url) {
          const img = document.createElement('img');
          img.className = 'chat-emote';
          img.src = seg.url;
          img.alt = seg.code || '';
          img.title = seg.code || '';
          msgEl.appendChild(img);
        } else if (seg.type === 'sticker' && seg.url) {
          const img = document.createElement('img');
          img.className = 'chat-sticker';
          img.src = seg.url;
          img.alt = seg.code || 'Sticker';
          msgEl.appendChild(img);
        }
      }
    } else {
      msgEl.textContent = item.message;
    }
    card.appendChild(msgEl);
  }

  card.addEventListener('click', async () => {
    await fetch('/api/activity/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id }),
    });
  });

  return card;
}

function renderList() {
  els.feedList.innerHTML = '';
  const visible = state.items.filter(matchesFilter).slice().reverse();
  els.emptyState.classList.toggle('hidden', visible.length > 0);
  const frag = document.createDocumentFragment();
  for (const item of visible) {
    frag.appendChild(renderCard(item));
  }
  els.feedList.appendChild(frag);
  updateUnreadCount();
}

// Refresh relative timestamps every 30s
setInterval(() => {
  els.feedList.querySelectorAll('.act-time[data-ts]').forEach((el) => {
    const ts = Number(el.dataset.ts);
    if (Number.isFinite(ts)) el.textContent = relativeTime(ts);
  });
}, 30_000);

// Drawer toggles
function toggleDrawer() {
  const hidden = els.setupDrawer.classList.toggle('hidden');
  els.btnSetup.classList.toggle('active', !hidden);
}

els.btnSetup.addEventListener('click', toggleDrawer);
els.pillEventsub.addEventListener('click', toggleDrawer);

els.btnReadAll.addEventListener('click', async () => {
  await fetch('/api/activity/read-all', { method: 'POST' });
});

els.btnClear.addEventListener('click', async () => {
  await fetch('/api/activity/clear', { method: 'POST' });
});

els.btnCopyRedirect.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.redirectUri);
    showToast('Redirect URL copied!');
  } catch {
    showToast(state.redirectUri);
  }
});

async function saveCredentials() {
  const clientId = els.inputClientId.value.trim();
  const secretInput = els.inputClientSecret.value.trim();
  const clientSecret = secretInput || (state.eventsub?.hasSecret ? '__UNCHANGED__' : '');
  const res = await fetch('/api/twitch-auth/credentials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  const data = await res.json();
  if (res.ok && data.ok) {
    els.inputClientSecret.value = '';
    applyEventSubStatus(data.eventsub);
    showToast('Credentials saved');
    return true;
  }
  showToast(data.error || 'Failed to save');
  return false;
}

els.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await saveCredentials();
});

els.btnConnectTwitch.addEventListener('click', async () => {
  if (els.inputClientId.value.trim()) {
    await saveCredentials();
  }
  const loginUrl = `http://localhost:${window.location.port || '4747'}/api/twitch-auth/start`;
  window.open(loginUrl, '_blank');
  showToast('Opened Twitch login (or click Copy Login URL for your browser)');
});

els.btnCopyLogin.addEventListener('click', async () => {
  if (els.inputClientId.value.trim()) {
    await saveCredentials();
  }
  const loginUrl = `http://localhost:${window.location.port || '4747'}/api/twitch-auth/start`;
  try {
    await navigator.clipboard.writeText(loginUrl);
    showToast('Login URL copied — paste into your browser!');
  } catch {
    showToast(loginUrl);
  }
});

els.btnDisconnectTwitch.addEventListener('click', async () => {
  const res = await fetch('/api/twitch-auth/disconnect', { method: 'POST' });
  const data = await res.json();
  if (res.ok && data.ok) {
    applyEventSubStatus(data.eventsub);
    showToast('Disconnected Twitch EventSub');
  }
});

els.btnTestActivity.addEventListener('click', async () => {
  await fetch('/api/activity/test', { method: 'POST' });
  showToast('Sent sample activity events');
});

// Filter buttons
document.querySelectorAll('.chip[data-cat]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.catFilter = btn.dataset.cat;
    document.querySelectorAll('.chip[data-cat]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderList();
  });
});

els.chipUnread.addEventListener('click', () => {
  state.unreadOnly = !state.unreadOnly;
  els.chipUnread.classList.toggle('active', state.unreadOnly);
  renderList();
});

[els.chipTw, els.chipYt].forEach((btn) => {
  btn.addEventListener('click', () => {
    const plat = btn.dataset.plat;
    state.platFilter = state.platFilter === plat ? 'all' : plat;
    els.chipTw.classList.toggle('active', state.platFilter === 'twitch');
    els.chipYt.classList.toggle('active', state.platFilter === 'youtube');
    renderList();
  });
});

// SSE sync
function connectEvents() {
  const es = new EventSource('/api/events');

  es.addEventListener('init', (ev) => {
    const data = JSON.parse(ev.data);
    state.items = Array.isArray(data.activity) ? data.activity : [];
    if (data.twitchRedirectUri) {
      state.redirectUri = data.twitchRedirectUri;
      els.redirectUri.textContent = data.twitchRedirectUri;
    }
    applyEventSubStatus(data.status?.eventsub);
    renderList();
  });

  es.addEventListener('activity', (ev) => {
    const item = JSON.parse(ev.data);
    if (!state.items.some((x) => x.id === item.id)) {
      state.items.push(item);
      if (state.items.length > 500) {
        state.items.splice(0, state.items.length - 500);
      }
    }
    renderList();
  });

  es.addEventListener('activity-update', (ev) => {
    const updated = JSON.parse(ev.data);
    const idx = state.items.findIndex((x) => x.id === updated.id);
    if (idx !== -1) state.items[idx] = updated;
    renderList();
  });

  es.addEventListener('activity-read-all', () => {
    state.items.forEach((x) => { x.read = true; });
    renderList();
  });

  es.addEventListener('activity-clear', () => {
    state.items = [];
    renderList();
  });

  es.addEventListener('eventsub', (ev) => {
    applyEventSubStatus(JSON.parse(ev.data));
  });

  es.addEventListener('status', (ev) => {
    const st = JSON.parse(ev.data);
    if (st.eventsub) applyEventSubStatus(st.eventsub);
  });
}

connectEvents();
