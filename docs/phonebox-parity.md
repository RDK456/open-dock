# PhoneBox parity

What PhoneBox (148 widgets, ~60 agent services) has, against Open Dock. Ideas and behaviour only; our code, look and style.

## Done

- **Claude Code** — sessions, permissions (full detail, hold for risky tools), questions with choices and typed answers, reply when a turn ends, conversation and steps, chat titles, only-when-away, time to answer, auto-withdraw when answered at the PC, model/tokens/context, plan usage rings with pace.
- **Other AI agents (group A)** — sessions for Codex, Cursor, OpenCode, Pi, Gentle Shell, Grok and Antigravity; quotas for Codex (logs, live app-server), CodexBar (with 30-day cost), Grok and Antigravity; phone approvals for Codex, Cursor and Pi, OpenCode approvals and questions; llama-swap; AI sessions, AI quotas and Quota ring designs.
- **Productivity and system (group D)** — agenda (ICS with recurrences), world, analog and word clocks, month, time progress, pomodoro and focus history, stopwatch, meeting timer, water intake, forecast, sun and moon, air quality, metric tile / gauge / chart / GPU details (PC stats designs), memory and disks, top processes, note, checklist, counter, breathe, label, phone and device batteries, computers switcher with Wake-on-LAN, rules engine, smart stack, power plans, virtual desktops, lock and screens off, power controls, window layouts, projects, snippets, presentation remote, display / focus / meeting profiles, build and test tasks, dev servers, Windows services, script pad, custom HTML, pushed values and the webhook API.
- **Services and integrations (group C)** — GitHub (pull requests, reviews, notifications, workflow runs and runner, stars with daily change), Docker, Home Assistant, MQTT, Klipper and Bambu printers, OBS (overview, scenes, sources, mixer, replay/transition/virtual camera), Steam (friends, activity, library with covers, launch), Discord (voice status and controls, members, voice-channel chat, pings, channels), Slack, RSS/Atom feeds, Hacker News, exchange rates, crypto, Immich photo frame, camera feeds, pushed notifications inbox (POST /notify). Simplified: Discord chat shows the voice channel's text only; Steam covers come from Steam's CDN; star days are UTC; Home Assistant has no dashboard view; no Discord favourites or Stock forum.
- **Audio and media** — application mixer, device volume, channel balance, level meters, spectrum bars, emergency mute, mics off (camera step waits for OBS, group C), microphone with push to talk, input/output pickers, audio profiles, ducking, app routing (SoundVolumeView), listen to PC audio, shuffle/repeat, music sleep timer, Spotify queue/favourites/playlists, Plex queue/playlists, internet radio, soundboard, MIDI and OSC pads. Media sources, remote and seek were already in Now Playing. Not ported: external mixer (Voicemeeter), radio directory search, radio logos.
- Clock faces, now playing, synced lyrics, volume/brightness/app-volume dials, window switcher (app dock), clipboard, PC stats, weather, news, stocks, countdowns, timers, reminders, next meeting, quote, wallpaper, touchpad, dictation/voice, camera, OBS keys, pinch page overview.

## Missing, by group

### A. Other AI agents
WorkBuddy, Claude and agents inside WSL, extra CLAUDE_CONFIG_DIR sign-ins, OpenCode "Always", Antigravity's random HTTPS port. The rest is done (above).

### B. Audio and media
External mixer (Voicemeeter), radio station directory and logos. The rest is done (above).

### C. Services and integrations
Discord favourites, Home Assistant dashboard, Stock forum. The rest is done (see above).

### D. Productivity and system
Still open: next phone alarm (needs a native module), water reminders (needs notifications), Corsair and Razer battery SDKs, battery care / charge guard, meeting status (mic/camera in use), a rule's page switch going back when it ends, calendar time zones other than the PC's.

Each group is its own piece of work: port the agent service and the widget, keep our theme tokens, faces and see-through backgrounds, and add a check or test per parser.
