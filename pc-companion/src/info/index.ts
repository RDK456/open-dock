// Info widgets (weather, news, stocks, ...) and their designs. The phone draws them (phone-app/src/info-widgets.tsx)
// and the PC checks the same lists (src-tauri/src/lib.rs info_styles, INFO_LEAGUES, INFO_DONE).

import { PRODUCTIVITY_STYLES } from './productivity';

export type InfoOptions = { style?: string; city?: string; symbols?: string; league?: string; items?: string[]; done?: string; target?: string; control?: boolean };

/** Each face's designs: id, name, what it looks like. The first is the default. */
export const INFO_STYLES: Record<string, [string, string, string][]> = {
  weather: [['classic', 'Classic', 'Now plus the next days'], ['hero', 'Hero', 'One big temperature'], ['minimal', 'Minimal', 'Temperature and city on one line']],
  news: [['list', 'List', 'Headlines to scroll'], ['headline', 'Headline', 'One big story at a time'], ['compact', 'Compact', 'Short single-line headlines']],
  stocks: [['list', 'List', 'Rows of prices'], ['tiles', 'Tiles', 'A coloured card per symbol'], ['ticker', 'Ticker', 'One big price at a time']],
  sports: [['list', 'List', 'Rows of scores'], ['cards', 'Cards', 'One big game at a time'], ['compact', 'Compact', 'Scores only']],
  countdown: [['number', 'Number', 'Big day count'], ['units', 'Units', 'Days, hours and minutes'], ['minimal', 'Minimal', 'One line']],
  timer: [['classic', 'Classic', 'Big digits and presets'], ['ring', 'Ring', 'Digits inside a progress ring'], ['minimal', 'Minimal', 'Digits only, tap to start']],
  reminders: [['list', 'List', 'A tick-off list'], ['cards', 'Cards', 'Each reminder on a card'], ['compact', 'Compact', 'What is next and how many are left']],
  calendar: [['next', 'Next', 'The next event, big'], ['list', 'List', 'Events for the coming week']],
  stopwatch: [['classic', 'Classic', 'Big digits with start and lap'], ['laps', 'Laps', 'Digits and a list of laps'], ['minimal', 'Minimal', 'Digits only, tap to start']],
  hackernews: [['list', 'List', 'Stories with points and comments'], ['compact', 'Compact', 'Titles only']],
  exchange: [['list', 'List', 'Rates with a month’s chart'], ['tiles', 'Tiles', 'A coloured card per currency']],
  crypto: [['list', 'List', 'Prices with a week’s chart'], ['tiles', 'Tiles', 'A coloured card per coin']],
  github: [['overview', 'Overview', 'Your pull requests and notifications'], ['reviews', 'Reviews', 'Pull requests waiting for your review'], ['workflows', 'Workflows', 'Recent runs, with buttons to start workflows']],
  github_stars: [['list', 'List', 'Each repository’s stars'], ['big', 'Big', 'One repository’s stars, large']],
  docker: [['list', 'List', 'Containers with CPU and memory'], ['compact', 'Compact', 'Names and state']],
  dev: [['list', 'List', 'Dev servers and repositories'], ['compact', 'Compact', 'Dev servers and repositories']],
  home_assistant: [['list', 'List', 'Rows of entities'], ['tiles', 'Tiles', 'A card per entity']],
  mqtt: [['list', 'List', 'Rows of values'], ['tiles', 'Tiles', 'A card per value']],
  klipper: [['card', 'Card', 'Progress, time left and temperatures'], ['compact', 'Compact', 'One line per printer']],
  bambu: [['card', 'Card', 'Progress, time left and temperatures'], ['compact', 'Compact', 'One line per printer']],
  obs: [['overview', 'Overview', 'Record and stream with timers'], ['scenes', 'Scenes', 'Tap a scene to switch'], ['sources', 'Sources', 'Show or hide the scene’s sources'], ['mixer', 'Mixer', 'Mute and volume'], ['controls', 'Controls', 'Replay, virtual camera and transitions']],
  steam: [['friends', 'Friends', 'Who’s online and what they play'], ['activity', 'Activity', 'Friends coming online and starting games']],
  steam_library: [['covers', 'Covers', 'Game covers'], ['list', 'List', 'Names and sizes']],
  discord: [['overview', 'Overview', 'Voice channel with mute and deafen'], ['members', 'Members', 'Who’s in the channel, who’s speaking'], ['chat', 'Chat', 'The voice channel’s text chat'], ['pings', 'Pings', 'Recent notifications'], ['channels', 'Channels', 'Voice channels to join']],
  slack: [['list', 'List', 'Unread mentions and messages'], ['compact', 'Compact', 'The unread count']],
  feeds: [['list', 'List', 'Headlines to scroll'], ['headline', 'Headline', 'One big story at a time']],
  photos: [['fill', 'Fill', 'The photo fills the tile'], ['framed', 'Framed', 'The whole photo in a frame']],
  camera: [['single', 'Single', 'The first camera'], ['grid', 'Grid', 'Up to four cameras']],
  notifications: [['list', 'List', 'Recent notes'], ['latest', 'Latest', 'The newest note, large']],
  quote: [['classic', 'Classic', 'Centred quote'], ['bold', 'Bold', 'Large type with an accent bar'], ['minimal', 'Minimal', 'Small and quiet']],
  ...PRODUCTIVITY_STYLES,
};
export const infoStyles = (face?: string) => INFO_STYLES[face ?? 'quote'] ?? INFO_STYLES.quote;

export const INFO_CITIES = ['London', 'New York', 'San Francisco', 'Los Angeles', 'Toronto', 'Mexico City', 'São Paulo', 'Paris', 'Berlin', 'Madrid', 'Rome', 'Amsterdam', 'Stockholm', 'Istanbul', 'Dubai', 'Mumbai', 'Delhi', 'Bengaluru', 'Chennai', 'Singapore', 'Hong Kong', 'Shanghai', 'Seoul', 'Tokyo', 'Sydney', 'Auckland', 'Cairo', 'Lagos', 'Nairobi', 'Johannesburg'];

export const INFO_STOCK_PRESETS: [string, string][] = [
  ['Big tech', 'AAPL, MSFT, GOOGL, AMZN, NVDA'],
  ['Crypto', 'BTC-USD, ETH-USD, SOL-USD, XRP-USD'],
  ['US indices', '^GSPC, ^DJI, ^IXIC'],
  ['India', '^NSEI, ^BSESN, RELIANCE.NS, TCS.NS, INFY.NS'],
  ['Europe', '^FTSE, ^GDAXI, ^FCHI'],
  ['Asia', '^N225, ^HSI, 000001.SS'],
  ['Currencies', 'EURUSD=X, GBPUSD=X, USDJPY=X, USDINR=X'],
  ['Commodities', 'GC=F, SI=F, CL=F'],
];

export const INFO_LEAGUES: [string, string][] = [['nba', 'NBA'], ['nfl', 'NFL'], ['epl', 'Premier League'], ['laliga', 'La Liga'], ['ucl', 'Champions League'], ['mlb', 'MLB'], ['nhl', 'NHL']];
export const INFO_DONE: [string, string][] = [['show', 'Keep in place'], ['bottom', 'Move to the bottom'], ['hide', 'Hide']];
