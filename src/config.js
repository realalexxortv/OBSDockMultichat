import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CONFIG_DIR = process.env.OBS_MULTICHAT_CONFIG_DIR
  || path.join(os.homedir(), '.config', 'obs-multichat');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

export const DEFAULT_CONFIG = {
  twitchChannel: '',
  youtubeChannel: '',
  youtubeLiveOverride: '',
  ui: {
    fontSize: 13,
    compact: false,
    showTimestamps: false,
    showAvatars: true,
    showThirdPartyEmotes: true,
    showPlatformBadges: true,
    filterPlatform: 'all',
    overlayFadeSeconds: 30,
    overlayFontSize: 15,
    overlayMaxMessages: 12,
  },
};

export function normalizeTwitchChannel(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  s = s.replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '');
  s = s.replace(/^[@#]+/, '');
  s = s.split(/[/?#]/)[0] || '';
  return s.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

export function normalizeYoutubeInput(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim();
}

export function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return mergeConfig(DEFAULT_CONFIG, parsed);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function mergeConfig(base, patch) {
  const next = {
    twitchChannel: patch.twitchChannel !== undefined
      ? normalizeTwitchChannel(patch.twitchChannel)
      : base.twitchChannel,
    youtubeChannel: patch.youtubeChannel !== undefined
      ? normalizeYoutubeInput(patch.youtubeChannel)
      : base.youtubeChannel,
    youtubeLiveOverride: patch.youtubeLiveOverride !== undefined
      ? normalizeYoutubeInput(patch.youtubeLiveOverride)
      : base.youtubeLiveOverride,
    ui: {
      ...base.ui,
      ...(patch.ui && typeof patch.ui === 'object' ? patch.ui : {}),
    },
  };

  next.ui.fontSize = clampInt(next.ui.fontSize, 10, 28, DEFAULT_CONFIG.ui.fontSize);
  next.ui.overlayFontSize = clampInt(next.ui.overlayFontSize, 11, 32, DEFAULT_CONFIG.ui.overlayFontSize);
  next.ui.overlayFadeSeconds = clampInt(next.ui.overlayFadeSeconds, 0, 600, DEFAULT_CONFIG.ui.overlayFadeSeconds);
  next.ui.overlayMaxMessages = clampInt(next.ui.overlayMaxMessages, 3, 50, DEFAULT_CONFIG.ui.overlayMaxMessages);
  next.ui.compact = Boolean(next.ui.compact);
  next.ui.showTimestamps = Boolean(next.ui.showTimestamps);
  next.ui.showAvatars = Boolean(next.ui.showAvatars);
  next.ui.showThirdPartyEmotes = Boolean(next.ui.showThirdPartyEmotes);
  next.ui.showPlatformBadges = Boolean(next.ui.showPlatformBadges);
  if (!['all', 'twitch', 'youtube'].includes(next.ui.filterPlatform)) {
    next.ui.filterPlatform = 'all';
  }
  return next;
}

export function saveConfig(config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const tmpPath = `${CONFIG_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, CONFIG_PATH);
}

function clampInt(val, min, max, fallback) {
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export { CONFIG_PATH };
