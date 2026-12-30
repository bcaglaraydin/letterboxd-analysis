import { create } from 'zustand';
import { fetchFullStats as apiFetchFullStats } from '@/lib/api';
import type { UserStats, GenreGameData } from '@/lib/api';

// Lightweight cleanup registry so pollingStore can detach timers/listeners on resetUser() without circular imports
const resetUserCleanupListeners = new Set<() => void>();

export function registerResetUserCleanup(listener: () => void): () => void {
  resetUserCleanupListeners.add(listener);
  return () => {
    resetUserCleanupListeners.delete(listener);
  };
}

interface UserState {
  username: string | null;
  userStats: UserStats | null;
  tasteMatch: {
    matches: { name: string; url: string; avatarUrl: string }[];
    userFavorites: { slug: string; posterUrl: string; title: string }[];
    matchCount: number;
  };
  backgroundStatus: 'idle' | 'processing' | 'partial_ready' | 'ready' | 'error';
  backgroundError: string | null;
  hasStartedGame: boolean;
  hasSeenFakeScorePrank: boolean;
  hasSeenSuccessDialog: boolean;

  // Actions
  setUsername: (username: string) => void;
  setUserStats: (stats: UserStats) => void;
  setTasteMatch: (match: {
    matches: { name: string; url: string; avatarUrl: string }[];
    userFavorites: { slug: string; posterUrl: string; title: string }[];
    matchCount: number;
  }) => void;
  setProcessing: (username: string) => void;
  setPartialReady: () => void;
  setReady: () => void;
  setError: (message: string) => void;
  setStartedGame: (started: boolean) => void;
  setHasSeenFakeScorePrank: (seen: boolean) => void;
  setHasSeenSuccessDialog: (seen: boolean) => void;
  resetUser: () => void;
  fetchFullStats: () => Promise<{ userStats: UserStats; genreGame: GenreGameData }>;
}

export const useUserStore = create<UserState>((set, get) => ({
  username: null,
  userStats: null,
  tasteMatch: { matches: [], userFavorites: [], matchCount: 0 },
  backgroundStatus: 'idle',
  backgroundError: null,
  hasStartedGame: false,
  hasSeenFakeScorePrank: false,
  hasSeenSuccessDialog: false,

  setUsername: (username) => set({ username }),
  setUserStats: (userStats) => set({ userStats }),
  setTasteMatch: (tasteMatch) => set({ tasteMatch }),

  setProcessing: (username) =>
    set({ backgroundStatus: 'processing', backgroundError: null, username }),
  setPartialReady: () => set({ backgroundStatus: 'partial_ready', backgroundError: null }),
  setReady: () => set({ backgroundStatus: 'ready', backgroundError: null }),
  setError: (message) => set({ backgroundStatus: 'error', backgroundError: message }),
  setStartedGame: (started) => set({ hasStartedGame: started }),
  setHasSeenFakeScorePrank: (seen) => set({ hasSeenFakeScorePrank: seen }),
  setHasSeenSuccessDialog: (seen) => set({ hasSeenSuccessDialog: seen }),

  resetUser: () => {
    resetUserCleanupListeners.forEach((cleanup) => cleanup());
    set({
      username: null,
      userStats: null,
      tasteMatch: { matches: [], userFavorites: [], matchCount: 0 },
      backgroundStatus: 'idle',
      backgroundError: null,
      hasStartedGame: false,
      hasSeenFakeScorePrank: false,
      hasSeenSuccessDialog: false,
    });
  },

  fetchFullStats: async () => {
    const { username, userStats } = get();
    if (!username) throw new Error('No username');

    // Return cached stats if available
    if (userStats) {
      return {
        userStats,
      } as unknown as { userStats: UserStats; genreGame: GenreGameData };
    }

    const data = await apiFetchFullStats(username);

    if (data.userStats) {
      set({ userStats: data.userStats });
    }

    return data as { userStats: UserStats; genreGame: GenreGameData };
  },
}));

// Selectors
export const selectUserStats = (state: UserState) => state.userStats;
export const selectUsername = (state: UserState) => state.username;
export const selectBackgroundStatus = (state: UserState) => state.backgroundStatus;
