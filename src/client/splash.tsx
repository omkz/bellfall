import './index.css';

import { requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InitResponse, PublicTrack } from '../shared/api';
import { getDayTrack } from '../shared/solve';
import { utcDayString } from '../shared/track';
import { TrackView } from './track';

const toPublicTrack = (day: string): PublicTrack => {
  const track = getDayTrack(day);
  return {
    day: track.day,
    name: track.name,
    platforms: track.platforms,
    starterX: track.starterX,
    starterPlatform: track.starterPlatform,
    ball: track.ball,
    bell: track.bell,
    parTime: track.parTime,
  };
};

export const Splash = () => {
  // Render instantly from the deterministic shared track; the fetch only
  // refreshes the player count.
  const [track, setTrack] = useState<PublicTrack>(() => toPublicTrack(utcDayString(new Date())));
  const [playerCount, setPlayerCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const res = await fetch('/api/init');
        if (!res.ok) return;
        const data: InitResponse = await res.json();
        if (cancelled) return;
        setTrack(data.track);
        setPlayerCount(data.playerCount);
      } catch {
        // Splash must never break the feed; the shared-track render stands.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-[#2a1a3e]">
      <div className="relative min-h-0 flex-1">
        <TrackView
          track={track}
          placements={[]}
          dominoStates={null}
          ball={null}
          bellRung={false}
          selected={null}
          showArcs={false}
          ghostPlacements={null}
          heatmap={null}
          interactive={false}
          className="h-full w-full"
        />
        <div className="absolute left-3 top-3 rounded-2xl bg-black/55 px-3 py-2 text-white backdrop-blur-sm">
          <h1 className="text-lg font-extrabold leading-tight">Bellfall</h1>
          <p className="text-xs opacity-90">{track.name} · Ring today’s bell with 5 dominoes</p>
          <p className="text-xs opacity-90">
            {playerCount === null
              ? 'One track a day. One chain reaction.'
              : playerCount === 0
                ? 'Be the first to topple today'
                : `${playerCount} topplers today`}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={(event) => requestExpandedMode(event.nativeEvent, 'game')}
        className="m-3 h-12 rounded-full bg-[#f2b33d] text-base font-bold text-[#2a1a3e] shadow-sm transition-transform active:scale-95"
      >
        Topple today’s bell
      </button>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
