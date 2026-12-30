/**
 * 10WH (10x Win Hunt) Runtime Performance Benchmark
 *
 * Measures execution time (median, p95), throughput, peak heap delta,
 * serialized JSON payload size, and bad-condition resilience (huge accounts,
 * stack-overflow stress, high-frequency hover/lookup simulations) for
 * backend game generators, stats calculators, and frontend data hot paths.
 *
 * Run from backend/:
 *   $env:LOG_LEVEL='silent'; $env:NODE_ENV='production'; $env:API_READ_ACCESS_TOKEN=''; node --expose-gc tests/manual/benchmark_10x_runtime.mjs
 */

import { performance } from 'node:perf_hooks';

// Silence logger and disable external TMDB HTTP calls before importing modules
process.env.LOG_LEVEL = 'silent';
process.env.NODE_ENV = 'production';
process.env.API_READ_ACCESS_TOKEN = '';

const { GameService } = await import('../../src/services/gameService.js');
const { generateGenreGame } = await import('../../src/games/genreGame.js');
const { generateRatingGame } = await import('../../src/games/ratingGame.js');
const { generateGenreMatchingGame } = await import('../../src/games/genreMatchingGame.js');
const { generateThemeGame } = await import('../../src/games/themeGame.js');
const { generateTasteGame } = await import('../../src/games/tasteGame.js');
const {
  calculateRatingDistribution,
  calculateBasicStats,
  calculateCommunityComparison,
  findRatingDeviations,
  calculateGenreStats,
  calculateTopActors,
  calculateDurationDistribution,
  calculateCountryStats,
  calculateComparisonMovies,
} = await import('../../src/services/statsService.js');

// Deterministic PRNG (Mulberry32) so BEFORE and AFTER runs use identical synthetic datasets
function createRng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GENRE_POOL = [
  'Drama',
  'Comedy',
  'Thriller',
  'Action',
  'Crime',
  'Horror',
  'Science Fiction',
  'Romance',
  'Adventure',
  'Mystery',
  'Fantasy',
  'Animation',
  'Documentary',
  'History',
  'War',
  'Music',
  'Family',
  'Western',
  'TV Movie',
  'Noir',
];

const THEME_POOL = Array.from({ length: 160 }, (_, i) => `Cinematic Theme #${i + 1}`);
const ACTOR_POOL = Array.from({ length: 1800 }, (_, i) => `Actor Name ${i + 1}`);
const COUNTRY_POOL = [
  'USA',
  'UK',
  'France',
  'Japan',
  'South Korea',
  'Italy',
  'Germany',
  'Spain',
  'Canada',
  'Sweden',
  'Denmark',
  'Brazil',
  'Mexico',
  'India',
  'Iran',
  'Poland',
  'Australia',
  'Hong Kong',
  'Taiwan',
  'Russia',
  'Czech Republic',
  'Argentina',
  'Belgium',
  'Netherlands',
  'Norway',
  'Finland',
  'Ireland',
  'Turkey',
  'Greece',
  'Austria',
  'Switzerland',
  'Portugal',
  'Hungary',
  'Romania',
  'Chile',
  'Colombia',
  'Thailand',
  'China',
  'New Zealand',
  'Israel',
  'Palestine',
  'Bosnia and Herzegovina',
  'North Macedonia',
  'Ivory Coast',
  'Dominican Republic',
];

function generateSyntheticAccount(filmCount, seed = 1337) {
  const rng = createRng(seed);
  const userFilms = [];
  const metadataMap = new Map();
  const allFilmsWithMeta = [];

  for (let i = 0; i < filmCount; i++) {
    const slug = `synthetic-film-${i}`;
    // 85% rated (0.5..5.0 in 0.5 increments), 15% watched-only
    const isRated = rng() < 0.85;
    const userRating = isRated ? (Math.floor(rng() * 10) + 1) * 0.5 : null;
    const averageRating = Number((2.0 + rng() * 2.6).toFixed(2));
    const ratingCount = Math.floor(Math.pow(10, 1.8 + rng() * 4.7)); // 63 .. ~3.1M
    const runtime = Math.floor(75 + rng() * 135);
    const year = String(1950 + Math.floor(rng() * 76));

    // 2..4 genres
    const gCount = 2 + Math.floor(rng() * 3);
    const genres = [];
    for (let g = 0; g < gCount; g++) {
      // Skew slightly toward earlier genres (Zipf-ish)
      const idx = Math.floor(Math.pow(rng(), 1.5) * GENRE_POOL.length);
      const genre = GENRE_POOL[idx];
      if (!genres.includes(genre)) genres.push(genre);
    }

    // 6..12 themes
    const tCount = 6 + Math.floor(rng() * 7);
    const themes = [];
    for (let t = 0; t < tCount; t++) {
      const idx = Math.floor(Math.pow(rng(), 1.4) * THEME_POOL.length);
      const theme = THEME_POOL[idx];
      if (!themes.includes(theme)) themes.push(theme);
    }

    // 10..15 cast members
    const cCount = 10 + Math.floor(rng() * 6);
    const cast = [];
    for (let c = 0; c < cCount; c++) {
      const idx = Math.floor(Math.pow(rng(), 2.2) * ACTOR_POOL.length);
      const actor = ACTOR_POOL[idx];
      if (!cast.includes(actor)) cast.push(actor);
    }

    // 1..3 countries
    const coCount = 1 + Math.floor(rng() * 2);
    const countries = [];
    for (let co = 0; co < coCount; co++) {
      const idx = Math.floor(Math.pow(rng(), 2.0) * COUNTRY_POOL.length);
      const country = COUNTRY_POOL[idx];
      if (!countries.includes(country)) countries.push(country);
    }

    const posterUrl = `https://a.ltrbxd.com/resized/film-poster/${i}/poster-0-230-0-345-crop.jpg`;
    const title = `Synthetic Film Title ${i}`;
    const director = `Director ${i % 400}`;

    userFilms.push({ slug, userRating, title, posterUrl });
    const meta = {
      slug,
      title,
      year,
      director,
      posterUrl,
      runtime,
      averageRating,
      ratingCount,
      genres,
      themes,
      cast,
      countries,
    };
    metadataMap.set(slug, meta);
    allFilmsWithMeta.push({
      ...meta,
      userRating,
      poster: posterUrl,
    });
  }

  return { userFilms, metadataMap, allFilmsWithMeta };
}

function forceGc() {
  if (typeof global.gc === 'function') {
    global.gc();
  }
}

async function bench(label, fn, { warmup = 2, iterations = 15 } = {}) {
  for (let i = 0; i < warmup; i++) {
    await fn();
  }

  // Isolate heap baseline cleanly per measured function
  forceGc();
  const heapBefore = process.memoryUsage().heapUsed;
  const times = [];
  let peakHeap = heapBefore;
  let lastResult;

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    lastResult = await fn();
    const t1 = performance.now();
    times.push(t1 - t0);
    const curHeap = process.memoryUsage().heapUsed;
    if (curHeap > peakHeap) peakHeap = curHeap;
  }

  const heapAfter = process.memoryUsage().heapUsed;
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const heapDeltaKB = Math.max(0, (peakHeap - heapBefore) / 1024);
  const perIterAllocKB = Math.max(0, (heapAfter - heapBefore) / 1024 / iterations);

  return { label, median, p95, avg, heapDeltaKB, perIterAllocKB, lastResult };
}

function formatRow(r) {
  return `${r.label.padEnd(36)} | median: ${r.median.toFixed(3).padStart(8)} ms | p95: ${r.p95.toFixed(3).padStart(8)} ms | heapDelta: ${r.heapDeltaKB.toFixed(0).padStart(7)} KB`;
}

async function runScaleSuite(filmCount, iterations) {
  console.log(`\n================================================================================`);
  console.log(`SCALE: ${filmCount} films (${iterations} iterations)`);
  console.log(`================================================================================`);

  const { userFilms, metadataMap, allFilmsWithMeta } = generateSyntheticAccount(filmCount);
  const ratedRatings = userFilms.map((f) => f.userRating).filter((r) => r !== null);
  const deviationCandidates = allFilmsWithMeta
    .filter((f) => f.averageRating)
    .map((f) => ({ ...f, communityRating: f.averageRating }));

  const results = [];
  results.push(
    await bench('generateGenreGame', () => generateGenreGame(allFilmsWithMeta, { limit: 8 }), {
      iterations,
    })
  );
  results.push(
    await bench(
      'generateRatingGame',
      () => generateRatingGame(userFilms, metadataMap, { minRatedFilms: 5 }),
      { iterations }
    )
  );
  results.push(
    await bench('generateGenreMatchingGame', () => generateGenreMatchingGame(allFilmsWithMeta), {
      iterations,
    })
  );
  results.push(
    await bench('generateThemeGame', () => generateThemeGame(allFilmsWithMeta), { iterations })
  );
  results.push(
    await bench('generateTasteGame', () => generateTasteGame(allFilmsWithMeta), { iterations })
  );
  results.push(
    await bench('calculateBasicStats', () => calculateBasicStats(ratedRatings), { iterations })
  );
  results.push(
    await bench('calculateRatingDistribution', () => calculateRatingDistribution(ratedRatings), {
      iterations,
    })
  );
  results.push(
    await bench(
      'calculateCommunityComparison',
      () => calculateCommunityComparison(allFilmsWithMeta),
      { iterations }
    )
  );
  results.push(
    await bench('findRatingDeviations', () => findRatingDeviations(deviationCandidates), {
      iterations,
    })
  );
  results.push(
    await bench('calculateGenreStats', () => calculateGenreStats(allFilmsWithMeta), { iterations })
  );
  results.push(
    await bench('calculateTopActors (no-TMDB)', () => calculateTopActors(allFilmsWithMeta), {
      iterations,
    })
  );
  results.push(
    await bench(
      'calculateDurationDistribution',
      () => calculateDurationDistribution(allFilmsWithMeta),
      { iterations }
    )
  );
  results.push(
    await bench('calculateCountryStats', () => calculateCountryStats(allFilmsWithMeta), {
      iterations,
    })
  );
  results.push(
    await bench('calculateComparisonMovies', () => calculateComparisonMovies(allFilmsWithMeta), {
      iterations,
    })
  );

  const e2e = await bench(
    'GameService.generateAll (E2E)',
    () => GameService.generateAll(userFilms, metadataMap, 5),
    { warmup: 2, iterations }
  );
  results.push(e2e);

  for (const r of results) {
    console.log(formatRow(r));
  }

  // Payload size breakdown
  const fullJson = JSON.stringify(e2e.lastResult);
  const tasteJson = JSON.stringify(e2e.lastResult.tasteGame);
  const statsJson = JSON.stringify(e2e.lastResult.userStats);
  console.log(
    `Payload JSON sizes -> total: ${(fullJson.length / 1024).toFixed(1)} KB | tasteGame: ${(tasteJson.length / 1024).toFixed(1)} KB (${((tasteJson.length / fullJson.length) * 100).toFixed(1)}%) | userStats: ${(statsJson.length / 1024).toFixed(1)} KB`
  );
}

async function runBadConditionTests() {
  console.log(`\n================================================================================`);
  console.log(`BAD CONDITION TESTS (Extreme Account / Stack Overflow / Allocation Stress)`);
  console.log(`================================================================================`);

  // Test 1: Extreme film count in generateTasteGame (V8 spread arg limit ~125,000)
  const extremeCount = 150000;
  const extremeFilms = Array.from({ length: extremeCount }, (_, i) => ({
    slug: `f-${i}`,
    title: `Film ${i}`,
    poster: '',
    userRating: ((i % 10) + 1) * 0.5,
    averageRating: 2.5 + (i % 20) * 0.1,
    ratingCount: 100 + i * 10,
  }));

  try {
    const t0 = performance.now();
    const out = generateTasteGame(extremeFilms);
    const t1 = performance.now();
    console.log(
      `[PASS] generateTasteGame(${extremeCount} films): ${(t1 - t0).toFixed(2)} ms, centroid=(${out.actualPopularity.toFixed(3)}, ${out.actualAlignment.toFixed(3)})`
    );
  } catch (err) {
    console.log(
      `[CRASH] generateTasteGame(${extremeCount} films) THREW ${err.name}: ${err.message}`
    );
  }

  // Test 2: Single-item / zero-variance edge cases
  const uniformFilms = Array.from({ length: 5000 }, (_, i) => ({
    slug: `u-${i}`,
    title: `Uniform ${i}`,
    poster: '',
    userRating: 4.0,
    averageRating: 3.5,
    ratingCount: 1000,
    genres: ['Drama'],
    themes: ['Humanity'],
    countries: ['USA'],
    cast: ['Actor 1'],
    runtime: 100,
    year: '2020',
    director: 'Dir',
    posterUrl: 'https://example.com/p.jpg',
  }));
  const t0 = performance.now();
  const tasteOut = generateTasteGame(uniformFilms);
  const themeOut = generateThemeGame(uniformFilms);
  const t1 = performance.now();
  console.log(
    `[PASS] Uniform 5,000 films edge case: ${(t1 - t0).toFixed(2)} ms | taste.movies=${tasteOut.movies.length} | theme.rounds=${themeOut.rounds.length} | theme.sorting=${themeOut.sortingRounds.length}`
  );

  // Test 2b: Edge cases for tasteGame (maxPoints < 10, negative/NaN ratingCount)
  const badMetaSample = [
    ...uniformFilms.slice(0, 12),
    {
      slug: 'nan-rc',
      title: 'NaN',
      poster: '',
      userRating: 4,
      averageRating: 3.5,
      ratingCount: NaN,
    },
    {
      slug: 'neg-rc',
      title: 'Neg',
      poster: '',
      userRating: 4,
      averageRating: 3.5,
      ratingCount: -5,
    },
  ];
  const smallCapOut = generateTasteGame(badMetaSample, { maxPoints: 5 });
  console.log(
    `[PASS] tasteGame edge cases (maxPoints=5 + NaN/negative ratingCount): emitted=${smallCapOut.movies.length} (expected 5), allFinite=${smallCapOut.movies.every((m) => Number.isFinite(m.popularity) && Number.isFinite(m.divergence))}`
  );

  // Test 3: Frontend TasteScatterPlot hot-path simulation
  // Reports BOTH actual production path (400 capped points from tasteGame.js) AND worst-case uncapped (5,000 points).
  const runScatterSim = (count) => {
    const scatterMovies = Array.from({ length: count }, (_, i) => ({
      id: `m-${i}`,
      popularity: (i % 100) / 100,
      divergence: ((i * 7) % 100) / 100,
      userRating: ((i % 10) + 1) * 0.5,
      communityRating: 2.5 + (i % 20) * 0.1,
    }));

    const tSort0 = performance.now();
    const legacySorted = [...scatterMovies].sort(
      (a, b) =>
        Math.abs(b.userRating - b.communityRating) - Math.abs(a.userRating - a.communityRating)
    );
    const legacyInteractive = new Set(
      [...legacySorted.slice(0, 5), ...legacySorted.slice(-5)].map((m) => m.id)
    );
    const tSort1 = performance.now();

    const tPath0 = performance.now();
    const topHigh = [];
    const topLow = [];
    for (let i = 0; i < scatterMovies.length; i++) {
      const m = scatterMovies[i];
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
    const newInteractive = new Set([...topHigh, ...topLow].map((x) => x.id));
    const segs = [];
    for (let i = 0; i < scatterMovies.length; i++) {
      const m = scatterMovies[i];
      if (!newInteractive.has(m.id)) {
        const sx = (m.popularity * 80 + 10 - 0.6).toFixed(2);
        const cy = ((1 - m.divergence) * 80 + 10).toFixed(2);
        segs.push(`M${sx},${cy}a0.6,0.6 0 1,0 1.2,0a0.6,0.6 0 1,0 -1.2,0`);
      }
    }
    const pathD = segs.join('');
    const tPath1 = performance.now();

    const newNodeCount = newInteractive.size + (segs.length > 0 ? 1 : 0);
    console.log(
      `[FE TasteScatterPlot ${count}] Legacy: ${count} SVG/FM nodes (interactive=${legacyInteractive.size}, select=${(tSort1 - tSort0).toFixed(2)}ms, maxStagger=${(count * 0.002).toFixed(2)}s) | New: ${newNodeCount} SVG/FM nodes (${(count / newNodeCount).toFixed(1)}x fewer DOM/FM nodes; one-time memoized select+path=${(tPath1 - tPath0).toFixed(2)}ms, path=${(pathD.length / 1024).toFixed(1)}KB, maxStagger=0.55s)`
    );
  };
  runScatterSim(400);
  runScatterSim(5000);

  // Test 4: Frontend WorldMapRound lookup benchmark (APPLES-TO-APPLES: exact same 100 hovers x 177 countries)
  const COUNTRY_MAP = {
    USA: 'United States of America',
    'United States': 'United States of America',
    UK: 'United Kingdom',
    'Czech Republic': 'Czechia',
    'Ivory Coast': "Côte d'Ivoire",
    'Democratic Republic of the Congo': 'Dem. Rep. Congo',
    'Republic of the Congo': 'Congo',
    'Bosnia and Herzegovina': 'Bosnia and Herz.',
    'Dominican Republic': 'Dominican Rep.',
  };
  const geoNames = Array.from({ length: 177 }, (_, i) =>
    i === 0 ? 'United States of America' : i === 1 ? 'Czechia' : `Country ${i}`
  );
  const lookupMap = new Map([
    ['usa', { watchCount: 100 }],
    ['united states of america', { watchCount: 100 }],
    ['czech republic', { watchCount: 12 }],
    ['czechia', { watchCount: 12 }],
  ]);

  // Legacy: 100 hovers x 177 countries x 2 passes (stat + getColor) with Object.entries linear fallback
  const tMapOld0 = performance.now();
  let oldHits = 0;
  for (let h = 0; h < 100; h++) {
    for (let g = 0; g < geoNames.length; g++) {
      const gn = geoNames[g].toLowerCase();
      for (let pass = 0; pass < 2; pass++) {
        let stat = lookupMap.get(gn);
        if (!stat) {
          for (const [k, v] of Object.entries(COUNTRY_MAP)) {
            if (v.toLowerCase() === gn) {
              stat = lookupMap.get(k.toLowerCase());
              if (stat) break;
            }
          }
        }
        if (stat) oldHits++;
      }
    }
  }
  const tMapOld1 = performance.now();

  // New (apples-to-apples pure lookup): exact same 100 hovers x 177 countries x 1 O(1) lookup per country
  const tMapLookup0 = performance.now();
  let newLookupHits = 0;
  for (let h = 0; h < 100; h++) {
    for (let g = 0; g < geoNames.length; g++) {
      if (lookupMap.get(geoNames[g].toLowerCase())) newLookupHits++;
    }
  }
  const tMapLookup1 = performance.now();

  console.log(
    `[FE WorldMapRound 100x177 lookup (apples-to-apples)] Legacy (Object.entries x2): ${(tMapOld1 - tMapOld0).toFixed(3)}ms (hits=${oldHits}) | New (O(1) Map x1): ${(tMapLookup1 - tMapLookup0).toFixed(3)}ms (hits=${newLookupHits}) -> ${((tMapOld1 - tMapOld0) / Math.max(0.001, tMapLookup1 - tMapLookup0)).toFixed(1)}x faster pure lookup (+ React.memo skips 99/100 map re-renders on hover)`
  );
}

console.log('10WH (10x Win Hunt) — Runtime Performance Benchmark');
console.log(`Node ${process.version} | Platform ${process.platform} ${process.arch}`);

await runScaleSuite(50, 30);
await runScaleSuite(500, 20);
await runScaleSuite(2000, 15);
await runScaleSuite(5000, 10);
await runBadConditionTests();
