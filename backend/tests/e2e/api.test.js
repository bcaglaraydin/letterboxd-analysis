/**
 * E2E Test: Full Backend Flow via API Gateway
 *
 * Exercises the complete live backend system:
 *   1. POST /analysis -> Creates job, dispatches to SQS
 *   2. GET /analysis/status -> Polls until ready with full game data
 *   3. POST /analysis (cached user) -> Returns 200 ready immediately
 *   4. Validation & error handling (400 missing username, 404 unknown user, not_found status)
 *
 * Requirements:
 *   - API_GATEWAY_URL: AWS API Gateway endpoint
 *   - TEST_USERNAME: Letterboxd username to test (default: bcaglaraydin)
 */

import 'dotenv/config';
import { describe, it, expect, beforeAll } from 'vitest';
import { clearUserJob } from '../../scripts/cleanup_db.js';

const API_URL = process.env.API_GATEWAY_URL?.trim();
const USERNAME = process.env.TEST_USERNAME || 'bcaglaraydin';
const TIMEOUT = parseInt(process.env.E2E_TIMEOUT_SECONDS || '180', 10) * 1000;
const POLL_INTERVAL = parseInt(process.env.E2E_POLL_INTERVAL_SECONDS || '5', 10) * 1000;

const shouldRun = !!API_URL;

async function getAuthToken() {
  const response = await fetch(`${API_URL}/auth/token`);
  if (!response.ok) throw new Error(`Handshake failed: ${response.status}`);
  const data = await response.json();
  return data.token;
}

async function postAnalysis(body) {
  const token = await getAuthToken();
  const response = await fetch(`${API_URL}/analysis`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  return { response, data };
}

async function getStatus(username, minFilms) {
  const params = new URLSearchParams({ username });
  if (minFilms !== undefined) params.set('minFilms', String(minFilms));
  const response = await fetch(`${API_URL}/analysis/status?${params}`);
  const data = await response.json();
  return { response, data };
}

async function pollUntilReady(username, timeout = TIMEOUT) {
  const startTime = Date.now();
  let lastData;

  while (Date.now() - startTime < timeout) {
    try {
      const { response, data } = await getStatus(username);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      lastData = data;

      if (data.status === 'ready' || data.status === 'error') {
        return data;
      }
    } catch (error) {
      console.warn('[Poll] Transient error, retrying:', error.message);
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL));
  }

  return lastData || { status: 'timeout' };
}

describe.runIf(shouldRun)('E2E: Full Backend Flow', () => {
  describe('Fresh User Flow', () => {
    beforeAll(async () => {
      await clearUserJob(USERNAME);
    });

    it('POST /analysis returns 202 accepted for a new user', async () => {
      const { response, data } = await postAnalysis({ username: USERNAME });

      expect(response.status).toBe(202);
      expect(data.status).toBe('accepted');
      expect(data.username).toBe(USERNAME);
    });

    it('status endpoint reports valid progress state shortly after submission', async () => {
      await new Promise((r) => setTimeout(r, 2000));

      const { response, data } = await getStatus(USERNAME);
      expect(response.status).toBe(200);
      expect(['processing', 'partial_ready', 'ready']).toContain(data.status);
    });

    it(
      'reaches ready state within timeout',
      async () => {
        const finalData = await pollUntilReady(USERNAME);

        expect(finalData.status).toBe('ready');
        expect(finalData.progress).toBe(1);
      },
      TIMEOUT + 30000
    );
  });

  describe('Cached User & Payload Contracts', () => {
    let cachedResult;

    beforeAll(async () => {
      const finalData = await pollUntilReady(USERNAME);
      expect(finalData.status).toBe('ready');
      const { response, data } = await postAnalysis({ username: USERNAME });
      expect(response.status).toBe(200);
      cachedResult = data;
    }, TIMEOUT + 10000);

    it('returns 200 ready immediately with all game payloads populated', () => {
      expect(cachedResult.status).toBe('ready');
      expect(cachedResult.ratingGame?.movies?.length).toBeGreaterThan(0);
      expect(cachedResult.genreGame).toBeDefined();
      expect(cachedResult.genreMatchingGame).toBeDefined();
      expect(cachedResult.themeGame).toBeDefined();
      expect(cachedResult.tasteGame?.movies).toBeDefined();
      expect(cachedResult.tasteGame?.actualPopularity).toBeDefined();
      expect(cachedResult.tasteGame?.actualAlignment).toBeDefined();
    });

    it('rating game movies include all required fields', () => {
      cachedResult.ratingGame.movies.forEach((movie, index) => {
        expect(movie.movieId || movie.slug, `Movie ${index} missing id`).toBeDefined();
        expect(movie.title, `Movie ${index} missing title`).toBeDefined();
        expect(movie.userRating, `Movie ${index} missing userRating`).toBeDefined();
        expect(movie.communityRating, `Movie ${index} missing communityRating`).toBeDefined();
        expect('poster' in movie, `Movie ${index} missing poster field`).toBe(true);
      });
    });

    it('userStats include core aggregates and up to 12 topActors with photoUrl fields', () => {
      const stats = cachedResult.userStats;
      expect(stats.totalMovies).toBeGreaterThan(0);
      expect(stats.averageRating).toBeGreaterThan(0);
      expect(stats.ratingDistribution).toBeDefined();
      expect(stats.generosity).toBeDefined();
      expect(stats.communityComparison).toBeDefined();
      expect(Array.isArray(stats.genreOverview)).toBe(true);

      const { topActors } = stats;
      expect(Array.isArray(topActors)).toBe(true);
      expect(topActors.length).toBeGreaterThan(0);
      expect(topActors.length).toBeLessThanOrEqual(12);

      topActors.forEach((actor, index) => {
        expect(actor.name, `Actor ${index} missing name`).toBeDefined();
        expect(actor.count, `Actor ${index} count <= 0`).toBeGreaterThan(0);
        expect(Array.isArray(actor.movies), `Actor ${index} missing movies`).toBe(true);
        expect('photoUrl' in actor, `Actor ${index} missing photoUrl field`).toBe(true);
      });
    });

    it('GET /analysis/status accepts minFilms parameter', async () => {
      const { response, data } = await getStatus(USERNAME, 3);
      expect(response.status).toBe(200);
      expect(data.status).toBe('ready');
    });
  });

  describe('Validation & Error Paths', () => {
    const INVALID_USERNAME = 'zzzz_surely_nonexistent_user_12345';

    beforeAll(async () => {
      await clearUserJob(INVALID_USERNAME);
    });

    it('GET /analysis/status returns not_found for unknown user job', async () => {
      const { response, data } = await getStatus(`nonexistent_test_user_${Date.now()}`);
      expect(response.status).toBe(200);
      expect(data.status).toBe('not_found');
    });

    it('POST /analysis returns 404 for non-existent Letterboxd user', async () => {
      const { response, data } = await postAnalysis({ username: INVALID_USERNAME });
      expect(response.status).toBe(404);
      expect(data.error).toContain('not found');
    });

    it('POST /analysis returns 400 when username is missing', async () => {
      const { response, data } = await postAnalysis({});
      expect(response.status).toBe(400);
      expect(data.error).toBe('Username is required');
    });
  });
});
