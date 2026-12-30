import { Logger } from '../utils/logger.js';

/**
 * Generates the Theme Guessing Game data.
 *
 * Game Rules:
 * - 5 Rounds total.
 * - Each round presents a set of themes.
 * - User guesses the movie.
 * - Hints available: Genre, Year, Rating, Director.
 *
 * @param {Array} allFilms - List of all user's films with full metadata.
 * @param {object} options - Configuration options (limit, exclusions, etc).
 * @returns {object} - Theme game data structure { rounds: [] }.
 */
export function generateThemeGame(allFilms, options = {}) {
  const { limit = 5 } = options;

  // 1. Filter valid candidates
  // Must have themes, title, year, director, poster
  const candidates = [];
  for (let i = 0; i < allFilms.length; i++) {
    const film = allFilms[i];
    if (
      film.themes &&
      film.themes.length > 0 &&
      film.title &&
      film.year &&
      film.director &&
      film.posterUrl
    ) {
      candidates.push(film);
    }
  }

  if (candidates.length < limit) {
    Logger.warn(
      `[ThemeGame] Not enough candidates with themes. Found ${candidates.length}, need ${limit}.`
    );
    // Fallback: If we have at least 1, just use what we have. If 0, return empty.
    if (candidates.length === 0) return { rounds: [] };
  }

  // 2. Unbiased O(limit) partial Fisher-Yates selection instead of O(N log N) full sort
  const pickCount = Math.min(limit, candidates.length);
  const rounds = new Array(pickCount);

  for (let i = 0; i < pickCount; i++) {
    const j = i + Math.floor(Math.random() * (candidates.length - i));
    const film = candidates[j];
    candidates[j] = candidates[i];
    candidates[i] = film;

    // 3. Construct Round
    rounds[i] = {
      id: film.slug,
      themes: film.themes.slice(0, 10),
      userRating: film.userRating, // null if not rated
      genres: (film.genres || []).slice(0, 3),
      correctMovie: {
        title: film.title,
        year: film.year,
        director: film.director,
        posterUrl: film.posterUrl,
      },
    };
  }

  // 4. Generate Sorting Rounds based on statistical averages
  // Maintain a bounded top-3 movie list per theme (O(1) memory/work per film instead of storing & sorting all films)
  const themeStats = new Map();

  for (let i = 0; i < allFilms.length; i++) {
    const film = allFilms[i];
    const rating = film.userRating;
    if (!rating || !film.themes || film.themes.length === 0 || !film.posterUrl || !film.title) {
      continue;
    }

    const themes = film.themes;
    for (let t = 0; t < themes.length; t++) {
      const theme = themes[t];
      let stats = themeStats.get(theme);
      if (!stats) {
        themeStats.set(theme, {
          totalRating: rating,
          count: 1,
          topMovies: [{ title: film.title, posterUrl: film.posterUrl, userRating: rating }],
        });
        continue;
      }

      stats.totalRating += rating;
      stats.count += 1;

      const top = stats.topMovies;
      const len = top.length;
      if (len < 3 || rating > top[len - 1].userRating) {
        const entry = { title: film.title, posterUrl: film.posterUrl, userRating: rating };
        let pos = len < 3 ? len : 2;
        while (pos > 0 && rating > top[pos - 1].userRating) {
          top[pos] = top[pos - 1];
          pos--;
        }
        top[pos] = entry;
      }
    }
  }

  const validThemes = [];
  const usedThemes = new Set();

  for (const [theme, stats] of themeStats) {
    if (stats.count >= 2) {
      validThemes.push({
        theme,
        averageRating: Number((stats.totalRating / stats.count).toFixed(1)),
        count: stats.count,
        topMovies: stats.topMovies,
      });
      usedThemes.add(theme);
    }
  }

  // If we don't have at least 10 valid themes, fill from single-count themes first
  if (validThemes.length < 10) {
    for (const [theme, stats] of themeStats) {
      if (stats.count === 1 && !usedThemes.has(theme)) {
        const m = stats.topMovies[0];
        validThemes.push({
          theme,
          averageRating: m.userRating,
          count: 1,
          topMovies: stats.topMovies,
        });
        usedThemes.add(theme);
        if (validThemes.length >= 10) break;
      }
    }
  }

  if (validThemes.length < 10) {
    const FALLBACKS = [
      'Love, romance, and relationships',
      'Crude humor and satire',
      'Graphic violence and brutal revenge',
      'Humanity and the world around us',
      'Politics and human rights',
      'Surreal and thought-provoking visions',
      'Intense violence and sexual transgression',
      'High speed and special ops',
      'Nazis and World War II',
      'Military combat and heroic soldiers',
      'Intense thriller',
      'Science fiction visions',
      'Coming of age stories',
    ];

    for (const f of FALLBACKS) {
      if (!usedThemes.has(f)) {
        validThemes.push({
          theme: f,
          averageRating: 5.0,
          count: 0,
          topMovies: [],
        });
        usedThemes.add(f);
        if (validThemes.length >= 10) break;
      }
    }
  }

  validThemes.sort((a, b) => b.averageRating - a.averageRating); // highest to lowest

  const stripRating = (movies) => movies.map((m) => ({ title: m.title, posterUrl: m.posterUrl }));

  // Top 5 and Bottom 5 (ensuring no overlap if very few themes exist)
  const topCut = Math.min(5, validThemes.length);
  const favorites = validThemes.slice(0, topCut).map((t, i) => ({
    id: `fav-${i}`,
    theme: t.theme,
    averageRating: t.averageRating,
    type: 'favorite',
    topMovies: stripRating(t.topMovies),
  }));

  // Take from bottom, avoiding overlap with favorites
  const remainingThemes = validThemes.slice(topCut);
  const bottomCut = Math.min(5, remainingThemes.length);

  // Keep descending order, so the absolute worst is at the very bottom
  const leastFavorites = remainingThemes.slice(-bottomCut).map((t, i) => ({
    id: `least-${i}`,
    theme: t.theme,
    averageRating: t.averageRating,
    type: 'least_favorite',
    topMovies: stripRating(t.topMovies),
  }));

  const sortingRounds = [...favorites, ...leastFavorites];

  return { rounds, sortingRounds };
}
