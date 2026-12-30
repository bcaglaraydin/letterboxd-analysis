// src/services/tmdbService.js
import axios from 'axios';
import https from 'https';
import 'dotenv/config';
import { Logger } from '../utils/logger.js';

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour warm-Lambda cache for actor photos
const MAX_CACHE_SIZE = 2000;

const tmdbAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 12,
});

// Map<normalizedName, { value: string | null, expiresAt: number }>
const actorPhotoCache = new Map();
// Map<normalizedName, Promise<string | null>>
const inFlightRequests = new Map();

export function clearActorPhotoCache() {
  actorPhotoCache.clear();
  inFlightRequests.clear();
}

function getCachedPhoto(key) {
  const entry = actorPhotoCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    actorPhotoCache.delete(key);
    return undefined;
  }
  // Refresh LRU insertion order
  actorPhotoCache.delete(key);
  actorPhotoCache.set(key, entry);
  return entry.value;
}

function setCachedPhoto(key, value) {
  if (actorPhotoCache.has(key)) {
    actorPhotoCache.delete(key);
  } else if (actorPhotoCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = actorPhotoCache.keys().next().value;
    if (oldestKey !== undefined) {
      actorPhotoCache.delete(oldestKey);
    }
  }
  actorPhotoCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

export async function getActorPhotoUrl(actorName) {
  const token = process.env.API_READ_ACCESS_TOKEN;
  if (!token) {
    Logger.warn('TMDB API_READ_ACCESS_TOKEN not set. Skipping photo fetch.');
    return null; // fallback
  }

  const normalizedName = typeof actorName === 'string' ? actorName.trim().toLowerCase() : '';
  if (!normalizedName) return null;

  const cached = getCachedPhoto(normalizedName);
  if (cached !== undefined) {
    return cached;
  }

  if (inFlightRequests.has(normalizedName)) {
    return inFlightRequests.get(normalizedName);
  }

  const requestPromise = (async () => {
    try {
      const response = await axios.get('https://api.themoviedb.org/3/search/person', {
        params: {
          query: actorName,
          include_adult: false,
          language: 'en-US',
          page: 1,
        },
        headers: {
          accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        httpsAgent: tmdbAgent,
        timeout: 6000,
      });

      let photoUrl = null;
      if (response.data?.results && response.data.results.length > 0) {
        const profilePath = response.data.results[0].profile_path;
        if (profilePath) {
          photoUrl = `https://image.tmdb.org/t/p/w500${profilePath}`;
        }
      }

      // Only cache successful 200 OK TMDB responses (including valid null when actor has no photo)
      setCachedPhoto(normalizedName, photoUrl);
      return photoUrl;
    } catch (err) {
      // Do NOT cache transient network/timeout/rate-limit errors
      Logger.error(`Failed to fetch TMDB data for "${actorName}": ${err.message}`);
      return null;
    } finally {
      inFlightRequests.delete(normalizedName);
    }
  })();

  inFlightRequests.set(normalizedName, requestPromise);
  return requestPromise;
}
