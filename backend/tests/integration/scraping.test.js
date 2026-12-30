/**
 * Integration Test: Letterboxd Scraping Service
 *
 * Tests `letterboxd-scraper-engine` against the live Letterboxd website.
 * Run with: npm run test:integration
 */

import 'dotenv/config';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { scrapeUserFilmsList, closeBrowserSession } from 'letterboxd-scraper-engine';

const TEST_USERNAME = process.env.TEST_USERNAME || 'bcaglaraydin';

describe('Letterboxd Scraping Service', () => {
  let films = [];

  beforeAll(async () => {
    films = await scrapeUserFilmsList(TEST_USERNAME);
  }, 120000);

  afterAll(async () => {
    await closeBrowserSession();
  });

  it('scrapes a non-empty list of films with valid slugs and titles', () => {
    expect(Array.isArray(films)).toBe(true);
    expect(films.length).toBeGreaterThanOrEqual(1);

    films.slice(0, 10).forEach((film) => {
      expect(typeof film.slug).toBe('string');
      expect(film.slug).toMatch(/^[a-z0-9-]+$/);
      expect(typeof film.title).toBe('string');
      expect(film.title.length).toBeGreaterThan(0);
    });
  });

  it('extracts user ratings on the 0.5-5.0 half-star scale', () => {
    const ratedFilms = films.filter((f) => f.userRating !== null);
    expect(ratedFilms.length).toBeGreaterThan(0);

    ratedFilms.slice(0, 20).forEach((film) => {
      expect(film.userRating).toBeGreaterThanOrEqual(0.5);
      expect(film.userRating).toBeLessThanOrEqual(5);
      expect(film.userRating % 0.5).toBe(0);
    });
  });

  it('returns valid HTTPS poster URLs when present', () => {
    const filmsWithPosters = films.filter((f) => f.posterUrl);
    filmsWithPosters.slice(0, 10).forEach((film) => {
      expect(film.posterUrl).toMatch(/^https:\/\//);
    });
  });
});
