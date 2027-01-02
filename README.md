<p align="center"><img src="site/assets/icon.png" width="96" alt="Open Dock"></p>

# Open Dock

<p align="center">
  <a href="https://github.com/RDK456/open-dock/releases/latest"><img src="https://img.shields.io/github/v/release/RDK456/open-dock?label=download" alt="Latest release"></a>
  <a href="https://github.com/RDK456/open-dock/releases"><img src="https://img.shields.io/github/downloads/RDK456/open-dock/total" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/RDK456/open-dock" alt="License"></a>
</p>

<p align="center">
  <a href="https://rookieenough.github.io/Orion-Data/app/?id=open-dock"><img src="https://raw.githubusercontent.com/RookieEnough/Orion-Store/refs/heads/main/assets/orion-badge.png" height="64" alt="Get it on Orion Store"></a>
</p>

**Turn the phone in your drawer into a Stream Deck–style control panel for your PC.** Media keys, hotkeys, app launchers, live widgets, voice commands, a touchpad and a webcam. Free, open source, no account, nothing leaves your network. Works over Wi-Fi, or USB on Android.

<a href="docs/media/brag.mp4"><img src="docs/media/demo.gif" alt="Open Dock in action (click for the full video with sound)"></a>

<p align="center"><img src="docs/media/phone-widgets.jpg" alt="Phone as a PC dock: live CPU, GPU, RAM and temperature widgets with a clock"></p>

<p align="center">
  <img src="docs/media/phone-apps.jpg" width="49%" alt="App launcher keys">
  <img src="docs/media/phone-clock.jpg" width="49%" alt="Clock widget">
  <img src="docs/media/phone-stats.jpg" width="49%" alt="PC stats widgets">
  <img src="docs/media/phone-touch.jpg" width="49%" alt="Touchpad">
  <img src="docs/media/phone-voice.jpg" width="49%" alt="Voice commands">
  <img src="site/assets/s_connect.png" width="49%" alt="Connect">
</p>

New here? Read the [quick start](docs/quick-start.md).

## How it compares

| | Open Dock | Stream Deck Mobile | Touch Portal | Macro Deck |
|---|---|---|---|---|
| Price | Free | 6 keys free; Pro $2.99/month or $49.99 once | Free tier; one-time Pro | Free |
| Account or cloud | None | Elgato app | None | None |
| Open source | Yes (GPL-3.0) | No | No | Yes |
| Phone | Android | iOS, Android | iOS, Android | iOS, Android |
| PC | Windows | Windows, Mac | Windows, Mac | Windows, Linux |

Prices and platforms are from public pages and may be out of date. Open Dock is Android and Windows only for now.

## Why Open Dock

- **Free Stream Deck.** Keys, pages and profiles on a phone you already own.
- **Ready-made pages.** Music, Meeting, Work, PC monitor, Browser, Coding, Windows, Gaming, Desk clock and Night, added in one tap from the phone or the PC.
- **Every page at once.** Pinch the deck and swipe through live pages and profiles, round and round.
- **Live widgets.** Clock faces, PC stats, now playing with synced lyrics, weather, news, stocks, sports scores, countdowns, timers, reminders, your next meeting and agenda, world clocks, pomodoro, forecast, sun and moon, air quality, notes, checklists, counters, a daily quote, build tasks, dev servers, services, power plans, virtual desktops, Wake-on-LAN, rules, pushed values, custom HTML, a window switcher, clipboard history, a desktop pet, dials for volume, brightness and each app's volume (five designs), and your Wallpaper Engine library. Every widget can be see-through. **Browse faces** previews each design, and widgets can wear a finish (Midnight, Paper, Neon, Sunset and more).
- **Matches your PC.** Turn on *Match PC wallpaper* and both apps take the colour of your desktop wallpaper, with the wallpaper itself as the phone's background.
- **16 looks.** Console (the default, pure AMOLED black when dark), Classic, Studio, Atelier, Signal, Glass, Funk, Dock, Control, Lumi, Soft, Brutal, Candy, Mosaic, Terminal and OLED, each in light and dark. Change the phone's look from the PC too.
- **More than buttons.** Touchpad with gestures, voice commands with a wake phrase, and the phone as a webcam that can track your face and blur the room behind you.
- **AI coding agents.** Claude Code, Codex, Cursor, OpenCode, Pi, Grok and Antigravity sessions on the phone: allow or deny, answer questions, reply when a turn ends, read the conversation, and watch plan usage and quotas.
- **Audio and music.** App mixer, devices, meters, spectrum, push to talk, panic mute, audio profiles, listen to PC audio, Spotify and Plex queues, radio, soundboard, MIDI and OSC pads.
- **Your services.** GitHub, Docker, Home Assistant, MQTT, 3D printers, Steam, Discord, Slack, RSS, Hacker News, crypto, exchange rates, Immich photos and cameras.
- **OBS and AI control.** Record, stream, switch scenes and mix in OBS, and let Claude press your keys.
- **Portrait or landscape.** Lock the deck either way, from the phone or the PC.
- **Private by design.** Runs on your local network, with an encrypted phone–PC link. No cloud, no sign-up, no tracking.
- **Updates itself** on Windows and Android.

## New in 0.0.29

- **Smart dock.** Your phone turns to the page that fits: game stats in a game, the player with lyrics for music or YouTube, the pet when you step away, and the resting clock when the PC is off. It goes back to your page afterwards, and learns the pages you keep choosing in an app. Turn it on in **Deck → Smart dock** on the PC, or in the **Templates** card on the phone, which also adds the pages for you.
- **FPS in more games.** Some games, such as EA SPORTS FC 27, give no FPS because Windows refuses the trace while they run. Open Dock now reads the screen's own frame count when such a game fills the screen.
- **Record a macro.** Record your keys and clicks on the PC and play them back with one tap. Press the key again to stop it. Windows only; don't type passwords while recording, as they would be saved in your deck.
- **Coming from a Stream Deck?** **Deck → From Stream Deck…** turns an exported profile into an Open Dock one and lists any keys it has no match for.
- **Share a page** as a file from its menu: **Share as file…**. Others add it with **Import…**.
- **Encrypted phone–PC link.** It uses your existing pairing, so there is nothing to set up. Update both apps to get it.
- **Español, Português, Deutsch and हिन्दी** in both apps. They follow your device, or choose one in Settings. Some text is still in English.
- **Drag keys** to another spot on the phone, or onto a page's name to move them there.
- **Do Not Disturb while a game is in front**, in the Listening options of the PC's Audio widget. Off until you turn it on.
- **FPS** stops being measured as soon as Open Dock quits.
- **Fixed:** updates installing an older version that was already downloaded, and Open Dock losing its admin rights (and with them FPS) after an update. The FPS widget now says "No admin" when that is the reason.
- **Fixed:** Clipboard's Focus style showing blank, two-finger slides also turning the page, and shake and back tap not working on newer Android versions.

**Good to know**

- Smart dock is new and has mostly been tested with sample data. For the clock while the PC is off, turn on **Keep screen on while the deck is open** on the phone.
- FPS read from the screen cannot go above its refresh rate, and video or overlays on top of the game can change it.
- Sound streaming, the phone camera and file sharing are not encrypted yet.
- Once a phone has connected encrypted, it refuses an older Open Dock on that PC until you pair again.
- Shake, back tap and tilt have not been confirmed on a real phone yet, and the Stream Deck import has only been tried with sample files. [Tell us](https://github.com/RDK456/open-dock/issues) how they do.
- No native speaker has checked the translations. Corrections are welcome.

<p align="center">
  <img src="docs/media/smart-game.jpg" width="49%" alt="Smart dock's game page with FPS and PC stats (sample data)">
  <img src="docs/media/smart-pet.jpg" width="49%" alt="Smart dock's pet page with a clock (sample data)">
  <img src="docs/media/pc-deck.png" width="49%" alt="PC app: the deck editor with From Stream Deck and Record a macro (sample data)">
  <img src="docs/media/phone-hindi.jpg" width="49%" alt="Editing a deck on the phone in Hindi (sample data)">
</p>

## New in 0.0.27

- **Resting screen.** When idle, the phone shows a clock, your own photos, or one of 18 moving scenes such as Fish Tank, Fireflies and Star Warp. Tap to wake, swipe sideways for the next.
- **Burn-in protection.** The resting screen and a deck that stays on shift a few pixels every minute.
- **More motion.** Five new page changes (Cube, Stack, Fade, Drop, Mix), six ways for keys to arrive and four key press effects.
- **Gestures.** Swipe two fingers up or down for PC volume and sideways to change track. Choose what a two- or three-finger tap, a double tap, a shake and a tap on the phone's back do.
- **New widget styles.** 13 clock faces, three PC stats styles and four music visualisers. Tilt Water and Ball Seconds lean with the phone.
- **Truly see-through widgets.** Backgrounds clear fully, and colours adapt to the picture behind.
- **A pet that grows.** Turn on the egg in the PC app's pet settings: it hatches, gets hungry and grows up.
- **Fixed:** the FPS widget flashing "No game", and decks with GitHub Stars, Home Assistant or Steam Library widgets being refused by the phone.

Motion, gestures and the resting screen are in **Settings → This phone** on the phone.

<p align="center">
  <img src="docs/media/phone-scenes.jpg" width="49%" alt="New widget styles in full screen: Fish Tank, Tilt Water, Falling Blocks, Colour Hands, Campfire and pets (sample data)">
  <img src="docs/media/phone-resting.jpg" width="49%" alt="Fireflies resting screen with the time">
</p>

## New in 0.0.26

- **Quick setup.** The first time a phone pairs, pick Streamer, Coder, Gamer or Desk and Open Dock adds ready-made pages.
- **Send feedback** from the Connect tab.

## New in 0.0.25

- **Send files to your PC.** Share anything from Android to **Send to PC**; it lands in `Downloads/Open Dock`.
- **Phone notifications on the PC**, with replies. Off until you turn it on in **Settings → This phone**. They travel encrypted when the PC and the phone both have 0.0.28 or newer.
- **Outside the app.** Quick Settings tiles (lock, mute, mic), a home-screen widget with deck keys, and NFC or link shortcuts to a profile (`opendock://profile?name=Gaming`).
- **Phone as hardware.** Volume buttons control the PC, and turning the phone face down mutes the PC's mic.
- **A smarter deck.** Dots on keys whose app is open, a spinner on slow keys, taps held while reconnecting, undo for deleted keys, move a key to another page, and a tint from the app in front.
- **Alerts.** The phone flashes when a download finishes, the GPU runs hot, or a script says a build ended.
- **Dev tile.** Hold to stop a dev server or push a git repository.
- **Claude Code by voice.** Say "approve Claude" or "deny Claude"; risky requests still need a tap.
- **On the PC.** Ctrl+K search, deck backup and restore, key usage, **Ring my phone**, a media-only guest code and a log of what phones did.
- **Game audio.** Name an audio profile **Game** and it applies when a game opens.
- **WebDAV server on the phone.** File version history with restore, a login per app, and a QR code to connect.

<p align="center"><img src="docs/media/pc-appearance.png" width="80%" alt="PC app: appearance settings with Match PC wallpaper"></p>

## Install

Download from the [latest release](https://github.com/RDK456/open-dock/releases/latest). After the first install, Open Dock updates itself.

| Platform | File | First-run note |
|---|---|---|
| Windows | `Open Dock_*_x64-setup.exe` | "Windows protected your PC": choose **More info → Run anyway** (installer is unsigned). |
| Android | `OpenDock.apk` | Allow installs from your browser or file manager. |

## Get started

1. Open **Open Dock** on your PC. It shows a pairing QR code.
2. Put the phone on the same Wi-Fi network.
3. On the phone, open **Settings → My PC → Scan QR code**. Pairing is saved; next time it reconnects on its own.

**USB (Android):** enable USB debugging, plug in the phone, pick **Android USB → Set up USB** in the PC app. Afterwards switch between Wi-Fi and USB in **Settings → My PC** on the phone.

## How to use it

The phone has five tabs: **Deck**, **Touch**, **Voice**, **Camera**, **Settings**. The **⋯** button on the deck holds **Edit deck**, **Theme and appearance**, **Pages and templates** and **Full screen**.

### Deck

| Gesture | What it does |
|---|---|
| Tap a key | Runs it: media key, shortcut, app launch or a sequence of shortcuts. |
| Long-press a key | Runs its secondary action, if one is set. |
| Swipe left / right *(full screen)* | Previous / next page. |
| Swipe up / down *(full screen)* | Next / previous profile. |
| Pinch with two fingers | Zooms out to all pages. Swipe left / right for pages, up / down for profiles; tap one to open it, or pinch out to go back. |
| Drag a slider or scrub bar | Volume, seek and similar widgets follow your finger. |
| ⋯ → Edit deck | Tap a key to change it, **+** to add one, long-press to pin it to the side rail. |
| ⋯ → Full screen | Full-screen deck, no tab bar. |

Tap the PC name (top left) to see your paired PCs and switch between them.

#### Maximize the deck (full screen)

1. On the **Deck** tab, tap **⋯ → Full screen**.
2. The side bar, tab bar and Android navigation bar hide, so the keys fill the whole screen. Rotate the phone: portrait gives a tall deck, landscape a wide one.
3. Swipe left/right for pages, up/down for profiles.
4. Tap the background or an empty slot to show the controls (profile name, page buttons) for about 3 seconds. Tap a page button to jump to it.
5. Press the Android **Back** button to leave full screen.

#### Pages and templates

Open **⋯ → Pages and templates** (or pinch), go past the last page and pick a template. It becomes a new page and opens straight away. On the PC, use the **Templates** list above the deck. Templates are offered while a profile has fewer than 8 pages.

#### Add a widget

1. On the PC, open **Deck** and pick a profile and page.
2. Drag a widget from the shelf onto the grid. (On the phone, **Edit deck → +** adds keys: media, shortcut, text, website or system.)
3. Select it to choose its design, size and options (city for weather, tickers for stocks, teams for sports and so on).
4. **Background** sets how solid the tile is. At 0% the widget floats over your wallpaper. This works on every built-in widget.

#### Dials

Drag a **Volume dial**, **Mic dial**, **Brightness dial** or **App volume dial** onto the grid. Tap a dial's icon to mute it.

| Dial | What it controls |
|---|---|
| Volume | This PC's main volume. |
| Mic | Your default microphone's level. |
| Brightness | The screen brightness: desktop monitors over DDC/CI, laptop screens through Windows. It starts at the screen's real level. |
| App volume | The app you're using right now, from the Windows volume mixer, with its icon. Or pick one app (Spotify, a game, a browser) from what's playing, or type its program name. |

Pick a design (**Bar**, **Pill**, **Tower**, **Ring** or **Meter**) and a colour. A dial is greyed out while its app is quiet or the monitor can't be read.

#### Game profiles

Give a profile its apps (**Deck → profile → Switch automatically**) and the phone switches to it whenever one of them is in front on the PC. Apps playing sound show up as one-tap picks.

#### Handy keys

**System & power** keys include **Switch speakers** (move sound to the next headphones or speakers) and **Mute microphone**. A Mute mic key lights up and shows a crossed-out mic while the mic is muted.

#### Window switcher

Drag **Window switcher** onto the grid to see the PC's open windows as app icons. Tap one to bring it to the front, restoring it if it was minimised. Pick a design in its settings: **Grid**, **List** (with window titles) or **Dock** (one row of icons that spring up when pressed).

#### Audio and Music

Drag an **Audio** widget onto the grid and pick a design: **Application mixer** (each app's volume, mute and level), **Device volume**, **Channel balance** (left and right), **Level meters**, **Spectrum bars**, **Emergency mute** (every speaker and microphone), **Mics off, camera off**, **Microphone** (gain, mute, level and **Hold to talk**), **Output picker**, **Input picker**, **Audio profiles**, **Ducking** (apps drop while your microphone hears you), **App routing** and **Listen to PC**. After a mute, **Unmute microphones** opens only the microphones it closed. **Music** widgets add **Shuffle and repeat** and a **Sleep timer** (fades out over the last 30 seconds, then pauses) for the player Now Playing follows, a **Spotify queue**, **Spotify favourite** and **Spotify playlists**, a **Plex queue** and **Plex playlists**, **Internet radio**, a **Soundboard** and **MIDI and OSC pads**. Stations, sounds, playlists, pads, routes and profiles are set up on the PC (select the widget), so a phone can only start what you added there. Spotify uses your own Client ID from developer.spotify.com (redirect `http://127.0.0.1:39421/spotify/callback`); Plex takes your server, token and player. **Listen to PC** stays off until you allow it on the PC. App routing uses NirSoft's free SoundVolumeView. Windows only.

#### Claude Code

Under **Connections** in the PC app, turn on **Claude Code on your phone**. It adds hooks to Claude Code's user settings (`~/.claude/settings.json`; turning it off removes them and leaves the rest alone). Then drag **Claude Code** onto the grid: it lists your Claude Code sessions as **Working** (a turning loader), **Needs you** (a pulsing mark) or **Done**, as **Cards**, **Compact** lines or a **Grid**. Tap a session for its model, tokens (input, output, cached), context window used and left, how long the turn has run and the last tool. The **Usage** design shows your plan's limits (5-hour and weekly) as rings with what's left, when each resets and whether you're ahead of pace; **Ring** shows one big ring; **Overview** puts usage bars over the sessions. Usage is read every few minutes from Anthropic with Claude Code's own sign-in, only while this is on and a phone is connected. When Claude asks permission, the widget shows the command, the file and what it writes, or the address, with **Deny** and **Allow** (a hold for anything that can change things). Claude Code still asks on the PC as well; whichever answer comes first wins, and a card you answered at the PC leaves the phone. Extras, each off until you turn it on under the same setting: **Share the conversation** (open a session to read its recent messages and steps), **Show chat titles**, **Answer Claude's questions** (its choices become buttons) with **Typed answers**, **Reply from the phone** (when a turn ends, what you type becomes Claude's next instruction), **Only when I'm away** (no input on the PC for a minute) and **Time to answer**. Only this PC can send session updates, using a key of their own, not the pairing key.

#### Other AI agents

Under **Other AI agents on your phone** under **Connections** in the PC app, each part is off until you turn it on, and nothing is read while no phone is connected. The Claude Code widget gets four more designs: **AI sessions** (Claude Code plus Codex, Cursor, OpenCode, Pi, Gentle Shell, Grok and Antigravity sessions, read from their files on this PC or OpenCode's local service), **AI quotas** (each provider's limits as bars with resets and pace, plus CodexBar's 30-day cost with **Cost overview** on), **Quota ring** (one ring per provider for its tightest limit) and **llama-swap** (loaded models, speed, today's requests and tokens, requests in flight; set its address). Quotas: **Codex** from its session logs (with **Live Codex quota**, from its CLI's app-server), **CodexBar** for every provider it knows, **Grok** from cli-chat-proxy.grok.com with the Grok CLI's sign-in, and **Antigravity** from its language server on this PC or its `agy` CLI. Sign-ins are only read, never refreshed, and each goes only to its own provider. **Ask on the phone** adds a permission hook to Codex (`~/.codex/hooks.json`), Cursor (`~/.cursor/hooks.json`) or Pi / Gentle Shell (an extension file); its card shows on the phone like Claude Code's and the agent still asks on the PC. **OpenCode approvals** turns OpenCode's permission requests and questions into cards, answered through its local service.

#### Next meeting, timer and stopwatch

The **Next meeting** widget shows the next event in your phone's calendar (tap **Allow calendar** once), in the **Next** or **List** design. The **Timer** widget buzzes the phone when it runs out. The **Stopwatch** counts up with laps, in the **Classic**, **Laps** or **Minimal** design.

#### Productivity and system tiles

Drag these from the widget list like any other; each has its own designs, and the **Options** box under the design takes what it needs, one line each (time zones, checklist items, a key, which ids to show).

- **On the phone alone:** World clocks, Time progress (day, week, month, year), Pomodoro (focus, break and long break, vibrates when a step ends) with Focus history, Meeting timer with overtime, Water intake, Month, Forecast (hourly or daily), Sun and moon, Air quality, Note, Checklist (optionally fresh each day), Counter, Breathe (box, 4-7-8 or even), Label, Phone battery, Prayer times (worked out on the phone; MWL, ISNA, Egypt, Umm al-Qura or Karachi, optional Hanafi Asr), Page buttons and **Smart stack**, which takes turns showing several tiles in one place.
- **From this PC:** Agenda from ICS calendar links (Google's secret iCal address, Outlook's published calendar, any CalDAV export; recurring events included), Top processes (end an app with a long hold, when allowed), Memory and disks, Batteries (this PC, Bluetooth devices that report theirs, and the phone), Computers (switch between paired PCs, wake others with Wake-on-LAN), Rules, Power plan, Virtual desktops, Lock and screens off, Power (sleep, restart, shut down; hold to confirm, off until allowed) and a Presentation remote.
- **Set up on this PC:** Build and test tasks (state and the end of their output), Dev servers, Script pad, Windows services, Snippets (the phone never sees their text), Projects, Window layouts, Display profiles, Focus and Meeting profiles (several steps in a row, or keys like mute), Custom HTML and Pushed values.

Set these up under **Settings › Productivity** in the PC app: calendars, actions, computers to wake, rules and HTML widgets go in one settings file, edited there (**Fill in an example** shows every kind). Commands, paths, calendar links and MAC addresses stay on the PC; the phone only gets names and states and runs things by id. **Rules** watch the app in front, running programs, the time, CPU load, idle time, a pushed value or your calendar, and switch the phones to a page or push a value; the Rules tile shows which hold and pauses them all for an hour.

Scripts, CI and Home Assistant can send values to the PC: `POST /push/<key>` with any JSON (up to 64 KB) and the key from **Show the push key** as `Authorization: Bearer <key>`; `GET /push` lists them and `DELETE /push/<key>` removes one. The **Pushed value** tile shows one as a number, gauge or text, and **Custom HTML** pages get them all as `window.opendock.values`, with an `opendock` event on each change. Metric tiles, gauges, charts and GPU details are the **PC stats** widget's designs.

#### Ambient screen

**Settings → This phone → Screen → Clock and now playing when idle** turns the deck into a bedside or desk clock after 1, 2 or 5 minutes: a big clock, the date, and what the PC is playing with play, pause and skip. Tap anywhere to get the deck back. It uses your chosen look's colours and type.

### Make it yours

1. **Phone:** open **Settings → Design** and choose a look, light or dark, accent colour, corners and wallpaper.
2. **PC:** open **Settings → Phone appearance** to change the same options from your desk.
3. **Match PC wallpaper:** turn it on in either app. The accent follows your main display's wallpaper (Wallpaper Engine), and the phone uses that wallpaper as its background in full quality.

### Touch (touchpad)

| Gesture | What it does |
|---|---|
| One finger | Move the cursor. |
| Tap | Left click. |
| Two-finger tap | Right click. |
| Two fingers, same direction | Scroll. |
| Pinch | Zoom. |
| ✊ button | Hold left button to drag; tap again to release. |
| ⌨ button | Type on the PC from the phone keyboard. |
| Speed button | Cycle pointer speed. |

### Voice

Tap the mic and say a command, or turn on hands-free and say your wake phrase (works while you use other apps).

### Camera

Use the phone as a webcam: start it on the **Camera** tab, then open the Camera section in the PC app. Switch front/back, torch, stabilise and zoom from the phone. **Track face** keeps you framed and in focus (Android 11+), **Blur background** softens the room behind you (done on the phone, so the PC does no extra work), and the **Call**, **Stream** and **Low light** presets set everything in one tap.

### OBS Studio

In OBS, turn on **Tools → WebSocket Server Settings**. In the PC app, install the plugin folder [`plugins/obs`](plugins/obs), then pick **OBS action** for a key: record, stream, virtual camera, save replay, switch scene or mute a source.

### Services

**Connections** (next to Settings) takes what this PC is already signed in to: **Connect** or **Connect all** picks up the GitHub CLI, Docker or Podman, your Steam account and OBS’s WebSocket server. Plex has **Sign in with Plex**; the others open the official page that makes their key. Open Dock never reads another app’s sign-in tokens or cookies.

Info tiles for GitHub, Docker, Home Assistant, MQTT, Klipper and Bambu Lab printers, OBS, Steam, Discord, Slack, RSS feeds, an Immich photo frame and cameras. Each one is off until you turn it on in **Connections** on the PC; tokens and passwords stay in `services.json` on the PC and only go to the service they belong to. The PC reads a service only while a phone is connected and a tile for it is on the deck. Tile buttons work only with **Allow control from the phone** on in the tile's settings.

Hacker News, exchange rates (ECB, through Frankfurter) and crypto (CoinGecko) need no setup; the phone reads them itself.

**Notifications**: turn it on in Connections, then send notes from scripts on this PC with the key shown there:

```powershell
curl.exe -X POST http://127.0.0.1:39421/notify -H "Authorization: Bearer <key>" -H "Content-Type: application/json" -d '{"title":"Build","text":"Done","level":"success"}'
```

`level` is `info`, `success`, `warning` or `error`. Only this PC can send, and each phone keeps its last 50 notes.

### AI control

**Settings → AI control → Copy setup command** gives a `claude mcp add …` line. Run it once and Claude (or any MCP client on this PC) can list and press your keys. Only this PC can connect, and the command holds your pairing key, so keep it private.

### Pet

A desktop pet widget that plays games, wears outfits and reacts to your music.

## Report a problem

**Settings → Report a problem** opens a GitHub issue with your Open Dock version and Windows build filled in. Nothing is sent until you submit it.

## Build from source

```bash
# PC app (Windows)
cd pc-companion && npm install && npm run tauri dev

# Phone app
cd phone-app && npm install && npm start
```

The PC app listens on port `39421`. Protocol details: [pc-companion/README.md](pc-companion/README.md).

## License

[GPL-3.0](LICENSE). `phone-app/` includes MIT-licensed Expo template files; picker icons come from the [Papirus theme](https://github.com/PapirusDevelopmentTeam/papirus-icon-theme) (GPL-3.0).
