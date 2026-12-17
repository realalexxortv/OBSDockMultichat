import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const CONFIG_DIR = process.env.OBS_MULTICHAT_CONFIG_DIR
  || path.join(os.homedir(), '.config', 'obs-multichat');
const AUTH_PATH = path.join(CONFIG_DIR, 'twitch_auth.json');

const EVENTSUB_WS_URL = 'wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=30';
const TWITCH_SCOPES = ['moderator:read:followers', 'channel:read:redemptions'];

export class TwitchEventSubClient extends EventEmitter {
  constructor() {
    super();
    this.auth = this._loadAuth();
    this.targetChannel = '';
    this.pendingState = null;
    this.ws = null;
    this.pendingWs = null;
    this.stopped = true;
    this.keepaliveTimer = null;
    this.reconnectTimer = null;
    this.backoffMs = 2000;
    this.keepaliveMs = 45_000;
    this.status = {
      state: 'idle',
      detail: 'Not connected (optional — enables Twitch Follows & Channel Points)',
      subscriptions: [],
    };
  }

  _loadAuth() {
    try {
      const raw = fs.readFileSync(AUTH_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        clientId: parsed.clientId || '',
        clientSecret: parsed.clientSecret || '',
        accessToken: parsed.accessToken || '',
        refreshToken: parsed.refreshToken || '',
        expiresAt: parsed.expiresAt || 0,
        userId: parsed.userId || '',
        userLogin: parsed.userLogin || '',
        scopes: Array.isArray(parsed.scopes) ? parsed.scopes : [],
      };
    } catch {
      return {
        clientId: '',
        clientSecret: '',
        accessToken: '',
        refreshToken: '',
        expiresAt: 0,
        userId: '',
        userLogin: '',
        scopes: [],
      };
    }
  }

  _saveAuth() {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const tmpPath = `${AUTH_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(this.auth, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, AUTH_PATH);
  }

  getStatus() {
    return {
      state: this.status.state,
      detail: this.status.detail,
      subscriptions: [...this.status.subscriptions],
      clientId: this.auth.clientId || '',
      hasSecret: Boolean(this.auth.clientSecret),
      hasToken: Boolean(this.auth.accessToken),
      userLogin: this.auth.userLogin || '',
      expiresAt: this.auth.expiresAt || 0,
    };
  }

  _setStatus(state, detail, subscriptions = this.status.subscriptions) {
    this.status = { state, detail, subscriptions };
    this.emit('status', this.getStatus());
  }

  saveCredentials({ clientId, clientSecret }) {
    if (typeof clientId === 'string') {
      this.auth.clientId = clientId.trim();
    }
    if (typeof clientSecret === 'string') {
      const trimmed = clientSecret.trim();
      if (trimmed !== '__UNCHANGED__') {
        this.auth.clientSecret = trimmed;
      }
    }
    this._saveAuth();
    this.emit('status', this.getStatus());
  }

  buildAuthorizeUrl(redirectUri) {
    if (!this.auth.clientId) {
      throw new Error('Save your Twitch Client ID first.');
    }
    const state = crypto.randomBytes(16).toString('hex');
    this.pendingState = state;
    const responseType = this.auth.clientSecret ? 'code' : 'token';
    const params = new URLSearchParams({
      response_type: responseType,
      client_id: this.auth.clientId,
      redirect_uri: redirectUri,
      scope: TWITCH_SCOPES.join(' '),
      state,
      force_verify: 'false',
    });
    return `https://id.twitch.tv/oauth2/authorize?${params.toString()}`;
  }

  verifyState(state) {
    return Boolean(this.pendingState && state && state === this.pendingState);
  }

  async exchangeCode(code, redirectUri) {
    if (!this.auth.clientId || !this.auth.clientSecret) {
      throw new Error('Client ID and Client Secret are required for authorization code exchange.');
    }
    const res = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.auth.clientId,
        client_secret: this.auth.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      throw new Error(data.message || `Token exchange failed (HTTP ${res.status})`);
    }
    this.auth.accessToken = data.access_token;
    this.auth.refreshToken = data.refresh_token || '';
    this.auth.expiresAt = data.expires_in ? Date.now() + data.expires_in * 1000 : 0;
    await this._validateToken();
    this._saveAuth();
    this.pendingState = null;
    this.start(this.targetChannel);
  }

  async acceptImplicitToken(accessToken, state) {
    if (!this.verifyState(state)) {
      throw new Error('OAuth state mismatch — please start Twitch login again.');
    }
    this.auth.accessToken = String(accessToken || '').trim();
    this.auth.refreshToken = '';
    await this._validateToken();
    this._saveAuth();
    this.pendingState = null;
    this.start(this.targetChannel);
  }

  async _validateToken() {
    const res = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${this.auth.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Token validation failed (HTTP ${res.status})`);
    }
    const info = await res.json();
    this.auth.userId = info.user_id || '';
    this.auth.userLogin = (info.login || '').toLowerCase();
    this.auth.scopes = Array.isArray(info.scopes) ? info.scopes : [];
    if (Number.isFinite(info.expires_in)) {
      this.auth.expiresAt = Date.now() + info.expires_in * 1000;
    }
    return info;
  }

  async _refreshIfNeeded(force = false) {
    if (!this.auth.accessToken) return false;
    const expiringSoon = this.auth.expiresAt > 0 && Date.now() > this.auth.expiresAt - 300_000;
    if (!force && !expiringSoon) return true;

    if (!this.auth.refreshToken || !this.auth.clientId || !this.auth.clientSecret) {
      return !force;
    }

    const res = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.auth.refreshToken,
        client_id: this.auth.clientId,
        client_secret: this.auth.clientSecret,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) {
      return false;
    }
    this.auth.accessToken = data.access_token;
    if (data.refresh_token) this.auth.refreshToken = data.refresh_token;
    this.auth.expiresAt = data.expires_in ? Date.now() + data.expires_in * 1000 : 0;
    await this._validateToken();
    this._saveAuth();
    return true;
  }

  disconnectAuth() {
    this.stop();
    this.auth.accessToken = '';
    this.auth.refreshToken = '';
    this.auth.expiresAt = 0;
    this.auth.userId = '';
    this.auth.userLogin = '';
    this.auth.scopes = [];
    this._saveAuth();
    this._setStatus('idle', 'Disconnected from Twitch EventSub', []);
  }

  start(targetChannel = '') {
    this.targetChannel = (targetChannel || '').trim().toLowerCase().replace(/^#/, '');
    this.stop();

    if (!this.auth.clientId || !this.auth.accessToken) {
      this._setStatus('idle', 'Not connected (optional — enables Twitch Follows & Channel Points)', []);
      return;
    }

    this.stopped = false;
    this.backoffMs = 2000;
    this._connect(EVENTSUB_WS_URL, false);
  }

  stop() {
    this.stopped = true;
    this._clearTimers();
    this._closeSocket(this.pendingWs);
    this.pendingWs = null;
    this._closeSocket(this.ws);
    this.ws = null;
  }

  _clearTimers() {
    if (this.keepaliveTimer) {
      clearTimeout(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _closeSocket(sock) {
    if (!sock) return;
    try {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      sock.close();
    } catch {
      // ignore
    }
  }

  _resetKeepalive() {
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    if (this.stopped) return;
    this.keepaliveTimer = setTimeout(() => {
      if (!this.stopped) {
        this._scheduleReconnect('EventSub keepalive timeout, reconnecting…');
      }
    }, this.keepaliveMs);
  }

  _scheduleReconnect(detail) {
    if (this.stopped) return;
    this._clearTimers();
    this._closeSocket(this.pendingWs);
    this.pendingWs = null;
    this._closeSocket(this.ws);
    this.ws = null;

    const wait = this.backoffMs;
    this.backoffMs = Math.min(30_000, Math.round(this.backoffMs * 1.6));
    this._setStatus('reconnecting', detail || `Reconnecting in ${Math.round(wait / 1000)}s…`, []);
    this.reconnectTimer = setTimeout(() => {
      if (!this.stopped) this._connect(EVENTSUB_WS_URL, false);
    }, wait);
  }

  async _connect(url, isMigration) {
    if (this.stopped) return;

    if (!isMigration) {
      this._setStatus('connecting', 'Connecting to Twitch EventSub…', []);
      try {
        await this._refreshIfNeeded(false);
        await this._validateToken();
      } catch (err) {
        const refreshed = await this._refreshIfNeeded(true).catch(() => false);
        if (!refreshed) {
          this._setStatus('error', `Twitch login expired — please reconnect (${err.message})`, []);
          return;
        }
      }
    }

    if (this.stopped) return;

    let sock;
    try {
      sock = new WebSocket(url);
    } catch (err) {
      this._scheduleReconnect(`WebSocket error: ${err.message}`);
      return;
    }

    if (isMigration) {
      this.pendingWs = sock;
    } else {
      this.ws = sock;
    }

    sock.onmessage = (ev) => {
      if (this.stopped) return;
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data || ''));
      } catch {
        return;
      }
      this._handleFrame(sock, msg, isMigration);
    };

    sock.onerror = () => {
      // onclose handles reconnect
    };

    sock.onclose = () => {
      if (this.stopped) return;
      if (sock === this.pendingWs) {
        this.pendingWs = null;
        return;
      }
      if (sock === this.ws) {
        this.ws = null;
        this._scheduleReconnect('EventSub disconnected, reconnecting…');
      }
    };
  }

  async _handleFrame(sock, msg, isMigration) {
    const type = msg?.metadata?.message_type;
    const payload = msg?.payload || {};

    if (type === 'session_welcome') {
      const session = payload.session;
      const keepaliveSec = Number(session?.keepalive_timeout_seconds) || 30;
      this.keepaliveMs = (keepaliveSec + 15) * 1000;
      this.backoffMs = 2000;

      if (isMigration) {
        const old = this.ws;
        this.ws = sock;
        this.pendingWs = null;
        this._closeSocket(old);
        this._resetKeepalive();
        return;
      }

      this._resetKeepalive();
      await this._registerSubscriptions(session.id);
      return;
    }

    if (sock !== this.ws) return;

    if (type === 'session_keepalive') {
      this._resetKeepalive();
      return;
    }

    if (type === 'session_reconnect') {
      const reconnectUrl = payload.session?.reconnect_url;
      if (reconnectUrl) {
        this._connect(reconnectUrl, true);
      }
      return;
    }

    if (type === 'revocation') {
      const subType = payload.subscription?.type || 'subscription';
      const reason = payload.subscription?.status || 'revoked';
      this._setStatus('error', `Twitch revoked ${subType} (${reason})`);
      return;
    }

    if (type === 'notification') {
      this._resetKeepalive();
      this._handleNotification(payload.subscription?.type, payload.event, msg.metadata?.message_id);
    }
  }

  async _helixFetch(endpoint, options = {}) {
    const doReq = () => fetch(`https://api.twitch.tv/helix${endpoint}`, {
      ...options,
      headers: {
        'Client-Id': this.auth.clientId,
        Authorization: `Bearer ${this.auth.accessToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(12_000),
    });

    let res = await doReq();
    if (res.status === 401 && await this._refreshIfNeeded(true)) {
      res = await doReq();
    }
    return res;
  }

  async _resolveBroadcasterId() {
    const wanted = this.targetChannel || this.auth.userLogin;
    if (!wanted || wanted === this.auth.userLogin) {
      return this.auth.userId;
    }
    const res = await this._helixFetch(`/users?login=${encodeURIComponent(wanted)}`);
    if (!res.ok) return this.auth.userId;
    const data = await res.json();
    return data?.data?.[0]?.id || this.auth.userId;
  }

  async _registerSubscriptions(sessionId) {
    try {
      const broadcasterId = await this._resolveBroadcasterId();
      if (!broadcasterId || !this.auth.userId) {
        this._setStatus('error', 'Could not resolve Twitch broadcaster ID', []);
        return;
      }

      const wantedSubs = [
        {
          label: 'Follows',
          type: 'channel.follow',
          version: '2',
          condition: {
            broadcaster_user_id: broadcasterId,
            moderator_user_id: this.auth.userId,
          },
        },
        {
          label: 'Channel Points',
          type: 'channel.channel_points_custom_reward_redemption.add',
          version: '1',
          condition: {
            broadcaster_user_id: broadcasterId,
          },
        },
      ];

      const active = [];
      let lastErr = '';

      for (const sub of wantedSubs) {
        const res = await this._helixFetch('/eventsub/subscriptions', {
          method: 'POST',
          body: JSON.stringify({
            type: sub.type,
            version: sub.version,
            condition: sub.condition,
            transport: {
              method: 'websocket',
              session_id: sessionId,
            },
          }),
        });
        if (res.ok) {
          active.push(sub.label);
        } else {
          const errBody = await res.json().catch(() => ({}));
          lastErr = errBody.message || `HTTP ${res.status}`;
        }
      }

      if (active.length > 0) {
        this._setStatus(
          'connected',
          `${this.auth.userLogin} (${active.join(' + ')})`,
          active,
        );
      } else {
        this._setStatus('error', `EventSub subscription failed: ${lastErr || 'check scopes'}`, []);
      }
    } catch (err) {
      this._scheduleReconnect(`Subscription error: ${err.message}`);
    }
  }

  _handleNotification(subType, event, messageId) {
    if (!event) return;

    if (subType === 'channel.follow') {
      const userName = event.user_name || event.user_login || 'Someone';
      const ts = event.followed_at ? Date.parse(event.followed_at) : Date.now();
      this.emit('activity', {
        id: `es-follow-${event.user_id || userName}-${messageId || ts}`,
        platform: 'twitch',
        category: 'follow',
        timestamp: Number.isFinite(ts) ? ts : Date.now(),
        author: { name: userName, color: '#00C7AC', avatar: null },
        title: 'New Follower',
        subtitle: '',
        amount: null,
        message: '',
        segments: [],
        accent: '#00C7AC',
        read: false,
      });
      return;
    }

    if (subType === 'channel.channel_points_custom_reward_redemption.add') {
      const userName = event.user_name || event.user_login || 'Someone';
      const rewardTitle = event.reward?.title || 'Channel Point Reward';
      const cost = Number(event.reward?.cost) || 0;
      const ts = event.redeemed_at ? Date.parse(event.redeemed_at) : Date.now();
      this.emit('activity', {
        id: `es-points-${event.id || messageId || ts}`,
        platform: 'twitch',
        category: 'points',
        timestamp: Number.isFinite(ts) ? ts : Date.now(),
        author: { name: userName, color: '#38BDF8', avatar: null },
        title: rewardTitle,
        subtitle: 'Channel Points',
        amount: cost > 0 ? `${cost.toLocaleString()} pts` : null,
        message: event.user_input || '',
        segments: event.user_input ? [{ type: 'text', text: event.user_input }] : [],
        accent: '#38BDF8',
        read: false,
      });
    }
  }
}

export { AUTH_PATH };
