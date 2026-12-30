import { describe, it, expect } from 'vitest';
import {
  generateGenreMatchingGame,
  calculateGenreRarityMap,
  CONFIG,
} from '../genreMatchingGame.js';

describe('Genre Matching Game', () => {
  describe('calculateGenreRarityMap', () => {
    it('classifies genres into popular (top 20%), mid-tier (next 40%), and niche (bottom 40%)', () => {
      const films = [];
      const addFilms = (genre, count) => {
        for (let i = 0; i < count; i++) films.push({ genres: [genre] });
      };

      // 9 genres -> pIndex = ceil(9 * 0.2) = 2, mIndex = ceil(9 * 0.6) = 6
      addFilms('Action', 100);
      addFilms('Drama', 90);
      addFilms('Comedy', 80);
      addFilms('Thriller', 50);
      addFilms('Horror', 40);
      addFilms('Romance', 30);
      addFilms('Documentary', 10);
      addFilms('Western', 5);
      addFilms('Animation', 1);

      const rarityMap = calculateGenreRarityMap(films);

      expect(rarityMap.Action).toBe('popular');
      expect(rarityMap.Drama).toBe('popular');
      expect(rarityMap.Comedy).toBe('mid-tier');
      expect(rarityMap.Thriller).toBe('mid-tier');
      expect(rarityMap.Horror).toBe('mid-tier');
      expect(rarityMap.Romance).toBe('mid-tier');
      expect(rarityMap.Documentary).toBe('niche');
      expect(rarityMap.Western).toBe('niche');
      expect(rarityMap.Animation).toBe('niche');
    });

    it('handles small datasets and empty input deterministically', () => {
      expect(calculateGenreRarityMap([])).toEqual({});

      // 2 genres -> pIndex = ceil(2 * 0.2) = 1, mIndex = ceil(2 * 0.6) = 2
      const films = [{ genres: ['Popular'] }, { genres: ['Popular'] }, { genres: ['Secondary'] }];
      expect(calculateGenreRarityMap(films)).toEqual({
        Popular: 'popular',
        Secondary: 'mid-tier',
      });
    });
  });

  describe('generateGenreMatchingGame', () => {
    const mockFilms = [
      {
        slug: 'movie-1',
        title: 'Movie 1',
        genres: ['Action', 'Drama'],
        poster: 'url1',
        year: '2020',
      },
      { slug: 'movie-2', title: 'Movie 2', genres: ['Comedy'], poster: 'url2', year: '2021' },
      { slug: 'movie-3', title: 'Movie 3', genres: ['Thriller'], poster: 'url3', year: '2022' },
      { slug: 'movie-4', title: 'Movie 4', genres: ['Horror'], poster: 'url4', year: '2023' },
      { slug: 'movie-5', title: 'Movie 5', genres: ['Romance'], poster: 'url5', year: '2024' },
      { slug: 'movie-6', title: 'Movie 6', genres: ['Action'], poster: 'url6', year: '2025' },
    ];

    it('selects unique movies up to requested count and filters out movies without genres', () => {
      const selected = generateGenreMatchingGame(mockFilms, { count: 3 });
      expect(selected.rounds).toHaveLength(3);
      expect(new Set(selected.rounds.map((r) => r.id)).size).toBe(3);
      expect(selected.scoring).toEqual(CONFIG.SCORING);
      expect(selected.maxScorePerMovie).toBe(CONFIG.MAX_SCORE_PER_MOVIE);

      const withInvalid = [
        ...mockFilms,
        { slug: 'bad-1', genres: [] },
        { slug: 'bad-2', genres: null },
      ];
      const allValid = generateGenreMatchingGame(withInvalid, { count: 10 });
      const ids = allValid.rounds.map((r) => r.id);
      expect(ids).toHaveLength(mockFilms.length);
      expect(ids).not.toContain('bad-1');
      expect(ids).not.toContain('bad-2');
    });

    it('normalizes mixed-rarity genre points to sum to 20 via Largest Remainder Method', () => {
      // Build 5 genres so Action=popular(1), Drama=mid-tier(3), Sci-Fi/Horror/Western=niche(5)
      // Total weight for target film ['Action', 'Drama', 'Western'] = 1 + 3 + 5 = 9 (does not divide 20 evenly!)
      // Exact shares: Action=2.222, Drama=6.667, Western=11.111 -> floors: 2, 6, 11 (sum=19) -> leftover +1 goes to Drama (0.667) -> 2, 7, 11
      const films = [
        {
          slug: 'target',
          title: 'Target',
          genres: ['Action', 'Drama', 'Western'],
          poster: 'p1',
          year: '2020',
        },
        ...Array.from({ length: 10 }, (_, i) => ({ slug: `a-${i}`, genres: ['Action'] })),
        ...Array.from({ length: 5 }, (_, i) => ({ slug: `d-${i}`, genres: ['Drama'] })),
        ...Array.from({ length: 3 }, (_, i) => ({ slug: `s-${i}`, genres: ['Sci-Fi'] })),
        ...Array.from({ length: 2 }, (_, i) => ({ slug: `h-${i}`, genres: ['Horror'] })),
      ];

      const result = generateGenreMatchingGame(films, { count: films.length });
      const round = result.rounds.find((r) => r.id === 'target');

      expect(round).toBeDefined();
      expect(round.title).toBe('Target');
      expect(round.correctGenres).toEqual(['Action', 'Drama', 'Western']);
      expect(round.theoreticalMax).toBe(20);
      expect(round.genreScoring.Action.correct).toBe(2);
      expect(round.genreScoring.Drama.correct).toBe(7);
      expect(round.genreScoring.Western.correct).toBe(11);

      const totalCorrect = Object.values(round.genreScoring).reduce((sum, s) => sum + s.correct, 0);
      expect(totalCorrect).toBe(20);

      Object.values(round.genreScoring).forEach((s) => {
        expect(s.penalty).toBeLessThan(0);
        expect(s.missed).toBe(-1);
      });
    });
  });
});
