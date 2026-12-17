const FETCH_TIMEOUT_MS = 8000;

async function fetchJsonSafe(url) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'obs-multichat/1.0' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function pick7tvUrl(emote) {
  const host = emote?.data?.host;
  if (!host?.url || !Array.isArray(host.files)) return null;
  const base = host.url.startsWith('//') ? `https:${host.url}` : host.url;
  const preferred =
    host.files.find((f) => f.name === '2x.webp')
    || host.files.find((f) => f.name === '2x.avif')
    || host.files.find((f) => f.name === '1x.webp')
    || host.files.find((f) => f.format === 'WEBP')
    || host.files[0];
  return preferred ? `${base}/${preferred.name}` : null;
}

function parse7tvList(list, targetMap) {
  if (!Array.isArray(list)) return;
  for (const emote of list) {
    const code = emote?.name;
    const url = pick7tvUrl(emote);
    if (code && url) {
      const flags = emote?.flags ?? emote?.data?.flags ?? 0;
      targetMap.set(code, {
        code,
        url,
        provider: '7tv',
        zeroWidth: Boolean(flags & 256),
      });
    }
  }
}

function parseBttvList(list, targetMap) {
  if (!Array.isArray(list)) return;
  for (const emote of list) {
    if (emote?.code && emote?.id) {
      targetMap.set(emote.code, {
        code: emote.code,
        url: `https://cdn.betterttv.net/emote/${emote.id}/2x`,
        provider: 'bttv',
        zeroWidth: false,
      });
    }
  }
}

function parseFfzSet(emoticons, targetMap) {
  if (!Array.isArray(emoticons)) return;
  for (const emote of emoticons) {
    const url = emote?.urls?.['2'] || emote?.urls?.['4'] || emote?.urls?.['1'];
    if (emote?.name && url) {
      targetMap.set(emote.name, {
        code: emote.name,
        url: url.startsWith('//') ? `https:${url}` : url,
        provider: 'ffz',
        zeroWidth: false,
      });
    }
  }
}

function parseIvrBadges(sets, targetMap) {
  if (!Array.isArray(sets)) return;
  for (const set of sets) {
    if (!set?.set_id || !Array.isArray(set.versions)) continue;
    for (const ver of set.versions) {
      const url = ver.image_url_2x || ver.image_url_1x || ver.image_url_4x;
      if (ver.id !== undefined && url) {
        targetMap.set(`${set.set_id}/${ver.id}`, {
          id: `${set.set_id}/${ver.id}`,
          title: ver.title || set.set_id,
          url,
        });
      }
    }
  }
}

export class EmoteBadgeRegistry {
  constructor() {
    this.globalBadges = new Map();
    this.channelBadges = new Map();
    this.globalThirdParty = new Map();
    this.channelThirdParty = new Map();
    this.loadedGlobal = false;
    this.loadedChannelKey = '';
  }

  async loadGlobals() {
    if (this.loadedGlobal) return;
    this.loadedGlobal = true;
    const [ivrGlobal, ffzGlobal, bttvGlobal, stvGlobal] = await Promise.all([
      fetchJsonSafe('https://api.ivr.fi/v2/twitch/badges/global'),
      fetchJsonSafe('https://api.frankerfacez.com/v1/set/global'),
      fetchJsonSafe('https://api.betterttv.net/3/cached/emotes/global'),
      fetchJsonSafe('https://7tv.io/v3/emote-sets/global'),
    ]);

    parseIvrBadges(ivrGlobal, this.globalBadges);

    // Load order: FFZ -> BTTV -> 7TV so 7TV takes precedence on collisions
    if (ffzGlobal?.default_sets && ffzGlobal?.sets) {
      for (const setId of ffzGlobal.default_sets) {
        parseFfzSet(ffzGlobal.sets[String(setId)]?.emoticons, this.globalThirdParty);
      }
    }
    parseBttvList(bttvGlobal, this.globalThirdParty);
    parse7tvList(stvGlobal?.emotes, this.globalThirdParty);
  }

  async loadChannel(channelLogin, roomId) {
    const key = `${channelLogin}:${roomId || ''}`;
    if (!channelLogin || key === this.loadedChannelKey) return;
    this.loadedChannelKey = key;
    this.channelBadges.clear();
    this.channelThirdParty.clear();

    const tasks = [
      fetchJsonSafe(`https://api.ivr.fi/v2/twitch/badges/channel?login=${encodeURIComponent(channelLogin)}`),
    ];
    if (roomId) {
      tasks.push(
        fetchJsonSafe(`https://api.frankerfacez.com/v1/room/id/${encodeURIComponent(roomId)}`),
        fetchJsonSafe(`https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(roomId)}`),
        fetchJsonSafe(`https://7tv.io/v3/users/twitch/${encodeURIComponent(roomId)}`),
      );
    }

    const [ivrChannel, ffzRoom, bttvUser, stvUser] = await Promise.all(tasks);
    parseIvrBadges(ivrChannel, this.channelBadges);

    if (ffzRoom?.sets) {
      for (const setObj of Object.values(ffzRoom.sets)) {
        parseFfzSet(setObj?.emoticons, this.channelThirdParty);
      }
    }
    if (bttvUser) {
      parseBttvList(bttvUser.channelEmotes, this.channelThirdParty);
      parseBttvList(bttvUser.sharedEmotes, this.channelThirdParty);
    }
    parse7tvList(stvUser?.emote_set?.emotes, this.channelThirdParty);
  }

  resolveBadges(badgesTag) {
    if (!badgesTag) return [];
    const out = [];
    for (const entry of badgesTag.split(',')) {
      if (!entry) continue;
      const slash = entry.indexOf('/');
      if (slash <= 0) continue;
      const setId = entry.slice(0, slash);
      const version = entry.slice(slash + 1);
      const key = `${setId}/${version}`;
      const badge = this.channelBadges.get(key) || this.globalBadges.get(key);
      if (badge) {
        out.push({ title: badge.title, url: badge.url, type: setId });
      } else {
        out.push({ title: setId, url: null, type: setId });
      }
    }
    return out;
  }

  lookupThirdParty(word) {
    return this.channelThirdParty.get(word) || this.globalThirdParty.get(word) || null;
  }

  /**
   * Builds ordered message segments [{ type: 'text', text } | { type: 'emote', code, url, provider, zeroWidth }]
   * using Twitch's official Unicode codepoint index spans plus optional 7TV/BTTV/FFZ matching.
   */
  parseTwitchMessage(text, emotesTag, includeThirdParty = true) {
    const chars = Array.from(text);
    const nativeSpans = [];

    if (emotesTag) {
      for (const group of emotesTag.split('/')) {
        if (!group) continue;
        const colon = group.indexOf(':');
        if (colon <= 0) continue;
        const emoteId = group.slice(0, colon);
        const ranges = group.slice(colon + 1).split(',');
        for (const range of ranges) {
          const [startStr, endStr] = range.split('-');
          const start = Number.parseInt(startStr, 10);
          const end = Number.parseInt(endStr, 10);
          if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start && end < chars.length) {
            nativeSpans.push({
              start,
              end,
              code: chars.slice(start, end + 1).join(''),
              url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(emoteId)}/default/dark/2.0`,
            });
          }
        }
      }
    }

    nativeSpans.sort((a, b) => a.start - b.start);

    const rawSegments = [];
    let cursor = 0;
    for (const span of nativeSpans) {
      if (span.start < cursor) continue;
      if (span.start > cursor) {
        rawSegments.push({ type: 'text', text: chars.slice(cursor, span.start).join('') });
      }
      rawSegments.push({
        type: 'emote',
        code: span.code,
        url: span.url,
        provider: 'twitch',
        zeroWidth: false,
      });
      cursor = span.end + 1;
    }
    if (cursor < chars.length) {
      rawSegments.push({ type: 'text', text: chars.slice(cursor).join('') });
    }

    if (!includeThirdParty) return rawSegments;

    const finalSegments = [];
    for (const seg of rawSegments) {
      if (seg.type !== 'text') {
        finalSegments.push(seg);
        continue;
      }
      const tokens = seg.text.split(/(\s+)/);
      let textBuf = '';
      for (const tok of tokens) {
        if (!tok) continue;
        if (/^\s+$/.test(tok)) {
          textBuf += tok;
          continue;
        }
        const tp = this.lookupThirdParty(tok);
        if (tp) {
          if (textBuf) {
            finalSegments.push({ type: 'text', text: textBuf });
            textBuf = '';
          }
          finalSegments.push({
            type: 'emote',
            code: tp.code,
            url: tp.url,
            provider: tp.provider,
            zeroWidth: tp.zeroWidth,
          });
        } else {
          textBuf += tok;
        }
      }
      if (textBuf) {
        finalSegments.push({ type: 'text', text: textBuf });
      }
    }

    return finalSegments;
  }

  getStats() {
    return {
      globalBadges: this.globalBadges.size,
      channelBadges: this.channelBadges.size,
      globalEmotes: this.globalThirdParty.size,
      channelEmotes: this.channelThirdParty.size,
    };
  }
}
