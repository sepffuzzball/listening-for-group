import { useId } from 'react';

/* Deterministic pseudo-random so the forest is identical on every render. */
function seeded(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const f = (n) => Math.round(n * 10) / 10;

function pine(x, by, h) {
  const w = h * 0.44;
  const pts = [
    [x, by - h],
    [x + w * 0.3, by - h * 0.66],
    [x + w * 0.15, by - h * 0.65],
    [x + w * 0.42, by - h * 0.36],
    [x + w * 0.2, by - h * 0.35],
    [x + w * 0.5, by - h * 0.07],
    [x + w * 0.07, by - h * 0.07],
    [x + w * 0.07, by],
    [x - w * 0.07, by],
    [x - w * 0.07, by - h * 0.07],
    [x - w * 0.5, by - h * 0.07],
    [x - w * 0.2, by - h * 0.35],
    [x - w * 0.42, by - h * 0.36],
    [x - w * 0.15, by - h * 0.65],
    [x - w * 0.3, by - h * 0.66],
  ];
  return `M${pts.map(([px, py]) => `${f(px)},${f(py)}`).join('L')}Z`;
}

/* Sunlit side of a pine - a thin sliver on the right edge. */
function pineLight(x, by, h) {
  const w = h * 0.44;
  return `M${f(x)},${f(by - h)}L${f(x + w * 0.3)},${f(by - h * 0.66)}L${f(x + w * 0.1)},${f(by - h * 0.62)}Z` +
    `M${f(x + w * 0.08)},${f(by - h * 0.6)}L${f(x + w * 0.42)},${f(by - h * 0.36)}L${f(x + w * 0.16)},${f(by - h * 0.32)}Z`;
}

function forestRow({ seed, from, to, minStep, maxStep, minH, maxH, baseline, wave = 0, skip }) {
  const r = seeded(seed);
  let d = '';
  let light = '';
  for (let x = from; x <= to; x += minStep + r() * (maxStep - minStep)) {
    if (skip && skip(x)) continue;
    const h = minH + r() * (maxH - minH);
    const by = baseline(x) + (r() - 0.5) * wave;
    d += pine(x, by, h);
    light += pineLight(x, by, h);
  }
  return { d, light };
}

const FAR = forestRow({
  seed: 11, from: -6, to: 530, minStep: 7, maxStep: 12, minH: 20, maxH: 36, wave: 6,
  baseline: (x) => 424 - 10 * Math.sin(x / 70),
});
const MID = forestRow({
  seed: 29, from: -10, to: 535, minStep: 12, maxStep: 19, minH: 42, maxH: 72, wave: 8,
  baseline: (x) => 466 - 12 * Math.cos(x / 90),
});
const NEAR = forestRow({
  seed: 53, from: -24, to: 548, minStep: 20, maxStep: 30, minH: 108, maxH: 172, wave: 10,
  baseline: () => 548,
  skip: (x) => x > 118 && x < 402,
});

const STARS = (() => {
  const r = seeded(7);
  return Array.from({ length: 46 }, () => ({
    x: f(r() * 520),
    y: f(r() * 170 + 6),
    r: f(0.5 + r() * 1.1),
    o: f(0.25 + r() * 0.55),
  }));
})();

const BIRDS = [
  [118, 150, 1.2], [140, 138, 0.9], [160, 156, 0.75], [96, 170, 0.7], [402, 188, 0.8], [422, 178, 0.6],
];

const TEXT_LEFT = [474, 484, 494, 504, 514, 524, 534, 544];
const TEXT_RIGHT = [510, 520, 530, 540];

export default function Illustration({ className, preserve = 'xMidYMid slice', title }) {
  const raw = useId();
  const id = (name) => `lfg${raw.replace(/[^a-zA-Z0-9_-]/g, '')}${name}`;
  const ref = (name) => `url(#${id(name)})`;

  return (
    <svg
      className={className}
      viewBox="0 0 520 600"
      preserveAspectRatio={preserve}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={id('sky')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#c98274" />
          <stop offset="0.2" stopColor="#e5a084" />
          <stop offset="0.42" stopColor="#f4b98b" />
          <stop offset="0.6" stopColor="#f8c88f" />
          <stop offset="0.75" stopColor="#fbd89c" />
        </linearGradient>
        <radialGradient id={id('glow')} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#fff3cf" stopOpacity="0.95" />
          <stop offset="0.35" stopColor="#ffe0a0" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffd38a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id('sun')} cx="0.45" cy="0.4" r="0.6">
          <stop offset="0" stopColor="#fffaf0" />
          <stop offset="0.7" stopColor="#ffe3a3" />
          <stop offset="1" stopColor="#fcc979" />
        </radialGradient>
        <linearGradient id={id('mist')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff2de" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff2de" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff2de" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id('farMtn')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9a882" />
          <stop offset="1" stopColor="#f2c39a" />
        </linearGradient>
        <linearGradient id={id('midMtn')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#cf7b56" />
          <stop offset="1" stopColor="#dc9468" />
        </linearGradient>
        <linearGradient id={id('ground')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d4232" />
          <stop offset="1" stopColor="#12301f" />
        </linearGradient>
        <linearGradient id={id('pageL')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fffaf0" />
          <stop offset="0.8" stopColor="#f8eedc" />
          <stop offset="1" stopColor="#e6d4b4" />
        </linearGradient>
        <linearGradient id={id('pageR')} x1="1" y1="0" x2="0" y2="0">
          <stop offset="0" stopColor="#fffaf0" />
          <stop offset="0.8" stopColor="#f7ecd8" />
          <stop offset="1" stopColor="#e3cfac" />
        </linearGradient>
        <radialGradient id={id('bookGlow')} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffe6b0" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ffe6b0" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id('band')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a463f" />
          <stop offset="1" stopColor="#1f2823" />
        </linearGradient>
        <linearGradient id={id('vignette')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5b2f2a" stopOpacity="0.18" />
          <stop offset="0.25" stopColor="#5b2f2a" stopOpacity="0" />
        </linearGradient>
        <filter id={id('grain')} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" result="n" />
          <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.35  0 0 0 0 0.22  0 0 0 0 0.12  0 0 0 0.55 0" />
        </filter>
        <filter id={id('soft')} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>

      {/* Sky */}
      <rect width="520" height="600" fill={ref('sky')} />
      <g fill="#fff8ea">
        {STARS.map((s, i) => (
          <circle key={i} cx={s.x} cy={s.y} r={s.r} opacity={s.o} />
        ))}
        <path d="M78 58l1.6 4.4 4.4 1.6-4.4 1.6L78 70l-1.6-4.4L72 64l4.4-1.6z" opacity="0.8" />
        <path d="M448 92l1.2 3.3 3.3 1.2-3.3 1.2-1.2 3.3-1.2-3.3-3.3-1.2 3.3-1.2z" opacity="0.7" />
      </g>

      {/* Sun */}
      <circle cx="350" cy="300" r="190" fill={ref('glow')} />
      <circle cx="350" cy="300" r="50" fill={ref('sun')} />
      <circle cx="350" cy="300" r="64" fill="none" stroke="#fff3d6" strokeOpacity="0.35" strokeWidth="1.2" />

      {/* Cloud wisps */}
      <g fill="#ffe9cc" opacity="0.6">
        <path d="M206 262c34-8 92-9 140-3 22 3 52 3 72-1-18 9-50 12-76 10-46-4-94-2-136-6z" />
        <path d="M30 214c30-6 72-6 104-1 14 2 30 2 42 0-10 6-30 8-46 7-34-2-66-2-100-6z" opacity="0.7" />
        <path d="M380 236c26-5 62-5 92 0 10 2 24 2 34 0-8 5-26 7-40 6-30-2-56-3-86-6z" opacity="0.8" />
      </g>

      {/* Birds */}
      <g fill="none" stroke="#6e3a33" strokeLinecap="round" strokeLinejoin="round" opacity="0.75">
        {BIRDS.map(([x, y, s], i) => (
          <path
            key={i}
            transform={`translate(${x} ${y}) scale(${s})`}
            strokeWidth={1.7 / s}
            d="M-9 0q4.5-5 9 0q4.5-5 9 0"
          />
        ))}
      </g>

      {/* Far mountains */}
      <path
        d="M0 336L36 306 62 318 104 276 132 296 168 258 214 304 244 290 286 322 318 304 352 318 394 262 428 290 452 276 488 300 520 286V600H0Z"
        fill={ref('farMtn')}
      />
      <path
        d="M168 258l-12 18 6 2 6-6 6 8 8-4zM394 262l-10 16 6 1 5-5 7 7 7-3zM104 276l-8 12 5 1 4-4 5 5 5-2z"
        fill="#fbe0c2"
        opacity="0.7"
      />
      <path
        d="M168 258L214 304 196 340 176 300zM394 262L428 290 412 330 398 294zM104 276L132 296 122 330 108 300z"
        fill="#d9906b"
        opacity="0.45"
      />
      <rect x="0" y="292" width="520" height="70" fill={ref('mist')} />

      {/* Mid terracotta range */}
      <path
        d="M0 372L48 330 84 350 140 296 186 342 226 324 270 360 316 336 358 356 406 306 452 348 488 330 520 344V600H0Z"
        fill={ref('midMtn')}
      />
      <path
        d="M140 296L186 342 168 392 146 344zM406 306L452 348 436 396 412 352zM48 330L84 350 72 390 52 354zM316 336L358 356 344 394 322 360z"
        fill="#b35f3e"
        opacity="0.55"
      />
      <path d="M140 296l-14 16 7 1 7-5 6 6zM406 306l-13 15 7 1 6-5 6 6z" fill="#f2b48b" opacity="0.6" />

      {/* Rust ridge */}
      <path d="M0 404C56 382 104 386 152 396S256 368 318 384 430 372 520 392V600H0Z" fill="#a65236" />
      <path d="M0 404C56 382 104 386 152 396S256 368 318 384 430 372 520 392" fill="none" stroke="#e7a37c" strokeOpacity="0.4" strokeWidth="1.2" />
      <rect x="0" y="376" width="520" height="50" fill={ref('mist')} opacity="0.7" />

      {/* Far pines */}
      <path d="M0 426C80 410 170 418 260 420S440 408 520 418V600H0Z" fill="#4b7258" />
      <path d={FAR.d} fill="#4b7258" />
      <path d={FAR.light} fill="#7fa07a" opacity="0.45" />

      <rect x="0" y="430" width="520" height="40" fill={ref('mist')} opacity="0.55" />

      {/* Mid pines */}
      <path d="M0 470C90 452 190 462 270 464S430 452 520 462V600H0Z" fill="#2e5a45" />
      <path d={MID.d} fill="#2e5a45" />
      <path d={MID.light} fill="#6c8f68" opacity="0.4" />

      {/* Foreground ground + tall pines */}
      <path d="M0 520C120 496 220 500 260 502S420 494 520 516V600H0Z" fill={ref('ground')} />
      <path d={NEAR.d} fill="#173a2a" />
      <path d={NEAR.light} fill="#3f6a50" opacity="0.5" />

      {/* Warm glow behind the book */}
      <ellipse cx="260" cy="520" rx="230" ry="90" fill={ref('bookGlow')} />

      {/* Book shadow */}
      <ellipse cx="260" cy="588" rx="224" ry="16" fill="#0b1f15" opacity="0.45" filter={ref('soft')} />

      {/* Book cover */}
      <path
        d="M50 472C134 452 214 460 260 486 306 460 386 452 470 472L478 578C392 562 306 568 260 594 214 568 128 562 42 578Z"
        fill="#2a4d3c"
      />
      <path
        d="M42 578C128 562 214 568 260 594 306 568 392 562 478 578"
        fill="none"
        stroke="#183327"
        strokeWidth="2"
      />
      {/* Page stack */}
      <path
        d="M58 464C138 446 216 454 260 478 304 454 382 446 462 464L468 568C386 554 304 560 260 584 216 560 134 554 52 568Z"
        fill="#e8d7b8"
      />
      <g fill="none" stroke="#cdb690" strokeWidth="1" opacity="0.9">
        <path d="M56 562C136 548 216 554 260 578 304 554 384 548 464 562" />
        <path d="M54 565C134 551 216 557 260 581 304 557 386 551 466 565" />
      </g>
      {/* Open pages */}
      <path d="M260 472C218 448 142 440 66 454L60 558C138 546 216 552 260 574Z" fill={ref('pageL')} />
      <path d="M260 472C302 448 378 440 454 454L460 558C382 546 304 552 260 574Z" fill={ref('pageR')} />
      <path d="M260 472V574" stroke="#c7ab80" strokeWidth="1.4" />
      <path d="M252 474C256 500 256 548 252 570" stroke="#e2cda8" strokeWidth="6" opacity="0.5" fill="none" />

      {/* Left page text */}
      <g fill="none" stroke="#b8a382" strokeWidth="2.2" strokeLinecap="round" opacity="0.55">
        {TEXT_LEFT.map((y, i) => (
          <path key={y} d={`M${i === 0 ? 104 : 86} ${y - 6}Q160 ${y - 14} ${i === TEXT_LEFT.length - 1 ? 180 : 236} ${y + 4}`} />
        ))}
      </g>
      {/* Drop cap block */}
      <rect x="86" y="462" width="12" height="12" rx="2" fill="#c06a43" opacity="0.75" />

      {/* Right page vignette: tiny sun over hills */}
      <g transform="translate(356 484)" opacity="0.85">
        <circle cx="0" cy="0" r="9" fill="none" stroke="#c06a43" strokeWidth="1.6" />
        <path d="M-40 16L-22 2-12 10 2-6 18 10 28 4 42 16" fill="none" stroke="#2f5d48" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      </g>
      <g fill="none" stroke="#b8a382" strokeWidth="2.2" strokeLinecap="round" opacity="0.55">
        {TEXT_RIGHT.map((y, i) => (
          <path key={y} d={`M284 ${y + 4}Q360 ${y - 12} ${i === TEXT_RIGHT.length - 1 ? 380 : 434} ${y - 6}`} />
        ))}
      </g>

      {/* Headphones */}
      <g>
        <ellipse cx="150" cy="540" rx="34" ry="8" fill="#5d4426" opacity="0.22" />
        <ellipse cx="370" cy="540" rx="34" ry="8" fill="#5d4426" opacity="0.22" />

        {/* Sound arcs */}
        <g fill="none" stroke="#fff1c9" strokeLinecap="round" opacity="0.85">
          <path d="M102 476q-12 22 0 44" strokeWidth="2" />
          <path d="M90 466q-18 32 0 64" strokeWidth="1.6" opacity="0.6" />
          <path d="M418 476q12 22 0 44" strokeWidth="2" />
          <path d="M430 466q18 32 0 64" strokeWidth="1.6" opacity="0.6" />
        </g>

        <path d="M150 500C146 396 374 396 370 500" fill="none" stroke={ref('band')} strokeWidth="11" strokeLinecap="round" />
        <path d="M156 470C170 414 350 414 364 470" fill="none" stroke="#6f7f74" strokeWidth="1.6" opacity="0.6" strokeLinecap="round" />
        <path d="M206 428C238 414 282 414 314 428" fill="none" stroke="#b9603b" strokeWidth="14" strokeLinecap="round" />
        <path d="M212 424C240 414 280 414 308 424" fill="none" stroke="#dd8a5f" strokeWidth="2" strokeLinecap="round" opacity="0.8" />

        {/* Left cup */}
        <g transform="translate(150 512) rotate(-10)">
          <rect x="-6" y="-26" width="12" height="16" rx="3" fill="#5a665e" />
          <rect x="-24" y="-18" width="48" height="58" rx="22" fill="#26302a" />
          <rect x="-20" y="-14" width="40" height="50" rx="18" fill="#2f3b34" />
          <rect x="6" y="-10" width="14" height="42" rx="7" fill="#c06a43" />
          <rect x="9" y="-6" width="5" height="32" rx="2.5" fill="#df9468" opacity="0.7" />
          <circle cx="-6" cy="11" r="7" fill="none" stroke="#e3aa4e" strokeWidth="1.8" />
        </g>
        {/* Right cup */}
        <g transform="translate(370 512) rotate(10)">
          <rect x="-6" y="-26" width="12" height="16" rx="3" fill="#5a665e" />
          <rect x="-24" y="-18" width="48" height="58" rx="22" fill="#26302a" />
          <rect x="-20" y="-14" width="40" height="50" rx="18" fill="#2f3b34" />
          <rect x="-20" y="-10" width="14" height="42" rx="7" fill="#c06a43" />
          <rect x="-16" y="-6" width="5" height="32" rx="2.5" fill="#df9468" opacity="0.7" />
          <circle cx="6" cy="11" r="7" fill="none" stroke="#e3aa4e" strokeWidth="1.8" />
        </g>
      </g>

      {/* Texture + vignette */}
      <rect width="520" height="600" fill={ref('vignette')} />
      <rect width="520" height="600" filter={ref('grain')} opacity="0.35" style={{ mixBlendMode: 'multiply' }} />
    </svg>
  );
}
