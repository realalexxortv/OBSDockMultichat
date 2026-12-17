import { EventEmitter } from 'node:events';

const TWITCH_IRC_WS = 'wss://irc-ws.chat.twitch.tv:443';
const KEEPALIVE_MS = 120_000;
const PONG_TIMEOUT_MS = 15_000;

const TWITCH_DEFAULT_COLORS = [
  '#FF4A4A', '#4DA6FF', '#2ECC71', '#B266FF', '#FF7F50',
  '#9ACD32', '#FF69B4', '#5F9EA0', '#DAA520', '#D2691E',
  '#FF6B6B', '#1E90FF', '#00FA9A', '#BA55D3', '#FFA07A',
];

function deterministicColor(name) {
  let hash = 0;
  const s = (name || '').toLowerCase();
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return TWITCH_DEFAULT_COLORS[Math.abs(hash) % TWITCH_DEFAULT_COLORS.length];
}

function unescapeTagValue(val) {
  let out = '';
  for (let i = 0; i < val.length; i++) {
    if (val[i] === '\\' && i + 1 < val.length) {
      const next = val[++i];
      if (next === ':') out += ';';
      else if (next === 's') out += ' ';
      else if (next === '\\') out += '\\';
      else if (next === 'r') out += '\r';
      else if (next === 'n') out += '\n';
      else out += next;
    } else {
      out += val[i];
    }
  }
  return out;
}

function parseIrcLine(rawLine) {
  let line = rawLine;
  const tags = {};
  let prefix = '';
  let command = '';
  const params = [];

  if (line.startsWith('@')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) return null;
    const tagStr = line.slice(1, spaceIdx);
    for (const part of tagStr.split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) {
        tags[part] = '';
      } else {
        tags[part.slice(0, eq)] = unescapeTagValue(part.slice(eq + 1));
      }
    }
    line = line.slice(spaceIdx + 1);
  }

  if (line.startsWith(':')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) return null;
    prefix = line.slice(1, spaceIdx);
    line = line.slice(spaceIdx + 1);
  }

  const trailingIdx = line.indexOf(' :');
  let head = line;
  let trailing = null;
  if (trailingIdx !== -1) {
    head = line.slice(0, trailingIdx);
    trailing = line.slice(trailingIdx + 2);
  }

  const headParts = head.trim().split(/\s+/).filter(Boolean);
  if (headParts.length === 0) return null;
  command = headParts[0];
  for (let i = 1; i < headParts.length; i++) {
    params.push(headParts[i]);
  }
  if (trailing !== null) params.push(trailing);

  return { tags, prefix, command, params };
}

function loginFromPrefix(prefix) {
  if (!prefix) return '';
  const bang = prefix.indexOf('!');
  return (bang === -1 ? prefix : prefix.slice(0, bang)).toLowerCase();
}

export class TwitchChatClient extends EventEmitter {
  constructor(emoteRegistry) {
    super();
    this.emotes = emoteRegistry;
    this.channel = '';
    this.ws = null;
    this.stopped = true;
    this.reconnectTimer = null;
    this.keepaliveTimer = null;
    this.pongTimer = null;
    this.joinAckTimer = null;
    this.backoffMs = 1500;
    this.includeThirdParty = true;
    this.status = {
      state: 'idle',
      channel: '',
      detail: 'Not configured',
    };
  }

  setOptions({ includeThirdParty }) {
    if (typeof includeThirdParty === 'boolean') {
      this.includeThirdParty = includeThirdParty;
    }
  }

  getStatus() {
    return { ...this.status };
  }

  setStatus(state, detail) {
    this.status = { state, channel: this.channel, detail };
    this.emit('status', this.getStatus());
  }

  connect(channel) {
    this.stop();
    this.channel = (channel || '').trim().toLowerCase().replace(/^#/, '');
    if (!this.channel) {
      this.setStatus('idle', 'Not configured');
      return;
    }
    this.stopped = false;
    this.backoffMs = 1500;
    this.emotes.loadGlobals().catch(() => {});
    this._openSocket();
  }

  stop() {
    this.stopped = true;
    this._clearTimers();
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  _clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    if (this.joinAckTimer) {
      clearTimeout(this.joinAckTimer);
      this.joinAckTimer = null;
    }
  }

  _scheduleReconnect(reason) {
    if (this.stopped) return;
    this._clearTimers();
    const wait = this.backoffMs;
    this.backoffMs = Math.min(30_000, Math.round(this.backoffMs * 1.7));
    this.setStatus('reconnecting', reason || `Reconnecting in ${Math.round(wait / 1000)}s…`);
    this.reconnectTimer = setTimeout(() => {
      if (!this.stopped) this._openSocket();
    }, wait);
  }

  _openSocket() {
    if (this.stopped || !this.channel) return;
    this.setStatus('connecting', `Connecting to #${this.channel}…`);

    let ws;
    try {
      ws = new WebSocket(TWITCH_IRC_WS);
    } catch (err) {
      this._scheduleReconnect(`Socket error: ${err.message}`);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.stopped || this.ws !== ws) return;
      const anonNick = `justinfan${Math.floor(10000 + Math.random() * 89999)}`;
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK ${anonNick}`);
      ws.send(`JOIN #${this.channel}`);

      this.keepaliveTimer = setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send('PING :obs-multichat');
          this.pongTimer = setTimeout(() => {
            if (this.ws === ws) {
              try { ws.close(); } catch { /* ignore */ }
            }
          }, PONG_TIMEOUT_MS);
        } catch {
          // onclose handles reconnect
        }
      }, KEEPALIVE_MS);
    };

    ws.onmessage = (event) => {
      if (this.stopped || this.ws !== ws) return;
      const chunk = typeof event.data === 'string' ? event.data : String(event.data || '');
      const lines = chunk.split('\r\n');
      for (const raw of lines) {
        if (!raw) continue;
        this._handleLine(raw);
      }
    };

    ws.onerror = () => {
      // onclose will follow and trigger reconnect
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._scheduleReconnect('Disconnected, reconnecting…');
    };
  }

  _handleLine(raw) {
    if (raw.startsWith('PING')) {
      const payload = raw.slice(4).trim() || ':tmi.twitch.tv';
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(`PONG ${payload}`);
      }
      return;
    }

    const msg = parseIrcLine(raw);
    if (!msg) return;

    if (msg.command === 'PONG') {
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      return;
    }

    if (msg.command === '001') {
      if (this.joinAckTimer) clearTimeout(this.joinAckTimer);
      this.joinAckTimer = setTimeout(() => {
        if (!this.stopped && this.status.state === 'connecting') {
          this.setStatus('error', `Channel #${this.channel} not found`);
        }
      }, 6000);
      return;
    }

    if (msg.command === 'NOTICE') {
      const msgId = msg.tags['msg-id'] || '';
      if (msgId === 'msg_channel_suspended') {
        if (this.joinAckTimer) {
          clearTimeout(this.joinAckTimer);
          this.joinAckTimer = null;
        }
        this.setStatus('error', `Channel #${this.channel} is suspended`);
      }
      return;
    }

    if (msg.command === 'ROOMSTATE') {
      if (this.joinAckTimer) {
        clearTimeout(this.joinAckTimer);
        this.joinAckTimer = null;
      }
      this.backoffMs = 1500;
      const roomId = msg.tags['room-id'] || '';
      this.setStatus('connected', `#${this.channel}`);
      this.emotes.loadChannel(this.channel, roomId).catch(() => {});
      return;
    }

    if (msg.command === 'RECONNECT') {
      if (this.ws) {
        try { this.ws.close(); } catch { /* ignore */ }
      }
      return;
    }

    if (msg.command === 'CLEARMSG') {
      const targetId = msg.tags['target-msg-id'];
      if (targetId) {
        this.emit('delete', { platform: 'twitch', messageId: targetId });
      }
      return;
    }

    if (msg.command === 'CLEARCHAT') {
      const targetUser = (msg.params[1] || '').toLowerCase();
      if (targetUser) {
        this.emit('delete-author', { platform: 'twitch', authorKey: targetUser });
      }
      return;
    }

    if (msg.command === 'PRIVMSG') {
      this._handlePrivmsg(msg);
      return;
    }

    if (msg.command === 'USERNOTICE') {
      this._handleUserNotice(msg);
    }
  }

  _handlePrivmsg(msg) {
    const tags = msg.tags;
    let text = msg.params[1] || '';
    let isAction = false;
    if (text.startsWith('\x01ACTION ') && text.endsWith('\x01')) {
      isAction = true;
      text = text.slice(8, -1);
    }

    const login = loginFromPrefix(msg.prefix);
    const authorName = tags['display-name'] || login || 'Unknown';
    const color = tags.color || deterministicColor(authorName);
    const bits = Number.parseInt(tags.bits || '0', 10) || 0;
    const isHighlighted = tags['msg-id'] === 'highlighted-message';
    const isFirstMsg = tags['first-msg'] === '1';

    let highlight = null;
    if (bits > 0) {
      highlight = {
        kind: 'bits',
        title: `Cheered ${bits.toLocaleString()} Bit${bits === 1 ? '' : 's'}`,
        amount: `${bits.toLocaleString()} Bits`,
        accent: '#9146FF',
      };
    } else if (isHighlighted) {
      highlight = {
        kind: 'highlighted',
        title: 'Highlighted Message',
        accent: '#772CE8',
      };
    }

    let reply = null;
    if (tags['reply-parent-display-name'] || tags['reply-parent-msg-body']) {
      reply = {
        author: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || '',
        text: tags['reply-parent-msg-body'] || '',
      };
    }

    const timestamp = Number.parseInt(tags['tmi-sent-ts'] || '', 10) || Date.now();
    const id = tags.id || `tw-${timestamp}-${Math.random().toString(36).slice(2, 8)}`;

    const segments = this.emotes.parseTwitchMessage(
      text,
      tags.emotes || '',
      this.includeThirdParty,
    );

    this.emit('message', {
      id,
      platform: 'twitch',
      timestamp,
      author: {
        name: authorName,
        key: login || authorName.toLowerCase(),
        color,
        avatar: null,
        badges: this.emotes.resolveBadges(tags.badges || ''),
        isMod: tags.mod === '1' || (tags.badges || '').includes('broadcaster/'),
        isOwner: (tags.badges || '').includes('broadcaster/'),
      },
      segments,
      rawText: text,
      isAction,
      isFirstMsg,
      reply,
      highlight,
    });
  }

  _handleUserNotice(msg) {
    const tags = msg.tags;
    const msgId = tags['msg-id'] || '';
    const interesting = new Set([
      'sub',
      'resub',
      'subgift',
      'submysterygift',
      'primepaidupgrade',
      'giftpaidupgrade',
      'raid',
      'announcement',
      'bitsbadgetier',
    ]);
    if (!interesting.has(msgId)) return;

    const login = tags.login || loginFromPrefix(msg.prefix);
    const authorName = tags['display-name'] || login || 'Twitch';
    const color = tags.color || deterministicColor(authorName);
    const text = msg.params[1] || '';
    const systemMsg = tags['system-msg'] || '';
    const timestamp = Number.parseInt(tags['tmi-sent-ts'] || '', 10) || Date.now();
    const id = tags.id || `tw-notice-${timestamp}-${Math.random().toString(36).slice(2, 8)}`;

    let kind = 'sub';
    let title = systemMsg || 'Subscription';
    let accent = '#9146FF';

    if (msgId === 'raid') {
      kind = 'raid';
      accent = '#FF6B35';
      const viewers = tags['msg-param-viewerCount'];
      title = systemMsg || `${authorName} is raiding with ${viewers || '?'} viewers!`;
    } else if (msgId === 'announcement') {
      kind = 'announcement';
      accent = '#3B82F6';
      title = 'Announcement';
    } else if (msgId === 'subgift' || msgId === 'submysterygift') {
      kind = 'gift';
      accent = '#A855F7';
      title = systemMsg || `${authorName} gifted a subscription!`;
    } else if (msgId === 'resub' || msgId === 'sub') {
      kind = 'sub';
      accent = '#9146FF';
      title = systemMsg || `${authorName} subscribed!`;
    }

    const segments = text
      ? this.emotes.parseTwitchMessage(text, tags.emotes || '', this.includeThirdParty)
      : [];

    this.emit('message', {
      id,
      platform: 'twitch',
      timestamp,
      author: {
        name: authorName,
        key: (login || authorName).toLowerCase(),
        color,
        avatar: null,
        badges: this.emotes.resolveBadges(tags.badges || ''),
        isMod: tags.mod === '1',
        isOwner: (tags.badges || '').includes('broadcaster/'),
      },
      segments,
      rawText: text || title,
      isAction: false,
      isFirstMsg: false,
      reply: null,
      highlight: {
        kind,
        title,
        accent,
      },
    });
  }
}
