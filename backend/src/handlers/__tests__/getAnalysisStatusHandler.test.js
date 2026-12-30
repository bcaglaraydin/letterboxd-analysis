import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/userJobService.js', () => ({
  getUserJob: vi.fn(),
  updateUserJob: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/dynamoDbService.js', () => ({
  batchGet: vi.fn(),
  FILM_FULL_PROJECTION: {
    projectionExpression: 'slug, title, #yr',
    expressionAttributeNames: { '#yr': 'year' },
  },
}));

vi.mock('../../services/gameService.js', () => ({
  GameService: {
    generateAll: vi.fn(),
    generatePartialRatingGame: vi.fn(),
  },
}));

vi.mock('../../services/configService.js', () => ({
  isAnalysisEnabled: vi.fn().mockResolvedValue(true),
}));

import * as statusHandler from '../getAnalysisStatusHandler.js';
import { batchGet } from '../../services/dynamoDbService.js';
import { getUserJob, updateUserJob } from '../../services/userJobService.js';
import { GameService } from '../../services/gameService.js';
import { isAnalysisEnabled } from '../../services/configService.js';

const { handler } = statusHandler;

describe('getAnalysisStatusHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    statusHandler.clearStatusCaches?.();
    isAnalysisEnabled.mockResolvedValue(true);
    process.env.FILMS_TABLE = 'test-table';
  });

  it('returns 503 when global kill-switch is disabled without querying DynamoDB', async () => {
    isAnalysisEnabled.mockResolvedValue(false);

    const result = await handler({ queryStringParameters: { username: 'test' } });

    expect(result.statusCode).toBe(503);
    expect(getUserJob).not.toHaveBeenCalled();
    expect(batchGet).not.toHaveBeenCalled();
  });

  it('returns 400 when username is missing or has invalid format', async () => {
    const missing = await handler({ queryStringParameters: {} });
    expect(missing.statusCode).toBe(400);

    const invalid = await handler({ queryStringParameters: { username: '../bad user' } });
    expect(invalid.statusCode).toBe(400);
    expect(getUserJob).not.toHaveBeenCalled();
  });

  it('returns "ready" with derived userFavorites when all films have metadata', async () => {
    const mockUserFilms = [
      { slug: 'film1', userRating: 5 },
      { slug: 'film2', userRating: 4 },
    ];
    getUserJob.mockResolvedValue({
      films: mockUserFilms,
      favoriteSlugs: ['film1', 'film2', 'missing-fav'],
      tasteMatch: { matches: [{ name: 'Soulmate' }], matchCount: 2 },
    });

    batchGet.mockResolvedValue([
      { slug: 'film1', title: 'Film 1', year: '2020', posterUrl: '/p1.jpg' },
      { slug: 'film2', title: 'Film 2', year: '????', posterUrl: '/p2.jpg' },
    ]);

    GameService.generateAll.mockResolvedValue({
      userStats: { totalMovies: 2 },
      ratingGame: {},
      genreGame: {},
      genreMatchingGame: {},
    });

    const result = await handler({ queryStringParameters: { username: 'test' } });

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);

    expect(body.status).toBe('ready');
    expect(body.progress).toBe(1);
    expect(body.userStats).toEqual({ totalMovies: 2 });
    // Only favorites with valid (non-'????') metadata should be included
    expect(body.tasteMatch.userFavorites).toEqual([
      { slug: 'film1', posterUrl: '/p1.jpg', title: 'Film 1' },
    ]);
    expect(GameService.generateAll).toHaveBeenCalled();
    expect(updateUserJob).toHaveBeenCalledWith(
      'test',
      expect.objectContaining({ status: 'ready', updatedAt: expect.any(Number) })
    );
  });

  it('returns "ready" at the exact tolerance boundary (5 rated films missing metadata)', async () => {
    const mockUserFilms = Array.from({ length: 10 }, (_, i) => ({
      slug: `film${i + 1}`,
      userRating: 5,
    }));
    getUserJob.mockResolvedValue({ films: mockUserFilms });

    batchGet.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ slug: `film${i + 1}`, year: '2020' }))
    );

    GameService.generateAll.mockResolvedValue({
      userStats: { totalMovies: 10 },
      ratingGame: { movies: [] },
      genreGame: {},
      genreMatchingGame: {},
      themeGame: { rounds: [], sortingRounds: [] },
    });

    const result = await handler({ queryStringParameters: { username: 'test' } });

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);

    expect(body.status).toBe('ready');
    expect(GameService.generateAll).toHaveBeenCalled();
    expect(GameService.generatePartialRatingGame).not.toHaveBeenCalled();
  });

  it('returns "partial_ready" when >5 rated films are missing metadata but minFilms is met', async () => {
    const mockUserFilms = Array.from({ length: 11 }, (_, i) => ({
      slug: `film${i + 1}`,
      userRating: 5,
    }));
    getUserJob.mockResolvedValue({ films: mockUserFilms });

    batchGet.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ slug: `film${i + 1}`, year: '2020' }))
    );

    GameService.generatePartialRatingGame.mockResolvedValue({ movies: [] });

    const result = await handler({ queryStringParameters: { username: 'test' } });

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);

    expect(body.status).toBe('partial_ready');
    expect(body.progress).toBeLessThan(1);
    expect(GameService.generatePartialRatingGame).toHaveBeenCalled();
    expect(GameService.generateAll).not.toHaveBeenCalled();
  });

  it('reuses cached partial rating game when already partial_ready for the same minFilms', async () => {
    const mockUserFilms = Array.from({ length: 11 }, (_, i) => ({
      slug: `film${i + 1}`,
      userRating: 5,
    }));
    getUserJob.mockResolvedValue({
      status: 'partial_ready',
      films: mockUserFilms,
      partialReadyMinFilms: 5,
      partialRatingGame: { movies: [{ movieId: 'film1' }] },
    });

    batchGet.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ slug: `film${i + 1}`, year: '2020' }))
    );

    const result = await handler({ queryStringParameters: { username: 'test', minFilms: '5' } });

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);

    expect(body.status).toBe('partial_ready');
    expect(body.ratingGame).toEqual({ movies: [{ movieId: 'film1' }] });
    expect(GameService.generatePartialRatingGame).not.toHaveBeenCalled();
    expect(updateUserJob).not.toHaveBeenCalled();
  });

  it('returns "processing" when fewer than minFilms have metadata', async () => {
    const mockUserFilms = Array.from({ length: 8 }, (_, i) => ({
      slug: `film${i + 1}`,
      userRating: 5,
    }));
    getUserJob.mockResolvedValue({ films: mockUserFilms });
    batchGet.mockResolvedValue([{ slug: 'film1', year: '2020' }]);

    const result = await handler({ queryStringParameters: { username: 'test' } });

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).status).toBe('processing');
    expect(GameService.generateAll).not.toHaveBeenCalled();
    expect(GameService.generatePartialRatingGame).not.toHaveBeenCalled();
  });

  it('returns "not_found" when no job exists and "error" when job failed', async () => {
    getUserJob.mockResolvedValueOnce(null);
    const notFound = await handler({ queryStringParameters: { username: 'test' } });
    expect(notFound.statusCode).toBe(200);
    expect(JSON.parse(notFound.body).status).toBe('not_found');

    getUserJob.mockResolvedValueOnce({ status: 'failed', films: [], error: 'Scraper failed' });
    const failed = await handler({ queryStringParameters: { username: 'test' } });
    expect(failed.statusCode).toBe(200);
    expect(JSON.parse(failed.body)).toEqual({ status: 'error', message: 'Scraper failed' });
  });

  it('serves warm-Lambda ready cache on repeat polls and invalidates when job.updatedAt changes', async () => {
    const films = [
      { slug: 'film1', userRating: 5 },
      { slug: 'film2', userRating: 4 },
    ];
    getUserJob.mockResolvedValue({ status: 'ready', films, updatedAt: 1000 });
    batchGet.mockResolvedValue([
      { slug: 'film1', year: '2020' },
      { slug: 'film2', year: '2021' },
    ]);
    GameService.generateAll.mockResolvedValue({
      userStats: { totalMovies: 2 },
      ratingGame: {},
      genreGame: {},
      genreMatchingGame: {},
    });

    // First call populates ready cache & film cache
    const first = await handler({ queryStringParameters: { username: 'cacheduser' } });
    expect(first.statusCode).toBe(200);
    expect(batchGet).toHaveBeenCalledTimes(1);
    expect(GameService.generateAll).toHaveBeenCalledTimes(1);

    // Second call with same updatedAt hits ready cache (zero batchGet / generateAll)
    const second = await handler({ queryStringParameters: { username: 'cacheduser' } });
    expect(second.statusCode).toBe(200);
    expect(batchGet).toHaveBeenCalledTimes(1);
    expect(GameService.generateAll).toHaveBeenCalledTimes(1);

    // Changing updatedAt invalidates ready cache while still reusing completed filmCache
    getUserJob.mockResolvedValue({ status: 'ready', films, updatedAt: 2000 });
    const third = await handler({ queryStringParameters: { username: 'cacheduser' } });
    expect(third.statusCode).toBe(200);
    expect(batchGet).toHaveBeenCalledTimes(1); // Films served from warm filmCache
    expect(GameService.generateAll).toHaveBeenCalledTimes(2);
  });
});
