import { sendMessage } from '../services/sqsQueueService.js';
import { putUserJob, getUserJob, deleteUserJob } from '../services/userJobService.js';
import { batchGet, FILM_FULL_PROJECTION } from '../services/dynamoDbService.js';
import { GameService } from '../services/gameService.js';
import { fetchWithRetry } from '../utils/http.js';
import { Logger } from '../utils/logger.js';
import middy from '@middy/core';
import cors from '@middy/http-cors';
import { authMiddleware, quotaMiddleware, killSwitchMiddleware } from '../utils/middyMiddleware.js';

const FILM_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_FILM_CACHE_SIZE = 5000;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// Bounded warm-Lambda true-LRU cache of completed Films metadata.
// Caches DynamoDB film items (not serialized game payloads) so replays avoid
// repeat DynamoDB/TMDB I/O while GameService.generateAll deals fresh randomized rounds.
const filmCache = new Map();

export function clearStartReadyCache() {
  filmCache.clear();
}

function isCompletedFilm(meta) {
  return Boolean(meta && (meta.status === 'failed' || (meta.year && meta.year !== '????')));
}

function getCachedFilm(cacheKey, now) {
  const entry = filmCache.get(cacheKey);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    filmCache.delete(cacheKey);
    return undefined;
  }
  filmCache.delete(cacheKey);
  filmCache.set(cacheKey, entry);
  return entry.item;
}

function setCachedFilm(cacheKey, item, now) {
  if (filmCache.has(cacheKey)) {
    filmCache.delete(cacheKey);
  } else if (filmCache.size >= MAX_FILM_CACHE_SIZE) {
    const oldestKey = filmCache.keys().next().value;
    if (oldestKey !== undefined) {
      filmCache.delete(oldestKey);
    }
  }
  filmCache.set(cacheKey, { item, expiresAt: now + FILM_CACHE_TTL_MS });
}

const baseHandler = async (event, context) => {
  Logger.init(event, context);
  Logger.debug('StartAnalysis invoked');

  try {
    let body = {};
    if (event.body) {
      body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
    }

    const username = body.username;
    if (!username) {
      Logger.warn('Missing username in request');
      return {
        statusCode: 400,
        headers: JSON_HEADERS,
        body: JSON.stringify({ error: 'Username is required' }),
      };
    }

    // Validate username format (Letterboxd allows alphanumeric, underscore, hyphen)
    const USERNAME_REGEX = /^[a-zA-Z0-9_-]{1,40}$/;
    if (!USERNAME_REGEX.test(username)) {
      Logger.warn(`Invalid username format: ${username}`);
      return {
        statusCode: 400,
        headers: JSON_HEADERS,
        body: JSON.stringify({ error: 'Invalid username format' }),
      };
    }

    Logger.info(`Starting analysis for user: ${username}`, { username });

    // 1. Check if valid job exists (TTL handles 24h expiry)
    const cachedJob = await getUserJob(username);

    if (cachedJob) {
      // READY: Return full game data immediately — no polling needed
      if (cachedJob.status === 'ready') {
        Logger.info(`Job is READY for ${username}. Returning full data.`, { username });
        try {
          return await buildReadyResponse(cachedJob);
        } catch (err) {
          Logger.warn(
            `Failed to build ready response from cache for ${username}, falling back to new scrape: ${err.message}`
          );
          // Let it fall through to discard the broken cache and create a new job!
        }
      }

      // PROCESSING/PENDING/PARTIAL_READY: Already being worked on
      if (
        cachedJob.status === 'pending' ||
        cachedJob.status === 'processing' ||
        cachedJob.status === 'partial_ready'
      ) {
        const MAX_STALE_TIME = 1200; // 20 minutes in seconds
        const now = Math.floor(Date.now() / 1000);
        const lastUpdated = cachedJob.updatedAt || cachedJob.createdAt;

        if (now - lastUpdated > MAX_STALE_TIME) {
          Logger.warn(
            `Job is ${cachedJob.status} but STALE (last update: ${now - lastUpdated}s ago). Forcing restart.`,
            { username }
          );
          // Delete stale job to allow the conditional write in putUserJob to succeed
          await deleteUserJob(username);
          // Let it fall through to create a new job!
        } else {
          Logger.info(`Job is ${cachedJob.status} for ${username}. Frontend should poll.`, {
            username,
          });
          return {
            statusCode: 200,
            headers: JSON_HEADERS,
            body: JSON.stringify({
              status: 'processing',
              username,
              message: 'Analysis is in progress. Poll /analysis/status for updates.',
            }),
          };
        }
      } else {
        // FAILED (or unknown terminal state): Fall through to create a new job
        Logger.info(`Previous job status=${cachedJob.status} for ${username}. Restarting.`, {
          username,
        });
        await deleteUserJob(username);
      }
    }

    // 2. Quick Existence Check (FIXED: Return 503 on upstream failure)
    // Use RSS endpoint to avoid Cloudflare managed challenges that block raw HTTP on profile pages
    try {
      await fetchWithRetry(`https://letterboxd.com/${username}/rss/`, {}, 1);
    } catch (err) {
      if (err.response?.status === 404) {
        Logger.warn(`User not found: ${username}`);
        return {
          statusCode: 404,
          headers: JSON_HEADERS,
          body: JSON.stringify({ error: `User not found: ${username}` }),
        };
      }

      // Critical Security/Resource fix: FAIL CLOSED on upstream mystery errors
      Logger.error(`Existence check failed (non-404) for ${username} - ABORTING`, err, {
        username,
      });
      return {
        statusCode: 503,
        headers: JSON_HEADERS,
        body: JSON.stringify({
          error: 'Letterboxd is currently unavailable. Please try again later.',
        }),
      };
    }

    // 3. Create new job state (PENDING) with conditional write
    const created = await putUserJob(username, [], { status: 'pending' });

    if (!created) {
      // Race condition: another request already created the job
      // Re-read and return current status
      const existingJob = await getUserJob(username);
      if (existingJob) {
        if (existingJob.status === 'ready') {
          try {
            return await buildReadyResponse(existingJob);
          } catch (err) {
            Logger.warn(
              `Failed to build ready response during race condition check, returning processing: ${err.message}`
            );
          }
        }
        return {
          statusCode: 200,
          headers: JSON_HEADERS,
          body: JSON.stringify({
            status: 'processing',
            username,
            message: 'Analysis is in progress. Poll /analysis/status for updates.',
          }),
        };
      }
      // Race condition where job disappeared between putUserJob and getUserJob:
      // never dispatch an orphan SQS message without a DynamoDB job record.
      return {
        statusCode: 503,
        headers: JSON_HEADERS,
        body: JSON.stringify({ error: 'Concurrent analysis update in progress. Please retry.' }),
      };
    }

    // 4. Dispatch to List Scrape Queue
    if (process.env.SQS_LIST_QUEUE_URL) {
      Logger.info(`Dispatching list scrape task to SQS`, { username, queue: 'list-scrape' });

      const messageAttributes = {
        correlationId: {
          DataType: 'String',
          StringValue: Logger.getCorrelationId(),
        },
      };

      await sendMessage(
        process.env.SQS_LIST_QUEUE_URL,
        {
          action: 'scrape_user_list',
          username,
        },
        messageAttributes
      );
    } else {
      Logger.error('SQS_LIST_QUEUE_URL not set!');
      return {
        statusCode: 500,
        headers: JSON_HEADERS,
        body: JSON.stringify({ error: 'Configuration error' }),
      };
    }

    // 5. Return Accepted (202) — frontend should start polling
    return {
      statusCode: 202,
      headers: JSON_HEADERS,
      body: JSON.stringify({
        status: 'accepted',
        message: 'Analysis queued',
        username,
      }),
    };
  } catch (error) {
    Logger.error('[StartAnalysis] Handler error', error);
    return {
      statusCode: 500,
      headers: JSON_HEADERS,
      body: JSON.stringify({ error: 'An unexpected error occurred' }),
    };
  }
};

// CORS headers (including on 401/429/503 early middleware exits) are handled by
// API Gateway HTTP API v2 cors_configuration in infra/modules/api-gateway/main.tf.
export const handler = middy(baseHandler)
  .use(killSwitchMiddleware()) // Check SSM Kill-switch first
  .use(authMiddleware()) // Verify JWT and IP binding
  .use(quotaMiddleware()) // Enforce Per-IP and Global Quotas
  .use(cors()); // Local Express / non-APIGW fallback

/**
 * Builds a full "ready" response by fetching film metadata (using warm LRU cache)
 * and generating fresh randomized game data.
 * Used when the cached job is already in "ready" state.
 */
async function buildReadyResponse(job) {
  const FILMS_TABLE = process.env.FILMS_TABLE;
  const userFilms = job.films || [];

  if (!FILMS_TABLE || userFilms.length === 0) {
    return {
      statusCode: 200,
      headers: JSON_HEADERS,
      body: JSON.stringify({ status: 'ready', progress: 1, userStats: {} }),
    };
  }

  // Fetch only uncached completed film metadata from DynamoDB (projected to game/stats attributes)
  const nowMs = Date.now();
  const uniqueSlugStrings = [...new Set(userFilms.map((f) => f.slug))];
  const metadataMap = new Map();
  const uncachedKeys = [];

  for (const slug of uniqueSlugStrings) {
    const cached = getCachedFilm(`${FILMS_TABLE}:${slug}`, nowMs);
    if (cached) {
      metadataMap.set(slug, cached);
    } else {
      uncachedKeys.push({ slug });
    }
  }

  if (uncachedKeys.length > 0) {
    const dbItems = await batchGet(FILMS_TABLE, uncachedKeys, FILM_FULL_PROJECTION);
    for (const item of dbItems) {
      metadataMap.set(item.slug, item);
      if (isCompletedFilm(item)) {
        setCachedFilm(`${FILMS_TABLE}:${item.slug}`, item, nowMs);
      }
    }
  }

  // Generate fresh randomized game data (TMDB actor lookups are warm-cached in tmdbService)
  const minFilms = 5;
  const gameData = await GameService.generateAll(userFilms, metadataMap, minFilms);

  // Derive userFavorites from DB metadata — only include favorites that exist in the DB
  const favoriteSlugs = job.favoriteSlugs || [];
  const userFavorites = favoriteSlugs
    .map((slug) => {
      const meta = metadataMap.get(slug);
      if (!meta || !meta.year || meta.year === '????') return null;
      return { slug, posterUrl: meta.posterUrl || null, title: meta.title || slug };
    })
    .filter(Boolean);

  const rawTasteMatch = job.tasteMatch || { matches: [], matchCount: 0 };
  gameData.tasteMatch = {
    matches: rawTasteMatch.matches || [],
    userFavorites,
    matchCount: rawTasteMatch.matchCount || 0,
  };

  return {
    statusCode: 200,
    headers: JSON_HEADERS,
    body: JSON.stringify({
      status: 'ready',
      progress: 1,
      ...gameData,
    }),
  };
}
