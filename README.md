# Bellfall

**Topple five dominoes. Ring today's bell.**

Bellfall is a daily domino chain-reaction game that lives inside a Reddit post, built with Devvit Web for Reddit's Game of the Day Hackathon.

## Play it

- **Today's track:** https://www.reddit.com/r/bellfall/ (new post daily at 00:05 UTC)
- **Demo thread:** https://www.reddit.com/r/bellfall_dev/
- **Hackathon entry:** https://devpost.com/software/bellfall
- **60-second video:** https://www.youtube.com/watch?v=XYvvJmVQ8k8

![Bellfall splash](docs/splash.png)
![A locked chain: 925/1000](docs/result.jpg)

Every day at 00:05 UTC a new track appears: 3–5 dusk platforms with gaps, a starter domino, a ball resting mid-track, and a golden bell at the far end. You place exactly five dominoes — tap a platform to place, drag to move, tap a domino to flip its fall direction — then press **Topple!** and watch the chain reaction: dominoes trigger each other, strike the ball rolling across gaps, and (if your chain is true) ring the bell.

## How scoring works

The server re-runs the identical deterministic simulation from your submitted placements and scores 0–1000:

- **Reach (400)** — how far the chain's energy travelled toward the bell.
- **Bell (300)** — ringing the bell, scaled by strike quality (a ball strike is a perfect 300).
- **Chain (200)** — the fraction of your dominoes that fell.
- **Efficiency (100)** — participation, the bell, and beating par time.

You get **three topples a day**: watch your chain fall, adjust the dominoes where it died, and topple again — but topples two and three cost 60 and 120 points, and each server-served hint costs 75, so a clean first chain still wins. Your best penalized chain locks as today's score. After locking you can watch **today's best chain** as a ghost replay, see where the community placed its dominoes (heatmap), practice with free hints, and share your **replay code** (`BF-…`) in the comments — anyone can paste it to watch your chain fall and try to beat it.

## Why every day is winnable

Tracks are generated from the date seed with a weekly rhythm (gentle Mondays, cruel Sundays). The generator only ships a layout after a solver — using the exact production simulation — proves a five-domino chain rings the bell, centers every domino in its trigger window, and confirms that imprecise copies of the chain (each domino jittered a few pixels, the way a thumb taps) still ring at least 35% of the time. It also rejects any day whose solution or layout shape repeats within 45 days. Tracks for a full year are precomputed into a table (verified as a fixed point of the generator), and tests sweep 365 consecutive days to keep every promise.

## Tech

- Devvit Web (React 19 + Vite client, Hono server, Reddit-hosted Redis)
- One deterministic physics core shared verbatim by client and server: fixed timestep (dt = 1/240), state quantized each tick, so the animation you watch is the run the server scores
- Synthesized WebAudio sound (domino clacks, ball thocks, bell chime) with iOS silent-switch handling; fully playable sound-off
- Daily scheduler post, moderator menu, share-as-user replay replies under a pinned daily chains comment, streak tiers (First Fall → Bellkeeper)

## Commands

- `npm run dev` — private playtest on Reddit
- `npm run deploy` — private upload (typecheck + lint + `devvit upload`)
- `npm run test:unit` — simulation determinism, 365-day solvability sweep, scoring calibration, replay codes, validation
- `npm run preview:local` — local preview build on http://localhost:5199/game.html

The app runs as a private Devvit upload for the hackathon (per the organizers' guidance not to publish during judging); the subreddits above are public and playable.
