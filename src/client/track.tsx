import type { PointerEvent as ReactPointerEvent } from 'react';
import type { BallState, DominoState } from '../shared/sim';
import { BALL_R, BELL_H, DOMINO_H, DOMINO_W, TRACK_HEIGHT, TRACK_WIDTH, type Placement } from '../shared/track';
import type { PublicTrack } from '../shared/api';

const COLORS = {
  skyTop: '#2a1a3e',
  skyBottom: '#5b2a4a',
  platform: '#b45a3c',
  platformTop: '#d97b52',
  platformSide: '#8a3f2a',
  domino: '#f7ead2',
  dominoEdge: '#8a6d4f',
  pip: '#3a2440',
  starter: '#e4572e',
  bell: '#f2b33d',
  bellDark: '#c98a1e',
  ball: '#7fd1c8',
  ghost: '#ffffff',
  arc: '#ffd98a',
  selected: '#ffd166',
} as const;

const sy = (y: number): number => TRACK_HEIGHT - y;

export type TrackViewProps = {
  track: PublicTrack;
  placements: Placement[];
  /** Live sim domino states (index 0 = starter); null renders all standing. */
  dominoStates: DominoState[] | null;
  ball: BallState | null;
  bellRung: boolean;
  selected: number | null;
  showArcs: boolean;
  ghostPlacements: Placement[] | null;
  /** Render the placed dominoes in ghost style (best-chain / replay watch). */
  dominoGhost?: boolean;
  heatmap: number[] | null;
  interactive: boolean;
  onPointerDown?: (x: number, y: number) => void;
  onPointerMove?: (x: number, y: number) => void;
  onPointerUp?: (x: number, y: number) => void;
  className?: string;
};

/** Convert a pointer event on the SVG into track coordinates (x 0..100, y up). */
const trackPointFromEvent = (
  event: { clientX: number; clientY: number },
  rect: DOMRect
): { x: number; y: number } => {
  const scale = Math.min(rect.width / TRACK_WIDTH, rect.height / TRACK_HEIGHT);
  const offsetX = (rect.width - TRACK_WIDTH * scale) / 2;
  const offsetY = (rect.height - TRACK_HEIGHT * scale) / 2;
  const x = (event.clientX - rect.left - offsetX) / scale;
  const ySvg = (event.clientY - rect.top - offsetY) / scale;
  return { x, y: TRACK_HEIGHT - ySvg };
};

const DominoShape = ({
  x,
  y,
  dir,
  theta,
  fill,
  ghost = false,
  selected = false,
}: {
  x: number;
  y: number;
  dir: 1 | -1;
  theta: number;
  fill: string;
  ghost?: boolean;
  selected?: boolean;
}) => {
  const deg = (theta * 180) / Math.PI;
  return (
    <g transform={`translate(${x} ${sy(y)}) rotate(${dir * deg})`} opacity={ghost ? 0.4 : 1}>
      <rect
        x={-DOMINO_W / 2}
        y={-DOMINO_H}
        width={DOMINO_W}
        height={DOMINO_H}
        rx={0.22}
        fill={fill}
        stroke={selected ? COLORS.selected : ghost ? COLORS.ghost : '#8a6d4f'}
        strokeWidth={selected ? 0.35 : 0.12}
        strokeDasharray={ghost ? '0.5 0.35' : undefined}
      />
      {!ghost && (
        <>
          <line x1={-DOMINO_W / 2 + 0.08} x2={DOMINO_W / 2 - 0.08} y1={-DOMINO_H / 2} y2={-DOMINO_H / 2} stroke={COLORS.pip} strokeWidth={0.09} />
          <circle cx={0} cy={-DOMINO_H + 1.1} r={0.17} fill={COLORS.pip} />
          <circle cx={0} cy={-1.1} r={0.17} fill={COLORS.pip} />
          <circle cx={0} cy={-DOMINO_H / 2 + 1.1} r={0.17} fill={COLORS.pip} />
        </>
      )}
      {/* Direction arrowhead at the top so fall direction reads at a glance. */}
      <path
        d={`M ${dir * 0.28} ${-DOMINO_H - 0.55} L ${-dir * 0.28} ${-DOMINO_H - 0.15} L ${-dir * 0.28} ${-DOMINO_H - 0.95} Z`}
        fill={ghost ? COLORS.ghost : COLORS.arc}
        opacity={ghost ? 0.7 : 0.95}
      />
    </g>
  );
};

const ReachArc = ({ x, y, dir }: { x: number; y: number; dir: 1 | -1 }) => {
  const topY = sy(y + DOMINO_H);
  const endX = x + dir * DOMINO_H;
  const endY = sy(y);
  const sweep = dir === 1 ? 1 : 0;
  return (
    <g opacity={0.55}>
      <path
        d={`M ${x} ${topY} A ${DOMINO_H} ${DOMINO_H} 0 0 ${sweep} ${endX} ${endY}`}
        fill="none"
        stroke={COLORS.arc}
        strokeWidth={0.22}
        strokeDasharray="0.7 0.5"
      />
      <circle cx={endX} cy={endY} r={0.3} fill={COLORS.arc} />
    </g>
  );
};

const BellShape = ({ x, y, rung }: { x: number; y: number; rung: boolean }) => (
  <g transform={`translate(${x} ${sy(y)})`}>
    {rung && (
      <>
        <circle cx={0} cy={-BELL_H / 2} r={3.4} fill="none" stroke={COLORS.bell} strokeWidth={0.3} opacity={0.7} className="bell-ring" />
        <circle cx={0} cy={-BELL_H / 2} r={2.2} fill="none" stroke={COLORS.bell} strokeWidth={0.3} opacity={0.9} className="bell-ring" />
      </>
    )}
    {/* Stand */}
    <rect x={-1.5} y={-BELL_H - 0.7} width={3} height={0.45} rx={0.2} fill={COLORS.platformSide} />
    <rect x={-1.3} y={-BELL_H - 0.7} width={0.35} height={BELL_H + 0.7} fill={COLORS.platformSide} />
    <rect x={0.95} y={-BELL_H - 0.7} width={0.35} height={BELL_H + 0.7} fill={COLORS.platformSide} />
    {/* Bell body */}
    <path
      d={`M -1.25 0 L -0.95 -2.6 Q -0.9 -3.9 0 -4.15 Q 0.9 -3.9 0.95 -2.6 L 1.25 0 Q 0 0.45 -1.25 0 Z`}
      fill={COLORS.bell}
      stroke={COLORS.bellDark}
      strokeWidth={0.14}
    />
    <circle cx={0} cy={0.25} r={0.34} fill={COLORS.bellDark} />
    <circle cx={0} cy={-4.35} r={0.28} fill={COLORS.bellDark} />
  </g>
);

export const TrackView = ({
  track,
  placements,
  dominoStates,
  ball,
  bellRung,
  selected,
  showArcs,
  ghostPlacements,
  dominoGhost = false,
  heatmap,
  interactive,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  className,
}: TrackViewProps) => {
  const ballPos = ball ?? {
    x: track.ball.x,
    y: track.platforms[track.ball.platform]!.y + BALL_R,
  };
  const heatMax = heatmap ? Math.max(1, ...heatmap) : 1;

  const handlePointer = (
    handler: ((x: number, y: number) => void) | undefined,
    event: ReactPointerEvent<SVGSVGElement>
  ): void => {
    if (!handler) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = trackPointFromEvent(event, rect);
    handler(point.x, point.y);
  };

  return (
    <svg
      viewBox={`0 0 ${TRACK_WIDTH} ${TRACK_HEIGHT}`}
      preserveAspectRatio="xMidYMid meet"
      className={className}
      role="img"
      aria-label={`Bellfall track ${track.name}: place five dominoes to ring the bell`}
      style={{ touchAction: interactive ? 'none' : 'auto' }}
      onPointerDown={(e) => handlePointer(onPointerDown, e)}
      onPointerMove={(e) => handlePointer(onPointerMove, e)}
      onPointerUp={(e) => handlePointer(onPointerUp, e)}
    >
      <defs>
        <linearGradient id="bf-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={COLORS.skyTop} />
          <stop offset="100%" stopColor={COLORS.skyBottom} />
        </linearGradient>
      </defs>
      <rect x={0} y={0} width={TRACK_WIDTH} height={TRACK_HEIGHT} fill="url(#bf-sky)" />
      {/* Low sun */}
      <circle cx={88} cy={sy(30)} r={4.2} fill="#f7b267" opacity={0.85} />
      <circle cx={88} cy={sy(30)} r={6.4} fill="#f7b267" opacity={0.18} />

      {/* Heatmap (result view): where today's players placed dominoes */}
      {heatmap &&
        heatmap.map((count, bin) => {
          if (count === 0) return null;
          const binX = bin * 2;
          const plat = track.platforms.find((p) => binX + 1 >= p.x0 && binX + 1 <= p.x1);
          if (!plat) return null;
          const h = 0.5 + (count / heatMax) * 2.2;
          return (
            <rect
              key={bin}
              x={binX}
              y={sy(plat.y + h)}
              width={2}
              height={h}
              fill="#ffd166"
              opacity={0.28}
            />
          );
        })}

      {/* Platforms */}
      {track.platforms.map((p, i) => (
        <g key={i}>
          <rect x={p.x0} y={sy(p.y)} width={p.x1 - p.x0} height={p.y} fill={COLORS.platformSide} opacity={0.55} />
          <rect x={p.x0} y={sy(p.y)} width={p.x1 - p.x0} height={1.6} fill={COLORS.platform} />
          <rect x={p.x0} y={sy(p.y)} width={p.x1 - p.x0} height={0.45} fill={COLORS.platformTop} />
        </g>
      ))}

      {/* Ghost chain (best-chain replay overlay) */}
      {ghostPlacements?.map((p, i) => {
        const plat = track.platforms.find((pl) => p.x >= pl.x0 + 0.6 && p.x <= pl.x1 - 0.6);
        if (!plat) return null;
        return <DominoShape key={`ghost-${i}`} x={p.x} y={plat.y} dir={p.dir} theta={0} fill={COLORS.ghost} ghost />;
      })}

      {/* Reach arcs while placing */}
      {showArcs &&
        placements.map((p, i) => {
          const plat = track.platforms.find((pl) => p.x >= pl.x0 + 0.6 && p.x <= pl.x1 - 0.6);
          if (!plat) return null;
          return <ReachArc key={`arc-${i}`} x={p.x} y={plat.y} dir={p.dir} />;
        })}

      {/* Starter domino */}
      {dominoStates ? (
        <DominoShape
          x={dominoStates[0]!.x}
          y={dominoStates[0]!.y}
          dir={dominoStates[0]!.dir}
          theta={dominoStates[0]!.theta}
          fill={COLORS.starter}
        />
      ) : (
        <DominoShape
          x={track.starterX}
          y={track.platforms[track.starterPlatform]!.y}
          dir={1}
          theta={0}
          fill={COLORS.starter}
        />
      )}

      {/* Placed dominoes */}
      {placements.map((p, i) => {
        const state = dominoStates?.[i + 1];
        const plat = track.platforms.find((pl) => p.x >= pl.x0 + 0.6 && p.x <= pl.x1 - 0.6);
        const y = state ? state.y : (plat?.y ?? 0);
        return (
          <DominoShape
            key={i}
            x={state ? state.x : p.x}
            y={y}
            dir={state ? state.dir : p.dir}
            theta={state ? state.theta : 0}
            fill={COLORS.domino}
            ghost={dominoGhost}
            selected={selected === i}
          />
        );
      })}

      {/* Ball */}
      <circle cx={ballPos.x} cy={sy(ballPos.y)} r={BALL_R} fill={COLORS.ball} stroke="#3d8f86" strokeWidth={0.16} />
      <circle cx={ballPos.x - 0.35} cy={sy(ballPos.y) - 0.35} r={0.32} fill="#ffffff" opacity={0.75} />

      {/* Bell */}
      <BellShape x={track.bell.x} y={track.bell.y} rung={bellRung} />
    </svg>
  );
};
