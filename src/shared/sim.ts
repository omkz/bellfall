// Bellfall deterministic chain-reaction simulation + scoring.
// Fixed timestep dt=1/240, state quantized to 1e-4 each tick so the client
// animation and the server's authoritative re-run agree exactly.

import {
  BALL_R,
  BELL_H,
  DOMINO_H,
  platformIndexAt,
  type Placement,
  type Track,
} from './track';

export const DT = 1 / 240;
export const SIM_CAP_SECONDS = 20;
const GRAVITY = 30;
/** Pendulum coefficient for a rod pivoting about its base: alpha = (3g/2H)·sin(θ). */
const PENDULUM_K = (3 * GRAVITY) / (2 * DOMINO_H);
const ROLL_FRICTION = 0.35;
const BALL_STRIKE_KEEP = 0.8;

export type SimEventType = 'trigger' | 'land' | 'ballStrike' | 'ballLand' | 'bell';

export type SimEvent = {
  t: number;
  type: SimEventType;
  /** Domino index (0 = starter, 1..n = placements) when relevant. */
  index: number;
};

export type DominoState = {
  x: number;
  y: number;
  dir: 1 | -1;
  theta: number;
  omega: number;
  state: 'standing' | 'falling' | 'fallen';
  isStarter: boolean;
  struckBall: boolean;
  struckBell: boolean;
};

export type BallState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  mode: 'rest' | 'roll' | 'air' | 'dead';
  platform: number;
};

export type SimResult = {
  events: SimEvent[];
  duration: number;
  bellRung: boolean;
  bellTime: number | null;
  /** 240–300 when rung (300 for a ball strike), else 0. */
  bellQuality: number;
  maxReachX: number;
  fallenCount: number;
  participatedCount: number;
  chainTime: number;
  dominoes: DominoState[];
  ball: BallState;
};

export type ScoreBreakdown = {
  reach: number;
  bell: number;
  chain: number;
  efficiency: number;
  total: number;
};

const q = (v: number): number => Math.round(v * 10000) / 10000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const tipOf = (d: DominoState): { x: number; y: number } => ({
  x: d.x + d.dir * DOMINO_H * Math.sin(d.theta),
  y: d.y + DOMINO_H * Math.cos(d.theta),
});

const distPointToSegment = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
};

export type SimStepper = {
  /** Advance one tick; returns events fired this tick. */
  step: () => SimEvent[];
  readonly time: number;
  readonly done: boolean;
  snapshot: () => { dominoes: DominoState[]; ball: BallState; bellRung: boolean };
  result: () => SimResult;
};

export const createSim = (track: Track, placements: Placement[]): SimStepper => {
  const starterY = track.platforms[track.starterPlatform]!.y;
  const dominoes: DominoState[] = [
    {
      x: track.starterX,
      y: starterY,
      dir: 1,
      theta: 0,
      omega: 0,
      state: 'standing',
      isStarter: true,
      struckBall: false,
      struckBell: false,
    },
    ...placements.map((p) => ({
      x: p.x,
      y: track.platforms[platformIndexAt(track.platforms, p.x)]!.y,
      dir: p.dir,
      theta: 0,
      omega: 0,
      state: 'standing' as const,
      isStarter: false,
      struckBall: false,
      struckBell: false,
    })),
  ];

  const ball: BallState = {
    x: track.ball.x,
    y: track.platforms[track.ball.platform]!.y + BALL_R,
    vx: 0,
    vy: 0,
    mode: 'rest',
    platform: track.ball.platform,
  };

  let time = 0;
  let done = false;
  let bellRung = false;
  let bellTime: number | null = null;
  let bellQuality = 0;
  let maxReachX = track.starterX;
  let lastActivity = 0;
  let quietTicks = 0;
  const events: SimEvent[] = [];

  const trigger = (index: number, tickEvents: SimEvent[]): void => {
    const d = dominoes[index]!;
    if (d.state !== 'standing') return;
    d.state = 'falling';
    d.theta = 0.03;
    d.omega = 0.6;
    lastActivity = time;
    tickEvents.push({ t: time, type: 'trigger', index });
  };

  const ringBell = (quality: number, byIndex: number, tickEvents: SimEvent[]): void => {
    if (bellRung) return;
    bellRung = true;
    bellTime = time;
    bellQuality = quality;
    lastActivity = time;
    if (byIndex >= 0) dominoes[byIndex]!.struckBell = true;
    tickEvents.push({ t: time, type: 'bell', index: byIndex });
  };

  const step = (): SimEvent[] => {
    if (done) return [];
    const tickEvents: SimEvent[] = [];
    time = q(time + DT);

    // The starter is pushed at t≈0.1s.
    if (time >= 0.1 && dominoes[0]!.state === 'standing') trigger(0, tickEvents);

    // --- Domino rotation -------------------------------------------------
    for (let i = 0; i < dominoes.length; i++) {
      const d = dominoes[i]!;
      if (d.state !== 'falling') continue;
      const alpha = PENDULUM_K * Math.sin(d.theta + 0.06);
      d.omega = q(d.omega + alpha * DT);
      d.theta = q(d.theta + d.omega * DT);
      if (d.theta >= Math.PI / 2) {
        d.theta = Math.PI / 2;
        d.omega = 0;
        d.state = 'fallen';
        lastActivity = time;
        tickEvents.push({ t: time, type: 'land', index: i });
      }
    }

    // --- Falling domino interactions --------------------------------------
    for (let i = 0; i < dominoes.length; i++) {
      const a = dominoes[i]!;
      if (a.state !== 'falling' || a.theta < 0.12) continue;
      const tip = tipOf(a);
      const base = { x: a.x, y: a.y + 0.3 };
      const tipSpeed = a.omega * DOMINO_H;

      // Trigger standing dominoes.
      for (let j = 0; j < dominoes.length; j++) {
        if (j === i) continue;
        const b = dominoes[j]!;
        if (b.state !== 'standing') continue;
        const dist = distPointToSegment(b.x, b.y + DOMINO_H * 0.65, base.x, base.y, tip.x, tip.y);
        if (dist < 1.6) trigger(j, tickEvents);
      }

      // Strike the ball (only once the fall has real momentum behind it).
      if (ball.mode !== 'dead' && !a.struckBall && a.theta > 0.3) {
        const dist = distPointToSegment(ball.x, ball.y, base.x, base.y, tip.x, tip.y);
        if (dist < BALL_R + 0.9) {
          a.struckBall = true;
          lastActivity = time;
          const boost = clamp(tipSpeed * 0.85, 10, 17);
          ball.vx = q(a.dir * Math.max(Math.abs(ball.vx), boost));
          if (ball.mode === 'rest') ball.mode = 'roll';
          tickEvents.push({ t: time, type: 'ballStrike', index: i });
        }
      }

      // Strike the bell with the tip.
      if (!bellRung) {
        const bell = track.bell;
        const inZone =
          tip.y <= bell.y + BELL_H + 0.4 &&
          tip.y >= bell.y - 0.3 &&
          (a.dir === 1 ? tip.x >= bell.x - 0.5 : tip.x <= bell.x + 0.5);
        if (inZone) {
          const quality = Math.round(240 + 60 * clamp((tipSpeed - 6) / 10, 0, 1));
          ringBell(quality, i, tickEvents);
        }
      }
    }

    // --- Ball motion --------------------------------------------------------
    if (ball.mode === 'roll') {
      ball.x = q(ball.x + ball.vx * DT);
      if (ball.vx !== 0) {
        const decel = ROLL_FRICTION * DT;
        ball.vx = q(Math.abs(ball.vx) <= decel ? 0 : ball.vx - Math.sign(ball.vx) * decel);
        lastActivity = time;
      }
      const plat = track.platforms[ball.platform]!;
      if (ball.x > plat.x1 + 0.1 || ball.x < plat.x0 - 0.1) {
        ball.mode = 'air';
        ball.vy = 0;
      }
    } else if (ball.mode === 'air') {
      const prevX = ball.x;
      const prevY = ball.y;
      ball.vy = q(ball.vy - GRAVITY * DT);
      ball.x = q(ball.x + ball.vx * DT);
      ball.y = q(ball.y + ball.vy * DT);
      lastActivity = time;
      let landed = false;
      for (let i = 0; i < track.platforms.length; i++) {
        const plat = track.platforms[i]!;
        const inRange = ball.x >= plat.x0 && ball.x <= plat.x1;
        // Landing: the ball crosses the platform's top plane from above, or
        // enters the platform's x-range within a shallow band below the top
        // (it slipped past the edge mid-fall but is still catchable).
        const crossedTop = prevY - BALL_R >= plat.y - 0.001 && ball.y - BALL_R <= plat.y;
        const shallowEntry = ball.y - BALL_R <= plat.y && ball.y - BALL_R >= plat.y - 3.0;
        if (inRange && ball.vy <= 0 && (crossedTop || shallowEntry)) {
          ball.y = plat.y + BALL_R;
          ball.vy = 0;
          ball.vx = q(ball.vx * 0.96);
          ball.mode = 'roll';
          ball.platform = i;
          landed = true;
          tickEvents.push({ t: time, type: 'ballLand', index: -1 });
          break;
        }
        // Side impact: the ball reaches the platform's face well below its top.
        if (prevX < plat.x0 && ball.x >= plat.x0 && ball.y - BALL_R < plat.y - 3.0) {
          ball.x = plat.x0 - BALL_R;
          ball.vx = q(-ball.vx * 0.4);
        } else if (prevX > plat.x1 && ball.x <= plat.x1 && ball.y - BALL_R < plat.y - 3.0) {
          ball.x = plat.x1 + BALL_R;
          ball.vx = q(-ball.vx * 0.4);
        }
      }
      if (!landed && ball.y < -6) {
        ball.mode = 'dead';
        lastActivity = time;
      }
    }

    // Ball strikes dominoes / bell.
    if (ball.mode === 'roll' || ball.mode === 'air') {
      for (let j = 1; j < dominoes.length; j++) {
        const b = dominoes[j]!;
        if (b.state !== 'standing') continue;
        if (
          Math.abs(ball.x - b.x) < BALL_R + 0.55 &&
          ball.y - BALL_R < b.y + DOMINO_H * 0.95 &&
          ball.y + BALL_R > b.y + 0.2 &&
          (Math.abs(ball.vx) > 0.5 || ball.vy < -1)
        ) {
          trigger(j, tickEvents);
          ball.vx = q(ball.vx * BALL_STRIKE_KEEP);
        }
      }
      if (!bellRung) {
        const bell = track.bell;
        if (ball.x + BALL_R >= bell.x - 0.3 && ball.y < bell.y + BELL_H + 0.4 && ball.y > bell.y - 1) {
          ringBell(300, -1, tickEvents);
          ball.vx = q(ball.vx * 0.3);
        }
      }
    }

    // --- Reach + termination ------------------------------------------------
    for (const d of dominoes) {
      if (d.state === 'standing') continue;
      const tip = tipOf(d);
      if (tip.x > maxReachX) maxReachX = tip.x;
    }
    if (ball.mode !== 'dead' && ball.mode !== 'rest' && ball.x > maxReachX) maxReachX = ball.x;

    const anyFalling = dominoes.some((d) => d.state === 'falling');
    const ballMoving = ball.mode === 'air' || (ball.mode === 'roll' && ball.vx !== 0);
    if (!anyFalling && !ballMoving && time > 0.5) {
      quietTicks += 1;
      if (quietTicks > 120) done = true; // 0.5s of stillness
    } else {
      quietTicks = 0;
    }
    if (bellRung && bellTime !== null && time > bellTime + 2.5 && !anyFalling) done = true;
    if (time >= SIM_CAP_SECONDS) done = true;

    events.push(...tickEvents);
    return tickEvents;
  };

  const result = (): SimResult => {
    const placed = dominoes.slice(1);
    const fallenCount = placed.filter((d) => d.state === 'fallen').length;
    const participatedCount = placed.filter(
      (d) => d.state === 'fallen' || d.struckBall || d.struckBell
    ).length;
    return {
      events,
      duration: time,
      bellRung,
      bellTime,
      bellQuality,
      maxReachX,
      fallenCount,
      participatedCount,
      chainTime: bellTime ?? lastActivity,
      dominoes,
      ball,
    };
  };

  return {
    step,
    get time() {
      return time;
    },
    get done() {
      return done;
    },
    snapshot: () => ({ dominoes, ball, bellRung }),
    result,
  };
};

export const runSim = (track: Track, placements: Placement[]): SimResult => {
  const sim = createSim(track, placements);
  while (!sim.done) sim.step();
  return sim.result();
};

/**
 * Score a completed run. Reach 400 · Bell 300 · Chain 200 · Efficiency 100.
 * Efficiency = participation × bell factor × time factor; it reaches the full
 * 100 only when every placed domino participated, the bell rang, and the
 * chain beat par time.
 */
export const scoreRun = (track: Track, placements: Placement[], run: SimResult): ScoreBreakdown => {
  const placed = Math.max(1, placements.length);
  const reachFrac = clamp(
    (run.maxReachX - track.starterX) / (track.bell.x - track.starterX),
    0,
    1
  );
  // Softened curve: early progress is worth real points (a chain that dies
  // halfway still travelled), while the last stretch keeps its premium.
  const reach = Math.round(400 * Math.pow(reachFrac, 0.4));
  const bell = run.bellRung ? run.bellQuality : 0;
  const chain = Math.round((200 * run.fallenCount) / placed);
  const participation = run.participatedCount / placed;
  const bellFactor = run.bellRung ? 1 : 0.4;
  const timeFactor =
    run.chainTime <= track.parTime ? 1 : Math.max(0.5, track.parTime / run.chainTime);
  const efficiency = Math.round(100 * participation * bellFactor * timeFactor);
  return { reach, bell, chain, efficiency, total: reach + bell + chain + efficiency };
};

export const scorePlacements = (track: Track, placements: Placement[]): ScoreBreakdown =>
  scoreRun(track, placements, runSim(track, placements));
