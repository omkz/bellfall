// Bellfall shared track model: deterministic daily tracks, placement rules,
// and replay codes. Pure TypeScript — identical on client and server.

export const TRACK_WIDTH = 100;
export const TRACK_HEIGHT = 40;
export const DOMINO_H = 6;
export const DOMINO_W = 0.8;
export const BALL_R = 1.2;
export const BELL_H = 4.6;
export const MAX_DOMINOES = 5;
export const MIN_SPACING = 1.2;
export const X_QUANTUM = 0.5;
export const STARTER_X = 4;
export const BELL_X = 96.5;

export type Platform = {
  x0: number;
  x1: number;
  /** Top surface height (y up). */
  y: number;
};

export type Placement = {
  x: number;
  /** Fall direction: 1 = right, -1 = left. */
  dir: 1 | -1;
};

export type Track = {
  day: string;
  name: string;
  platforms: Platform[];
  starterX: number;
  starterPlatform: number;
  ball: { x: number; platform: number };
  bell: { x: number; y: number; platform: number };
  /** Solver chain time × 1.5 — the efficiency par. */
  parTime: number;
  /** A solver-found 5-domino placement that rings the bell (solvability proof). */
  solution: Placement[];
};

// ---------------------------------------------------------------------------
// Deterministic RNG + day helpers (same family as Dawn Chorus)
// ---------------------------------------------------------------------------

const APP_SALT = 'bellfall-v1';

/** FNV-1a 32-bit hash. */
export const hashString = (input: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/** mulberry32 PRNG — deterministic per seed. */
export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const utcDayString = (date: Date): string => date.toISOString().slice(0, 10);

export const dayNumberOf = (day: string): number => {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
};

export const dayStringOf = (dayNumber: number): string =>
  new Date(dayNumber * 86400000).toISOString().slice(0, 10);

const NAME_ADJECTIVES = [
  'Ember',
  'Dusk',
  'Amber',
  'Velvet',
  'Copper',
  'Twilight',
  'Saffron',
  'Plum',
  'Lantern',
  'Marrow',
] as const;

const NAME_NOUNS = [
  'Steps',
  'Ledges',
  'Descent',
  'Crossing',
  'Terraces',
  'Cascade',
  'Causeway',
  'Fall',
  'Galleries',
  'Span',
] as const;

export const trackNameFor = (day: string): string => {
  const rng = mulberry32(hashString(`${APP_SALT}:name:${day}`));
  const adj = NAME_ADJECTIVES[Math.floor(rng() * NAME_ADJECTIVES.length)] ?? 'Ember';
  const noun = NAME_NOUNS[Math.floor(rng() * NAME_NOUNS.length)] ?? 'Steps';
  return `${adj} ${noun}`;
};

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Index of the platform a domino at x would stand on, or -1. */
export const platformIndexAt = (platforms: Platform[], x: number): number => {
  for (let i = 0; i < platforms.length; i++) {
    const p = platforms[i]!;
    if (x >= p.x0 + 0.6 && x <= p.x1 - 0.6) return i;
  }
  return -1;
};

export const platformYAt = (platforms: Platform[], x: number): number | null => {
  const i = platformIndexAt(platforms, x);
  return i < 0 ? null : platforms[i]!.y;
};

export const quantizeX = (x: number): number => Math.round(x / X_QUANTUM) * X_QUANTUM;

/** Is a single placement legal against a set of existing placements? */
export const placementLegal = (
  platforms: Platform[],
  ballX: number,
  existing: Placement[],
  candidate: Placement
): boolean => {
  if (platformIndexAt(platforms, candidate.x) < 0) return false;
  if (Math.abs(candidate.x - STARTER_X) < MIN_SPACING) return false;
  if (Math.abs(candidate.x - ballX) < 1.7) return false;
  if (candidate.x > BELL_X - 1.6) return false;
  for (const other of existing) {
    if (Math.abs(candidate.x - other.x) < MIN_SPACING) return false;
  }
  return true;
};

/** All legal quantized x positions on the track (for solver / random tests). */
export const legalXPositions = (platforms: Platform[]): number[] => {
  const xs: number[] = [];
  for (const p of platforms) {
    for (let x = Math.ceil((p.x0 + 0.6) / X_QUANTUM) * X_QUANTUM; x <= p.x1 - 0.6; x += X_QUANTUM) {
      xs.push(Math.round(x * 2) / 2);
    }
  }
  return xs;
};

// ---------------------------------------------------------------------------
// Raw layout generation (solvability is proven in solve.ts)
// ---------------------------------------------------------------------------

export type RawLayout = {
  platforms: Platform[];
  ball: { x: number; platform: number };
};

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Weekday difficulty bands: Monday is the friendliest daily of the week and
 * Sunday the cruelest, so the week has a rhythm players can feel (and the
 * Devpost copy can claim). Bands shape platform count, gap width and height
 * steps; the solver still proves every day solvable at score ≥850.
 */
export type DifficultyBand = {
  minPlatforms: number;
  maxPlatforms: number;
  gapScale: number;
  stepScale: number;
  /** Gentleness the generator starts from before escalating. */
  gentleStart: number;
};

export const difficultyForDay = (day: string): DifficultyBand => {
  const weekday = (dayNumberOf(day) + 4) % 7; // 0 = Sunday
  switch (weekday) {
    case 1: // Monday — gentle re-entry
      return { minPlatforms: 3, maxPlatforms: 4, gapScale: 0.85, stepScale: 0.8, gentleStart: 1 };
    case 2: // Tuesday
      return { minPlatforms: 3, maxPlatforms: 5, gapScale: 0.95, stepScale: 0.9, gentleStart: 0 };
    case 3: // Wednesday
      return { minPlatforms: 4, maxPlatforms: 5, gapScale: 1.0, stepScale: 1.0, gentleStart: 0 };
    case 4: // Thursday
      return { minPlatforms: 4, maxPlatforms: 5, gapScale: 1.05, stepScale: 1.05, gentleStart: 0 };
    case 5: // Friday
      return { minPlatforms: 4, maxPlatforms: 5, gapScale: 1.1, stepScale: 1.1, gentleStart: 0 };
    case 6: // Saturday
      return { minPlatforms: 5, maxPlatforms: 5, gapScale: 1.15, stepScale: 1.15, gentleStart: 0 };
    default: // Sunday — the cruel one
      return { minPlatforms: 5, maxPlatforms: 5, gapScale: 1.2, stepScale: 1.2, gentleStart: 0 };
  }
};

/**
 * One candidate layout from the rng stream. `gentle` shrinks gaps and height
 * steps — the generator escalates gentleness until the solver proves the day.
 */
export const generateLayout = (rng: () => number, gentle: number, band: DifficultyBand): RawLayout => {
  const count = band.minPlatforms + Math.floor(rng() * (band.maxPlatforms - band.minPlatforms + 1));
  const maxGap = (8 - gentle * 1.2) * band.gapScale;
  const maxStep = (5 - gentle * 0.8) * band.stepScale;

  const gaps: number[] = [];
  const widths: number[] = [];
  const steps: number[] = [];
  let used = 0;
  for (let i = 0; i < count - 1; i++) {
    // Height step first: a gap is only as wide as the drop (or a domino
    // bridge) can carry the chain across. Chains cannot climb: rises are
    // capped at +0.5 (a domino tip can still bridge those), drops do the
    // expressive work.
    const step = (rng() * 1.1 - 1) * maxStep;
    steps.push(step);
    const drop = Math.max(0, -step);
    const gapCap = Math.min(maxGap, 4.2 + drop * 1.3);
    const gap = 3 + rng() * Math.max(0.5, gapCap - 3);
    // Middle platforms run narrower than v1 (10–18 vs 12–18) so later
    // platforms start early enough to host the ball — that is what lets
    // the ball platform actually vary day to day.
    const width = i === 0 ? 16 + rng() * 6 : 10 + rng() * 8;
    gaps.push(gap);
    widths.push(width);
    used += gap + width;
  }
  const lastWidth = TRACK_WIDTH - used;
  if (lastWidth < 12) {
    // Rescale: shrink middle widths so the final platform fits.
    const excess = 12 - lastWidth;
    const shrinkable = widths.reduce((s, w) => s + Math.max(0, w - 10), 0);
    const factor = shrinkable > 0 ? Math.max(0, 1 - excess / shrinkable) : 0;
    for (let i = 0; i < widths.length; i++) {
      widths[i] = 10 + (widths[i]! - 10) * factor;
    }
  }

  const platforms: Platform[] = [];
  let x = 0;
  const y0 = 18 + rng() * 4;
  let y = y0;
  for (let i = 0; i < count; i++) {
    const width = i < widths.length ? widths[i]! : TRACK_WIDTH - x;
    platforms.push({ x0: x, x1: x + width, y });
    x += width;
    if (i < gaps.length) {
      x += gaps[i]!;
      y = clamp(y + steps[i]!, 8, Math.min(28, y0 + 3));
    }
  }

  // The ball must be reachable by the domino chain: five dominoes plus the
  // starter cover roughly 33 units, so the ball rests in the x∈[22,44] band
  // on a middle platform (never the starter's, never the bell's). The rng
  // picks among every eligible middle platform — v1 always took the first,
  // which put the ball on platform 1 every single day.
  const eligible: number[] = [];
  for (let i = 1; i < count - 1; i++) {
    const p = platforms[i]!;
    if (p.x1 >= 24 && p.x0 <= 44) eligible.push(i);
  }
  // Bias toward the latest eligible platform half the time: solver
  // acceptance already favors early balls, so an unbiased pick would
  // almost never survive on a later platform.
  const ballPlatform =
    eligible.length === 0
      ? 1
      : rng() < 0.5
        ? eligible[eligible.length - 1]!
        : eligible[Math.floor(rng() * eligible.length)]!;
  const bp = platforms[ballPlatform]!;
  const lo = Math.max(bp.x0 + 2, 22);
  const hi = Math.min(bp.x1 - 2, 44);
  const ballX = hi >= lo ? lo + rng() * (hi - lo) : (bp.x0 + bp.x1) / 2;
  return { platforms, ball: { x: Math.round(ballX * 2) / 2, platform: ballPlatform } };
};

/**
 * Hand-built fallback layouts, used only if randomized attempts all fail.
 * Five variants (rotated by day) so even the fallback cannot repeat the
 * same solution inside the anti-duplicate window.
 */
export const fallbackLayout = (variant: number): RawLayout => {
  const v = ((variant % 5) + 5) % 5;
  const drop = 2 + (v % 3);
  return {
    platforms: [
      { x0: 0, x1: 34, y: 20 },
      { x0: 37, x1: 68, y: 20 - drop },
      { x0: 71, x1: 100, y: 20 - drop * 2 },
    ],
    ball: { x: 27 + v * 1.5, platform: 0 },
  };
};

// ---------------------------------------------------------------------------
// Anti-duplicate signatures (generator v2): a day is rejected when its
// solver solution or its coarse layout shape matches any of the previous
// 45 days, so "yesterday's solution works again" cannot happen.
// ---------------------------------------------------------------------------

export const solutionSignature = (placements: Placement[]): string =>
  `sol:${[...placements]
    .sort((a, b) => a.x - b.x)
    .map((p) => `${p.x}${p.dir === 1 ? '>' : '<'}`)
    .join(',')}`;

export const layoutSignature = (layout: RawLayout): string => {
  const shape = layout.platforms
    .map((p) => `${Math.round(p.x1 - p.x0)}@${Math.round(p.y)}`)
    .join('|');
  return `lay:${shape}#ball${layout.ball.platform}:${Math.round(layout.ball.x / 2) * 2}`;
};

// ---------------------------------------------------------------------------
// Placement validation (server-authoritative input checking)
// ---------------------------------------------------------------------------

export const parsePlacements = (value: unknown): Placement[] | null => {
  if (!Array.isArray(value)) return null;
  const placements: Placement[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') return null;
    if (!('x' in entry) || !('dir' in entry)) return null;
    const x: unknown = Reflect.get(entry, 'x');
    const dir: unknown = Reflect.get(entry, 'dir');
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    if (dir !== 1 && dir !== -1) return null;
    placements.push({ x, dir });
  }
  return placements;
};

/** Returns an error message, or null when the placements are legal. */
export const validatePlacements = (track: Track, placements: Placement[]): string | null => {
  if (placements.length < 1 || placements.length > MAX_DOMINOES) {
    return `place between 1 and ${MAX_DOMINOES} dominoes`;
  }
  const seen: Placement[] = [];
  for (const p of placements) {
    if (Math.abs(p.x / X_QUANTUM - Math.round(p.x / X_QUANTUM)) > 1e-6) {
      return 'domino positions must snap to the half-unit grid';
    }
    if (!placementLegal(track.platforms, track.ball.x, seen, p)) {
      return 'a domino is off its platform or too close to another piece';
    }
    seen.push(p);
  }
  return null;
};

// ---------------------------------------------------------------------------
// Replay codes: BF-XXXX-XXXX-XXXX (Crockford base32, grouped for reading)
// Alphabet excludes I, L, O, U so codes survive being read aloud or retyped;
// decoding maps O->0 and I/L->1 and ignores dashes/spaces.
// Layout (48 bits): count (3) then five 9-bit slots (xq 8 bits + dir 1 bit),
// xq = round(x*2) in 0..200, dirBit 1 = right. 10 payload chars + 2 checksum.
// ---------------------------------------------------------------------------

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const codeChecksum = (payload: string): string => {
  let sum = 0;
  for (let i = 0; i < payload.length; i++) {
    sum = (sum + (BASE32.indexOf(payload[i]!) + 1) * (i + 7)) % 1024;
  }
  return BASE32[Math.floor(sum / 32)]! + BASE32[sum % 32]!;
};

export const encodeReplayCode = (placements: Placement[]): string => {
  const sorted = [...placements].sort((a, b) => a.x - b.x);
  let bits = BigInt(sorted.length) << 45n;
  sorted.forEach((p, i) => {
    const slot = BigInt(Math.round(p.x * 2) * 2 + (p.dir === 1 ? 1 : 0));
    bits |= slot << BigInt(36 - 9 * i);
  });
  let payload = '';
  let rest = bits;
  for (let i = 0; i < 10; i++) {
    payload = BASE32[Number(rest % 32n)]! + payload;
    rest = rest / 32n;
  }
  const full = payload + codeChecksum(payload);
  return `BF-${full.slice(0, 4)}-${full.slice(4, 8)}-${full.slice(8, 12)}`;
};

export const decodeReplayCode = (code: string): Placement[] | null => {
  const cleaned = code
    .trim()
    .toUpperCase()
    .replace(/^BF-?/, '')
    .replace(/[-\s]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!/^[0-9A-Z]{12}$/.test(cleaned)) return null;
  const payload = cleaned.slice(0, 10);
  if (codeChecksum(payload) !== cleaned.slice(10)) return null;

  let bits = 0n;
  for (const ch of payload) {
    const digit = BASE32.indexOf(ch);
    if (digit < 0) return null;
    bits = bits * 32n + BigInt(digit);
  }
  const count = Number(bits >> 45n);
  if (count < 1 || count > MAX_DOMINOES) return null;

  const placements: Placement[] = [];
  for (let i = 0; i < count; i++) {
    const slot = Number((bits >> BigInt(36 - 9 * i)) & 511n);
    const xq = Math.floor(slot / 2);
    if (xq < 0 || xq > 200) return null;
    placements.push({ x: xq / 2, dir: slot % 2 === 1 ? 1 : -1 });
  }
  return placements;
};

export const shareText = (trackName: string, total: number, code: string, streak: number): string =>
  `Bellfall · ${trackName} · ${total}/1000 · streak ${streak} · replay ${code}`;
