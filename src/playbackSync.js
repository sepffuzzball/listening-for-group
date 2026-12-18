const SAMPLE_WINDOW_MS = 30000;
const MAX_SAMPLES = 50;
const DISCONTINUITY_MS = 2000;

const LOW_DRIFT = 0.03;
const HYSTERESIS_DRIFT = 0.085;
const PAUSE_SEEK = 0.025;
const START_SEEK = 0.045;
const HARD_SEEK = 1.2;
const MAX_ADJUST = 0.1;
const ADJUST_GAIN = 0.22;
const RATE_EPSILON = 1e-9;

export function createRoomClock() {
  let samples = [];

  const bestSample = () => {
    let best = null;
    for (const sample of samples) {
      if (!best || sample.rtt < best.rtt) best = sample;
    }
    return best;
  };

  return function roomClock(serverTime, sentAt, receivedAt) {
    const sent = Number.isFinite(sentAt) ? sentAt : null;
    const received = Number.isFinite(receivedAt) ? receivedAt : null;
    const midpoint = sent !== null && received !== null ? (sent + received) / 2 : null;

    if (!Number.isFinite(serverTime)) {
      if (midpoint !== null) return midpoint;
      if (received !== null) return received;
      if (sent !== null) return sent;
      return 0;
    }
    if (midpoint === null) {
      if (received !== null) return received;
      if (sent !== null) return sent;
      return 0;
    }

    const rtt = Math.max(0, received - sent);
    const offset = midpoint - serverTime;
    const latest = samples.length ? Math.max(received, samples[samples.length - 1].at) : received;

    samples = samples.filter((sample) => latest - sample.at <= SAMPLE_WINDOW_MS);

    let best = bestSample();
    if (best && rtt <= best.rtt && Math.abs(offset - best.offset) > DISCONTINUITY_MS) {
      samples = [];
      best = null;
    }

    samples.push({ at: received, rtt, offset });
    if (samples.length > MAX_SAMPLES) {
      samples = samples.slice(samples.length - MAX_SAMPLES);
    }

    best = bestSample();
    const mapped = serverTime + best.offset;
    return Math.min(received, mapped);
  };
}

export function playbackCorrection({
  drift,
  rate,
  paused = false,
  starting = false,
  previousRate,
  canSeek = true,
}) {
  const nominal = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const value = Number.isFinite(drift) ? drift : 0;
  const magnitude = Math.abs(value);

  if (starting) {
    return { seek: magnitude > START_SEEK, playbackRate: nominal };
  }
  if (paused) {
    return { seek: magnitude > PAUSE_SEEK, playbackRate: nominal };
  }

  const wallDrift = value / nominal;
  const wallMagnitude = Math.abs(wallDrift);

  if (wallMagnitude > HARD_SEEK && canSeek) {
    return { seek: true, playbackRate: nominal };
  }

  const hasPrevious = Number.isFinite(previousRate) && previousRate !== 0;
  const previousAdjustment = !hasPrevious
    ? 0
    : previousRate > nominal * (1 + RATE_EPSILON)
      ? 1
      : previousRate < nominal * (1 - RATE_EPSILON)
        ? -1
        : 0;
  const adjustment = value > 0 ? -1 : value < 0 ? 1 : 0;
  const sameDirection = adjustment !== 0 && previousAdjustment === adjustment;

  if (wallMagnitude < LOW_DRIFT || (wallMagnitude < HYSTERESIS_DRIFT && !sameDirection)) {
    return { seek: false, playbackRate: nominal };
  }

  const relative = Math.min(MAX_ADJUST, wallMagnitude * ADJUST_GAIN);
  return { seek: false, playbackRate: nominal * (1 + adjustment * relative) };
}
