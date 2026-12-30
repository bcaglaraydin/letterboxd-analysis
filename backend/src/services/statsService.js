/**
 * Calculates statistical metrics for a user's film ratings.
 */

import { getActorPhotoUrl } from './tmdbService.js';

const DURATION_BUCKETS = [
  { id: 'batch-1', label: '<90 min', minDuration: 0, maxDuration: 89 },
  { id: 'batch-2', label: '90-120 min', minDuration: 90, maxDuration: 119 },
  { id: 'batch-3', label: '120-150 min', minDuration: 120, maxDuration: 149 },
  { id: 'batch-4', label: '150+ min', minDuration: 150, maxDuration: null },
];

export async function calculateTopActors(films) {
  const actorCounts = new Map();

  // If the user has rated films, prefer rated films; otherwise count all watched films
  let hasRatedFilms = false;
  for (let i = 0; i < films.length; i++) {
    if (films[i].userRating != null) {
      hasRatedFilms = true;
      break;
    }
  }

  for (let i = 0; i < films.length; i++) {
    const film = films[i];
    if (hasRatedFilms && film.userRating == null) continue;

    const cast = film.cast;
    if (!cast || !Array.isArray(cast)) continue;

    const posterUrl = film.posterUrl || film.poster || '';
    for (let c = 0; c < cast.length; c++) {
      const actor = cast[c];
      let entry = actorCounts.get(actor);
      if (!entry) {
        entry = {
          name: actor,
          count: 1,
          movies: [{ title: film.title, posterUrl }],
        };
        actorCounts.set(actor, entry);
      } else {
        entry.count++;
        if (entry.movies.length < 5) {
          entry.movies.push({ title: film.title, posterUrl });
        }
      }
    }
  }

  // Bounded top-12 selection (O(A) instead of sorting all unique actors O(A log A))
  // Preserves insertion order on ties just like V8 stable sort.
  const TOP_N = 12;
  const topActors = [];
  for (const entry of actorCounts.values()) {
    const len = topActors.length;
    if (len < TOP_N || entry.count > topActors[len - 1].count) {
      let pos = len < TOP_N ? len : TOP_N - 1;
      while (pos > 0 && entry.count > topActors[pos - 1].count) {
        topActors[pos] = topActors[pos - 1];
        pos--;
      }
      topActors[pos] = entry;
    }
  }

  // Fetch TMDB photos for top actors
  const topCastPromises = topActors.map(async (actor) => {
    const photoUrl = await getActorPhotoUrl(actor.name);
    return { ...actor, photoUrl };
  });

  return Promise.all(topCastPromises);
}

/**
 * Calculates the distribution of ratings in 0.5 buckets.
 * @param {Array} ratings - Array of rating numbers (0-5).
 * @returns {Object} - Map of buckets to counts.
 */
export function calculateRatingDistribution(ratings) {
  const distribution = {
    '0-0.5': 0,
    '0.5-1': 0,
    '1-1.5': 0,
    '1.5-2': 0,
    '2-2.5': 0,
    '2.5-3': 0,
    '3-3.5': 0,
    '3.5-4': 0,
    '4-4.5': 0,
    '4.5-5': 0,
  };

  for (let i = 0; i < ratings.length; i++) {
    const r = ratings[i];
    if (r <= 0.5) distribution['0-0.5']++;
    else if (r <= 1.0) distribution['0.5-1']++;
    else if (r <= 1.5) distribution['1-1.5']++;
    else if (r <= 2.0) distribution['1.5-2']++;
    else if (r <= 2.5) distribution['2-2.5']++;
    else if (r <= 3.0) distribution['2.5-3']++;
    else if (r <= 3.5) distribution['3-3.5']++;
    else if (r <= 4.0) distribution['3.5-4']++;
    else if (r <= 4.5) distribution['4-4.5']++;
    else distribution['4.5-5']++;
  }

  return distribution;
}

/**
 * Calculates basic stats: average, median, stdDev.
 * @param {Array} ratings - Array of rating numbers.
 * @returns {Object} - { average, median, stdDev }
 */
export function calculateBasicStats(ratings) {
  const n = ratings.length;
  if (n === 0) return { average: 0, median: 0, stdDev: 0 };

  // Copy into Float64Array for native numeric sort (no JS comparator callbacks) while computing sum
  const sorted = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const r = ratings[i];
    sorted[i] = r;
    sum += r;
  }

  const average = sum / n;

  sorted.sort();
  const mid = n >> 1;
  const median = (n & 1) !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  // Single-pass variance without intermediate squareDiffs array
  let sqDiffSum = 0;
  for (let i = 0; i < n; i++) {
    const d = sorted[i] - average;
    sqDiffSum += d * d;
  }
  const stdDev = Math.sqrt(sqDiffSum / n);

  return {
    average: parseFloat(average.toFixed(2)),
    median: parseFloat(median.toFixed(2)),
    stdDev: parseFloat(stdDev.toFixed(2)),
  };
}

/**
 * Calculates community comparison stats.
 * @param {Array} films - Array of film objects with { userRating, averageRating }.
 * @returns {Object} - { averageUserRating, averageCommunityRating }
 */
export function calculateCommunityComparison(films) {
  let userSum = 0;
  let commSum = 0;
  let count = 0;

  for (let i = 0; i < films.length; i++) {
    const f = films[i];
    if (f.userRating != null && f.averageRating != null && f.averageRating > 0) {
      userSum += f.userRating;
      commSum += f.averageRating;
      count++;
    }
  }

  if (count === 0) return { averageUserRating: 0, averageCommunityRating: 0 };

  return {
    averageUserRating: parseFloat((userSum / count).toFixed(2)),
    averageCommunityRating: parseFloat((commSum / count).toFixed(2)),
  };
}

/**
 * Finds rating deviations: Guilty Pleasures, Controversial Picks, Hot Takes, and Skeptic Picks.
 * Accepts movies with either `communityRating` or `averageRating` to avoid whole-array object cloning.
 * When `limit` is provided, maintains bounded top-K lists per category instead of sorting all matches.
 * @param {Array} movies - Array of movie objects with userRating and communityRating/averageRating.
 * @param {number} [limit] - Optional max items per category (e.g. 5).
 * @returns {Object} - { guiltyPleasures, controversialPicks, hotTakes, skepticPicks }
 */
export function findRatingDeviations(movies, limit) {
  if (!movies || movies.length === 0) {
    return { guiltyPleasures: [], controversialPicks: [], hotTakes: [], skepticPicks: [] };
  }

  const guiltyPleasures = [];
  const controversialPicks = [];
  const hotTakes = [];
  const skepticPicks = [];

  if (limit && limit > 0) {
    const gpDiffs = [];
    const cpDiffs = [];
    const htDiffs = [];
    const spDiffs = [];

    const insertTopK = (list, diffs, item, score) => {
      const len = list.length;
      if (len < limit || score > diffs[len - 1]) {
        let pos = len < limit ? len : limit - 1;
        while (pos > 0 && score > diffs[pos - 1]) {
          list[pos] = list[pos - 1];
          diffs[pos] = diffs[pos - 1];
          pos--;
        }
        list[pos] = item;
        diffs[pos] = score;
      }
    };

    for (let i = 0; i < movies.length; i++) {
      const m = movies[i];
      const u = m.userRating;
      const c = m.communityRating ?? m.averageRating;
      if (u == null || !c) continue;

      if (u > c) {
        if (c < 3.4 && u >= 4) {
          insertTopK(guiltyPleasures, gpDiffs, m, u - c);
        } else if (c >= 3.4 && c < 4 && u - c >= 0.6) {
          insertTopK(controversialPicks, cpDiffs, m, u - c);
        }
      } else if (c > u) {
        const diff = c - u;
        if (diff >= 0.8) {
          if (c >= 3.6) {
            insertTopK(hotTakes, htDiffs, m, diff);
          } else if (c < 3.5) {
            insertTopK(skepticPicks, spDiffs, m, diff);
          }
        }
      }
    }

    return { guiltyPleasures, controversialPicks, hotTakes, skepticPicks };
  }

  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    const u = m.userRating;
    const c = m.communityRating ?? m.averageRating;
    if (u == null || !c) continue;

    if (u > c) {
      if (c < 3.4 && u >= 4) {
        guiltyPleasures.push(m);
      } else if (c >= 3.4 && c < 4 && u - c >= 0.6) {
        controversialPicks.push(m);
      }
    } else if (c > u) {
      const diff = c - u;
      if (diff >= 0.8) {
        if (c >= 3.6) {
          hotTakes.push(m);
        } else if (c < 3.5) {
          skepticPicks.push(m);
        }
      }
    }
  }

  const sortUserOverComm = (a, b) =>
    b.userRating -
    (b.communityRating ?? b.averageRating) -
    (a.userRating - (a.communityRating ?? a.averageRating));

  const sortCommOverUser = (a, b) =>
    (b.communityRating ?? b.averageRating) -
    b.userRating -
    ((a.communityRating ?? a.averageRating) - a.userRating);

  guiltyPleasures.sort(sortUserOverComm);
  controversialPicks.sort(sortUserOverComm);
  hotTakes.sort(sortCommOverUser);
  skepticPicks.sort(sortCommOverUser);

  return {
    guiltyPleasures,
    controversialPicks,
    hotTakes,
    skepticPicks,
  };
}

/**
 * Calculates 5 comparison movies representing the user's rating spectrum
 * from their highest rated to lowest rated.
 * Uses O(N) counting-bucket order for standard half-star ratings (0.5..5.0),
 * falling back to full sort for non-standard rating scales.
 * @param {Array} movies - Array of movie objects with userRating, title, poster.
 * @returns {Array} - Array of up to 5 movies.
 */
export function calculateComparisonMovies(movies) {
  // Fast O(N) bucket path for standard Letterboxd half-star ratings (0.5..5.0 -> 10 buckets)
  // Bucket index 0 = 5.0 stars, ..., bucket index 9 = 0.5 stars (descending order, preserving stability)
  const buckets = [[], [], [], [], [], [], [], [], [], []];
  let ratedCount = 0;
  let allHalfStar = true;

  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    const r = m.userRating;
    if (r == null) continue;

    ratedCount++;
    const doubled = r * 2;
    if (allHalfStar && r >= 0.5 && r <= 5.0 && doubled === Math.floor(doubled)) {
      buckets[10 - doubled].push(m);
    } else {
      allHalfStar = false;
    }
  }

  const formatMovie = (m) => ({
    movieId: m.slug,
    title: m.title,
    poster: m.poster || '',
    userRating: m.userRating,
  });

  if (ratedCount === 0) return [];

  if (allHalfStar) {
    if (ratedCount <= 5) {
      const out = [];
      for (let b = 0; b < 10; b++) {
        const bucket = buckets[b];
        for (let j = 0; j < bucket.length; j++) {
          out.push(formatMovie(bucket[j]));
        }
      }
      return out;
    }

    const last = ratedCount - 1;
    const targetIndices = [
      0,
      Math.floor(last * 0.25),
      Math.floor(last * 0.5),
      Math.floor(last * 0.75),
      last,
    ];

    const out = new Array(5);
    let offset = 0;
    let t = 0;
    for (let b = 0; b < 10 && t < 5; b++) {
      const bucket = buckets[b];
      const nextOffset = offset + bucket.length;
      while (t < 5 && targetIndices[t] < nextOffset) {
        out[t] = formatMovie(bucket[targetIndices[t] - offset]);
        t++;
      }
      offset = nextOffset;
    }
    return out;
  }

  // Fallback for arbitrary rating scales
  const ratedMovies = [];
  for (let i = 0; i < movies.length; i++) {
    if (movies[i].userRating != null) {
      ratedMovies.push(movies[i]);
    }
  }
  ratedMovies.sort((a, b) => b.userRating - a.userRating);

  if (ratedMovies.length <= 5) {
    return ratedMovies.map(formatMovie);
  }

  const last = ratedMovies.length - 1;
  const indices = [
    0,
    Math.floor(last * 0.25),
    Math.floor(last * 0.5),
    Math.floor(last * 0.75),
    last,
  ];
  return indices.map((index) => formatMovie(ratedMovies[index]));
}

/**
 * Calculates per-genre statistics (User vs Community).
 * @param {Array} films - Array of film objects with { genres, userRating, averageRating, poster, title, slug }.
 * @returns {Array} - Array of genre stats sorted by userWatchCount desc.
 */
export function calculateGenreStats(films) {
  const genreMap = new Map();
  const TOP_EXAMPLES = 5;

  for (let i = 0; i < films.length; i++) {
    const film = films[i];
    const genres = film.genres;
    if (!genres || !Array.isArray(genres)) continue;

    // Only count films the user has rated for user stats
    const isRated = film.userRating !== null && film.userRating !== undefined;
    const rating = film.userRating;
    const commRating = film.averageRating;

    for (let g = 0; g < genres.length; g++) {
      const genreName = genres[g];
      let entry = genreMap.get(genreName);
      if (!entry) {
        entry = {
          name: genreName,
          userRatingSum: 0,
          userRatingCount: 0,
          commRatingSum: 0,
          commRatingCount: 0,
          topFilms: [],
        };
        genreMap.set(genreName, entry);
      }

      if (isRated) {
        entry.userRatingSum += rating;
        entry.userRatingCount += 1;

        // Bounded top-5 insertion (avoids storing and sorting all N rated films per genre)
        const top = entry.topFilms;
        const len = top.length;
        if (len < TOP_EXAMPLES || rating > top[len - 1].userRating) {
          let pos = len < TOP_EXAMPLES ? len : TOP_EXAMPLES - 1;
          while (pos > 0 && rating > top[pos - 1].userRating) {
            top[pos] = top[pos - 1];
            pos--;
          }
          top[pos] = film;
        }
      }

      if (commRating) {
        entry.commRatingSum += commRating;
        entry.commRatingCount += 1;
      }
    }
  }

  const stats = [];
  for (const g of genreMap.values()) {
    if (g.userRatingCount === 0) continue; // Only return genres user has actually rated

    const exampleMovies = g.topFilms.map((f) => ({
      title: f.title,
      posterUrl: f.poster || '',
    }));

    stats.push({
      id: g.name.toLowerCase().replace(/\s+/g, '-'),
      name: g.name,
      userAvgRating: parseFloat((g.userRatingSum / g.userRatingCount).toFixed(2)),
      communityAvgRating:
        g.commRatingCount > 0 ? parseFloat((g.commRatingSum / g.commRatingCount).toFixed(2)) : 0,
      userWatchCount: g.userRatingCount,
      exampleMovies,
    });
  }

  stats.sort((a, b) => b.userWatchCount - a.userWatchCount);

  // -------------------------------------------------------------------------
  // TAG LOGIC (Comfort Zone, Hidden Gem, True Love)
  // -------------------------------------------------------------------------
  if (stats.length > 0) {
    const watchCounts = stats.map((s) => s.userWatchCount).sort((a, b) => a - b);
    const getPercentile = (arr, val) => {
      const idx = arr.findIndex((x) => x >= val);
      return (idx / arr.length) * 100;
    };

    // 1. Comfort Zone: The #1 most watched genre (must have > 5 films to be meaningful)
    const comfortZone = stats[0]; // Already sorted by watchCount desc
    if (comfortZone && comfortZone.userWatchCount > 5) {
      comfortZone.tag = { type: 'comfort_zone', label: 'Comfort Zone' };
    }

    // 2. Assign (True Love / Hidden Gem) - Mutually exclusive with Comfort Zone
    for (let i = 0; i < stats.length; i++) {
      const genre = stats[i];
      if (genre.tag) continue; // Skip if already tagged (e.g. Comfort Zone)

      const percentile = getPercentile(watchCounts, genre.userWatchCount);

      // True Love: High Rating (>= 4.0) AND Significant Watch Count (Top 25% i.e. >= 75th percentile)
      if (genre.userAvgRating >= 4.0 && percentile >= 75) {
        genre.tag = { type: 'true_love', label: 'True Love' };
        continue;
      }

      // Hidden Gem: High Rating (>= 4.0) AND Low Watch Count (Bottom 10% i.e. <= 10th percentile)
      // Must have at least 3 films to be a "trend" not a fluke
      if (genre.userAvgRating >= 4.0 && percentile <= 10 && genre.userWatchCount >= 3) {
        genre.tag = { type: 'hidden_gem', label: 'Hidden Gem' };
      }
    }
  }

  return stats;
}

/**
 * Calculates duration distribution and generates tricky decoy graphs.
 * Single O(N) pass across films instead of 8 filter/reduce passes.
 * @param {Array} films - Array of film objects with { runtime, userRating }.
 * @returns {object} - { realDistribution: DurationBatch[], graphs: DistributionGraph[] }
 */
export function calculateDurationDistribution(films) {
  const watchCounts = [0, 0, 0, 0];
  const ratedCounts = [0, 0, 0, 0];
  const ratingSums = [0, 0, 0, 0];

  for (let i = 0; i < films.length; i++) {
    const f = films[i];
    const rt = f.runtime;
    if (rt == null || rt < 0) continue;

    let bIdx;
    if (rt <= 89) bIdx = 0;
    else if (rt <= 119) bIdx = 1;
    else if (rt <= 149) bIdx = 2;
    else bIdx = 3;

    watchCounts[bIdx]++;
    if (f.userRating != null) {
      ratedCounts[bIdx]++;
      ratingSums[bIdx] += f.userRating;
    }
  }

  const bucketData = DURATION_BUCKETS.map((bucket, idx) => ({
    id: bucket.id,
    label: bucket.label,
    avgRating:
      ratedCounts[idx] > 0 ? parseFloat((ratingSums[idx] / ratedCounts[idx]).toFixed(1)) : 0,
    watchCount: watchCounts[idx],
    minDuration: bucket.minDuration,
    maxDuration: bucket.maxDuration,
  }));

  // Generate 3 tricky decoy distributions based on the real data
  const decoys = generateDecoyDistributions(bucketData);

  // Build graphs array: real + decoys, then shuffle
  const graphs = [
    { id: 'graph-1', isActual: true, batches: bucketData },
    ...decoys.map((d, i) => ({ id: `graph-${i + 2}`, isActual: false, batches: d })),
  ];

  // Shuffle using Fisher-Yates
  for (let i = graphs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [graphs[i], graphs[j]] = [graphs[j], graphs[i]];
  }

  return { realDistribution: bucketData, graphs };
}

/**
 * Generates 3 decoy distributions that look similar to the real one
 * but have meaningful differences.
 */
function generateDecoyDistributions(realBatches) {
  const totalWatched = realBatches.reduce((s, b) => s + b.watchCount, 0);
  if (totalWatched === 0) return [realBatches, realBatches, realBatches];

  // Strategy 1: Swap the two highest bars
  const decoy1 = createSwappedDecoy(realBatches);

  // Strategy 2: Redistribute — take from the dominant bucket, give to the smallest
  const decoy2 = createRedistributedDecoy(realBatches, totalWatched);

  // Strategy 3: Flip/mirror the distribution
  const decoy3 = createMirroredDecoy(realBatches);

  return [decoy1, decoy2, decoy3];
}

function createSwappedDecoy(batches) {
  const sorted = [...batches].sort((a, b) => b.watchCount - a.watchCount);
  const result = batches.map((b) => ({ ...b }));

  if (sorted.length >= 2) {
    const idx1 = result.findIndex((b) => b.id === sorted[0].id);
    const idx2 = result.findIndex((b) => b.id === sorted[1].id);
    // Swap watch counts and ratings
    const tempCount = result[idx1].watchCount;
    const tempRating = result[idx1].avgRating;
    result[idx1].watchCount = result[idx2].watchCount;
    result[idx1].avgRating = result[idx2].avgRating;
    result[idx2].watchCount = tempCount;
    result[idx2].avgRating = tempRating;
  }

  return result;
}

function createRedistributedDecoy(batches, _total) {
  const result = batches.map((b) => ({ ...b }));

  // Find dominant and smallest
  let maxIdx = 0,
    minIdx = 0;
  result.forEach((b, i) => {
    if (b.watchCount > result[maxIdx].watchCount) maxIdx = i;
    if (b.watchCount < result[minIdx].watchCount) minIdx = i;
  });

  if (maxIdx !== minIdx) {
    // Transfer ~30-40% from dominant to smallest
    const transfer = Math.round(result[maxIdx].watchCount * (0.3 + Math.random() * 0.1));
    result[maxIdx].watchCount = Math.max(1, result[maxIdx].watchCount - transfer);
    result[minIdx].watchCount += transfer;

    // Slightly perturb ratings (±0.3)
    result.forEach((b) => {
      b.avgRating = parseFloat(
        Math.max(0.5, Math.min(5, b.avgRating + (Math.random() - 0.5) * 0.6)).toFixed(1)
      );
    });
  }

  return result;
}

function createMirroredDecoy(batches) {
  const counts = batches.map((b) => b.watchCount);
  const ratings = batches.map((b) => b.avgRating);
  const reversedCounts = [...counts].reverse();
  const reversedRatings = [...ratings].reverse();

  return batches.map((b, i) => ({
    ...b,
    watchCount: reversedCounts[i],
    avgRating: reversedRatings[i],
  }));
}

/**
 * Calculates per-country statistics from user's film list.
 * @param {Array} films - Array of film objects with { countries, userRating, title, poster }.
 * @returns {Array} - Array of country stats sorted by watchCount desc.
 */
export function calculateCountryStats(films) {
  const countryMap = new Map();

  for (let i = 0; i < films.length; i++) {
    const film = films[i];
    const countries = film.countries;
    if (!countries || !Array.isArray(countries)) continue;

    const isRated = film.userRating !== null && film.userRating !== undefined;
    const posterUrl = film.poster || film.posterUrl || '';

    for (let c = 0; c < countries.length; c++) {
      const countryName = countries[c];
      let entry = countryMap.get(countryName);
      if (!entry) {
        entry = {
          name: countryName,
          slug: countryName.toLowerCase().replace(/\s+/g, '-'),
          ratingSum: 0,
          ratingCount: 0,
          watchCount: 0,
          films: [],
        };
        countryMap.set(countryName, entry);
      }

      entry.watchCount++;
      if (isRated) {
        entry.ratingSum += film.userRating;
        entry.ratingCount++;
      }

      if (entry.films.length < 5) {
        entry.films.push({
          title: film.title,
          posterUrl,
        });
      }
    }
  }

  const results = [];
  for (const c of countryMap.values()) {
    if (c.watchCount === 0) continue;
    results.push({
      name: c.name,
      slug: c.slug,
      watchCount: c.watchCount,
      avgRating: c.ratingCount > 0 ? parseFloat((c.ratingSum / c.ratingCount).toFixed(2)) : 0,
      topMovies: c.films,
    });
  }

  return results.sort((a, b) => b.watchCount - a.watchCount);
}
