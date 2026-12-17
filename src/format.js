export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const pad = (n) => String(n).padStart(2, '0');

export function formatTime(seconds) {
  let s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  s %= 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatDuration(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 60) : 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

export function initials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export function findTrackIndex(tracks, position) {
  if (!tracks || !tracks.length) return -1;
  for (let i = tracks.length - 1; i >= 0; i -= 1) {
    if (position >= tracks[i].start) return i;
  }
  return 0;
}

export function findChapterIndex(chapters, position) {
  if (!chapters || !chapters.length) return -1;
  for (let i = chapters.length - 1; i >= 0; i -= 1) {
    if (position >= chapters[i].start) return i;
  }
  return 0;
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 5) return 'Good evening';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}
