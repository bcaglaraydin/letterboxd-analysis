import { Logger } from '../utils/logger.js';

const DEFAULT_MAX_PLOT_MOVIES = 400;
const INTERACTIVE_EXTREME_COUNT = 5;

const round4 = (n) => Math.round(n * 10000) / 10000;

/**
 * Generates data for the Taste Positioning Game.
 * Calculates coordinates for all movies based on relative popularity and community alignment.
 * Computes the centroid across 100% of valid movies, preserves the 10 most extreme interactive
 * movies (5 most divergent + 5 most aligned), and deterministically caps decorative scatter points
 * on huge accounts to keep API payloads and SVG rendering fast.
 *
 * @param {Array} allFilmsWithMeta - List of films with metadata (ratingCount, averageRating, userRating).
 * @param {object} [options] - Optional configuration ({ maxPoints }).
 * @returns {object} - { movies, actualPopularity, actualAlignment }
 */
export const generateTasteGame = (allFilmsWithMeta, options = {}) => {
  const maxPoints = options.maxPoints ?? DEFAULT_MAX_PLOT_MOVIES;

  // 1. Single-pass filter + bounds scan + precomputed log10 popularity
  // Avoids Math.min(...arr) stack overflow on large accounts and eliminates 3 intermediate arrays + duplicate log10 calls.
  const validMovies = [];
  const logPops = [];

  let minUser = Infinity;
  let maxUser = -Infinity;
  let minComm = Infinity;
  let maxComm = -Infinity;
  let minPop = Infinity;
  let maxPop = -Infinity;

  for (let i = 0; i < allFilmsWithMeta.length; i++) {
    const f = allFilmsWithMeta[i];
    if (
      !Number.isFinite(f.userRating) ||
      !Number.isFinite(f.ratingCount) ||
      f.ratingCount < 0 ||
      !Number.isFinite(f.averageRating)
    ) {
      continue;
    }

    const u = f.userRating;
    const c = f.averageRating;
    const lp = Math.log10(f.ratingCount + 1);

    validMovies.push(f);
    logPops.push(lp);

    if (u < minUser) minUser = u;
    if (u > maxUser) maxUser = u;
    if (c < minComm) minComm = c;
    if (c > maxComm) maxComm = c;
    if (lp < minPop) minPop = lp;
    if (lp > maxPop) maxPop = lp;
  }

  const validCount = validMovies.length;
  if (validCount === 0) {
    Logger.warn('[TasteGame] No valid movies found for taste analysis.');
    return { movies: [], actualPopularity: 0.5, actualAlignment: 0.5 };
  }

  const userRange = maxUser - minUser || 1;
  const commRange = maxComm - minComm || 1;
  const popRange = maxPop - minPop || 1;

  // 2. Compute exact centroid across ALL valid movies
  let weightedPopSum = 0;
  let weightedDiffSum = 0;
  let totalWeight = 0;

  const formatMovie = (movie, popularity, divergence) => ({
    id: movie.slug,
    title: movie.title,
    posterUrl: movie.poster,
    popularity: round4(popularity),
    divergence: round4(divergence),
    userRating: movie.userRating,
    communityRating: movie.averageRating,
    ratingDiff: round4(movie.userRating - movie.averageRating),
  });

  if (validCount <= maxPoints) {
    const movies = new Array(validCount);
    for (let i = 0; i < validCount; i++) {
      const movie = validMovies[i];
      const popularity = (logPops[i] - minPop) / popRange;
      const normUser = (movie.userRating - minUser) / userRange;
      const normComm = (movie.averageRating - minComm) / commRange;
      const divergence = Math.abs(normUser - normComm);
      const weight = normUser + 0.1;

      weightedPopSum += popularity * weight;
      weightedDiffSum += divergence * weight;
      totalWeight += weight;

      movies[i] = formatMovie(movie, popularity, divergence);
    }

    const actualPopularity = totalWeight > 0 ? weightedPopSum / totalWeight : 0.5;
    const actualAlignment = totalWeight > 0 ? weightedDiffSum / totalWeight : 0.5;

    Logger.info(
      `[TasteGame] Normalized Center: Pop=${actualPopularity.toFixed(3)}, Align=${actualAlignment.toFixed(3)} based on ${validCount} movies.`
    );

    return {
      movies,
      actualPopularity,
      actualAlignment,
    };
  }

  // Huge account path (> maxPoints): compute exact centroid across 100% of movies,
  // track top-5 most divergent & top-5 most aligned (matching TasteScatterPlot interactivity),
  // and deterministically stride-sample remaining decorative dots up to maxPoints.
  const popularities = new Float64Array(validCount);
  const divergences = new Float64Array(validCount);

  // Bounded O(1)-size insertion trackers for 5 largest and 5 smallest |userRating - averageRating|
  const topHighIdx = [];
  const topHighDiff = [];
  const topLowIdx = [];
  const topLowDiff = [];

  for (let i = 0; i < validCount; i++) {
    const movie = validMovies[i];
    const popularity = (logPops[i] - minPop) / popRange;
    const normUser = (movie.userRating - minUser) / userRange;
    const normComm = (movie.averageRating - minComm) / commRange;
    const divergence = Math.abs(normUser - normComm);
    const weight = normUser + 0.1;

    popularities[i] = popularity;
    divergences[i] = divergence;

    weightedPopSum += popularity * weight;
    weightedDiffSum += divergence * weight;
    totalWeight += weight;

    const absDiff = Math.abs(movie.userRating - movie.averageRating);

    // Track 5 highest |diff|
    const hLen = topHighDiff.length;
    if (hLen < INTERACTIVE_EXTREME_COUNT || absDiff > topHighDiff[hLen - 1]) {
      let pos = hLen < INTERACTIVE_EXTREME_COUNT ? hLen : INTERACTIVE_EXTREME_COUNT - 1;
      while (pos > 0 && absDiff > topHighDiff[pos - 1]) {
        topHighDiff[pos] = topHighDiff[pos - 1];
        topHighIdx[pos] = topHighIdx[pos - 1];
        pos--;
      }
      topHighDiff[pos] = absDiff;
      topHighIdx[pos] = i;
    }

    // Track 5 lowest |diff|
    const lLen = topLowDiff.length;
    if (lLen < INTERACTIVE_EXTREME_COUNT || absDiff < topLowDiff[lLen - 1]) {
      let pos = lLen < INTERACTIVE_EXTREME_COUNT ? lLen : INTERACTIVE_EXTREME_COUNT - 1;
      while (pos > 0 && absDiff < topLowDiff[pos - 1]) {
        topLowDiff[pos] = topLowDiff[pos - 1];
        topLowIdx[pos] = topLowIdx[pos - 1];
        pos--;
      }
      topLowDiff[pos] = absDiff;
      topLowIdx[pos] = i;
    }
  }

  const keptIndices = new Set();
  const movies = [];
  const targetCount = Math.max(0, Math.min(validCount, Math.floor(maxPoints)));

  // Split extreme interactive slots evenly when targetCount < 10 so maxPoints is strictly respected
  const highLimit = Math.min(topHighIdx.length, Math.ceil(targetCount / 2));
  const lowLimit = Math.min(topLowIdx.length, targetCount - highLimit);

  for (let k = 0; k < highLimit && movies.length < targetCount; k++) {
    const idx = topHighIdx[k];
    if (!keptIndices.has(idx)) {
      keptIndices.add(idx);
      movies.push(formatMovie(validMovies[idx], popularities[idx], divergences[idx]));
    }
  }
  for (let k = 0; k < lowLimit && movies.length < targetCount; k++) {
    const idx = topLowIdx[k];
    if (!keptIndices.has(idx)) {
      keptIndices.add(idx);
      movies.push(formatMovie(validMovies[idx], popularities[idx], divergences[idx]));
    }
  }

  const remainingBudget = Math.max(0, targetCount - movies.length);
  if (remainingBudget > 0) {
    const stride = validCount / remainingBudget;
    for (let s = 0; s < remainingBudget; s++) {
      const startIdx = Math.min(validCount - 1, Math.floor(s * stride));
      let idx = startIdx;
      while (keptIndices.has(idx) && idx < validCount - 1) {
        idx++;
      }
      // If forward probe hit the end and collided, probe backward from startIdx - 1
      if (keptIndices.has(idx)) {
        idx = startIdx - 1;
        while (idx >= 0 && keptIndices.has(idx)) {
          idx--;
        }
      }
      if (idx >= 0 && !keptIndices.has(idx)) {
        keptIndices.add(idx);
        movies.push(formatMovie(validMovies[idx], popularities[idx], divergences[idx]));
      }
    }
  }

  const actualPopularity = totalWeight > 0 ? weightedPopSum / totalWeight : 0.5;
  const actualAlignment = totalWeight > 0 ? weightedDiffSum / totalWeight : 0.5;

  Logger.info(
    `[TasteGame] Normalized Center: Pop=${actualPopularity.toFixed(3)}, Align=${actualAlignment.toFixed(3)} based on ${validCount} movies (emitted ${movies.length}).`
  );

  return {
    movies,
    actualPopularity,
    actualAlignment,
  };
};
