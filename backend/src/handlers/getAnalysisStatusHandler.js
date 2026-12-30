import { batchGet, FILM_FULL_PROJECTION } from '../services/dynamoDbService.js';
import { getUserJob, updateUserJob } from '../services/userJobService.js';
import { GameService } from '../services/gameService.js';
import { Logger } from '../utils/logger.js';
import { isAnalysisEnabled } from '../services/configService.js';

const MAX_ALLOWED_MISSING_RATED_FILMS = 5;
const FILM_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes warm-Lambda cache for completed films
const MAX_FILM_CACHE_SIZE = 5000;
const READY_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes warm-Lambda cache for generated ready payloads
const MAX_READY_CACHE_SIZE = 50;

const JSON_NO_STORE_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

// Bounded warm-Lambda LRU caches:
// - filmCache stores ONLY completed items (status === 'failed' or valid year), never misses.
// - readyResponseCache stores serialized ready payloads ONLY when fully ready (0 missing rated
//   films, all favoriteSlugs resolved, and DB status persisted as 'ready').
const filmCache = new Map();
const readyResponseCache = new Map();

export function clearStatusCaches() {
  filmCache.clear();
  readyResponseCache.clear();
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
  // True LRU: refresh insertion order on hit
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

function getCachedReadyBody(cacheKey, now) {
  const entry = readyResponseCache.get(cacheKey);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    readyResponseCache.delete(cacheKey);
    return undefined;
  }
  readyResponseCache.delete(cacheKey);
  readyResponseCache.set(cacheKey, entry);
  return entry.body;
}

function setCachedReadyBody(cacheKey, body, now) {
  if (readyResponseCache.has(cacheKey)) {
    readyResponseCache.delete(cacheKey);
  } else if (readyResponseCache.size >= MAX_READY_CACHE_SIZE) {
    const oldestKey = readyResponseCache.keys().next().value;
    if (oldestKey !== undefined) {
      readyResponseCache.delete(oldestKey);
    }
  }
  readyResponseCache.set(cacheKey, { body, expiresAt: now + READY_CACHE_TTL_MS });
}

export const handler = async (event, context) => {
  Logger.init(event, context);
  try {
    // Check kill-switch
    const enabled = await isAnalysisEnabled();
    if (!enabled) {
      return {
        statusCode: 503,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({ error: 'Service is currently disabled for maintenance.' }),
      };
    }

    const FILMS_TABLE = process.env.FILMS_TABLE;
    const username = event.queryStringParameters?.username;
    const rawMinFilms = parseInt(event.queryStringParameters?.minFilms || '5', 10);
    const minFilms = Math.max(1, Math.min(100, rawMinFilms || 5));

    if (!username) {
      return {
        statusCode: 400,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({ error: 'Username is required' }),
      };
    }

    // Validate username format
    const USERNAME_REGEX = /^[a-zA-Z0-9_-]{1,40}$/;
    if (!USERNAME_REGEX.test(username)) {
      return {
        statusCode: 400,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({ error: 'Invalid username format' }),
      };
    }

    if (!FILMS_TABLE) {
      throw new Error('FILMS_TABLE environment variable is not set');
    }

    let userFilms = [];
    let job = null;
    try {
      job = await getUserJob(username);

      if (!job || !job.films) {
        Logger.warn(`No active job found for ${username}`, { username });
        return {
          statusCode: 200, // Return 200 with specific status so frontend handles it gently
          headers: JSON_NO_STORE_HEADERS,
          body: JSON.stringify({
            status: 'not_found',
            message: 'No active analysis found. Please start a new analysis.',
          }),
        };
      }

      // 1. Process current film list
      userFilms = job.films; // [{ slug, userRating }]
      Logger.debug(`Loaded ${userFilms.length} films from cache`, { username });

      // If job is pending (just started) or processing but list is not yet saved
      if (job.status === 'pending' || (job.status === 'processing' && userFilms.length === 0)) {
        return {
          statusCode: 200,
          headers: JSON_NO_STORE_HEADERS,
          body: JSON.stringify({
            status: 'processing',
            progress: 0,
            message: 'Scraping user list...',
          }),
        };
      }

      if (job.status === 'failed') {
        return {
          statusCode: 200,
          headers: JSON_NO_STORE_HEADERS,
          body: JSON.stringify({
            status: 'error',
            message: job.error || 'Analysis failed',
          }),
        };
      }
    } catch (error) {
      Logger.error(`Failed to load job`, error, { username });
      return {
        statusCode: 500,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({ error: 'Internal Server Error' }),
      };
    }

    if (userFilms.length === 0) {
      // If status is ready but 0 films, it means user truly has no films.
      Logger.warn('User has 0 films, returning empty genreGame', { username });
      return {
        statusCode: 200,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({ status: 'ready', progress: 1, userStats: {}, genreGame: {} }),
      };
    }

    const nowMs = Date.now();
    const favoriteSlugs = job.favoriteSlugs || [];
    const readyCacheKey =
      job.status === 'ready' && job.updatedAt
        ? `${FILMS_TABLE}:${username}:${minFilms}:${job.updatedAt}:${userFilms.length}:${favoriteSlugs.length}`
        : null;

    if (readyCacheKey) {
      const cachedReadyBody = getCachedReadyBody(readyCacheKey, nowMs);
      if (cachedReadyBody) {
        Logger.debug('Serving ready response from warm Lambda cache', { username, minFilms });
        return {
          statusCode: 200,
          headers: JSON_NO_STORE_HEADERS,
          body: cachedReadyBody,
        };
      }
    }

    // 2. Fetch uncached film metadata from DynamoDB (using warm cache for completed films)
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

    // 3. Count rated films with valid metadata
    let ratedFilmsWithMetadata = 0;
    let totalRatedFilms = 0;

    userFilms.forEach((film) => {
      const meta = metadataMap.get(film.slug);
      const isRated = film.userRating !== null && film.userRating !== undefined;

      if (isRated) {
        totalRatedFilms++;
        if (isCompletedFilm(meta)) {
          ratedFilmsWithMetadata++;
        }
      }
    });

    const progress = totalRatedFilms > 0 ? ratedFilmsWithMetadata / totalRatedFilms : 0;
    const missingRatedFilms = Math.max(0, totalRatedFilms - ratedFilmsWithMetadata);
    const isReady = missingRatedFilms <= MAX_ALLOWED_MISSING_RATED_FILMS;
    const isFullyReady = missingRatedFilms === 0;
    const allFavoritesResolved = favoriteSlugs.every((slug) =>
      isCompletedFilm(metadataMap.get(slug))
    );

    const buildReadyResponse = async (gameData, progressValue = 1) => {
      let effectiveUpdatedAt = job.updatedAt;
      let canCacheReady = isFullyReady && allFavoritesResolved;

      if (job.status !== 'ready') {
        const nextUpdatedAt = Math.floor(Date.now() / 1000);
        try {
          await updateUserJob(username, {
            status: 'ready',
            partialRatingGame: null,
            partialReadyMinFilms: null,
            updatedAt: nextUpdatedAt,
          });
          effectiveUpdatedAt = nextUpdatedAt;
          Logger.info(`Job marked as ready.`, { username });
        } catch (updateErr) {
          canCacheReady = false;
          Logger.error(`Failed to update job status`, updateErr, { username });
          // Soft fail - don't block the response, but log it
        }
      }

      const body = JSON.stringify({
        status: 'ready',
        progress: progressValue,
        ...gameData,
      });

      if (canCacheReady && effectiveUpdatedAt) {
        const keyToStore = `${FILMS_TABLE}:${username}:${minFilms}:${effectiveUpdatedAt}:${userFilms.length}:${favoriteSlugs.length}`;
        setCachedReadyBody(keyToStore, body, Date.now());
      }

      return {
        statusCode: 200,
        headers: JSON_NO_STORE_HEADERS,
        body,
      };
    };

    // 4. Once only a small number of rated films are missing, serve a degraded
    // but complete response instead of waiting forever for perfect metadata.
    if (!isReady) {
      if (ratedFilmsWithMetadata >= minFilms) {
        Logger.debug(`Partial Ready: has ${ratedFilmsWithMetadata}/${minFilms} min films.`, {
          username,
          missingRatedFilms,
        });

        let ratingGameData = job.partialRatingGame;
        const shouldReuseCachedPartial =
          job.status === 'partial_ready' &&
          job.partialRatingGame &&
          job.partialReadyMinFilms === minFilms;

        if (shouldReuseCachedPartial) {
          Logger.debug(`Reusing cached partial rating game.`, { username, minFilms });
        } else {
          ratingGameData = await GameService.generatePartialRatingGame(
            userFilms,
            metadataMap,
            minFilms
          );
          try {
            await updateUserJob(username, {
              status: 'partial_ready',
              partialRatingGame: ratingGameData,
              partialReadyMinFilms: minFilms,
              updatedAt: Math.floor(Date.now() / 1000),
            });
            job.status = 'partial_ready';
            job.partialRatingGame = ratingGameData;
            job.partialReadyMinFilms = minFilms;
            Logger.info(`Job marked as partial_ready.`, { username, minFilms });
          } catch (updateErr) {
            Logger.error(`Failed to cache partial rating game`, updateErr, { username });
          }
        }

        return {
          statusCode: 200,
          headers: JSON_NO_STORE_HEADERS,
          body: JSON.stringify({
            status: 'partial_ready',
            progress: parseFloat(progress.toFixed(2)),
            ratingGame: ratingGameData,
          }),
        };
      }

      return {
        statusCode: 200,
        headers: JSON_NO_STORE_HEADERS,
        body: JSON.stringify({
          status: 'processing',
          progress: parseFloat(progress.toFixed(2)),
        }),
      };
    }

    // 5. Generate Stats & Games (100% Ready)
    Logger.info(
      isFullyReady
        ? `READY: ${ratedFilmsWithMetadata}/${totalRatedFilms} films processed.`
        : `READY with tolerance: ${ratedFilmsWithMetadata}/${totalRatedFilms} films processed. ${missingRatedFilms} rated films missing metadata.`,
      { username, missingRatedFilms }
    );

    // Use GameService to generate all game data and stats
    const gameData = await GameService.generateAll(userFilms, metadataMap, minFilms);

    // Derive userFavorites from DB metadata — only include favorites that exist in the DB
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

    return buildReadyResponse(gameData, 1);
  } catch (error) {
    Logger.error('Status Handler Error', error);
    return {
      statusCode: 500,
      headers: JSON_NO_STORE_HEADERS,
      body: JSON.stringify({ error: 'Failed to check status' }),
    };
  }
};
