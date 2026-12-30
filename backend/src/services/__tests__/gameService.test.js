import { describe, it, expect, vi, beforeEach } from 'vitest';

// Explicit factories prevent Vitest from loading transitive deps (tmdbService/axios/dotenv)
vi.mock('../../games/ratingGame.js', () => ({ generateRatingGame: vi.fn() }));
vi.mock('../../games/genreGame.js', () => ({ generateGenreGame: vi.fn() }));
vi.mock('../../games/genreMatchingGame.js', () => ({ generateGenreMatchingGame: vi.fn() }));
vi.mock('../../games/themeGame.js', () => ({ generateThemeGame: vi.fn() }));
vi.mock('../../games/tasteGame.js', () => ({ generateTasteGame: vi.fn() }));
vi.mock('../statsService.js', () => ({
  calculateRatingDistribution: vi.fn(),
  calculateBasicStats: vi.fn(),
  calculateCommunityComparison: vi.fn(),
  findRatingDeviations: vi.fn(),
  calculateGenreStats: vi.fn(),
  calculateTopActors: vi.fn(),
  calculateDurationDistribution: vi.fn(),
  calculateCountryStats: vi.fn(),
  calculateComparisonMovies: vi.fn(),
}));

import { GameService } from '../gameService.js';
import { generateRatingGame } from '../../games/ratingGame.js';
import { generateGenreGame } from '../../games/genreGame.js';
import { generateGenreMatchingGame } from '../../games/genreMatchingGame.js';
import { generateThemeGame } from '../../games/themeGame.js';
import { generateTasteGame } from '../../games/tasteGame.js';
import {
  calculateRatingDistribution,
  calculateBasicStats,
  calculateCommunityComparison,
  findRatingDeviations,
  calculateGenreStats,
  calculateTopActors,
  calculateDurationDistribution,
  calculateCountryStats,
  calculateComparisonMovies,
} from '../statsService.js';

describe('GameService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('generatePartialRatingGame', () => {
    it('filters out unrated films and films with missing or "????" year metadata', async () => {
      const userFilms = [
        { slug: 'valid-1', userRating: 4.5 },
        { slug: 'unrated', userRating: null },
        { slug: 'placeholder-year', userRating: 3.0 },
        { slug: 'missing-meta', userRating: 5.0 },
      ];
      const metadataMap = new Map([
        ['valid-1', { title: 'Valid', year: '2021' }],
        ['unrated', { title: 'Unrated', year: '2022' }],
        ['placeholder-year', { title: 'Unknown', year: '????' }],
      ]);

      generateRatingGame.mockResolvedValue({ movies: [{ movieId: 'valid-1' }] });

      const result = await GameService.generatePartialRatingGame(userFilms, metadataMap, 1);

      expect(generateRatingGame).toHaveBeenCalledWith(
        [{ slug: 'valid-1', userRating: 4.5 }],
        metadataMap,
        { minRatedFilms: 1 }
      );
      expect(result).toEqual({ movies: [{ movieId: 'valid-1' }] });
    });
  });

  describe('generateAll', () => {
    it('merges film metadata, caps deviation lists to 5 items, and assembles full game payload', async () => {
      const userFilms = [
        { slug: 'film-1', userRating: 4, posterUrl: 'fallback.jpg' },
        { slug: 'film-2', userRating: null, title: 'User Title' },
      ];
      const metadataMap = new Map([
        ['film-1', { title: 'Film 1', year: '2020', averageRating: 3.5, posterUrl: 'meta.jpg' }],
      ]);

      generateRatingGame.mockResolvedValue({ movies: ['rating'] });
      generateGenreGame.mockReturnValue({ genres: ['genre'], actualRanking: ['genre'] });
      generateGenreMatchingGame.mockReturnValue({ rounds: ['matching'] });
      generateThemeGame.mockReturnValue({ rounds: ['theme'], sortingRounds: ['sorting'] });
      generateTasteGame.mockReturnValue({ movies: ['taste'], actualPopularity: 0.5 });

      calculateRatingDistribution.mockReturnValue({ '3.5-4': 1 });
      calculateBasicStats.mockReturnValue({ average: 4.0, median: 4.0, stdDev: 0 });
      calculateCommunityComparison.mockReturnValue({
        averageUserRating: 4,
        averageCommunityRating: 3.5,
      });
      calculateGenreStats.mockReturnValue(['genreStats']);
      calculateTopActors.mockResolvedValue([{ name: 'Test Actor' }]);
      findRatingDeviations.mockReturnValue({
        guiltyPleasures: [1, 2, 3, 4, 5, 6, 7],
        controversialPicks: [1, 2, 3, 4, 5, 6],
        hotTakes: [1, 2],
        skepticPicks: [],
      });
      calculateDurationDistribution.mockReturnValue({ graphs: ['g1'] });
      calculateCountryStats.mockReturnValue(['US']);
      calculateComparisonMovies.mockReturnValue([{ movieId: 'film-1' }]);

      const result = await GameService.generateAll(userFilms, metadataMap, 5);

      expect(generateRatingGame).toHaveBeenCalledWith(userFilms, metadataMap, {
        minRatedFilms: 5,
      });

      expect(generateGenreGame).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            slug: 'film-1',
            title: 'Film 1',
            poster: 'meta.jpg',
            genres: [],
            themes: [],
          }),
          expect.objectContaining({
            slug: 'film-2',
            title: 'User Title',
            genres: [],
            themes: [],
          }),
        ],
        { limit: 8 }
      );

      expect(result.userStats.totalMovies).toBe(2);
      expect(result.userStats.guiltyPleasures).toHaveLength(5);
      expect(result.userStats.controversialPicks).toHaveLength(5);
      expect(result.userStats.comparisonMovies).toEqual([{ movieId: 'film-1' }]);
      expect(result.userStats.durationDistribution).toEqual(['g1']);
      expect(result.userStats.countryStats).toEqual(['US']);
      expect(result.userStats.topActors).toEqual([{ name: 'Test Actor' }]);
    });
  });
});
