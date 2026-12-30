import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../utils/middyMiddleware.js', () => ({
  authMiddleware: vi.fn(() => ({ before: vi.fn() })),
  quotaMiddleware: vi.fn(() => ({ before: vi.fn() })),
  killSwitchMiddleware: vi.fn(() => ({ before: vi.fn() })),
}));

vi.mock('../../utils/http.js', () => ({
  fetchWithRetry: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../services/sqsQueueService.js', () => ({
  sendMessage: vi.fn().mockResolvedValue({}),
  sendMessageBatch: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../services/userJobService.js', () => ({
  putUserJob: vi.fn(),
  getUserJob: vi.fn(),
  updateUserJob: vi.fn(),
  deleteUserJob: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../services/dynamoDbService.js', () => ({
  batchGet: vi.fn().mockResolvedValue([]),
  FILM_FULL_PROJECTION: {
    projectionExpression: 'slug, title, #yr',
    expressionAttributeNames: { '#yr': 'year' },
  },
}));

vi.mock('../../services/gameService.js', () => ({
  GameService: {
    generateAll: vi.fn().mockResolvedValue({
      userStats: { totalMovies: 2 },
      ratingGame: { movies: [] },
      genreGame: { genres: [] },
    }),
  },
}));

import { handler, clearStartReadyCache } from '../startAnalysisHandler.js';
import { sendMessage } from '../../services/sqsQueueService.js';
import { putUserJob, getUserJob, deleteUserJob } from '../../services/userJobService.js';
import { batchGet } from '../../services/dynamoDbService.js';
import { GameService } from '../../services/gameService.js';
import { fetchWithRetry } from '../../utils/http.js';

describe('startAnalysisHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearStartReadyCache();
    fetchWithRetry.mockResolvedValue({});
    process.env.SQS_LIST_QUEUE_URL = 'https://sqs.eu-west-1.amazonaws.com/123/list-queue';
    process.env.FILMS_TABLE = 'Films';
  });

  it('returns 400 when username is missing or invalid format', async () => {
    const missing = await handler({ body: JSON.stringify({}) });
    expect(missing.statusCode).toBe(400);
    expect(JSON.parse(missing.body).error).toBe('Username is required');

    const invalid = await handler({ body: JSON.stringify({ username: '../evil user' }) });
    expect(invalid.statusCode).toBe(400);
    expect(JSON.parse(invalid.body).error).toBe('Invalid username format');
  });

  it('returns full game data immediately when job is ready without SQS dispatch', async () => {
    getUserJob.mockResolvedValue({
      status: 'ready',
      films: [
        { slug: 'film1', userRating: 5 },
        { slug: 'film2', userRating: 4 },
      ],
      createdAt: Math.floor(Date.now() / 1000),
    });

    batchGet.mockResolvedValue([
      { slug: 'film1', title: 'Film 1', year: '2020' },
      { slug: 'film2', title: 'Film 2', year: '2021' },
    ]);

    GameService.generateAll.mockResolvedValue({
      userStats: { totalMovies: 2 },
      ratingGame: { movies: [] },
      genreGame: { genres: [] },
    });

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.status).toBe('ready');
    expect(body.userStats).toBeDefined();
    expect(body.ratingGame).toBeDefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(['pending', 'processing', 'partial_ready'])(
    'returns processing without SQS dispatch when existing job is %s and fresh',
    async (status) => {
      getUserJob.mockResolvedValue({
        status,
        createdAt: Math.floor(Date.now() / 1000),
      });

      const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body).status).toBe('processing');
      expect(sendMessage).not.toHaveBeenCalled();
      expect(deleteUserJob).not.toHaveBeenCalled();
    }
  );

  it('deletes and restarts stale processing jobs older than 20 minutes', async () => {
    const staleTimestamp = Math.floor(Date.now() / 1000) - 1300;
    getUserJob.mockResolvedValue({ status: 'processing', updatedAt: staleTimestamp });
    putUserJob.mockResolvedValue(true);

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(202);
    expect(deleteUserJob).toHaveBeenCalledWith('testuser');
    expect(putUserJob).toHaveBeenCalledWith('testuser', [], { status: 'pending' });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('verifies user via RSS endpoint, creates pending job, and dispatches to SQS when no job exists', async () => {
    getUserJob.mockResolvedValue(null);
    putUserJob.mockResolvedValue(true);

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(202);
    expect(fetchWithRetry).toHaveBeenCalledWith('https://letterboxd.com/testuser/rss/', {}, 1);
    expect(putUserJob).toHaveBeenCalledWith('testuser', [], { status: 'pending' });
    expect(sendMessage).toHaveBeenCalledWith(
      process.env.SQS_LIST_QUEUE_URL,
      { action: 'scrape_user_list', username: 'testuser' },
      expect.objectContaining({
        correlationId: expect.objectContaining({
          DataType: 'String',
          StringValue: expect.any(String),
        }),
      })
    );
  });

  it('returns 404 when RSS check reports 404 and fails closed with 503 on upstream errors', async () => {
    getUserJob.mockResolvedValue(null);

    fetchWithRetry.mockRejectedValueOnce({ response: { status: 404 } });
    const notFound = await handler({ body: JSON.stringify({ username: 'ghostuser' }) });
    expect(notFound.statusCode).toBe(404);
    expect(putUserJob).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    fetchWithRetry.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const upstreamErr = await handler({ body: JSON.stringify({ username: 'testuser' }) });
    expect(upstreamErr.statusCode).toBe(503);
    expect(putUserJob).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('cleans up failed previous job before restarting analysis', async () => {
    getUserJob.mockResolvedValueOnce({ status: 'failed', error: 'some error' });
    putUserJob.mockResolvedValue(true);

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(202);
    expect(deleteUserJob).toHaveBeenCalledWith('testuser');
    expect(putUserJob).toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalled();
  });

  it('handles conditional write race condition without dispatching duplicate SQS message', async () => {
    getUserJob
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'processing', createdAt: Math.floor(Date.now() / 1000) });
    putUserJob.mockResolvedValue(false);

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).status).toBe('processing');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('returns 500 when SQS_LIST_QUEUE_URL is not configured', async () => {
    delete process.env.SQS_LIST_QUEUE_URL;
    getUserJob.mockResolvedValue(null);
    putUserJob.mockResolvedValue(true);

    const result = await handler({ body: JSON.stringify({ username: 'testuser' }) });

    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error).toBe('Configuration error');
  });
});
