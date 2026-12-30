import { describe, it, expect, vi } from 'vitest';

vi.mock('../tmdbService.js', () => ({
  getActorPhotoUrl: vi.fn().mockResolvedValue('mock-url.jpg'),
}));

import {
  calculateGenreStats,
  calculateTopActors,
  calculateBasicStats,
  calculateCommunityComparison,
  findRatingDeviations,
  calculateDurationDistribution,
  calculateCountryStats,
  calculateComparisonMovies,
} from '../statsService.js';

describe('calculateGenreStats', () => {
  it('calculates per-genre user/community averages and keeps top 5 exampleMovies by rating', () => {
    const films = [
      { genres: ['Action'], userRating: 2.0, averageRating: 3.5, poster: 'p1', title: 'M1' },
      { genres: ['Action'], userRating: 5.0, averageRating: 4.0, poster: 'p2', title: 'M2' },
      { genres: ['Action'], userRating: 3.5, averageRating: 3.5, poster: 'p3', title: 'M3' },
      { genres: ['Action'], userRating: 4.5, averageRating: 4.0, poster: 'p4', title: 'M4' },
      { genres: ['Action'], userRating: 3.0, averageRating: 3.5, poster: 'p5', title: 'M5' },
      { genres: ['Action'], userRating: 4.0, averageRating: 3.5, poster: 'p6', title: 'M6' },
    ];

    const stats = calculateGenreStats(films);
    expect(stats).toHaveLength(1);
    expect(stats[0].name).toBe('Action');
    expect(stats[0].userAvgRating).toBe(3.67);
    expect(stats[0].communityAvgRating).toBe(3.67);
    expect(stats[0].userWatchCount).toBe(6);
    expect(stats[0].exampleMovies).toHaveLength(5);
    expect(stats[0].exampleMovies.map((m) => m.title)).toEqual(['M2', 'M4', 'M6', 'M3', 'M5']);
  });

  it('assigns Comfort Zone tag to top watched genre with > 5 films', () => {
    const films = [
      ...Array.from({ length: 6 }, (_, i) => ({
        genres: ['Action'],
        userRating: 3,
        averageRating: 3,
        poster: 'url',
        title: `Action ${i}`,
      })),
      { genres: ['Comedy'], userRating: 3, averageRating: 3, poster: 'url', title: 'Comedy 1' },
    ];

    const stats = calculateGenreStats(films);
    const action = stats.find((s) => s.name === 'Action');
    expect(action.tag?.type).toBe('comfort_zone');
  });

  it('assigns True Love tag to high-rated (>=4.0) genre in top 75th percentile watch count', () => {
    const films = [
      ...Array.from({ length: 4 }, (_, i) => ({
        genres: ['GenreA'],
        userRating: 4.5,
        title: `A${i}`,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        genres: ['GenreB'],
        userRating: 3,
        title: `B${i}`,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        genres: ['GenreC'],
        userRating: 3,
        title: `C${i}`,
      })),
      { genres: ['GenreD'], userRating: 3, title: 'D0' },
    ];

    const stats = calculateGenreStats(films);
    expect(stats.find((s) => s.name === 'GenreA').tag?.type).toBe('true_love');
  });

  it('assigns Hidden Gem tag to high-rated (>=4.0) genre in bottom 10th percentile with >= 3 films', () => {
    const films = [];
    for (let g = 0; g < 9; g++) {
      for (let f = 0; f < 10; f++) {
        films.push({ genres: [`Genre${g}`], userRating: 3, title: `G${g}F${f}` });
      }
    }
    for (let f = 0; f < 3; f++) {
      films.push({ genres: ['HiddenGemGenre'], userRating: 5, title: `Hidden${f}` });
    }

    const stats = calculateGenreStats(films);
    expect(stats.find((s) => s.name === 'HiddenGemGenre').tag?.type).toBe('hidden_gem');
  });
});

describe('calculateTopActors', () => {
  it('prefers rated films when available and attaches TMDB photoUrl and movie posters', async () => {
    const films = [
      {
        title: 'Film 1',
        userRating: 4.5,
        posterUrl: 'https://example.com/p1.jpg',
        cast: ['Actor A', 'Actor B'],
      },
      {
        title: 'Film 2',
        userRating: 4.0,
        poster: 'https://example.com/p2.jpg',
        cast: ['Actor A', 'Actor C'],
      },
      {
        title: 'Film 3',
        userRating: null,
        posterUrl: 'https://example.com/p3.jpg',
        cast: ['Actor A', 'Actor D'],
      },
    ];

    const result = await calculateTopActors(films);
    expect(result[0].name).toBe('Actor A');
    expect(result[0].count).toBe(2);
    expect(result[0].photoUrl).toBe('mock-url.jpg');
    expect(result[0].movies[0].posterUrl).toBe('https://example.com/p1.jpg');
  });

  it('falls back to all watched films when user has no rated films', async () => {
    const films = [
      {
        title: 'Film 1',
        userRating: null,
        posterUrl: 'https://example.com/p1.jpg',
        cast: ['Actor X', 'Actor Y'],
      },
      {
        title: 'Film 2',
        userRating: null,
        posterUrl: 'https://example.com/p2.jpg',
        cast: ['Actor X'],
      },
    ];

    const result = await calculateTopActors(films);
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('Actor X');
    expect(result[0].count).toBe(2);
  });
});

describe('calculateBasicStats & calculateCommunityComparison', () => {
  it('computes average, odd/even median, and population stdDev accurately', () => {
    expect(calculateBasicStats([])).toEqual({ average: 0, median: 0, stdDev: 0 });
    expect(calculateBasicStats([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({
      average: 5,
      median: 4.5,
      stdDev: 2,
    });
    expect(calculateBasicStats([1, 3, 5])).toEqual({
      average: 3,
      median: 3,
      stdDev: 1.63,
    });
  });

  it('compares user vs community ratings ignoring unrated or zero-average films', () => {
    const films = [
      { userRating: 4.5, averageRating: 3.5 },
      { userRating: 3.5, averageRating: 4.0 },
      { userRating: null, averageRating: 4.5 },
      { userRating: 5.0, averageRating: 0 },
    ];

    expect(calculateCommunityComparison(films)).toEqual({
      averageUserRating: 4,
      averageCommunityRating: 3.75,
    });
    expect(calculateCommunityComparison([])).toEqual({
      averageUserRating: 0,
      averageCommunityRating: 0,
    });
  });
});

describe('findRatingDeviations', () => {
  it('classifies and sorts all four deviation buckets by largest rating gap', () => {
    const movies = [
      // Guilty pleasures: comm < 3.4, user >= 4
      { slug: 'gp-small', userRating: 4.0, communityRating: 3.2 },
      { slug: 'gp-big', userRating: 5.0, communityRating: 2.5 },
      // Controversial picks: 3.4 <= comm < 4.0, user - comm >= 0.6
      { slug: 'cp-1', userRating: 4.5, communityRating: 3.6 },
      // Hot takes: comm >= 3.6, comm - user >= 0.8
      { slug: 'ht-1', userRating: 2.0, communityRating: 4.2 },
      // Skeptic picks: comm < 3.5, comm - user >= 0.8
      { slug: 'sp-1', userRating: 1.0, communityRating: 3.0 },
      // Unrated ignored
      { slug: 'unrated', userRating: null, communityRating: 4.5 },
    ];

    const result = findRatingDeviations(movies);

    expect(result.guiltyPleasures.map((m) => m.slug)).toEqual(['gp-big', 'gp-small']);
    expect(result.controversialPicks.map((m) => m.slug)).toEqual(['cp-1']);
    expect(result.hotTakes.map((m) => m.slug)).toEqual(['ht-1']);
    expect(result.skepticPicks.map((m) => m.slug)).toEqual(['sp-1']);

    // Also accepts raw averageRating field (without pre-cloning communityRating)
    const fromAvg = findRatingDeviations([
      { slug: 'avg-gp', userRating: 5.0, averageRating: 2.5 },
      { slug: 'avg-ht', userRating: 1.5, averageRating: 4.0 },
    ]);
    expect(fromAvg.guiltyPleasures.map((m) => m.slug)).toEqual(['avg-gp']);
    expect(fromAvg.hotTakes.map((m) => m.slug)).toEqual(['avg-ht']);
  });

  it('enforces bounded top-K insertion (limit=5) in strict descending gap order', () => {
    // 8 guilty pleasures with gaps 0.9, 1.1, 1.3, 1.5, 1.7, 1.9, 2.1, 2.3 (in shuffled input order)
    const gpInputs = [
      { slug: 'gp-1.3', userRating: 4.5, averageRating: 3.2 },
      { slug: 'gp-2.3', userRating: 5.0, averageRating: 2.7 },
      { slug: 'gp-0.9', userRating: 4.0, averageRating: 3.1 },
      { slug: 'gp-1.9', userRating: 5.0, averageRating: 3.1 },
      { slug: 'gp-1.1', userRating: 4.0, averageRating: 2.9 },
      { slug: 'gp-2.1', userRating: 5.0, averageRating: 2.9 },
      { slug: 'gp-1.7', userRating: 4.5, averageRating: 2.8 },
      { slug: 'gp-1.5', userRating: 4.5, averageRating: 3.0 },
    ];
    // 7 hot takes with gaps 1.0 .. 2.2 (in shuffled input order)
    const htInputs = [
      { slug: 'ht-1.2', userRating: 2.8, averageRating: 4.0 },
      { slug: 'ht-2.2', userRating: 2.0, averageRating: 4.2 },
      { slug: 'ht-1.0', userRating: 3.0, averageRating: 4.0 },
      { slug: 'ht-1.8', userRating: 2.2, averageRating: 4.0 },
      { slug: 'ht-1.4', userRating: 2.6, averageRating: 4.0 },
      { slug: 'ht-2.0', userRating: 2.0, averageRating: 4.0 },
      { slug: 'ht-1.6', userRating: 2.4, averageRating: 4.0 },
    ];

    const bounded = findRatingDeviations([...gpInputs, ...htInputs], 5);

    expect(bounded.guiltyPleasures.map((m) => m.slug)).toEqual([
      'gp-2.3',
      'gp-2.1',
      'gp-1.9',
      'gp-1.7',
      'gp-1.5',
    ]);
    expect(bounded.hotTakes.map((m) => m.slug)).toEqual([
      'ht-2.2',
      'ht-2.0',
      'ht-1.8',
      'ht-1.6',
      'ht-1.4',
    ]);
  });
});

describe('calculateDurationDistribution, calculateCountryStats & calculateComparisonMovies', () => {
  it('buckets runtimes accurately and builds 4 graphs with exactly 1 actual distribution', () => {
    const films = [
      { runtime: 80, userRating: 4.0 },
      { runtime: 95, userRating: 3.0 },
      { runtime: 115, userRating: 5.0 },
      { runtime: 130, userRating: 4.0 },
      { runtime: 165, userRating: 4.5 },
      { runtime: null, userRating: 5.0 },
    ];

    const { realDistribution, graphs } = calculateDurationDistribution(films);

    expect(realDistribution.map((b) => b.watchCount)).toEqual([1, 2, 1, 1]);
    expect(realDistribution[1].avgRating).toBe(4);
    expect(graphs).toHaveLength(4);
    expect(graphs.filter((g) => g.isActual)).toHaveLength(1);
  });

  it('aggregates country stats sorted by watchCount with avgRating over rated films only', () => {
    const films = [
      { countries: ['France', 'Italy'], userRating: 4.5, title: 'F1', poster: '/1.jpg' },
      { countries: ['France'], userRating: null, title: 'F2', poster: '/2.jpg' },
      { countries: ['France'], userRating: 3.5, title: 'F3', poster: '/3.jpg' },
    ];

    const stats = calculateCountryStats(films);
    expect(stats[0]).toMatchObject({
      name: 'France',
      slug: 'france',
      watchCount: 3,
      avgRating: 4,
    });
    expect(stats[1]).toMatchObject({ name: 'Italy', watchCount: 1, avgRating: 4.5 });
  });

  it('selects 5 representative comparison movies spanning highest to lowest rating', () => {
    const movies = Array.from({ length: 9 }, (_, i) => ({
      slug: `m-${i}`,
      title: `M${i}`,
      poster: `/p${i}.jpg`,
      userRating: 1.0 + i * 0.5, // 1.0 .. 5.0
    }));

    const picked = calculateComparisonMovies(movies);
    expect(picked).toHaveLength(5);
    expect(picked.map((m) => m.userRating)).toEqual([5.0, 4.0, 3.0, 2.0, 1.0]);
  });
});
