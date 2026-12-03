# PhoneBox parity

What PhoneBox (148 widgets, ~60 agent services) has, against Open Dock. Ideas and behaviour only; our code, look and style.

## Done

- **Claude Code** — sessions, permissions (full detail, hold for risky tools), questions with choices and typed answers, reply when a turn ends, conversation and steps, chat titles, only-when-away, time to answer, auto-withdraw when answered at the PC, model/tokens/context, plan usage rings with pace.
- **Audio and media** — application mixer, device volume, channel balance, level meters, spectrum bars, emergency mute, mics off (camera step waits for OBS, group C), microphone with push to talk, input/output pickers, audio profiles, ducking, app routing (SoundVolumeView), listen to PC audio, shuffle/repeat, music sleep timer, Spotify queue/favourites/playlists, Plex queue/playlists, internet radio, soundboard, MIDI and OSC pads. Media sources, remote and seek were already in Now Playing. Not ported: external mixer (Voicemeeter), radio directory search, radio logos.
- Clock faces, now playing, synced lyrics, volume/brightness/app-volume dials, window switcher (app dock), clipboard, PC stats, weather, news, stocks, countdowns, timers, reminders, next meeting, quote, wallpaper, touchpad, dictation/voice, camera, OBS keys, pinch page overview.

## Missing, by group

### A. Other AI agents
Codex (hook, quota, CodexBar), Cursor hook, OpenCode (sessions, approvals), Pi hook, Antigravity / Grok quotas and sessions, WorkBuddy, llama-swap, one **AI sessions** widget across agents, **AI quotas** and **Quota ring** for every provider, Claude for WSL and extra CLAUDE_CONFIG_DIR sign-ins.

### B. Audio and media
External mixer (Voicemeeter), radio station directory and logos. The rest is done (above).

### C. Services and integrations
Discord (status, current channel, quick chat, pings, controls, favourites), Steam (friends, activity, library, game covers), Slack, GitHub (activity, stars, workflow runner), Docker, Home Assistant (entities, dashboard), MQTT, Klipper and Bambu printers, OBS (mixer, scenes, sources, record/stream, replay, transition, virtual camera), phone notifications inbox, RSS feeds, Hacker News, exchange rates, crypto, Immich photo frame, camera feeds, Stock forum.

### D. Productivity and system
Calendar and agenda (ICS), world clocks, analog and word clocks, time progress, pomodoro and focus history, stopwatch, next alarm, water intake, forecast, sun and moon, air quality, metric tile, gauge, chart, memory and disks, GPU details, top processes, note, checklist, counter, breathe, title label, phone and device batteries (Corsair, Razer), battery care / charge guard, computers switcher with Wake-on-LAN, rules engine, smart stack, page buttons, power plans, virtual desktops, lock and displays, power controls, window layouts, project launcher, text snippets, presentation remote, display profiles, focus profiles, meeting profiles/status/timer, build and test runner, dev servers, computer services, script pad, custom HTML widget, pushed values and webhook API, prayer times.

Each group is its own piece of work: port the agent service and the widget, keep our theme tokens, faces and see-through backgrounds, and add a check or test per parser.
