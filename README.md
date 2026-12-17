# OBSDockMultichat

Lightweight, zero-dependency Node.js app that combines **Twitch** and **YouTube** live chat into a single OBS Studio dock and optional transparent stream overlay — with no API keys, OAuth apps, or YouTube Data API quota limits.

## Features
- **Twitch chat (IRC over WebSocket):**
  - Anonymous read-only connection (just enter your channel name)
  - Native Twitch emotes + **7TV / BTTV / FFZ** global & channel emotes (including zero-width 7TV emotes)
  - Twitch global & channel badges, replies, `/me` actions, first-time chatter tags, and moderation deletions
  - Highlight cards for **Bits/Cheers, Subs/Resubs, Sub Gifts, Raids, and Announcements**
- **YouTube live chat (InnerTube):**
  - Auto-detects when your `@handle` or channel goes live (great with Aitum Multistream)
  - Automatically switches to unfiltered **Live chat** (all messages, not Top chat)
  - Optional manual live URL override for unlisted streams
  - Custom YouTube emojis, Owner/Mod/Verified/Member badges, avatars, and deletions
  - Highlight cards for **Super Chats, Super Stickers, Memberships, and Gifted Memberships**
- **OBS Dock UI (`http://127.0.0.1:4747`):**
  - Native OBS dark styling, clickable Twitch/YouTube status & filter pills, smart auto-scroll, built-in settings drawer, and a **Test Events** preview button
- **Transparent Stream Overlay (`http://127.0.0.1:4747/overlay`):**
  - Transparent OBS Browser Source with slide-in animation and configurable auto-fade, font size, and max messages (live-synced from the dock or via query params like `?fade=25&font=16&max=10`)

## Requirements
- Linux with Node.js 22+ (uses built-in `WebSocket` and `fetch`, zero `npm` packages)
- OBS Studio with `obs-browser`

## Quick Install (systemd user service)
```bash
git clone https://github.com/realalexxortv/OBSDockMultichat.git
cd OBSDockMultichat
chmod +x install.sh
./install.sh
```

Service management:
```bash
systemctl --user status obs-multichat
systemctl --user restart obs-multichat
journalctl --user -u obs-multichat -f
```

## OBS Setup
### 1. Dock (`http://127.0.0.1:4747`)
In OBS: **Docks → Custom Browser Docks…** → Name: `MultiChat`, URL: `http://127.0.0.1:4747`.

> **Linux / Wayland note:** OBS Studio hides **Custom Browser Docks…** when running natively on Wayland because CEF browser panels require X11 window embedding (`cef_get_xdisplay`). Launch OBS with `QT_QPA_PLATFORM=xcb obs` (PipeWire capture still works via XDG Desktop Portal), or use a native Qt6 Wayland dock plugin.

### 2. Optional Stream Overlay (`http://127.0.0.1:4747/overlay`)
In OBS: **Sources → `+` → Browser** → URL: `http://127.0.0.1:4747/overlay`.
