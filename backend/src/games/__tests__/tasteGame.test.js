import { describe, it, expect } from 'vitest';
import { generateTasteGame } from '../tasteGame.js';

describe('generateTasteGame', () => {
  it('neutralizes rating styles by normalizing user and community scales independently', () => {
    const mockFilms = [
      { slug: 'film-a', ratingCount: 1000, averageRating: 3.0, userRating: 4.0 },
      { slug: 'film-b', ratingCount: 1000, averageRating: 4.0, userRating: 5.0 },
    ];

    const { movies } = generateTasteGame(mockFilms);

    expect(movies.find((m) => m.id === 'film-a').divergence).toBeCloseTo(0);
    expect(movies.find((m) => m.id === 'film-b').divergence).toBeCloseTo(0);
  });

  it('calculates maximum divergence when relative rankings are inverted', () => {
    const mockFilms = [
      { slug: 'my-favorite-their-worst', ratingCount: 1000, averageRating: 2.0, userRating: 5.0 },
      { slug: 'my-worst-their-favorite', ratingCount: 1000, averageRating: 4.5, userRating: 1.0 },
    ];

    const { movies } = generateTasteGame(mockFilms);

    movies.forEach((m) => {
      expect(m.divergence).toBeCloseTo(1.0);
    });
  });

  it('weights highly rated films more heavily toward the popularity centroid', () => {
    const mockFilms = [
      { slug: 'high-rated-niche', ratingCount: 100, averageRating: 3.5, userRating: 5.0 },
      { slug: 'low-rated-popular', ratingCount: 1000000, averageRating: 4.0, userRating: 1.0 },
    ];

    const result = generateTasteGame(mockFilms);

    expect(result.actualPopularity).toBeLessThan(0.3);
  });

  it('handles identical ratings without division by zero or NaN', () => {
    const identicalFilms = [
      { slug: 'f1', ratingCount: 1000, averageRating: 3.5, userRating: 4.0 },
      { slug: 'f2', ratingCount: 1000, averageRating: 3.5, userRating: 4.0 },
    ];

    const result = generateTasteGame(identicalFilms);

    expect(Number.isNaN(result.actualPopularity)).toBe(false);
    expect(Number.isNaN(result.actualAlignment)).toBe(false);
    expect(result.movies[0].divergence).toBe(0);
  });

  it('handles empty or incomplete datasets gracefully', () => {
    expect(generateTasteGame([])).toEqual({
      movies: [],
      actualPopularity: 0.5,
      actualAlignment: 0.5,
    });

    const incomplete = [
      { slug: 'no-user-rating', ratingCount: 500, averageRating: 3.5, userRating: null },
      { slug: 'no-count', ratingCount: null, averageRating: 3.5, userRating: 4.0 },
    ];
    expect(generateTasteGame(incomplete)).toEqual({
      movies: [],
      actualPopularity: 0.5,
      actualAlignment: 0.5,
    });
  });

  it('scales cleanly to large (5,000-film) accounts, preserving exact centroid and extremes while capping plot points', () => {
    const largeCatalog = Array.from({ length: 5000 }, (_, i) => ({
      slug: `film-${i}`,
      title: `Film ${i}`,
      poster: `/p-${i}.jpg`,
      ratingCount: (i + 1) * 100,
      averageRating: 2.5 + (i % 5) * 0.5,
      userRating: 2.0 + (i % 6) * 0.5,
    }));
    // Inject one extreme outlier (absDiff = 4.0) and one exact alignment (absDiff = 0)
    largeCatalog[1234] = {
      slug: 'extreme-outlier',
      title: 'Extreme Outlier',
      poster: '/extreme.jpg',
      ratingCount: 50000,
      averageRating: 1.0,
      userRating: 5.0,
    };

    const capped = generateTasteGame(largeCatalog);
    const uncapped = generateTasteGame(largeCatalog, { maxPoints: 5000 });

    expect(capped.movies).toHaveLength(400);
    expect(new Set(capped.movies.map((m) => m.id)).size).toBe(400);
    expect(capped.movies.some((m) => m.id === 'extreme-outlier')).toBe(true);

    // Downsampling decorative points must NOT alter the 100%-movie centroid
    expect(capped.actualPopularity).toBeCloseTo(uncapped.actualPopularity, 10);
    expect(capped.actualAlignment).toBeCloseTo(uncapped.actualAlignment, 10);
    expect(capped.actualPopularity).toBeGreaterThanOrEqual(0);
    expect(capped.actualPopularity).toBeLessThanOrEqual(1);
    expect(capped.actualAlignment).toBeGreaterThanOrEqual(0);
    expect(capped.actualAlignment).toBeLessThanOrEqual(1);
  });

  it('filters NaN/negative ratingCount inputs and strictly respects small maxPoints budgets', () => {
    const films = [
      { slug: 'nan-count', ratingCount: Number.NaN, averageRating: 3.5, userRating: 4.0 },
      { slug: 'neg-count', ratingCount: -50, averageRating: 3.5, userRating: 4.0 },
      { slug: 'nan-user', ratingCount: 1000, averageRating: 3.5, userRating: Number.NaN },
      ...Array.from({ length: 12 }, (_, i) => ({
        slug: `valid-${i}`,
        title: `Valid ${i}`,
        poster: `/v-${i}.jpg`,
        ratingCount: (i + 1) * 500,
        averageRating: 2.0 + (i % 5) * 0.5,
        userRating: 1.5 + (i % 7) * 0.5,
      })),
    ];

    const result = generateTasteGame(films, { maxPoints: 5 });

    expect(result.movies).toHaveLength(5);
    expect(new Set(result.movies.map((m) => m.id)).size).toBe(5);
    expect(Number.isFinite(result.actualPopularity)).toBe(true);
    expect(Number.isFinite(result.actualAlignment)).toBe(true);
    result.movies.forEach((m) => {
      expect(m.id).not.toMatch(/^(nan|neg)-/);
      expect(Number.isFinite(m.popularity)).toBe(true);
      expect(Number.isFinite(m.divergence)).toBe(true);
    });
  });
});
