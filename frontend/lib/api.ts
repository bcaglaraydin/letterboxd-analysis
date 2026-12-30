/**
 * API client for Letterboxd Analysis backend
 */

const getApiUrl = () => process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const shouldUseMock = process.env.NEXT_PUBLIC_USE_MOCK_DATA === 'true';

// Types for API responses
export interface RatingGameMovie {
  movieId: string;
  title: string;
  director: string;
  poster: string | null;
  userRating: number;
  communityRating: number;
  releaseYear: string;
  runtimeMinutes: number | null;
}

export interface GenreInsight {
  type: string;
  text: string;
  genreId?: string;
}

export interface TopActor {
  name: string;
  count: number;
  movies: { title: string; posterUrl: string }[];
  photoUrl: string | null;
}

export interface DurationBatch {
  id: string;
  label: string;
  avgRating: number;
  watchCount: number;
  minDuration: number;
  maxDuration: number | null;
}

export interface DurationDistributionGraph {
  id: string;
  isActual: boolean;
  batches: DurationBatch[];
}

export interface CountryStat {
  name: string;
  slug: string;
  watchCount: number;
  avgRating: number;
  topMovies: { title: string; posterUrl: string }[];
}

export interface UserStats {
  totalMovies: number;
  averageRating: number;
  ratingDistribution: Record<string, number>;
  generosity: {
    median: number;
    average: number;
    stdDev: number;
  };
  communityComparison: {
    averageCommunityRating: number;
    averageUserRating: number;
  };
  communityRatingDistribution: Record<string, number>;
  guiltyPleasures: RatingGameMovie[];
  controversialPicks: RatingGameMovie[];
  hotTakes: RatingGameMovie[];
  skepticPicks: RatingGameMovie[];
  comparisonMovies?: RatingGameMovie[];
  genreOverview: GenreStat[];
  genreInsights?: GenreInsight[];
  topActors?: TopActor[];
  durationDistribution?: DurationDistributionGraph[];
  countryStats?: CountryStat[];
}

export type GenreBubbleTagType = 'hidden_gem' | 'comfort_zone' | 'true_love';

export interface GenreBubbleTag {
  type: GenreBubbleTagType;
  label: string;
}

export interface GenreStat {
  id: string;
  name: string;
  userAvgRating: number;
  communityAvgRating: number;
  userWatchCount: number;
  exampleMovies: {
    title: string;
    posterUrl: string;
  }[];
  /** Optional tag for interesting bubbles - provided by backend */
  tag?: GenreBubbleTag;
}

export interface Genre {
  id: string;
  name: string;
  averageRating?: number;
  tier: GenreTier;
}

// Keep explicit types here to avoid circular dependency with components
export type GenreTier = 'niche' | 'mid-tier' | 'popular';

export interface GenreGameData {
  genres: Genre[];
  actualRanking: string[];
}

export interface RatingGameData {
  movies: RatingGameMovie[];
}

export type MetricsStatus =
  | 'accepted'
  | 'processing'
  | 'partial_ready'
  | 'ready'
  | 'error'
  | 'not_found';

export interface GenreMatchingRound {
  id: string;
  slug: string;
  title: string;
  posterUrl: string;
  year: number;
  correctGenres: string[];
  genreScoring: Record<string, { correct: number; penalty: number; missed?: number }>;
  theoreticalMax: number;
  director?: string;
}

export interface ScoringConfig {
  WEIGHTS: Record<string, number>;
  PENALTY_FACTOR: number;
}

export interface GenreMatchingGameData {
  rounds: GenreMatchingRound[];
  rarityMap: Record<string, string>;
  scoring: ScoringConfig;
  maxScorePerMovie: number;
}

export interface ThemeGameRound {
  id: string;
  themes: string[];
  userRating: number | null;
  genres: string[];
  correctMovie: {
    title: string;
    year: number;
    director: string;
    posterUrl: string;
  };
}
export type ThemeSortingType = 'favorite' | 'least_favorite';

export interface ThemeSortingRound {
  id: string;
  theme: string;
  averageRating: number;
  type: ThemeSortingType;
  topMovies?: {
    title: string;
    posterUrl: string;
  }[];
}

export interface TasteMovieData {
  id: string;
  title: string;
  posterUrl: string;
  popularity: number;
  userRating: number;
  communityRating: number;
  ratingDiff: number;
  divergence: number;
}

export interface TasteGameData {
  movies: TasteMovieData[];
  actualPopularity: number;
  actualAlignment: number;
}

export interface ThemeGameData {
  rounds: ThemeGameRound[];
  sortingRounds: ThemeSortingRound[];
}

export interface MetricsResponse {
  status: MetricsStatus;
  progress?: number;
  message?: string;
  ratingGame?: RatingGameData;
  genreGame?: GenreGameData;
  genreMatchingGame?: GenreMatchingGameData;
  themeGame?: ThemeGameData;
  tasteGame?: TasteGameData;
  userStats?: UserStats;
  tasteMatch?: {
    matches: { name: string; url: string; avatarUrl: string }[];
    userFavorites: { slug: string; posterUrl: string; title: string }[];
    matchCount: number;
  };
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ApiError extends Error {
  status?: number;
}

// Define the interface for our Data Provider
interface DataProvider {
  triggerMetrics(username: string, options?: RequestOptions): Promise<MetricsResponse>;
  pollMetricsStatus(
    username: string,
    minFilms?: number,
    options?: RequestOptions,
  ): Promise<MetricsResponse>;
  fetchFullStats(username: string, options?: RequestOptions): Promise<MetricsResponse>;
}

async function parseJsonResponse(response: Response): Promise<MetricsResponse> {
  let data: MetricsResponse & { error?: string };
  try {
    data = await response.json();
  } catch {
    const err: ApiError = new Error(`Request failed with status code ${response.status}`);
    err.status = response.status;
    throw err;
  }

  if (!response.ok) {
    const err: ApiError = new Error(
      data.error || `Request failed with status code ${response.status}`,
    );
    err.status = response.status;
    throw err;
  }

  return data;
}

// Real API Implementation
const RealApiProvider: DataProvider = {
  async triggerMetrics(username: string, options?: RequestOptions) {
    // 1. Handshake: Get short-lived token
    let token = '';
    try {
      const authResponse = await fetch(
        `${getApiUrl()}/auth/token`,
        options?.signal ? { signal: options.signal } : undefined,
      );
      if (authResponse.ok) {
        const authData = await authResponse.json();
        token = authData.token;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      console.warn('Auth handshake failed, proceeding without token...', err);
    }

    // 2. Main Request: POST /analysis with token
    const response = await fetch(`${getApiUrl()}/analysis`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ username: username.trim() }),
      ...(options?.signal ? { signal: options.signal } : {}),
    });

    return parseJsonResponse(response);
  },

  async pollMetricsStatus(username: string, minFilms: number = 5, options?: RequestOptions) {
    const encodedUsername = encodeURIComponent(username.trim());
    const response = await fetch(
      `${getApiUrl()}/analysis/status?username=${encodedUsername}&minFilms=${minFilms}`,
      options?.signal ? { signal: options.signal } : undefined,
    );
    return parseJsonResponse(response);
  },

  async fetchFullStats(username: string, options?: RequestOptions) {
    const encodedUsername = encodeURIComponent(username.trim());
    const response = await fetch(
      `${getApiUrl()}/analysis/status?username=${encodedUsername}`,
      options?.signal ? { signal: options.signal } : undefined,
    );
    return parseJsonResponse(response);
  },
};

// Mock API Loader (lazy loaded to save bundle size in prod)
const getMockProvider = async (): Promise<DataProvider> => {
  const mockApi = await import('./mockApi');
  return {
    triggerMetrics: mockApi.triggerMetrics,
    pollMetricsStatus: mockApi.pollMetricsStatus,
    fetchFullStats: mockApi.fetchFullStats,
  };
};

// Facade Methodology
export async function triggerMetrics(
  username: string,
  options?: RequestOptions,
): Promise<MetricsResponse> {
  if (shouldUseMock) {
    const provider = await getMockProvider();
    return provider.triggerMetrics(username, options);
  }
  return RealApiProvider.triggerMetrics(username, options);
}

export async function pollMetricsStatus(
  username: string,
  minFilms: number = 5,
  options?: RequestOptions,
): Promise<MetricsResponse> {
  if (shouldUseMock) {
    const provider = await getMockProvider();
    return provider.pollMetricsStatus(username, minFilms, options);
  }
  return RealApiProvider.pollMetricsStatus(username, minFilms, options);
}

export async function fetchFullStats(
  username: string,
  options?: RequestOptions,
): Promise<MetricsResponse> {
  if (shouldUseMock) {
    const provider = await getMockProvider();
    return provider.fetchFullStats(username, options);
  }
  return RealApiProvider.fetchFullStats(username, options);
}
