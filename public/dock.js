import { renderMessageElement } from '/render.js';

const MAX_DOM_MESSAGES = 300;

const els = {
  pillTwitch: document.getElementById('pill-twitch'),
  pillYoutube: document.getElementById('pill-youtube'),
  pillAll: document.getElementById('pill-all'),
  btnReconnect: document.getElementById('btn-reconnect'),
  btnClear: document.getElementById('btn-clear'),
  btnSettings: document.getElementById('btn-settings'),
  drawer: document.getElementById('settings-drawer'),
  form: document.getElementById('settings-form'),
  inputTwitch: document.getElementById('input-twitch'),
  inputYoutube: document.getElementById('input-youtube'),
  inputYtOverride: document.getElementById('input-yt-override'),
  btnClearOverride: document.getElementById('btn-clear-override'),
  inputFont: document.getElementById('input-font'),
  valFont: document.getElementById('val-font'),
  inputOvFont: document.getElementById('input-ov-font'),
  valOvFont: document.getElementById('val-ov-font'),
  inputOvFade: document.getElementById('input-ov-fade'),
  valOvFade: document.getElementById('val-ov-fade'),
  inputOvMax: document.getElementById('input-ov-max'),
  valOvMax: document.getElementById('val-ov-max'),
  chkCompact: document.getElementById('chk-compact'),
  chkTime: document.getElementById('chk-time'),
  chkAvatars: document.getElementById('chk-avatars'),
  chkThirdParty: document.getElementById('chk-thirdparty'),
  chkPlatform: document.getElementById('chk-platform'),
  btnCopyOverlay: document.getElementById('btn-copy-overlay'),
  btnTest: document.getElementById('btn-test'),
  toast: document.getElementById('settings-toast'),
  viewport: document.getElementById('chat-viewport'),
  list: document.getElementById('chat-list'),
  empty: document.getElementById('empty-state'),
  scrollPill: document.getElementById('scroll-pill'),
};

let state = {
  config: null,
  status: null,
  messages: [],
  filter: 'all',
  autoScroll: true,
  unseenCount: 0,
};

function showToast(msg) {
  els.toast.textContent = msg;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    els.toast.textContent = '';
  }, 2800);
}

function isNearBottom() {
  const gap = els.viewport.scrollHeight - els.viewport.scrollTop - els.viewport.clientHeight;
  return gap < 48;
}

function scrollToBottom() {
  els.viewport.scrollTop = els.viewport.scrollHeight;
  state.autoScroll = true;
  state.unseenCount = 0;
  els.scrollPill.classList.add('hidden');
}

function applyUiConfig(cfg) {
  if (!cfg?.ui) return;
  document.documentElement.style.setProperty('--font-size', `${cfg.ui.fontSize}px`);
  document.body.classList.toggle('compact', Boolean(cfg.ui.compact));

  // Populate settings form
  els.inputTwitch.value = cfg.twitchChannel || '';
  els.inputYoutube.value = cfg.youtubeChannel || '';
  els.inputYtOverride.value = cfg.youtubeLiveOverride || '';

  els.inputFont.value = cfg.ui.fontSize;
  els.valFont.textContent = cfg.ui.fontSize;
  els.inputOvFont.value = cfg.ui.overlayFontSize;
  els.valOvFont.textContent = cfg.ui.overlayFontSize;
  els.inputOvFade.value = cfg.ui.overlayFadeSeconds;
  els.valOvFade.textContent = cfg.ui.overlayFadeSeconds;
  els.inputOvMax.value = cfg.ui.overlayMaxMessages;
  els.valOvMax.textContent = cfg.ui.overlayMaxMessages;

  els.chkCompact.checked = Boolean(cfg.ui.compact);
  els.chkTime.checked = Boolean(cfg.ui.showTimestamps);
  els.chkAvatars.checked = Boolean(cfg.ui.showAvatars);
  els.chkThirdParty.checked = Boolean(cfg.ui.showThirdPartyEmotes);
  els.chkPlatform.checked = Boolean(cfg.ui.showPlatformBadges);
}

function applyStatus(status) {
  if (!status) return;
  state.status = status;

  const tw = status.twitch || { state: 'idle', channel: '', detail: 'Not configured' };
  els.pillTwitch.dataset.state = tw.state;
  els.pillTwitch.title = `Twitch: ${tw.detail} (click to filter)`;
  els.pillTwitch.querySelector('.pill-label').textContent = tw.channel ? tw.channel : 'Twitch';

  const yt = status.youtube || { state: 'idle', channel: '', detail: 'Not configured' };
  els.pillYoutube.dataset.state = yt.state;
  els.pillYoutube.title = `YouTube: ${yt.detail} (click to filter)`;
  let ytLabel = 'YouTube';
  if (yt.channel) {
    ytLabel = yt.state === 'waiting' ? `${yt.channel} (wait)` : yt.channel;
  }
  els.pillYoutube.querySelector('.pill-label').textContent = ytLabel;
}

function updateFilterPills() {
  els.pillTwitch.classList.toggle('is-active', state.filter === 'twitch');
  els.pillYoutube.classList.toggle('is-active', state.filter === 'youtube');
  els.pillTwitch.classList.toggle('is-dimmed', state.filter === 'youtube');
  els.pillYoutube.classList.toggle('is-dimmed', state.filter === 'twitch');
  els.pillAll.classList.toggle('hidden', state.filter === 'all');
}

function passesFilter(msg) {
  return state.filter === 'all' || msg.platform === state.filter;
}

function rebuildList() {
  els.list.innerHTML = '';
  const visible = state.messages.filter(passesFilter).slice(-MAX_DOM_MESSAGES);
  els.empty.classList.toggle('hidden', visible.length > 0);
  const frag = document.createDocumentFragment();
  for (const m of visible) {
    frag.appendChild(renderMessageElement(m, state.config?.ui));
  }
  els.list.appendChild(frag);
  scrollToBottom();
}

function appendMessage(msg) {
  state.messages.push(msg);
  if (state.messages.length > MAX_DOM_MESSAGES) {
    state.messages.splice(0, state.messages.length - MAX_DOM_MESSAGES);
  }
  if (!passesFilter(msg)) return;

  els.empty.classList.add('hidden');
  const el = renderMessageElement(msg, state.config?.ui);
  els.list.appendChild(el);
  while (els.list.childElementCount > MAX_DOM_MESSAGES) {
    els.list.removeChild(els.list.firstElementChild);
  }

  if (state.autoScroll) {
    els.viewport.scrollTop = els.viewport.scrollHeight;
  } else {
    state.unseenCount++;
    els.scrollPill.textContent = `↓ ${state.unseenCount} new message${state.unseenCount === 1 ? '' : 's'}`;
    els.scrollPill.classList.remove('hidden');
  }
}

function markDeleted({ platform, messageId }) {
  for (const m of state.messages) {
    if (m.platform === platform && m.id === messageId) m.deleted = true;
  }
  const el = els.list.querySelector(
    `.chat-msg[data-platform="${CSS.escape(platform)}"][data-id="${CSS.escape(messageId)}"]`,
  );
  if (el) el.classList.add('is-deleted');
}

function markDeletedAuthor({ platform, authorKey }) {
  for (const m of state.messages) {
    if (m.platform === platform && m.author?.key === authorKey) m.deleted = true;
  }
  const rows = els.list.querySelectorAll(
    `.chat-msg[data-platform="${CSS.escape(platform)}"][data-author-key="${CSS.escape(authorKey)}"]`,
  );
  rows.forEach((el) => el.classList.add('is-deleted'));
}

// Scroll tracking
els.viewport.addEventListener('scroll', () => {
  if (isNearBottom()) {
    state.autoScroll = true;
    state.unseenCount = 0;
    els.scrollPill.classList.add('hidden');
  } else {
    state.autoScroll = false;
  }
});

els.scrollPill.addEventListener('click', scrollToBottom);

// Filter toggles
els.pillTwitch.addEventListener('click', () => {
  state.filter = state.filter === 'twitch' ? 'all' : 'twitch';
  updateFilterPills();
  rebuildList();
});

els.pillYoutube.addEventListener('click', () => {
  state.filter = state.filter === 'youtube' ? 'all' : 'youtube';
  updateFilterPills();
  rebuildList();
});

els.pillAll.addEventListener('click', () => {
  state.filter = 'all';
  updateFilterPills();
  rebuildList();
});

// Topbar buttons
els.btnSettings.addEventListener('click', () => {
  const open = els.drawer.classList.toggle('hidden');
  els.btnSettings.classList.toggle('active', !open);
});

els.btnClear.addEventListener('click', async () => {
  await fetch('/api/clear', { method: 'POST' });
});

els.btnReconnect.addEventListener('click', async () => {
  await fetch('/api/reconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'all' }),
  });
});

// Live range labels
els.inputFont.addEventListener('input', () => {
  els.valFont.textContent = els.inputFont.value;
  document.documentElement.style.setProperty('--font-size', `${els.inputFont.value}px`);
});
els.inputOvFont.addEventListener('input', () => {
  els.valOvFont.textContent = els.inputOvFont.value;
});
els.inputOvFade.addEventListener('input', () => {
  els.valOvFade.textContent = els.inputOvFade.value;
});
els.inputOvMax.addEventListener('input', () => {
  els.valOvMax.textContent = els.inputOvMax.value;
});

els.btnClearOverride.addEventListener('click', () => {
  els.inputYtOverride.value = '';
});

els.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    twitchChannel: els.inputTwitch.value.trim(),
    youtubeChannel: els.inputYoutube.value.trim(),
    youtubeLiveOverride: els.inputYtOverride.value.trim(),
    ui: {
      fontSize: Number.parseInt(els.inputFont.value, 10),
      overlayFontSize: Number.parseInt(els.inputOvFont.value, 10),
      overlayFadeSeconds: Number.parseInt(els.inputOvFade.value, 10),
      overlayMaxMessages: Number.parseInt(els.inputOvMax.value, 10),
      compact: els.chkCompact.checked,
      showTimestamps: els.chkTime.checked,
      showAvatars: els.chkAvatars.checked,
      showThirdPartyEmotes: els.chkThirdParty.checked,
      showPlatformBadges: els.chkPlatform.checked,
    },
  };

  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    showToast('Saved & connecting…');
  } else {
    showToast('Failed to save settings');
  }
});

els.btnCopyOverlay.addEventListener('click', async () => {
  const url = `${window.location.origin}/overlay`;
  try {
    await navigator.clipboard.writeText(url);
    showToast(`Copied: ${url}`);
  } catch {
    showToast(`Overlay URL: ${url}`);
  }
});

els.btnTest.addEventListener('click', async () => {
  await fetch('/api/test', { method: 'POST' });
  showToast('Sent sample Twitch & YouTube events');
});

// SSE connection
function connectEvents() {
  const es = new EventSource('/api/events');

  es.addEventListener('init', (ev) => {
    const data = JSON.parse(ev.data);
    state.config = data.config;
    state.messages = Array.isArray(data.history) ? data.history.slice(-MAX_DOM_MESSAGES) : [];
    applyUiConfig(data.config);
    applyStatus(data.status);
    updateFilterPills();
    rebuildList();

    // Auto-open settings on first run if no channels are set yet
    if (!data.config.twitchChannel && !data.config.youtubeChannel && !data.config.youtubeLiveOverride) {
      els.drawer.classList.remove('hidden');
      els.btnSettings.classList.add('active');
    }
  });

  es.addEventListener('message', (ev) => {
    appendMessage(JSON.parse(ev.data));
  });

  es.addEventListener('status', (ev) => {
    applyStatus(JSON.parse(ev.data));
  });

  es.addEventListener('config', (ev) => {
    state.config = JSON.parse(ev.data);
    applyUiConfig(state.config);
    rebuildList();
  });

  es.addEventListener('delete', (ev) => {
    markDeleted(JSON.parse(ev.data));
  });

  es.addEventListener('delete-author', (ev) => {
    markDeletedAuthor(JSON.parse(ev.data));
  });

  es.addEventListener('clear', () => {
    state.messages = [];
    rebuildList();
  });
}

connectEvents();
