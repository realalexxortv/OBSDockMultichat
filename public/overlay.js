import { renderMessageElement } from '/render.js';

const listEl = document.getElementById('overlay-list');
const params = new URLSearchParams(window.location.search);

const queryFont = params.has('font') ? Number.parseInt(params.get('font'), 10) : null;
const queryFade = params.has('fade') ? Number.parseInt(params.get('fade'), 10) : null;
const queryMax = params.has('max') ? Number.parseInt(params.get('max'), 10) : null;
const queryPlatform = params.get('platform') || 'all';

let ui = {
  overlayFontSize: 15,
  overlayFadeSeconds: 30,
  overlayMaxMessages: 12,
  showAvatars: true,
  showPlatformBadges: true,
  showThirdPartyEmotes: true,
};

function effectiveFont() {
  return Number.isFinite(queryFont) ? queryFont : ui.overlayFontSize;
}

function effectiveFadeSeconds() {
  return Number.isFinite(queryFade) ? queryFade : ui.overlayFadeSeconds;
}

function effectiveMax() {
  return Number.isFinite(queryMax) ? queryMax : ui.overlayMaxMessages;
}

function applyUi(cfg) {
  if (cfg?.ui) {
    ui = { ...ui, ...cfg.ui };
  }
  document.documentElement.style.setProperty('--overlay-font-size', `${effectiveFont()}px`);
  trimOverflow();
}

function trimOverflow() {
  const max = effectiveMax();
  while (listEl.childElementCount > max) {
    listEl.removeChild(listEl.firstElementChild);
  }
}

function appendOverlayMessage(msg) {
  if (!msg || msg.deleted) return;
  if (queryPlatform !== 'all' && msg.platform !== queryPlatform) return;

  const el = renderMessageElement(msg, {
    showTimestamps: false,
    showAvatars: ui.showAvatars,
    showPlatformBadges: ui.showPlatformBadges,
    showThirdPartyEmotes: ui.showThirdPartyEmotes,
    isOverlay: true,
  });
  listEl.appendChild(el);
  trimOverflow();

  const fadeSec = effectiveFadeSeconds();
  if (fadeSec > 0) {
    setTimeout(() => {
      if (!el.isConnected) return;
      el.classList.add('is-fading');
      setTimeout(() => el.remove(), 480);
    }, fadeSec * 1000);
  }
}

function removeById({ platform, messageId }) {
  const el = listEl.querySelector(
    `.chat-msg[data-platform="${CSS.escape(platform)}"][data-id="${CSS.escape(messageId)}"]`,
  );
  if (el) el.remove();
}

function removeByAuthor({ platform, authorKey }) {
  const rows = listEl.querySelectorAll(
    `.chat-msg[data-platform="${CSS.escape(platform)}"][data-author-key="${CSS.escape(authorKey)}"]`,
  );
  rows.forEach((el) => el.remove());
}

const es = new EventSource('/api/events');

es.addEventListener('init', (ev) => {
  const data = JSON.parse(ev.data);
  applyUi(data.config);
  listEl.innerHTML = '';
  const recent = (data.history || []).filter((m) => !m.deleted).slice(-Math.min(5, effectiveMax()));
  for (const m of recent) {
    appendOverlayMessage(m);
  }
});

es.addEventListener('message', (ev) => {
  appendOverlayMessage(JSON.parse(ev.data));
});

es.addEventListener('config', (ev) => {
  applyUi(JSON.parse(ev.data));
});

es.addEventListener('delete', (ev) => {
  removeById(JSON.parse(ev.data));
});

es.addEventListener('delete-author', (ev) => {
  removeByAuthor(JSON.parse(ev.data));
});

es.addEventListener('clear', () => {
  listEl.innerHTML = '';
});
