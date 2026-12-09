import './index.css';

import { canRunAsUser } from '@devvit/web/client';
import { StrictMode, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { MAX_DOMINOES, platformIndexAt, shareText } from '../shared/track';
import { useGame } from './hooks/useGame';
import { TrackView } from './track';

const SpeakerIcon = ({ muted }: { muted: boolean }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
    {muted ? (
      <path d="M16 9l6 6M22 9l-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    ) : (
      <path d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    )}
  </svg>
);

const ScoreBar = ({ label, value, max, color }: { label: string; value: number; max: number; color: string }) => {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const t = window.setTimeout(() => setWidth((value / max) * 100), 60);
    return () => window.clearTimeout(t);
  }, [value, max]);
  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-xs font-semibold text-gray-700 dark:text-gray-200">{label}</span>
      <div className="h-3 flex-1 overflow-hidden rounded-full bg-gray-200 dark:bg-white/10">
        <div className="score-bar h-full rounded-full" style={{ width: `${width}%`, backgroundColor: color }} />
      </div>
      <span className="w-14 shrink-0 text-right text-xs font-bold text-gray-800 dark:text-gray-100">
        {value}/{max}
      </span>
    </div>
  );
};

const ErrorNote = ({ error }: { error: string | null }) =>
  error ? (
    <p className="rounded-xl bg-red-50 px-3 py-2 text-center text-xs font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-300">
      {error}
    </p>
  ) : null;

export const App = () => {
  const game = useGame();
  const [replayInput, setReplayInput] = useState('');
  const [shareState, setShareState] = useState<'idle' | 'posting' | 'posted' | 'copied'>('idle');
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [showCoach, setShowCoach] = useState(() => {
    try {
      return localStorage.getItem('bellfall:howto-seen') !== '1';
    } catch {
      return true;
    }
  });
  const dragRef = useRef<{ index: number; startX: number; startT: number; moved: boolean; placed: boolean } | null>(null);

  const result = game.result;
  const histogramMax = Math.max(1, ...game.histogram);
  const bestChain = game.community?.topChains[0] ?? null;
  const watching = game.phase === 'animating' && (game.animKind === 'ghost' || game.animKind === 'replay');

  const dismissCoach = (): void => {
    setShowCoach(false);
    try {
      localStorage.setItem('bellfall:howto-seen', '1');
    } catch {
      // Best effort.
    }
  };

  const hitDomino = (x: number, y: number): number | null => {
    for (let i = game.placements.length - 1; i >= 0; i--) {
      const p = game.placements[i]!;
      const platIdx = platformIndexAt(game.track.platforms, p.x);
      if (platIdx < 0) continue;
      const platY = game.track.platforms[platIdx]!.y;
      if (Math.abs(x - p.x) < 2.4 && y >= platY - 1.5 && y <= platY + 7.5) return i;
    }
    return null;
  };

  const onPointerDown = (x: number, y: number): void => {
    if (game.phase !== 'place') return;
    const hit = hitDomino(x, y);
    if (hit !== null) {
      game.selectDomino(hit);
      dragRef.current = { index: hit, startX: x, startT: performance.now(), moved: false, placed: false };
      return;
    }
    const placedIndex = game.placeAt(x, y);
    if (placedIndex !== null) {
      dragRef.current = { index: placedIndex, startX: x, startT: performance.now(), moved: false, placed: true };
    } else {
      game.selectDomino(null);
    }
  };

  const onPointerMove = (x: number): void => {
    const drag = dragRef.current;
    if (!drag || game.phase !== 'place') return;
    if (Math.abs(x - drag.startX) > 0.4) drag.moved = true;
    if (drag.moved) game.moveDomino(drag.index, x);
  };

  const onPointerUp = (): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || game.phase !== 'place') return;
    // A short tap on an existing domino flips its fall direction.
    if (!drag.moved && !drag.placed && performance.now() - drag.startT < 350) {
      game.flipDomino(drag.index);
    }
  };

  const shareTextForResult = (): string =>
    result ? `🔔 ${shareText(game.track.name, result.score.total, result.replayCode, result.streak)}` : '';

  const copyShareText = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(shareTextForResult());
      setShareState('copied');
    } catch {
      setShareState('idle');
    }
  };

  const postShareText = async (event: ReactMouseEvent<HTMLButtonElement>): Promise<void> => {
    if (game.localMode) {
      await copyShareText();
      return;
    }
    setShareState('posting');
    setShareNote(null);
    // Reddit shows the "post as you" consent prompt only from a trusted
    // gesture, so gate the share here before the server call. Denied,
    // revoked, or unavailable → fall back to clipboard sharing.
    const allowed = await canRunAsUser(event.nativeEvent).catch((): boolean => false);
    if (!allowed) {
      setShareState('idle');
      setShareNote('Posting as you needs your permission on Reddit — copy the code above and paste it in the comments.');
      await copyShareText();
      return;
    }
    try {
      const res = await fetch('/api/share-comment', { method: 'POST' });
      const data: { alreadyShared?: boolean } = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('share failed');
      setShareState('posted');
      void data;
    } catch {
      setShareState('idle');
      setShareNote('Could not post the comment — copy the code above and paste it in the comments.');
      await copyShareText();
    }
  };

  const hint =
    game.phase === 'place' && game.hint
      ? 'Tap the glowing ghost domino to place it there.'
      : game.phase === 'animating'
      ? watching
        ? `Watching: ${game.watchLabel}`
        : 'The chain is falling…'
      : game.placements.length === 0
        ? `${game.practice ? 'Practice — ' : ''}Step 1 of 3 — Tap a platform to place a domino. Dashed arcs show each domino's reach.`
        : `${game.practice ? 'Practice — ' : ''}Step 2 of 3 — ${game.placements.length} of ${MAX_DOMINOES} placed. Tap a domino to flip it, drag to move it. Step 3 — Press Topple! anytime.${!game.practice && game.result ? ` Best so far: ${game.result.score.total}.` : ''}`;

  return (
    <div className="flex h-full flex-col bg-[#f7ead2] text-gray-900 dark:bg-[#1d1029] dark:text-gray-100">
      <div className="mx-auto flex h-full w-full max-w-[560px] flex-col gap-2 px-3 py-2">
        {/* Header */}
        <header className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate text-base font-extrabold leading-tight">
              Bellfall <span className="font-semibold text-gray-500 dark:text-gray-400">· {game.track.name}</span>
            </h1>
            <p className="text-[11px] leading-tight text-gray-600 dark:text-gray-300">
              {game.playerCount > 0 ? `${game.playerCount} topplers today` : 'Ring today’s bell with 5 dominoes'}
              {game.streak > 0 ? ` · Streak ${game.streak}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={game.toggleMute}
            aria-label={game.muted ? 'Unmute' : 'Mute'}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/80 text-gray-700 shadow-sm dark:bg-white/10 dark:text-gray-200"
          >
            <SpeakerIcon muted={game.muted} />
          </button>
        </header>

        {/* Coach card (first visit) */}
        {showCoach && game.phase === 'place' && (
          <div className="rounded-2xl bg-[#2a1a3e] px-3 py-2.5 text-[#f7ead2] shadow-sm">
            <p className="text-sm font-bold">Ring today’s bell in 30 seconds</p>
            <p className="mt-0.5 text-[13px] leading-snug">
              Goal: chain five dominoes across today’s track and ring the bell. Everyone in this
              subreddit topples the same track — the best chain leads the day.
            </p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-[13px] leading-snug">
              <li>Tap platforms to place 5 dominoes. Dashed arcs show how far each one reaches.</li>
              <li>Tap a domino to flip its fall direction. Use the ball to cross gaps.</li>
              <li>Press Topple! and watch the chain reaction.</li>
            </ol>
            <p className="mt-1 text-[13px] leading-snug">
              You get <strong>3 topples</strong>: adjust after a near-miss, but topples 2–3 and
              hints cost points — a clean first chain wins.
            </p>
            <button
              type="button"
              onClick={dismissCoach}
              className="mt-2 h-10 w-full rounded-full bg-[#f2b33d] font-bold text-[#2a1a3e] shadow-sm transition-transform active:scale-95"
            >
              Start toppling
            </button>
          </div>
        )}

        {/* Loading / init failure */}
        {game.phase === 'loading' && (
          <div className="rounded-2xl bg-white/80 px-3 py-3 text-center shadow-sm dark:bg-white/10">
            {game.initFailed ? (
              <>
                <p className="text-sm font-semibold">The track couldn’t load — check your connection.</p>
                <button
                  type="button"
                  onClick={() => void game.retryInit()}
                  className="mt-2 h-10 rounded-full bg-[#2a1a3e] px-5 font-bold text-[#f7ead2] shadow-sm transition-transform active:scale-95 dark:bg-[#f2b33d] dark:text-[#2a1a3e]"
                >
                  Retry
                </button>
              </>
            ) : (
              <p className="text-sm font-semibold">Setting up today’s track…</p>
            )}
          </div>
        )}

        {/* Track */}
        <div className="min-h-[170px] flex-1 overflow-hidden rounded-2xl shadow-sm">
          <TrackView
            track={game.track}
            placements={game.placements}
            dominoStates={game.simView ? game.simView.dominoes : null}
            ball={game.simView ? game.simView.ball : null}
            bellRung={game.simView ? game.simView.bellRung : false}
            selected={game.phase === 'place' ? game.selected : null}
            showArcs={game.phase === 'place'}
            ghostPlacements={game.phase === 'place' && game.hint ? [game.hint] : null}
            dominoGhost={watching}
            heatmap={game.phase === 'result' && game.locked && game.community ? game.community.heatmap : null}
            interactive={game.phase === 'place'}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            className="h-full w-full"
          />
        </div>

        {/* Hint */}
        {(game.phase === 'place' || game.phase === 'animating') && (
          <p className="flex min-h-[40px] items-center justify-center rounded-xl bg-white/80 px-3 py-1.5 text-center text-sm font-semibold leading-snug text-gray-800 shadow-sm dark:bg-white/10 dark:text-gray-100">
            {hint}
          </p>
        )}

        {/* Placement controls */}
        {game.phase === 'place' && (
          <>
            {!game.practice && (
              <p className="text-center text-xs font-semibold text-gray-600 dark:text-gray-300">
                Topple {Math.min(game.attemptsUsed + 1, 3)} of 3
                {game.attemptsUsed > 0 ? ` · this topple costs −${[0, 60, 120][Math.min(game.attemptsUsed, 2)]}` : ' · clean chains win'}
                {game.hintsUsed > 0 ? ` · hints −${game.hintsUsed * 75}` : ''}
              </p>
            )}
            {game.selected !== null && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => game.flipDomino(game.selected!)}
                  className="h-11 flex-1 rounded-full bg-white/80 font-semibold text-gray-700 shadow-sm transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200"
                >
                  Flip direction
                </button>
                <button
                  type="button"
                  onClick={() => game.removeDomino(game.selected!)}
                  className="h-11 flex-1 rounded-full bg-white/80 font-semibold text-gray-700 shadow-sm transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200"
                >
                  Remove domino
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={game.clearAll}
                disabled={game.placements.length === 0}
                className="h-11 rounded-full bg-white/80 px-4 font-semibold text-gray-700 shadow-sm transition-transform enabled:active:scale-95 disabled:opacity-40 dark:bg-white/10 dark:text-gray-200"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={game.requestHint}
                disabled={!game.practice && game.hintsUsed >= 5}
                className="h-11 rounded-full bg-amber-400 px-4 font-bold text-amber-950 shadow-sm transition-transform enabled:active:scale-95 disabled:opacity-40"
              >
                {game.practice ? 'Hint' : 'Hint −75'}
              </button>
              <span className="shrink-0 text-sm font-bold text-gray-700 dark:text-gray-200">
                {game.placements.length}/{MAX_DOMINOES}
              </span>
              <button
                type="button"
                onClick={game.topple}
                disabled={game.placements.length === 0}
                className="h-11 flex-1 rounded-full bg-[#e4572e] font-bold text-white shadow-sm transition-transform enabled:active:scale-95 disabled:opacity-40"
              >
                {game.placements.length === 0
                  ? 'Place a domino first'
                  : game.confirmTopple
                    ? 'Tap again to topple'
                    : 'Topple!'}
              </button>
            </div>
            {game.practice && (
              <button
                type="button"
                onClick={game.exitPractice}
                className="h-10 rounded-full bg-white/80 text-sm font-semibold text-gray-700 shadow-sm transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200"
              >
                Back to today’s result
              </button>
            )}
            <ErrorNote error={game.error} />
          </>
        )}

        {/* Animation controls */}
        {game.phase === 'animating' && (
          <button
            type="button"
            onClick={game.skipAnimation}
            className="h-11 rounded-full bg-white/80 font-semibold text-gray-700 shadow-sm transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200"
          >
            Skip to result
          </button>
        )}

        {/* Result */}
        {game.phase === 'result' && result && (
          <div className="flex flex-col gap-2">
            {(game.animKind === 'ghost' || game.animKind === 'replay') && (
              <button
                type="button"
                onClick={game.backToResult}
                className="h-10 rounded-full bg-white/80 text-sm font-semibold text-gray-700 shadow-sm transition-transform active:scale-95 dark:bg-white/10 dark:text-gray-200"
              >
                Back to my chain
              </button>
            )}
            {game.practiceScore && (
              <div className="rounded-2xl bg-amber-100 px-3 py-2.5 shadow-sm dark:bg-amber-500/20">
                <p className="text-sm font-bold text-amber-900 dark:text-amber-100">
                  Practice score: {game.practiceScore.total} / 1000 {game.practiceBellRung ? '· Bell rung! 🔔' : ''}
                </p>
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  Reach {game.practiceScore.reach} · Bell {game.practiceScore.bell} · Chain {game.practiceScore.chain} ·
                  Efficiency {game.practiceScore.efficiency}. Your scored chain today stays {result.score.total}.
                </p>
              </div>
            )}

            {!game.locked && game.lastAttempt && (
              <div className="rounded-2xl bg-[#2a1a3e] px-3 py-2.5 text-[#f7ead2] shadow-sm">
                <p className="text-sm font-bold">
                  Topple {game.lastAttempt.attempt} of 3: {game.lastAttempt.rawTotal} → {game.lastAttempt.finalTotal} pts
                  {game.lastAttempt.bellRung ? ' · 🔔 Bell rung!' : ''}
                </p>
                <p className="mt-0.5 text-[13px] leading-snug">
                  {game.lastAttempt.isBest
                    ? 'New best chain.'
                    : `Best stays ${result.score.total}.`}{' '}
                  Penalties so far: topples −{result.attemptPenalty}, hints −{result.hintPenalty}.
                  Adjust your dominoes and topple again (next costs −{[0, 60, 120][Math.min(game.attemptsUsed, 2)]}),
                  or lock this score.
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={game.adjustAttempt}
                    className="h-11 flex-1 rounded-full bg-[#f2b33d] font-bold text-[#2a1a3e] shadow-sm transition-transform active:scale-95"
                  >
                    Adjust &amp; topple again
                  </button>
                  <button
                    type="button"
                    onClick={game.lockScore}
                    disabled={game.submitting}
                    className="h-11 flex-1 rounded-full bg-white font-bold text-gray-900 shadow-sm transition-transform enabled:active:scale-95 disabled:opacity-40"
                  >
                    Lock {result.score.total} pts
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-white/80 px-3 py-2.5 shadow-sm dark:bg-white/10">
              <div className="flex items-end justify-between">
                <div>
                  <p className="text-3xl font-extrabold leading-none text-gray-900 dark:text-white">
                    {result.score.total}
                    <span className="text-sm font-semibold text-gray-500 dark:text-gray-400"> / 1000</span>
                  </p>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
                    Rank #{result.rank} of {result.totalPlayers} · Streak {result.streak} · {result.tier}
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-600 dark:text-gray-300">
                    {result.bellRung
                      ? '🔔 The bell rang — your chain made it.'
                      : 'The bell stayed silent this time — the chain fell short.'}
                  </p>
                </div>
                {bestChain && game.locked && (
                  <button
                    type="button"
                    onClick={() => game.watchChain(bestChain.placements, bestChain.label)}
                    className="h-10 shrink-0 rounded-full bg-[#2a1a3e] px-3 text-sm font-bold text-[#f7ead2] shadow-sm transition-transform active:scale-95 dark:bg-[#f2b33d] dark:text-[#2a1a3e]"
                  >
                    Watch best chain
                  </button>
                )}
              </div>
              <div className="mt-2.5 flex flex-col gap-1.5">
                <ScoreBar label="Reach" value={result.score.reach} max={400} color="#e4572e" />
                <ScoreBar label="Bell" value={result.score.bell} max={300} color="#f2b33d" />
                <ScoreBar label="Chain" value={result.score.chain} max={200} color="#7c5cd6" />
                <ScoreBar label="Efficiency" value={result.score.efficiency} max={100} color="#3aa655" />
              </div>
              {(result.attemptPenalty > 0 || result.hintPenalty > 0) && (
                <p className="mt-1.5 text-center text-[11px] font-semibold text-gray-600 dark:text-gray-300">
                  Raw {result.score.reach + result.score.bell + result.score.chain + result.score.efficiency}
                  {result.attemptPenalty > 0 ? ` · topples −${result.attemptPenalty}` : ''}
                  {result.hintPenalty > 0 ? ` · hints −${result.hintPenalty}` : ''} → {result.score.total}
                </p>
              )}
              <div className="mt-2.5 flex h-10 items-end gap-1" aria-label="Today's score histogram">
                {game.histogram.map((count, i) => (
                  <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
                    <div
                      className={`w-full rounded-t ${
                        Math.floor(result.score.total / 100) === i ? 'bg-[#e4572e]' : 'bg-gray-300 dark:bg-white/20'
                      }`}
                      style={{ height: `${Math.max(8, (count / histogramMax) * 100)}%` }}
                    />
                    <span className="text-[9px] text-gray-500 dark:text-gray-400">{i * 100}</span>
                  </div>
                ))}
              </div>
              {game.community && (
                <p className="mt-1 text-center text-[11px] text-gray-600 dark:text-gray-300">
                  {game.community.label} · amber bars on the track show where players placed dominoes.
                </p>
              )}
            </div>

            {game.locked && (
              <>
            {/* Replay code card */}
            <div className="flex items-center justify-between gap-2 rounded-2xl bg-[#2a1a3e] px-3 py-2.5 text-[#f7ead2] shadow-sm">
              <div className="min-w-0">
                <p className="truncate text-xs font-bold">
                  {game.track.name} · {result.score.total} pts
                </p>
                <p className="truncate font-mono text-base font-bold tracking-wide">{result.replayCode}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={(event) => void postShareText(event)}
                  disabled={shareState === 'posting' || shareState === 'posted'}
                  className="h-10 rounded-full bg-[#f2b33d] px-3 text-xs font-bold text-[#2a1a3e] transition-transform active:scale-95 disabled:opacity-70"
                >
                  {shareState === 'posted' ? 'Posted ✓' : shareState === 'posting' ? 'Posting…' : 'Post my code'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyShareText()}
                  className="h-10 rounded-full bg-white px-3 text-xs font-bold text-gray-900 transition-transform active:scale-95"
                >
                  {shareState === 'copied' ? 'Copied ✓' : 'Copy'}
                </button>
              </div>
            </div>
            <p className="text-center text-[11px] text-gray-600 dark:text-gray-300">
              {shareState === 'posted'
                ? 'Your code is in the comments — anyone can watch and beat your chain.'
                : shareNote ?? 'Post your code to the comments — anyone can watch and beat your chain.'}
              {game.tomorrow ? ` Tomorrow: ${game.tomorrow.name}.` : ''}
            </p>

            <button
              type="button"
              onClick={game.playAgain}
              className="h-11 rounded-full bg-[#e4572e] font-bold text-white shadow-sm transition-transform active:scale-95"
            >
              Play again (practice)
            </button>

            {/* Watch a replay */}
            <div className="rounded-2xl bg-white/80 px-3 py-2 shadow-sm dark:bg-white/10">
              <p className="text-xs font-bold text-gray-900 dark:text-white">Watch a replay</p>
              <p className="mb-1.5 text-[11px] text-gray-600 dark:text-gray-300">
                Paste a replay code from the comments to watch that chain fall.
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={replayInput}
                  onChange={(e) => setReplayInput(e.target.value)}
                  placeholder="BF-XXXXXXXXXXX"
                  aria-label="Replay code"
                  className="h-10 min-w-0 flex-1 rounded-full border border-gray-300 bg-white px-3 font-mono text-sm uppercase text-gray-900 dark:border-white/20 dark:bg-white/10 dark:text-gray-100"
                />
                <button
                  type="button"
                  onClick={() => void game.watchReplay(replayInput)}
                  disabled={replayInput.trim().length === 0}
                  className="h-10 shrink-0 rounded-full bg-[#2a1a3e] px-4 text-sm font-bold text-[#f7ead2] shadow-sm transition-transform enabled:active:scale-95 disabled:opacity-40 dark:bg-[#f2b33d] dark:text-[#2a1a3e]"
                >
                  Watch
                </button>
              </div>
            </div>

              </>
            )}
            <ErrorNote error={game.error} />
          </div>
        )}

        {game.localMode && (
          <p className="text-center text-[10px] text-gray-500 dark:text-gray-400">Local preview mode (no Reddit server)</p>
        )}
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
