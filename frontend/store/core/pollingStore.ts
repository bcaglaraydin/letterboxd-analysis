import { create } from 'zustand';
import { pollMetricsStatus } from '@/lib/api';
import { POLL_INTERVAL_MS } from '@/lib/gameTypes';
import { registerResetUserCleanup, useUserStore } from './userStore';

// We cannot directly invoke a hook (useStoreHydration) inside a Zustand action,
// so we'll pass the hydrate function down from the root when starting the poller,
// OR we can move the hydration logic directly into the global space.
// Since hydrateStores just dispatches to other Zustand stores, we can import those stores directly.

import { useRatingGameStore } from '@/store/rating/ratingStore';
import { useGenreRankingStore } from '@/store/genre/rankingStore';
import { useGenreMatchingStore } from '@/store/genre/matchingStore';
import { useThemeStore } from '@/store/theme/themeStore';
import { useTasteStore } from '@/store/taste/tasteStore';

const MAX_BACKOFF_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_CONSECUTIVE_FAILURES = 10;

interface PollingState {
  isPolling: boolean;
  intervalId: ReturnType<typeof setTimeout> | null;
  consecutiveFailures: number;
  start: (username: string, options?: { immediate?: boolean }) => void;
  stop: () => void;
}

// Module-scoped coordination for in-flight cancellation, generation guards, and online recovery
let activePollGeneration = 0;
let activeAbortController: AbortController | null = null;
let activeOnlineHandler: (() => void) | null = null;

function computeBackoffDelay(failures: number): number {
  if (failures <= 0) return POLL_INTERVAL_MS;
  const exp = Math.min(MAX_BACKOFF_MS, POLL_INTERVAL_MS * Math.pow(2, failures - 1));
  // Small +-15% jitter avoids synchronized retry bursts after transient outages
  const jitter = exp * (0.85 + Math.random() * 0.3);
  return Math.round(Math.min(MAX_BACKOFF_MS, jitter));
}

function detachOnlineListener() {
  if (typeof window !== 'undefined' && activeOnlineHandler) {
    window.removeEventListener('online', activeOnlineHandler);
    activeOnlineHandler = null;
  }
}

export const usePollingStore = create<PollingState>((set, get) => ({
  isPolling: false,
  intervalId: null,
  consecutiveFailures: 0,

  start: (username: string, options?: { immediate?: boolean }) => {
    // Prevent double polling
    if (get().isPolling) return;

    const generation = ++activePollGeneration;
    let isTickInFlight = false;
    let consecutiveFailures = 0;
    let isReconnectingAbort = false;

    console.log(`[pollingStore] Starting background polling for ${username}`);

    const clearPendingTimer = () => {
      const existing = get().intervalId;
      if (existing) {
        clearTimeout(existing);
        set({ intervalId: null });
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (generation !== activePollGeneration) return;
      clearPendingTimer();
      const timerId = setTimeout(runTick, delayMs);
      set({ intervalId: timerId });
    };

    const runTick = async () => {
      // Generation & in-flight guards prevent overlapping slow-network requests and stale-user hydration
      if (generation !== activePollGeneration || isTickInFlight) return;
      isTickInFlight = true;
      isReconnectingAbort = false;

      const controller = new AbortController();
      activeAbortController = controller;
      const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      let triggerImmediateRetry = false;

      try {
        const data = await pollMetricsStatus(username, 5, { signal: controller.signal });

        // Discard response if polling was stopped or restarted for another user while in flight
        if (generation !== activePollGeneration) return;

        consecutiveFailures = 0;
        if (get().consecutiveFailures !== 0) {
          set({ consecutiveFailures: 0 });
        }

        // Terminal ready state — match page.tsx guard: require rating movies before hydrating, otherwise surface error cleanly
        if (data.status === 'ready') {
          const hasRatingMovies =
            Array.isArray(data.ratingGame?.movies) && data.ratingGame.movies.length > 0;
          if (hasRatingMovies) {
            hydrateStoresGlobal(data);
          } else {
            console.warn('[pollingStore] Ready response returned without playable rating movies.');
            useUserStore
              .getState()
              .setError('Not enough rated films were found to build your taste test.');
          }
          get().stop();
          return;
        }

        // Partial ready with minimum rating game data — hydrate immediately and keep polling for full ready
        if (data.status === 'partial_ready' && data.ratingGame?.movies) {
          hydrateStoresGlobal(data);
        }

        if (data.status === 'not_found' || data.status === 'error') {
          console.error(`[pollingStore] Polling Error: ${data.message}`);
          useUserStore
            .getState()
            .setError(data.message || 'Analysis could not be completed. Please try again.');
          get().stop();
          return;
        }

        scheduleNext(POLL_INTERVAL_MS);
      } catch (err) {
        if (generation !== activePollGeneration) return;

        // If aborted by an `online` reconnect event, skip failure penalty and immediately retry once finally clears isTickInFlight
        if (isReconnectingAbort) {
          triggerImmediateRetry = true;
          return;
        }

        consecutiveFailures += 1;
        set({ consecutiveFailures });
        console.error(
          `[pollingStore] Poll tick failed (${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES})`,
          err,
        );

        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.error('[pollingStore] Max consecutive poll failures reached; surfacing error.');
          useUserStore
            .getState()
            .setError(
              'Connection lost while analyzing your profile. Please check your network and retry.',
            );
          get().stop();
          return;
        }

        scheduleNext(computeBackoffDelay(consecutiveFailures));
      } finally {
        clearTimeout(timeoutId);
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        isTickInFlight = false;
        isReconnectingAbort = false;

        if (triggerImmediateRetry && generation === activePollGeneration) {
          void runTick();
        }
      }
    };

    // Fast recovery when a dropped network connection comes back online (including aborting a hung in-flight socket)
    detachOnlineListener();
    if (typeof window !== 'undefined') {
      activeOnlineHandler = () => {
        if (generation !== activePollGeneration) return;
        clearPendingTimer();
        consecutiveFailures = 0;
        set({ consecutiveFailures: 0 });

        if (isTickInFlight && activeAbortController) {
          isReconnectingAbort = true;
          activeAbortController.abort();
        } else {
          void runTick();
        }
      };
      window.addEventListener('online', activeOnlineHandler);
    }

    const initialTimer = setTimeout(runTick, options?.immediate ? 0 : POLL_INTERVAL_MS);
    set({ isPolling: true, intervalId: initialTimer, consecutiveFailures: 0 });
  },

  stop: () => {
    activePollGeneration += 1;
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    detachOnlineListener();

    const { intervalId } = get();
    if (intervalId) {
      clearTimeout(intervalId);
      console.log('[pollingStore] Background polling stopped');
    }
    set({ isPolling: false, intervalId: null, consecutiveFailures: 0 });
  },
}));

// Automatically stop active polling and detach window listeners whenever resetUser() is invoked
registerResetUserCleanup(() => {
  usePollingStore.getState().stop();
});
export const hydrateStoresGlobal = (data: Awaited<ReturnType<typeof pollMetricsStatus>>) => {
  console.log('[pollingStore] Hydrating stores', {
    status: data.status,
    ratingMovies: data.ratingGame?.movies?.length ?? 0,
    genreCount: data.genreGame?.genres?.length ?? 0,
    genreGameShape: data.genreGame ? Object.keys(data.genreGame) : 'null',
    matchingRounds: data.genreMatchingGame?.rounds?.length ?? 0,
    themeRounds: data.themeGame?.rounds?.length ?? 0,
    tasteMovies: data.tasteGame?.movies?.length ?? 0,
    hasUserStats: !!data.userStats,
  });

  const { setReady, setPartialReady, setUserStats, setTasteMatch } = useUserStore.getState();

  // Update Experience Store Status
  if (data.status === 'ready') {
    setReady();
    if (data.userStats) {
      setUserStats(data.userStats);
    }
    if (data.tasteMatch) {
      setTasteMatch(data.tasteMatch);
    }
  } else {
    setPartialReady();
  }

  // 1. Rating Game
  if (data.ratingGame?.movies && data.ratingGame.movies.length > 0) {
    const currentMovies = useRatingGameStore.getState().movies;
    if (currentMovies.length === 0) {
      useRatingGameStore.getState().startGame({
        movies: data.ratingGame.movies,
        userStats: data.userStats || null,
      });
    }
  }

  // 2. Genre Ranking Game
  if (data.genreGame) {
    const genreArray = data.genreGame.genres;
    if (!genreArray || genreArray.length === 0) {
      console.warn('[pollingStore] ⚠️ genreGame present but genres array is empty/missing!', {
        genreGameKeys: Object.keys(data.genreGame),
        genreGameValue: JSON.stringify(data.genreGame).substring(0, 200),
      });
    }
    const currentGenres = useGenreRankingStore.getState().genres;
    if (currentGenres.length === 0 && genreArray && genreArray.length > 0) {
      console.log(
        `[pollingStore] Initializing genre ranking store with ${genreArray.length} genres`,
      );
      useGenreRankingStore.getState().startGame({
        ...data.genreGame,
        previousScore: 0,
      });
    }
  } else {
    console.warn('[pollingStore] ⚠️ No genreGame in response data');
  }

  // 3. Genre Matching Game
  if (data.genreMatchingGame) {
    const isMatchingActive = useGenreMatchingStore.getState().isActive;
    if (!isMatchingActive) {
      useGenreMatchingStore.getState().initGame(data.genreMatchingGame);
    }
  }

  // 4. Theme Guessing Game
  if (data.themeGame) {
    const currentRounds = useThemeStore.getState().rounds;
    if (currentRounds.length === 0) {
      useThemeStore
        .getState()
        .initThemeGame(data.themeGame.rounds, data.themeGame.sortingRounds || []);
    }
  }

  // 5. Taste Positioning Game
  if (data.tasteGame?.movies && data.tasteGame.movies.length > 0) {
    const currentMovies = useTasteStore.getState().movies;
    if (currentMovies.length === 0) {
      useTasteStore
        .getState()
        .setMovies(
          data.tasteGame.movies,
          data.tasteGame.actualPopularity,
          data.tasteGame.actualAlignment,
        );
    }
  }
};
