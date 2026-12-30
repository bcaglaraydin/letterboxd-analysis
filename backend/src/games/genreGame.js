import { shuffle } from '../utils/array.js';

/**
 * Generates data for the Genre Ranking Game.
 * @param {Array} films - Array of film objects with a 'genres' property (Array of strings).
 * @param {object} options - Configuration options.
 * @param {number} [options.limit=8] - Number of top genres to return.
 * @returns {object} - { genres: [{id, name}], actualRanking: [id] }
 */
export const generateGenreGame = (films, options = {}) => {
  const limit = options.limit || 8;

  // 1. Calculate Stats: Count and Total Rating per Genre
  const genreStats = new Map();

  for (let i = 0; i < films.length; i++) {
    const f = films[i];
    const genres = f.genres;
    if (!genres || !Array.isArray(genres)) continue;

    const hasRating = typeof f.userRating === 'number';
    const rating = f.userRating;

    for (let g = 0; g < genres.length; g++) {
      const name = genres[g];
      let stats = genreStats.get(name);
      if (!stats) {
        stats = { count: 0, totalRating: 0, ratedCount: 0 };
        genreStats.set(name, stats);
      }

      stats.count += 1;
      if (hasRating) {
        stats.totalRating += rating;
        stats.ratedCount += 1;
      }
    }
  }

  if (genreStats.size === 0) {
    return { genres: [], actualRanking: [] };
  }

  // Convert to array of objects
  const allGenres = [];
  for (const [name, stats] of genreStats) {
    const average = stats.ratedCount > 0 ? stats.totalRating / stats.ratedCount : 0;
    allGenres.push({ name, average, count: stats.count, ratedCount: stats.ratedCount });
  }

  // Sort by count descending to separate items by popularity
  allGenres.sort((a, b) => b.count - a.count);

  // 2. Select Popular half (top 50% by count)
  const midPoint = Math.ceil(allGenres.length / 2);
  const popularGroup = allGenres.slice(0, midPoint);

  // 3. Sort Popular group by Average Rating Descending (count tie-breaker)
  popularGroup.sort((a, b) => {
    if (b.average !== a.average) return b.average - a.average;
    return b.count - a.count;
  });

  // Pick N items evenly distributed from best ranked to worst ranked
  const selectEvenly = (items, n) => {
    if (n <= 0) return [];
    if (n >= items.length) return items;
    if (n === 1) return [items[0]];

    const selected = new Array(n);
    const lastIdx = items.length - 1;
    const denom = n - 1;
    for (let i = 0; i < n; i++) {
      selected[i] = items[Math.floor((i * lastIdx) / denom)];
    }
    return selected;
  };

  // popularGroup is already sorted by average rating descending, so evenly selected items remain descending
  const rankedGenres = selectEvenly(popularGroup, limit);

  // 4. Format Response
  const formattedGenres = rankedGenres.map((g) => ({
    id: g.name,
    name: g.name,
    averageRating: Number(g.average.toFixed(2)),
  }));
  const actualRanking = rankedGenres.map((g) => g.name);

  return {
    genres: shuffle([...formattedGenres]),
    actualRanking,
  };
};
