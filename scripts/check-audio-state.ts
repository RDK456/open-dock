// Run: node scripts/check-audio-state.ts
// The phone's readers for the Audio and Music widgets keep only well-formed fields from the PC.
import assert from 'node:assert/strict';
import { readAudioState, readService } from '../phone-app/src/audio-state.ts';

const state = readAudioState({
  available: true,
  devices: [{ id: '{0.0.0}.{a}', name: 'Speakers', direction: 'output', volume: 150, muted: false, peak: 0.5, channels: [40, 60], defaultFor: [0, 1, 2, 'x'] }, { id: 'm', name: 'Mic', direction: 'weird', volume: -3 }],
  apps: [{ app: 'spotify', volume: 30, muted: true, peak: 2, active: true }, 'junk'],
  pads: [{ id: 'r1', kind: 'radio', label: 'Jazz', playing: true }],
  profiles: [{ id: 'p', label: 'Gaming' }],
  ducking: 25, sleep: [{ player: 'Spotify.exe', at: 123 }], micsToUnmute: 2, allowListening: true,
  player: 'Spotify.exe', shuffle: true, repeat: 'sideways', routing: false,
});
assert.equal(state.devices[0].volume, 100, 'levels are capped at 100');
assert.deepEqual(state.devices[0].channels, [40, 60]);
assert.deepEqual(state.devices[0].defaultFor, [0, 1, 2], 'roles are numbers only');
assert.equal(state.devices[1].direction, 'output', 'an unknown direction is read as an output');
assert.equal(state.devices[1].volume, 0);
assert.equal(state.apps.length, 1, 'non-objects are dropped');
assert.equal(state.apps[0].peak, 1, 'peaks are capped at 1');
assert.equal(state.repeat, null, 'an unknown repeat mode is none of them');
assert.equal(state.ducking, 25);
assert.equal(readAudioState({}).available, false);
assert.equal(readAudioState({ ducking: 'x' }).ducking, null);

const spotify = readService({ connected: true, playing: true, current: { id: 'spotify:track:x', name: 'A', image: 'https://evil.example/x.png' }, queue: [{ id: 'q', name: 'B', image: 'https://i.scdn.co/image/ab' }, { name: 'no id' }] });
assert.equal(spotify.current?.image, undefined, 'covers come only from Spotify’s image server');
assert.equal(spotify.queue.length, 1);
assert.equal(spotify.queue[0].image, 'https://i.scdn.co/image/ab');
assert.equal(readService(null).connected, false);
console.log('check-audio-state: ok');
