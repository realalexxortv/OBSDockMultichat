import { EventEmitter } from 'node:events';

const YT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20230531-04-p0.en+FX+908',
};

const DISCOVERY_INTERVAL_MS = 20_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_SEEN_IDS = 3000;
const INITIAL_BACKFILL_LIMIT = 15;

const YT_AUTHOR_COLORS = [
  '#FF6B6B', '#FF9F43', '#FECA57', '#48DBFB', '#1DD1A1',
  '#54A0FF', '#A29BFE', '#FF78C4', '#63CDDA', '#F8A5C2',
];

function deterministicYtColor(name) {
  let hash = 0;
  const s = (name || '').toLowerCase();
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return YT_AUTHOR_COLORS[Math.abs(hash) % YT_AUTHOR_COLORS.length];
}

function argbIntToHex(num, fallback = '#E62117') {
  if (typeof num !== 'number' || !Number.isFinite(num)) return fallback;
  const rgb = (num >>> 0) & 0xFFFFFF;
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

/**
 * Safely extracts a JSON object assigned to a JS expression like
 * `window["ytInitialData"] = { ... }` by matching braces outside strings.
 */
function extractAssignedJson(html, markerRegex) {
  const match = markerRegex.exec(html);
  if (!match) return null;
  const start = html.indexOf('{', match.index + match[0].length - 1);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseYoutubeTarget(raw) {
  const input = (raw || '').trim();
  if (!input) return null;

  // Bare 11-char video ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) {
    return { kind: 'video', videoId: input, label: input };
  }

  // Direct watch / live / youtu.be URL
  const videoPatterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of videoPatterns) {
    const m = input.match(re);
    if (m) return { kind: 'video', videoId: m[1], label: m[1] };
  }

  // Channel ID
  const ucMatch = input.match(/(UC[a-zA-Z0-9_-]{20,})/);
  if (ucMatch) {
    return {
      kind: 'channel',
      liveUrl: `https://www.youtube.com/channel/${ucMatch[1]}/live`,
      label: ucMatch[1],
    };
  }

  // @handle URL or bare handle
  const handleUrlMatch = input.match(/youtube\.com\/(@[a-zA-Z0-9._-]+)/i);
  if (handleUrlMatch) {
    return {
      kind: 'channel',
      liveUrl: `https://www.youtube.com/${handleUrlMatch[1]}/live`,
      label: handleUrlMatch[1],
    };
  }

  const cleanHandle = input.startsWith('@') ? input : `@${input.replace(/^https?:\/\/(www\.)?youtube\.com\//i, '').split(/[/?#]/)[0]}`;
  return {
    kind: 'channel',
    liveUrl: `https://www.youtube.com/${cleanHandle}/live`,
    label: cleanHandle,
  };
}

function parseRunsToSegments(runs) {
  if (!Array.isArray(runs)) return { segments: [], rawText: '' };
  const segments = [];
  let rawText = '';

  for (const run of runs) {
    if (run.text) {
      segments.push({ type: 'text', text: run.text });
      rawText += run.text;
    } else if (run.emoji) {
      const emoji = run.emoji;
      const thumbs = emoji.image?.thumbnails;
      const url = thumbs?.[thumbs.length - 1]?.url || thumbs?.[0]?.url || null;
      const shortcut = emoji.shortcuts?.[0] || emoji.emojiId || '';
      const label = emoji.image?.accessibility?.accessibilityData?.label || shortcut;
      if (url && (emoji.isCustomEmoji || shortcut.startsWith(':'))) {
        segments.push({
          type: 'emote',
          code: label || shortcut,
          url,
          provider: 'youtube',
          zeroWidth: false,
        });
        rawText += shortcut || label;
      } else if (emoji.emojiId && !emoji.isCustomEmoji) {
        segments.push({ type: 'text', text: emoji.emojiId });
        rawText += emoji.emojiId;
      } else if (url) {
        segments.push({
          type: 'emote',
          code: label,
          url,
          provider: 'youtube',
          zeroWidth: false,
        });
        rawText += label;
      }
    }
  }
  return { segments, rawText };
}

function parseTextSimple(obj) {
  if (!obj) return '';
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('');
  return '';
}

function parseYoutubeBadges(rawBadges) {
  if (!Array.isArray(rawBadges)) return { badges: [], isOwner: false, isMod: false, isMember: false };
  const badges = [];
  let isOwner = false;
  let isMod = false;
  let isMember = false;

  for (const entry of rawBadges) {
    const r = entry?.liveChatAuthorBadgeRenderer;
    if (!r) continue;
    const tooltip = r.tooltip || '';
    const iconType = r.icon?.iconType || '';
    const thumbs = r.customThumbnail?.thumbnails;
    const customUrl = thumbs?.[thumbs.length - 1]?.url || thumbs?.[0]?.url || null;

    if (iconType === 'OWNER') {
      isOwner = true;
      badges.push({ title: tooltip || 'Owner', url: null, type: 'yt-owner' });
    } else if (iconType === 'MODERATOR') {
      isMod = true;
      badges.push({ title: tooltip || 'Moderator', url: null, type: 'yt-mod' });
    } else if (iconType === 'VERIFIED') {
      badges.push({ title: tooltip || 'Verified', url: null, type: 'yt-verified' });
    } else if (customUrl) {
      isMember = true;
      badges.push({ title: tooltip || 'Member', url: customUrl, type: 'yt-member' });
    }
  }
  return { badges, isOwner, isMod, isMember };
}

function extractContinuationInfo(continuations) {
  if (!Array.isArray(continuations) || continuations.length === 0) return null;
  for (const c of continuations) {
    const data = c.invalidationContinuationData
      || c.timedContinuationData
      || c.reloadContinuationData;
    if (data?.continuation) {
      const timeoutMs = Number.isFinite(data.timeoutMs)
        ? Math.max(1500, Math.min(5000, data.timeoutMs))
        : 2500;
      return { continuation: data.continuation, timeoutMs };
    }
  }
  return null;
}

export class YouTubeChatClient extends EventEmitter {
  constructor() {
    super();
    this.target = null;
    this.stopped = true;
    this.timer = null;
    this.seenIds = new Set();
    this.session = null; // { videoId, title, apiKey, clientVersion, continuation }
    this.runToken = 0;
    this.status = {
      state: 'idle',
      channel: '',
      detail: 'Not configured',
      videoId: null,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  setStatus(state, detail, videoId = null) {
    this.status = {
      state,
      channel: this.target?.label || '',
      detail,
      videoId,
    };
    this.emit('status', this.getStatus());
  }

  connect(channelInput, liveOverride = '') {
    this.stop();
    const effective = (liveOverride || '').trim() || (channelInput || '').trim();
    this.target = parseYoutubeTarget(effective);
    if (!this.target) {
      this.setStatus('idle', 'Not configured');
      return;
    }
    this.stopped = false;
    this.seenIds.clear();
    const token = ++this.runToken;
    this._startLoop(token);
  }

  stop() {
    this.stopped = true;
    this.runToken++;
    this.session = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  _schedule(fn, ms, token) {
    if (this.stopped || token !== this.runToken) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.stopped && token === this.runToken) fn();
    }, ms);
  }

  async _startLoop(token) {
    if (this.stopped || token !== this.runToken) return;

    try {
      let videoId = null;
      let title = '';

      if (this.target.kind === 'video') {
        videoId = this.target.videoId;
        this.setStatus('connecting', `Connecting to ${videoId}…`, videoId);
      } else {
        this.setStatus('connecting', `Checking ${this.target.label}…`);
        const live = await this._discoverLiveVideo(this.target.liveUrl);
        if (this.stopped || token !== this.runToken) return;
        if (!live) {
          this.setStatus('waiting', `Waiting for ${this.target.label} to go live…`);
          this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
          return;
        }
        videoId = live.videoId;
        title = live.title || '';
      }

      const init = await this._initLiveChat(videoId);
      if (this.stopped || token !== this.runToken) return;
      if (!init) {
        if (this.target.kind === 'channel') {
          this.setStatus('waiting', `Stream found (${videoId}), chat unavailable — retrying…`, videoId);
          this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
        } else {
          this.setStatus('error', `Chat unavailable for ${videoId}`, videoId);
          this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
        }
        return;
      }

      this.session = {
        videoId,
        title,
        apiKey: init.apiKey,
        clientVersion: init.clientVersion,
        continuation: init.continuation,
        switchedToAllChat: init.switchedToAllChat,
        firstPoll: true,
      };

      this.setStatus(
        'connected',
        title ? `${this.target.label} • Live` : `${this.target.label} (${videoId})`,
        videoId,
      );

      // Emit a small tail of initial actions if we stayed on the initial continuation
      if (!init.switchedToAllChat && Array.isArray(init.initialActions)) {
        this._processActions(init.initialActions, true);
        this.session.firstPoll = false;
      }

      this._poll(token);
    } catch (err) {
      if (this.stopped || token !== this.runToken) return;
      this.setStatus('reconnecting', `YouTube retry (${err.message})`);
      this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
    }
  }

  async _discoverLiveVideo(liveUrl) {
    const res = await fetch(liveUrl, {
      headers: YT_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const html = await res.text();

    // Check canonical URL or ytInitialPlayerResponse for an active live broadcast
    const player = extractAssignedJson(html, /var\s+ytInitialPlayerResponse\s*=\s*/);
    const details = player?.videoDetails;
    const micro = player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;

    const isLiveNow = Boolean(
      micro?.isLiveNow === true
      || (details?.isLive === true && details?.isLiveContent === true),
    );

    if (isLiveNow && details?.videoId) {
      return {
        videoId: details.videoId,
        title: details.title || '',
      };
    }

    // Fallback check: canonical watch URL + active liveChatRenderer on the page
    const hasChatRenderer = html.includes('"liveChatRenderer"');
    const isLiveFlag = html.includes('"isLive":true') || html.includes('"isLiveNow":true');
    const vidMatch = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/)
      || html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);

    if (hasChatRenderer && isLiveFlag && vidMatch) {
      return { videoId: vidMatch[1], title: details?.title || '' };
    }

    return null;
  }

  async _initLiveChat(videoId) {
    const url = `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(videoId)}`;
    const res = await fetch(url, {
      headers: YT_HEADERS,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const html = await res.text();

    const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
    const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] || '2.20260101.00.00';
    const initialData = extractAssignedJson(html, /window\["ytInitialData"\]\s*=\s*/)
      || extractAssignedJson(html, /var\s+ytInitialData\s*=\s*/);

    const lcr = initialData?.contents?.liveChatRenderer;
    if (!apiKey || !lcr) return null;

    // Prefer "Live chat" (all messages) instead of filtered "Top chat"
    const subMenu = lcr.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems || [];
    const allChatItem = subMenu.find((item) => /live chat/i.test(item.title || '')) || subMenu[1];
    const reloadCont = allChatItem?.continuation?.reloadContinuationData?.continuation;

    if (reloadCont) {
      return {
        apiKey,
        clientVersion,
        continuation: reloadCont,
        switchedToAllChat: true,
        initialActions: [],
      };
    }

    const contInfo = extractContinuationInfo(lcr.continuations);
    if (!contInfo) return null;

    return {
      apiKey,
      clientVersion,
      continuation: contInfo.continuation,
      switchedToAllChat: false,
      initialActions: lcr.actions || [],
    };
  }

  async _poll(token) {
    if (this.stopped || token !== this.runToken || !this.session) return;
    const { apiKey, clientVersion, continuation, firstPoll } = this.session;

    try {
      const res = await fetch(
        `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            ...YT_HEADERS,
            'Content-Type': 'application/json',
            Origin: 'https://www.youtube.com',
            Referer: `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(this.session.videoId)}`,
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: 'WEB',
                clientVersion,
              },
            },
            continuation,
          }),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      );

      if (this.stopped || token !== this.runToken) return;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      const lcc = data?.continuationContents?.liveChatContinuation;
      if (!lcc) {
        // Stream ended or chat closed
        this.session = null;
        this.setStatus('waiting', `YouTube stream ended — waiting for next live…`);
        this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
        return;
      }

      if (Array.isArray(lcc.actions) && lcc.actions.length > 0) {
        this._processActions(lcc.actions, firstPoll);
      }
      this.session.firstPoll = false;

      const next = extractContinuationInfo(lcc.continuations);
      if (!next) {
        this.session = null;
        this.setStatus('waiting', `YouTube chat ended — waiting for next live…`);
        this._schedule(() => this._startLoop(token), DISCOVERY_INTERVAL_MS, token);
        return;
      }

      this.session.continuation = next.continuation;
      this._schedule(() => this._poll(token), next.timeoutMs, token);
    } catch (err) {
      if (this.stopped || token !== this.runToken) return;
      // Back off briefly; if the continuation expired, re-init on next failure
      this.session = null;
      this.setStatus('reconnecting', `YouTube reconnecting (${err.message})…`);
      this._schedule(() => this._startLoop(token), 6000, token);
    }
  }

  _rememberId(id) {
    if (this.seenIds.has(id)) return false;
    this.seenIds.add(id);
    if (this.seenIds.size > MAX_SEEN_IDS) {
      const oldest = this.seenIds.values().next().value;
      this.seenIds.delete(oldest);
    }
    return true;
  }

  _processActions(actions, isBackfill) {
    const parsed = [];
    for (const action of actions) {
      if (action.markChatItemAsDeletedAction?.targetItemId) {
        this.emit('delete', {
          platform: 'youtube',
          messageId: action.markChatItemAsDeletedAction.targetItemId,
        });
        continue;
      }
      if (action.markChatItemsByAuthorAsDeletedAction?.externalChannelId) {
        this.emit('delete-author', {
          platform: 'youtube',
          authorKey: action.markChatItemsByAuthorAsDeletedAction.externalChannelId,
        });
        continue;
      }

      const item = action.addChatItemAction?.item;
      if (!item) continue;

      const msg = this._parseItem(item);
      if (!msg) continue;
      if (!this._rememberId(msg.id)) continue;
      parsed.push(msg);
    }

    const toEmit = isBackfill && parsed.length > INITIAL_BACKFILL_LIMIT
      ? parsed.slice(-INITIAL_BACKFILL_LIMIT)
      : parsed;

    for (const m of toEmit) {
      this.emit('message', m);
    }
  }

  _parseItem(item) {
    if (item.liveChatTextMessageRenderer) {
      return this._parseTextMessage(item.liveChatTextMessageRenderer);
    }
    if (item.liveChatPaidMessageRenderer) {
      return this._parseSuperChat(item.liveChatPaidMessageRenderer);
    }
    if (item.liveChatPaidStickerRenderer) {
      return this._parseSuperSticker(item.liveChatPaidStickerRenderer);
    }
    if (item.liveChatMembershipItemRenderer) {
      return this._parseMembership(item.liveChatMembershipItemRenderer);
    }
    if (item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer) {
      return this._parseGiftMembership(item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer);
    }
    return null;
  }

  _commonAuthor(r) {
    const name = parseTextSimple(r.authorName) || 'YouTube User';
    const key = r.authorExternalChannelId || name.toLowerCase();
    const thumbs = r.authorPhoto?.thumbnails;
    const avatar = thumbs?.[thumbs.length - 1]?.url || thumbs?.[0]?.url || null;
    const { badges, isOwner, isMod, isMember } = parseYoutubeBadges(r.authorBadges);

    let color = deterministicYtColor(name);
    if (isOwner) color = '#FFD600';
    else if (isMod) color = '#5E84F1';
    else if (isMember) color = '#2BA640';

    return { name, key, color, avatar, badges, isOwner, isMod };
  }

  _parseTimestamp(usecStr) {
    const us = Number(usecStr);
    if (Number.isFinite(us) && us > 1e12) return Math.floor(us / 1000);
    return Date.now();
  }

  _parseTextMessage(r) {
    const id = r.id;
    if (!id) return null;
    const { segments, rawText } = parseRunsToSegments(r.message?.runs);
    return {
      id,
      platform: 'youtube',
      timestamp: this._parseTimestamp(r.timestampUsec),
      author: this._commonAuthor(r),
      segments,
      rawText,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: null,
    };
  }

  _parseSuperChat(r) {
    const id = r.id;
    if (!id) return null;
    const amount = parseTextSimple(r.purchaseAmountText) || 'Super Chat';
    const { segments, rawText } = parseRunsToSegments(r.message?.runs);
    const accent = argbIntToHex(r.headerBackgroundColor, '#E62117');
    return {
      id,
      platform: 'youtube',
      timestamp: this._parseTimestamp(r.timestampUsec),
      author: this._commonAuthor(r),
      segments,
      rawText: rawText || amount,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'superchat',
        title: `Super Chat • ${amount}`,
        amount,
        accent,
      },
    };
  }

  _parseSuperSticker(r) {
    const id = r.id;
    if (!id) return null;
    const amount = parseTextSimple(r.purchaseAmountText) || 'Super Sticker';
    const stickerThumbs = r.sticker?.thumbnails;
    const stickerUrl = stickerThumbs?.[stickerThumbs.length - 1]?.url || stickerThumbs?.[0]?.url || null;
    const accent = argbIntToHex(r.backgroundColor, '#F59E0B');
    const segments = stickerUrl
      ? [{ type: 'sticker', url: stickerUrl, code: amount }]
      : [{ type: 'text', text: 'Sent a Super Sticker' }];
    return {
      id,
      platform: 'youtube',
      timestamp: this._parseTimestamp(r.timestampUsec),
      author: this._commonAuthor(r),
      segments,
      rawText: `Super Sticker (${amount})`,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'supersticker',
        title: `Super Sticker • ${amount}`,
        amount,
        accent,
      },
    };
  }

  _parseMembership(r) {
    const id = r.id;
    if (!id) return null;
    const primary = parseTextSimple(r.headerPrimaryText);
    const sub = parseTextSimple(r.headerSubtext);
    const title = [primary, sub].filter(Boolean).join(' — ') || 'New Channel Member!';
    const { segments, rawText } = parseRunsToSegments(r.message?.runs);
    return {
      id,
      platform: 'youtube',
      timestamp: this._parseTimestamp(r.timestampUsec),
      author: this._commonAuthor(r),
      segments,
      rawText: rawText || title,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'member',
        title,
        accent: '#0F9D58',
      },
    };
  }

  _parseGiftMembership(r) {
    const id = r.id;
    if (!id) return null;
    const hdr = r.header?.liveChatSponsorshipsHeaderRenderer;
    const author = this._commonAuthor({
      authorName: hdr?.authorName,
      authorPhoto: hdr?.authorPhoto,
      authorBadges: hdr?.authorBadges,
      authorExternalChannelId: r.authorExternalChannelId,
    });
    const title = parseTextSimple(hdr?.primaryText) || `${author.name} gifted memberships!`;
    return {
      id,
      platform: 'youtube',
      timestamp: this._parseTimestamp(r.timestampUsec),
      author,
      segments: [],
      rawText: title,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind: 'gift',
        title,
        accent: '#0F9D58',
      },
    };
  }
}
