import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG_DIR = process.env.OBS_MULTICHAT_CONFIG_DIR
  || path.join(os.homedir(), '.config', 'obs-multichat');
const ACTIVITY_PATH = path.join(CONFIG_DIR, 'activity.json');
const MAX_ITEMS = 500;

const CHAT_HIGHLIGHT_MAP = {
  bits: 'bits',
  sub: 'sub',
  gift: 'gift',
  raid: 'raid',
  superchat: 'superchat',
  supersticker: 'superchat',
  member: 'member',
};

export class ActivityStore {
  constructor() {
    this.items = [];
    this.seenIds = new Set();
    this.saveTimer = null;
    this._load();
  }

  _load() {
    try {
      const raw = fs.readFileSync(ACTIVITY_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.items = parsed.slice(-MAX_ITEMS);
        for (const item of this.items) {
          if (item?.id) this.seenIds.add(item.id);
        }
      }
    } catch {
      this.items = [];
    }
  }

  _scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 600);
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      const tmpPath = `${ACTIVITY_PATH}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, `${JSON.stringify(this.items, null, 2)}\n`, 'utf8');
      fs.renameSync(tmpPath, ACTIVITY_PATH);
    } catch {
      // ignore disk write errors so live streaming is never disrupted
    }
  }

  list() {
    return this.items;
  }

  add(item) {
    if (!item || !item.id) return null;
    if (this.seenIds.has(item.id)) return null;

    const normalized = {
      id: String(item.id),
      platform: item.platform === 'youtube' ? 'youtube' : 'twitch',
      category: item.category || 'sub',
      timestamp: Number.isFinite(item.timestamp) ? item.timestamp : Date.now(),
      author: {
        name: item.author?.name || 'Unknown',
        color: item.author?.color || '#d8dce6',
        avatar: item.author?.avatar || null,
      },
      title: item.title || '',
      subtitle: item.subtitle || '',
      amount: item.amount || null,
      message: item.message || '',
      segments: Array.isArray(item.segments) ? item.segments : [],
      accent: item.accent || (item.platform === 'youtube' ? '#ff2b3a' : '#9146ff'),
      read: Boolean(item.read),
    };

    this.seenIds.add(normalized.id);
    this.items.push(normalized);

    if (this.items.length > MAX_ITEMS) {
      const removed = this.items.splice(0, this.items.length - MAX_ITEMS);
      for (const old of removed) {
        this.seenIds.delete(old.id);
      }
    }

    this._scheduleSave();
    return normalized;
  }

  toggleRead(id, explicitRead) {
    const item = this.items.find((x) => x.id === id);
    if (!item) return null;
    item.read = typeof explicitRead === 'boolean' ? explicitRead : !item.read;
    this._scheduleSave();
    return item;
  }

  markAllRead() {
    let changed = false;
    for (const item of this.items) {
      if (!item.read) {
        item.read = true;
        changed = true;
      }
    }
    if (changed) this._scheduleSave();
    return changed;
  }

  clear() {
    this.items = [];
    this.seenIds.clear();
    this.flush();
  }

  /**
   * Converts a highlight chat message from Twitch IRC or YouTube InnerTube
   * into a structured Activity Feed event (returns null for regular chat).
   */
  fromChatMessage(msg) {
    if (!msg?.highlight?.kind) return null;
    const category = CHAT_HIGHLIGHT_MAP[msg.highlight.kind];
    if (!category) return null;

    return {
      id: `chat-${msg.platform}-${msg.id}`,
      platform: msg.platform,
      category,
      timestamp: msg.timestamp || Date.now(),
      author: {
        name: msg.author?.name || 'Unknown',
        color: msg.author?.color || '#d8dce6',
        avatar: msg.author?.avatar || null,
      },
      title: msg.highlight.title || category,
      subtitle: '',
      amount: msg.highlight.amount || null,
      message: msg.rawText || '',
      segments: Array.isArray(msg.segments) ? msg.segments : [],
      accent: msg.highlight.accent || (msg.platform === 'youtube' ? '#ff2b3a' : '#9146ff'),
      read: false,
    };
  }
}

export { ACTIVITY_PATH };
