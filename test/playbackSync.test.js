import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomClock, playbackCorrection } from '../src/playbackSync.js';

const { equal: eq, ok, deepEqual: deq } = assert;

const close = (actual, expected, epsilon = 1e-9) => {
  ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
};

// Builds a clock observation at a local midpoint with a known local-to-server offset.
const observe = (clock, midpoint, rtt, offset) => {
  const sentAt = midpoint - rtt / 2;
  const receivedAt = midpoint + rtt / 2;
  const serverTime = midpoint - offset;
  return clock(serverTime, sentAt, receivedAt);
};

test('clock maps server time using the request midpoint offset', () => {
  const clock = createRoomClock();
  const local = observe(clock, 5000, 40, 9000);
  eq(local, 5000);
  eq(observe(clock, 5100, 20, 9000), 5100);
});

test('clock keeps the lowest-RTT sample over a high-latency sample', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 20, 5000);
  observe(clock, 5000, 2000, 4800);
  // Equal RTT to the older good sample keeps the older offset (5000), not the noisy one.
  eq(observe(clock, 6000, 20, 5000), 6000);
});

test('clock retains the older sample on equal round trips', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 20, 5000);
  observe(clock, 2000, 20, 5500);
  // New sample has the same offset as the query; mapped with the old offset stays at midpoint.
  eq(observe(clock, 3000, 30, 5000), 3000);
});

test('clock expires samples outside the rolling 30 second window', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 10, 5000);
  eq(observe(clock, 32000, 50, 8000), 32000);
});

test('clock retains samples at the 30 second window boundary', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 20, 5000);
  // receivedAt values are exactly 30000 ms apart; the older low-RTT sample still wins.
  eq(observe(clock, 30985, 50, 8000), 30985 - 8000 + 5000);
});

test('clock caps stored samples at 50 and drops the oldest', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 5, 5000);
  for (let i = 1; i <= 50; i += 1) {
    observe(clock, 1000 + i * 100, 20, 6000);
  }
  // Oldest sample (rtt 5, offset 5000) was dropped; best is now offset 6000.
  eq(observe(clock, 7000, 20, 5000), 7010);
});

test('clock resets after a large offset discontinuity from a low-RTT sample', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 20, 5000);
  eq(observe(clock, 10000, 20, 8000), 10000);
  eq(observe(clock, 11000, 20, 8000), 11000);
});

test('clock ignores an offset discontinuity from a high-RTT sample', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 10, 5000);
  observe(clock, 5000, 100, 8000);
  // If the high-RTT sample had reset the window, its offset (8000) would win here.
  eq(observe(clock, 12000, 50, 8000), 9000);
});

test('clock never maps server time past receivedAt', () => {
  const clock = createRoomClock();
  observe(clock, 1000, 20, 5000);
  // The older offset maps serverTime -1000 to local 4000, clamped to receivedAt 3010.
  eq(observe(clock, 3000, 20, 4000), 3010);
});

test('clock falls back to the request midpoint when serverTime is missing', () => {
  const clock = createRoomClock();
  eq(clock(undefined, 1000, 1040), 1020);
  eq(clock(null, 2000, 2100), 2050);
  eq(clock(Number.NaN, 3000, 3040), 3020);
});

test('paused playback is nominal and hard seeks outside 25 ms', () => {
  const below = playbackCorrection({ drift: -0.02, rate: 1.5, paused: true });
  deq(below, { seek: false, playbackRate: 1.5 });
  const above = playbackCorrection({ drift: 0.026, rate: 1.5, paused: true });
  deq(above, { seek: true, playbackRate: 1.5 });
});

test('starting playback is nominal and hard seeks outside 45 ms', () => {
  const below = playbackCorrection({ drift: 0.04, rate: 1, paused: true, starting: true });
  deq(below, { seek: false, playbackRate: 1 });
  const above = playbackCorrection({ drift: -0.046, rate: 1.25, paused: false, starting: true });
  deq(above, { seek: true, playbackRate: 1.25 });
});

test('continuous play ignores tiny drift and normalizes drift by rate', () => {
  deq(playbackCorrection({ drift: 0.02, rate: 1 }), { seek: false, playbackRate: 1 });
  // 0.1 media seconds at 2x is only 0.05 wall seconds.
  deq(playbackCorrection({ drift: 0.1, rate: 2 }), { seek: false, playbackRate: 2 });
});

test('continuous play applies correction in the opposite direction with hysteresis', () => {
  // No prior correction: 0.06 wall seconds stays nominal.
  deq(playbackCorrection({ drift: 0.06, rate: 1, previousRate: 1 }), { seek: false, playbackRate: 1 });
  // Prior slowdown aligns with a positive drift, so it continues correcting.
  const continued = playbackCorrection({
    drift: 0.09,
    rate: 1.5,
    previousRate: 1.5 * 0.99,
  });
  close(continued.playbackRate, 1.5 * (1 - 0.06 * 0.22));
  eq(continued.seek, false);
  // Prior slowdown is the wrong direction for negative drift, so no reversal yet.
  deq(playbackCorrection({ drift: -0.06, rate: 1, previousRate: 0.98 }), {
    seek: false,
    playbackRate: 1,
  });
});

test('continuous play corrects in the right direction and caps relative speed at 10% of base rate', () => {
  const ahead = playbackCorrection({ drift: 1, rate: 2, previousRate: 2, canSeek: false });
  close(ahead.playbackRate, 2 * 0.9);
  eq(ahead.seek, false);

  const behind = playbackCorrection({ drift: -1, rate: 1.5, previousRate: 1.5, canSeek: false });
  close(behind.playbackRate, 1.5 * 1.1);
  eq(behind.seek, false);

  const slowBase = playbackCorrection({ drift: -0.2, rate: 0.75, previousRate: 0.75, canSeek: false });
  close(slowBase.playbackRate, 0.75 * (1 + 0.2 / 0.75 * 0.22));
  eq(slowBase.seek, false);
});

test('continuous play hard seeks above 1.2 wall seconds only when seeking is allowed', () => {
  deq(playbackCorrection({ drift: 2.5, rate: 2, canSeek: true }), {
    seek: true,
    playbackRate: 2,
  });
  deq(playbackCorrection({ drift: 2.3, rate: 2, canSeek: true }), {
    seek: false,
    playbackRate: 2 * 0.9,
  });
  deq(playbackCorrection({ drift: -2.5, rate: 2, canSeek: false }), {
    seek: false,
    playbackRate: 2 * 1.1,
  });
});

test('simulated convergence settles without oscillating', () => {
  const rate = 1.5;
  const dt = 0.25;
  let target = 0;
  let audio = 0.6;
  let previousRate = rate;
  let corrections = 0;
  let lastPlaybackRate = rate;

  for (let step = 0; step < 400; step += 1) {
    const drift = audio - target;
    const result = playbackCorrection({
      drift,
      rate,
      paused: false,
      starting: false,
      previousRate,
      canSeek: false,
    });
    eq(result.seek, false);
    ok(result.playbackRate <= rate + 1e-9, 'ahead drift should never speed up');
    ok(result.playbackRate >= rate * 0.9 - 1e-9, 'correction must stay within 10%');
    if (result.playbackRate < rate - 1e-9) corrections += 1;
    if (lastPlaybackRate < rate - 1e-9) {
      ok(result.playbackRate <= rate + 1e-9, 'correction must not reverse into speeding up');
    }
    lastPlaybackRate = result.playbackRate;
    previousRate = result.playbackRate;
    target += rate * dt;
    audio += result.playbackRate * dt;
  }

  ok(corrections > 0);
  ok(Math.abs((audio - target) / rate) < 0.03, 'wall drift should converge below 30 ms');
});

test('pause, resume, and hard seek transitions behave deterministically', () => {
  const paused = playbackCorrection({ drift: 0.03, rate: 1, paused: true });
  deq(paused, { seek: true, playbackRate: 1 });

  const resume = playbackCorrection({
    drift: 0.03,
    rate: 1,
    paused: true,
    starting: true,
    previousRate: 1,
  });
  deq(resume, { seek: false, playbackRate: 1 });

  const seek = playbackCorrection({
    drift: 4,
    rate: 1,
    paused: false,
    starting: false,
    canSeek: true,
  });
  deq(seek, { seek: true, playbackRate: 1 });

  const afterSeek = playbackCorrection({
    drift: 0,
    rate: 1,
    paused: false,
    starting: false,
    previousRate: 1,
    canSeek: false,
  });
  deq(afterSeek, { seek: false, playbackRate: 1 });
});
