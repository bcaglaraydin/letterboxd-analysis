'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { TasteMovie } from '@/store/taste/tasteStore';
import Image from 'next/image';
import { cn } from '@/lib/utils';

interface TasteScatterPlotProps {
  movies: TasteMovie[];
  guessPop: number;
  guessAlign: number;
  actualPop: number;
  actualAlign: number;
  // Layer visibility controls for sequenced reveal
  showPoints?: boolean;
  showGuess?: boolean;
  showActual?: boolean;
  showLine?: boolean;
  showXLabels?: boolean;
  showYLabels?: boolean;
}

// --- Coordinate Mapping (Safe Grid System) ---
// Map data [0, 1] to SVG coordinates [10, 90] to ensure a clean 10-unit margin for labels.
const MARGIN = 10;
const GRID_SIZE = 80; // 90 - 10
const DOT_RADIUS = 0.6;
const DOT_DIAMETER = DOT_RADIUS * 2;

const mapX = (v: number) => v * GRID_SIZE + MARGIN;
const mapY = (v: number) => (1 - v) * GRID_SIZE + MARGIN; // Invert for SVG Y-down

function isValidPlotMovie(m: TasteMovie): boolean {
  return (
    Number.isFinite(m.popularity) &&
    Number.isFinite(m.divergence) &&
    Number.isFinite(m.userRating) &&
    Number.isFinite(m.communityRating)
  );
}

/**
 * Single-pass O(N) selection of the 5 most divergent and 5 most aligned unique movies.
 * Replaces cloning + O(N log N) full sort across huge filmographies and skips non-finite/duplicate IDs.
 */
function selectInteractiveMovieIds(movies: TasteMovie[]): Set<string> {
  const seenIds = new Set<string>();
  const validUnique: TasteMovie[] = [];

  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    if (!isValidPlotMovie(m) || seenIds.has(m.id)) continue;
    seenIds.add(m.id);
    validUnique.push(m);
  }

  if (validUnique.length <= 10) return seenIds;

  const topHigh: { id: string; diff: number }[] = [];
  const topLow: { id: string; diff: number }[] = [];

  for (let i = 0; i < validUnique.length; i++) {
    const m = validUnique[i];
    const diff = Math.abs(m.userRating - m.communityRating);

    if (topHigh.length < 5 || diff > topHigh[topHigh.length - 1].diff) {
      let pos = topHigh.length < 5 ? topHigh.length : 4;
      while (pos > 0 && diff > topHigh[pos - 1].diff) {
        topHigh[pos] = topHigh[pos - 1];
        pos--;
      }
      topHigh[pos] = { id: m.id, diff };
    }

    if (topLow.length < 5 || diff < topLow[topLow.length - 1].diff) {
      let pos = topLow.length < 5 ? topLow.length : 4;
      while (pos > 0 && diff < topLow[pos - 1].diff) {
        topLow[pos] = topLow[pos - 1];
        pos--;
      }
      topLow[pos] = { id: m.id, diff };
    }
  }

  const ids = new Set<string>();
  for (let i = 0; i < topHigh.length; i++) ids.add(topHigh[i].id);
  for (let i = 0; i < topLow.length; i++) ids.add(topLow[i].id);
  return ids;
}

/**
 * Renders all non-interactive background movies inside ONE single SVG <path>
 * instead of mounting N individual <motion.circle> Framer Motion nodes.
 * Memoized so hovering interactive points causes zero background DOM/React diff work.
 */
const BackgroundPointsLayer = React.memo(function BackgroundPointsLayer({
  pathD,
}: {
  pathD: string;
}) {
  if (!pathD) return null;
  return (
    <motion.path
      d={pathD}
      className="fill-primary/20 pointer-events-none"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.55, ease: 'easeOut' }}
    />
  );
});

export const TasteScatterPlot: React.FC<TasteScatterPlotProps> = ({
  movies,
  guessPop,
  guessAlign,
  actualPop,
  actualAlign,
  showPoints = true,
  showGuess = false,
  showActual = false,
  showLine = false,
  showXLabels = true,
  showYLabels = true,
}) => {
  const [selectedMovie, setSelectedMovie] = useState<TasteMovie | null>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });

  // Single-pass partition into (1) <=10 deduplicated interactive points and (2) single SVG path for all valid background points
  const { interactivePoints, backgroundPathD } = useMemo(() => {
    const interactiveIds = selectInteractiveMovieIds(movies);
    const addedInteractiveIds = new Set<string>();
    const interactive: (TasteMovie & { x: number; y: number })[] = [];
    const pathSegments: string[] = [];

    for (let i = 0; i < movies.length; i++) {
      const movie = movies[i];
      const x = mapX(movie.popularity);
      const y = mapY(movie.divergence);

      // Guard against NaN/Infinity so one bad coordinate never aborts SVG <path> parsing for all dots
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

      if (interactiveIds.has(movie.id)) {
        if (!addedInteractiveIds.has(movie.id)) {
          addedInteractiveIds.add(movie.id);
          interactive.push({ ...movie, x, y });
        }
      } else {
        // Circle subpath of radius 0.6 at (x, y) — identical visual fill to <circle r="0.6" />
        const startX = (x - DOT_RADIUS).toFixed(2);
        const cy = y.toFixed(2);
        pathSegments.push(
          `M${startX},${cy}a${DOT_RADIUS},${DOT_RADIUS} 0 1,0 ${DOT_DIAMETER},0a${DOT_RADIUS},${DOT_RADIUS} 0 1,0 -${DOT_DIAMETER},0`,
        );
      }
    }

    return {
      interactivePoints: interactive,
      backgroundPathD: pathSegments.join(''),
    };
  }, [movies]);

  const handleTrigger = useCallback((e: React.MouseEvent | React.TouchEvent, movie: TasteMovie) => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    setSelectedMovie((prev) => {
      if (prev?.id === movie.id) return null;
      return movie;
    });
    setMousePos({
      x: rect.left + rect.width / 2,
      y: rect.top,
    });
  }, []);

  const userPoint = {
    actual: {
      x: mapX(actualPop),
      y: mapY(actualAlign),
    },
    guess: {
      x: mapX(guessPop),
      y: mapY(guessAlign),
    },
  };

  return (
    <div className="relative w-full h-full bg-muted/10 rounded-3xl border border-primary/5 p-2 md:p-4 select-none overflow-hidden flex flex-col items-center justify-center">
      <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
        {/* Quadrant Text Labels - Discrete helper text */}

        <svg
          viewBox="0 0 100 100"
          className="w-full h-full overflow-hidden relative z-10 font-sans"
        >
          {/* Axis Lines (Crosshair) - Bound strictly to safe grid 10-90 */}
          <line x1="10" y1="50" x2="90" y2="50" className="stroke-primary/30 stroke-[0.4]" />
          <line x1="50" y1="10" x2="50" y2="90" className="stroke-primary/30 stroke-[0.4]" />

          {/* Precision Labels at Margins (5/95) */}
          <AnimatePresence>
            {showXLabels && (
              <motion.g
                initial={{ opacity: 0, y: 2 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
              >
                {/* X Axis - Offset below the line */}
                <text
                  x="5"
                  y="55"
                  textAnchor="start"
                  className="fill-[#818cf8] text-[2px] font-black uppercase tracking-[0.1em]"
                >
                  Niche
                </text>
                <text
                  x="95"
                  y="55"
                  textAnchor="end"
                  className="fill-[#f59e0b] text-[2px] font-black uppercase tracking-[0.1em]"
                >
                  Mainstream
                </text>
              </motion.g>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showYLabels && (
              <motion.g
                initial={{ opacity: 0, x: -2 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
              >
                {/* Y Axis - Offset to the right of the line */}
                <text
                  x="54"
                  y="6"
                  textAnchor="start"
                  className="fill-[#f43f5e] text-[2px] font-black uppercase tracking-[0.1em]"
                >
                  Divergence
                </text>
                <text
                  x="54"
                  y="96"
                  textAnchor="start"
                  className="fill-[#10b981] text-[2px] font-black uppercase tracking-[0.1em]"
                >
                  Consensus
                </text>
              </motion.g>
            )}
          </AnimatePresence>

          {/* Background Movie Points (1 single memoized SVG <path> instead of N <motion.circle> nodes) */}
          <AnimatePresence>
            {showPoints && <BackgroundPointsLayer key="bg-points" pathD={backgroundPathD} />}
          </AnimatePresence>

          {/* Interactive Movie Points (at most 10 representative highlights) */}
          <AnimatePresence>
            {showPoints &&
              interactivePoints.map((point, i) => (
                <motion.circle
                  key={point.id}
                  cx={point.x}
                  cy={point.y}
                  r={selectedMovie?.id === point.id ? '2' : '1.2'}
                  className={cn(
                    'transition-all duration-300',
                    selectedMovie?.id === point.id
                      ? 'fill-primary'
                      : 'fill-primary/60 cursor-pointer hover:fill-primary',
                  )}
                  initial={{ opacity: 0, scale: 0 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: i * 0.03 }}
                  onClick={(e) => handleTrigger(e, point)}
                  onMouseEnter={(e) => {
                    if (window.innerWidth > 768) handleTrigger(e, point);
                  }}
                  onMouseLeave={() => {
                    if (window.innerWidth > 768) setSelectedMovie(null);
                  }}
                />
              ))}
          </AnimatePresence>

          {/* Connection Line */}
          <AnimatePresence>
            {showLine && showGuess && showActual && (
              <motion.line
                x1={userPoint.guess.x}
                y1={userPoint.guess.y}
                x2={userPoint.actual.x}
                y2={userPoint.actual.y}
                className="stroke-primary/30 stroke-[0.3]"
                initial={{ pathLength: 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: 1 }}
                strokeDasharray="1 1"
              />
            )}
          </AnimatePresence>

          {/* Guess Position (Projection) */}
          <AnimatePresence>
            {showGuess && (
              <motion.g
                initial={{ opacity: 0, scale: 0 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', duration: 0.8 }}
              >
                <circle
                  cx={userPoint.guess.x}
                  cy={userPoint.guess.y}
                  r="2.2"
                  className="fill-accent"
                  stroke="white"
                  strokeWidth="0.4"
                />
                <text
                  x={userPoint.guess.x}
                  y={userPoint.guess.y + 6}
                  textAnchor="middle"
                  className="fill-accent text-[2px] font-black uppercase tracking-widest pointer-events-none"
                >
                  Projection
                </text>
              </motion.g>
            )}
          </AnimatePresence>

          {/* Actual Reality Position (Identity) - Double Ring */}
          <AnimatePresence>
            {showActual && (
              <motion.g
                initial={{ opacity: 0, scale: 0 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', duration: 1 }}
              >
                <motion.circle
                  cx={userPoint.actual.x}
                  cy={userPoint.actual.y}
                  r="3.5"
                  className="fill-primary/10"
                  animate={{ scale: [1, 1.3, 1], opacity: [0.4, 0, 0.4] }}
                  transition={{ duration: 2, repeat: Infinity }}
                />
                <circle
                  cx={userPoint.actual.x}
                  cy={userPoint.actual.y}
                  r="2.2"
                  className="fill-primary"
                  stroke="white"
                  strokeWidth="0.4"
                />
                <text
                  x={userPoint.actual.x}
                  y={userPoint.actual.y - 5}
                  textAnchor="middle"
                  className="fill-primary text-[2px] font-black uppercase tracking-widest pointer-events-none"
                >
                  Identity
                </text>
              </motion.g>
            )}
          </AnimatePresence>
        </svg>
      </div>

      {/* Tooltip implementation remains similar, but z-index and clamping verified */}
      <AnimatePresence>
        {selectedMovie && (
          <motion.div
            initial={{ opacity: 0, scale: 0.8, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.8 }}
            className="fixed z-[200]"
            style={{
              left: mousePos.x,
              top: Math.max(80, mousePos.y - 150),
              transform: 'translateX(-50%)',
            }}
          >
            <div className="bg-background/95 backdrop-blur-md border border-primary/20 rounded-lg shadow-2xl p-2 flex flex-col items-center space-y-2 w-32 md:w-28 overflow-hidden pointer-events-none">
              <div className="relative w-full aspect-[2/3] shadow-md overflow-hidden rounded">
                <Image
                  src={selectedMovie.posterUrl}
                  alt={selectedMovie.title}
                  fill
                  className="object-cover"
                  unoptimized
                />
              </div>
              <div className="text-center w-full">
                <p className="text-[10px] font-bold leading-tight truncate px-1">
                  {selectedMovie.title}
                </p>
                <div className="flex justify-between w-full mt-1 px-1 text-[8px] text-muted-foreground font-medium">
                  <span>You: {selectedMovie.userRating}</span>
                  <span>Avg: {selectedMovie.communityRating}</span>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
