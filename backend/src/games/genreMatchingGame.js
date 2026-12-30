/**
 * Genre Matching Game Logic
 *
 * Concepts:
 * - Rarity Classification: Popular/Mid/Niche based on user's dataset
 * - Scoring: Correct guesses + Points, Wrong guesses - Penalties
 * - Normalization: Ensures fairness regardless of genre count
 */

export const CONFIG = {
  POPULAR_THRESHOLD_PERCENT: 0.2, // Top 20% (Low count)
  MID_THRESHOLD_PERCENT: 0.6, // Next 40% (Large Mid)
  // Niche is remaining (Last 40%) - Large Niche

  SCORING: {
    WEIGHTS: { niche: 5, 'mid-tier': 3, popular: 1 },
    PENALTY_FACTOR: 0.75,
  },

  MAX_SCORE_PER_MOVIE: 20,
  MOVIES_PER_GAME: 5,
};

/**
 * 1. Calculates Genre Rarity Map based on User's Dataset
 * @param {Array} allUserFilms - Array of film objects with a 'genres' property (Array of strings).
 * @param {Object} customConfig - Optional config overrides
 * @returns {Object} Map of genre -> 'popular' | 'mid-tier' | 'niche'
 */
export const calculateGenreRarityMap = (allUserFilms, customConfig = {}) => {
  const config = { ...CONFIG, ...customConfig };
  const genreCounts = new Map();

  // Count frequencies
  for (let i = 0; i < allUserFilms.length; i++) {
    const genres = allUserFilms[i].genres;
    if (genres && Array.isArray(genres)) {
      for (let g = 0; g < genres.length; g++) {
        const genre = genres[g];
        genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1);
      }
    }
  }

  if (genreCounts.size === 0) return {};

  const uniqueGenres = Array.from(genreCounts.keys());

  // Sort by frequency (descending)
  uniqueGenres.sort((a, b) => genreCounts.get(b) - genreCounts.get(a));

  const totalGenres = uniqueGenres.length;
  const pIndex = Math.ceil(totalGenres * config.POPULAR_THRESHOLD_PERCENT);
  const mIndex = Math.ceil(totalGenres * config.MID_THRESHOLD_PERCENT);

  const rarityMap = {};

  for (let index = 0; index < totalGenres; index++) {
    const genre = uniqueGenres[index];
    if (index < pIndex) {
      rarityMap[genre] = 'popular';
    } else if (index < mIndex) {
      rarityMap[genre] = 'mid-tier';
    } else {
      rarityMap[genre] = 'niche';
    }
  }

  return rarityMap;
};

/**
 * GENERATOR: Selects movies for the game and prepares ALL data for frontend scoring.
 * @param {Array} allUserFilms - Array of user films with metadata
 * @param {Object} options - { count: 5 }
 * @returns {Object} { rounds: [], rarityMap: {}, scoringConfig: {} }
 */
export const generateGenreMatchingGame = (allUserFilms, options = {}) => {
  const count = options.count || CONFIG.MOVIES_PER_GAME;

  // 1. Calculate Rarity Map for the ENTIRE dataset (essential for fair scoring)
  const rarityMap = calculateGenreRarityMap(allUserFilms);

  // 2. Filter valid movies (must have genres)
  const validFilms = [];
  for (let i = 0; i < allUserFilms.length; i++) {
    const f = allUserFilms[i];
    if (f.genres && Array.isArray(f.genres) && f.genres.length > 0) {
      validFilms.push(f);
    }
  }

  if (validFilms.length < count) {
    return {
      rounds: validFilms.map((f) => mapMovieForGame(f, rarityMap)),
      rarityMap,
      scoring: CONFIG.SCORING,
      maxScorePerMovie: CONFIG.MAX_SCORE_PER_MOVIE,
    };
  }

  // 3. Unbiased O(count) partial Fisher-Yates selection instead of O(N log N) full sort
  const rounds = new Array(count);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(Math.random() * (validFilms.length - i));
    const film = validFilms[j];
    validFilms[j] = validFilms[i];
    validFilms[i] = film;
    rounds[i] = mapMovieForGame(film, rarityMap);
  }

  return {
    rounds,
    rarityMap,
    scoring: CONFIG.SCORING,
    maxScorePerMovie: CONFIG.MAX_SCORE_PER_MOVIE,
  };
};

/**
 * Distributes points among genres using Largest Remainder Method to ensure integer sum of 20
 * @param {Array} genres - Array of genre strings
 * @param {Object} rarityMap - Map of genre -> rarity tier
 * @returns {Object} Map of genre -> { correct: number, penalty: number }
 */
const distributePoints = (genres, rarityMap) => {
  const TOTAL_POINTS = CONFIG.MAX_SCORE_PER_MOVIE;
  const { WEIGHTS: CORRECT_WEIGHTS, PENALTY_FACTOR } = CONFIG.SCORING;

  if (!genres || genres.length === 0) return {};

  const allocations = genres.map((g) => {
    const rarity = rarityMap[g] || 'niche';
    const weight = CORRECT_WEIGHTS[rarity] || CORRECT_WEIGHTS.niche;
    return { id: g, weight };
  });

  const totalWeight = allocations.reduce((sum, a) => sum + a.weight, 0);
  if (totalWeight === 0) return {};

  // Calculate proportional shares
  let sumPoints = 0;
  for (let i = 0; i < allocations.length; i++) {
    const a = allocations[i];
    a.share = (a.weight / totalWeight) * TOTAL_POINTS;
    a.points = Math.floor(a.share);
    a.remainder = a.share - a.points;
    sumPoints += a.points;
  }

  // Distribute leftovers using Largest Remainder
  const leftovers = TOTAL_POINTS - sumPoints;

  // Sort by remainder descending (allocations elements are shared references)
  const sortedByRemainder = [...allocations].sort((a, b) => b.remainder - a.remainder);

  for (let i = 0; i < leftovers; i++) {
    sortedByRemainder[i].points += 1;
  }

  // Construct result
  const result = {};
  for (let i = 0; i < allocations.length; i++) {
    const a = allocations[i];
    result[a.id] = {
      correct: a.points,
      // Penalty is negative, floor of points * factor, at least -1
      penalty: -Math.max(1, Math.floor(a.points * PENALTY_FACTOR)),
      // Missed is always -1 for now
      missed: -1,
    };
  }

  return result;
};

const mapMovieForGame = (f, rarityMap) => {
  const genres = f.genres || [];
  const genreScoring = distributePoints(genres, rarityMap);

  return {
    id: f.slug,
    slug: f.slug,
    title: f.title,
    posterUrl: f.poster,
    year: f.year,
    correctGenres: genres,
    genreScoring,
    theoreticalMax: CONFIG.MAX_SCORE_PER_MOVIE,
    director: f.director,
  };
};

// Removed processGameSubmission and scoreMovieRound as scoring now happens on client (or verified later)
