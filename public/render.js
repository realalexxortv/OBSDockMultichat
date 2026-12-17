// Shared safe DOM renderer for both OBS Dock and Stream Overlay

const TWITCH_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4.3 2L2 5.6v14.8h5.1V23l3.1-2.6h2.9l6.9-6.9V2H4.3zm13.9 10.6l-3.1 3.1h-3.6l-2.6 2.2v-2.2H5.6V3.8h12.6v8.8z"/><path fill="currentColor" d="M15.1 6.7h1.7v4.9h-1.7zm-4.6 0h1.7v4.9h-1.7z"/></svg>`;
const YOUTUBE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>`;

const FALLBACK_BADGE_ICONS = {
  'yt-owner': { bg: '#ffd600', fg: '#111', label: '★' },
  'yt-mod': { bg: '#5e84f1', fg: '#fff', label: '🔧' },
  'yt-verified': { bg: '#9095a0', fg: '#111', label: '✓' },
  'yt-member': { bg: '#0f9d58', fg: '#fff', label: '★' },
  broadcaster: { bg: '#e91916', fg: '#fff', label: '🎥' },
  moderator: { bg: '#00ad03', fg: '#fff', label: '⚔' },
  vip: { bg: '#e005b9', fg: '#fff', label: '♦' },
  subscriber: { bg: '#9146ff', fg: '#fff', label: '★' },
};

/**
 * Ensures dark hex colors (e.g. Twitch #0000FF) remain legible on dark OBS surfaces.
 */
export function ensureReadableColor(hex) {
  if (!hex || typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
    return '#d8dce6';
  }
  let r = Number.parseInt(hex.slice(1, 3), 16);
  let g = Number.parseInt(hex.slice(3, 5), 16);
  let b = Number.parseInt(hex.slice(5, 7), 16);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luminance >= 105) return hex;
  const boost = (115 - luminance) / 255;
  r = Math.min(255, Math.round(r + (255 - r) * boost * 1.15));
  g = Math.min(255, Math.round(g + (255 - g) * boost * 1.15));
  b = Math.min(255, Math.round(b + (255 - b) * boost * 1.15));
  return `rgb(${r}, ${g}, ${b})`;
}

export function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function createPlatformBadge(platform) {
  const span = document.createElement('span');
  span.className = `platform-badge platform-${platform}`;
  span.title = platform === 'twitch' ? 'Twitch' : 'YouTube';
  span.innerHTML = platform === 'twitch' ? TWITCH_SVG : YOUTUBE_SVG;
  return span;
}

function createRoleBadges(badges) {
  const frag = document.createDocumentFragment();
  if (!Array.isArray(badges)) return frag;
  for (const b of badges) {
    if (b.url) {
      const img = document.createElement('img');
      img.className = 'user-badge';
      img.src = b.url;
      img.alt = b.title || '';
      img.title = b.title || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      frag.appendChild(img);
    } else if (FALLBACK_BADGE_ICONS[b.type]) {
      const spec = FALLBACK_BADGE_ICONS[b.type];
      const pill = document.createElement('span');
      pill.className = 'user-badge-fallback';
      pill.style.background = spec.bg;
      pill.style.color = spec.fg;
      pill.title = b.title || b.type;
      pill.textContent = spec.label;
      frag.appendChild(pill);
    }
  }
  return frag;
}

function createSegmentsFragment(segments, allowThirdParty = true) {
  const frag = document.createDocumentFragment();
  if (!Array.isArray(segments)) return frag;

  let lastEmoteStack = null;

  for (const seg of segments) {
    if (seg.type === 'text') {
      if (seg.text && seg.text.trim()) {
        lastEmoteStack = null;
      }
      frag.appendChild(document.createTextNode(seg.text || ''));
      continue;
    }

    if (seg.type === 'sticker' && seg.url) {
      lastEmoteStack = null;
      const img = document.createElement('img');
      img.className = 'chat-sticker';
      img.src = seg.url;
      img.alt = seg.code || 'Super Sticker';
      img.loading = 'lazy';
      img.decoding = 'async';
      frag.appendChild(img);
      continue;
    }

    if (seg.type === 'emote') {
      const isThirdParty = seg.provider === '7tv' || seg.provider === 'bttv' || seg.provider === 'ffz';
      if (isThirdParty && !allowThirdParty) {
        lastEmoteStack = null;
        frag.appendChild(document.createTextNode(seg.code || ''));
        continue;
      }

      const img = document.createElement('img');
      img.className = seg.zeroWidth ? 'chat-emote chat-emote-zw' : 'chat-emote';
      img.src = seg.url;
      img.alt = seg.code || '';
      img.title = seg.code || '';
      img.loading = 'lazy';
      img.decoding = 'async';

      if (seg.zeroWidth && lastEmoteStack) {
        lastEmoteStack.appendChild(img);
      } else {
        const stack = document.createElement('span');
        stack.className = 'emote-stack';
        stack.appendChild(img);
        frag.appendChild(stack);
        lastEmoteStack = stack;
      }
    }
  }

  return frag;
}

export function renderMessageElement(msg, uiOptions = {}) {
  const {
    showTimestamps = false,
    showAvatars = true,
    showPlatformBadges = true,
    showThirdPartyEmotes = true,
    isOverlay = false,
  } = uiOptions;

  const row = document.createElement('div');
  row.className = `chat-msg platform-row-${msg.platform}`;
  row.dataset.id = msg.id;
  row.dataset.platform = msg.platform;
  row.dataset.authorKey = msg.author?.key || '';

  if (msg.deleted) row.classList.add('is-deleted');
  if (msg.isAction) row.classList.add('is-action');

  if (msg.highlight) {
    row.classList.add('is-highlight', `highlight-${msg.highlight.kind || 'generic'}`);
    if (msg.highlight.accent) {
      row.style.setProperty('--highlight-accent', msg.highlight.accent);
    }

    const banner = document.createElement('div');
    banner.className = 'highlight-banner';

    if (showPlatformBadges) {
      banner.appendChild(createPlatformBadge(msg.platform));
    }

    const titleEl = document.createElement('span');
    titleEl.className = 'highlight-title';
    titleEl.textContent = msg.highlight.title || 'Highlight';
    banner.appendChild(titleEl);

    if (showTimestamps && !isOverlay) {
      const ts = document.createElement('span');
      ts.className = 'msg-time';
      ts.textContent = formatTime(msg.timestamp);
      banner.appendChild(ts);
    }

    row.appendChild(banner);
  }

  if (msg.reply && (msg.reply.author || msg.reply.text)) {
    const rep = document.createElement('div');
    rep.className = 'msg-reply';
    rep.textContent = `↩ @${msg.reply.author}: ${msg.reply.text}`;
    row.appendChild(rep);
  }

  const line = document.createElement('div');
  line.className = 'msg-line';

  if (showTimestamps && !msg.highlight && !isOverlay) {
    const ts = document.createElement('span');
    ts.className = 'msg-time';
    ts.textContent = formatTime(msg.timestamp);
    line.appendChild(ts);
  }

  if (showPlatformBadges && !msg.highlight) {
    line.appendChild(createPlatformBadge(msg.platform));
  }

  if (showAvatars && msg.author?.avatar) {
    const avatar = document.createElement('img');
    avatar.className = 'user-avatar';
    avatar.src = msg.author.avatar;
    avatar.alt = '';
    avatar.loading = 'lazy';
    avatar.decoding = 'async';
    line.appendChild(avatar);
  }

  const badgesFrag = createRoleBadges(msg.author?.badges);
  if (badgesFrag.childNodes.length > 0) {
    line.appendChild(badgesFrag);
  }

  if (msg.isFirstMsg && !isOverlay) {
    const first = document.createElement('span');
    first.className = 'first-msg-tag';
    first.textContent = '1st';
    first.title = 'First-time chatter';
    line.appendChild(first);
  }

  const authorEl = document.createElement('span');
  authorEl.className = 'msg-author';
  authorEl.style.color = ensureReadableColor(msg.author?.color);
  authorEl.textContent = msg.author?.name || 'Unknown';
  line.appendChild(authorEl);

  const hasBody = Array.isArray(msg.segments) && msg.segments.length > 0;
  if (hasBody) {
    if (!msg.isAction) {
      const sep = document.createElement('span');
      sep.className = 'msg-sep';
      sep.textContent = ': ';
      line.appendChild(sep);
    } else {
      line.appendChild(document.createTextNode(' '));
    }

    const bodyEl = document.createElement('span');
    bodyEl.className = 'msg-body';
    if (msg.isAction) {
      bodyEl.style.color = ensureReadableColor(msg.author?.color);
    }
    bodyEl.appendChild(createSegmentsFragment(msg.segments, showThirdPartyEmotes));
    line.appendChild(bodyEl);
  }

  row.appendChild(line);
  return row;
}
