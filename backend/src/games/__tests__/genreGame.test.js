import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateGenreGame } from '../genreGame.js';

describe('generateGenreGame', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('ranks only popular (top 50% by watch count) genres by average rating descending', () => {
    const films = [
      { genres: ['Action'], userRating: 2.0 },
      { genres: ['Action'], userRating: 2.0 },
      { genres: ['Action'], userRating: 3.0 }, // Avg: 2.33, Count: 3
      { genres: ['Drama'], userRating: 5.0 },
      { genres: ['Drama'], userRating: 5.0 }, // Avg: 5.0, Count: 2
      { genres: ['Comedy'], userRating: 1.0 },
      { genres: ['Comedy'], userRating: 1.0 }, // Avg: 1.0, Count: 2 (niche)
    ];

    const result = generateGenreGame(films);

    expect(result.actualRanking).toEqual(['Drama', 'Action']);
    expect(result.actualRanking).not.toContain('Comedy');

    const byName = new Map(result.genres.map((g) => [g.name, g]));
    expect(byName.size).toBe(2);
    expect(byName.get('Drama')).toEqual({ id: 'Drama', name: 'Drama', averageRating: 5 });
    expect(byName.get('Action')).toEqual({ id: 'Action', name: 'Action', averageRating: 2.33 });
  });

  it('selects evenly distributed popular genres across rating range and excludes niche genres', () => {
    const films = [];
    for (let i = 0; i < 10; i++) films.push({ genres: ['A'], userRating: 2.0 });
    for (let i = 0; i < 10; i++) films.push({ genres: ['B'], userRating: 4.0 });
    for (let i = 0; i < 10; i++) films.push({ genres: ['C'], userRating: 3.0 });
    films.push({ genres: ['D'], userRating: 5.0 }); // Niche
    films.push({ genres: ['E'], userRating: 1.0 }); // Niche

    const two = generateGenreGame(films, { limit: 2 });
    expect(two.actualRanking).toEqual(['B', 'A']);
    expect(two.genres.map((g) => g.name).sort()).toEqual(['A', 'B']);

    const three = generateGenreGame(films, { limit: 3 });
    expect(three.actualRanking).toEqual(['B', 'C', 'A']);
    expect(three.genres.map((g) => g.name).sort()).toEqual(['A', 'B', 'C']);
  });

  it('shuffles displayed genres deterministically while preserving sorted actualRanking', () => {
    const films = [];
    for (let i = 0; i < 6; i++) films.push({ genres: ['A'], userRating: 2.0 });
    for (let i = 0; i < 6; i++) films.push({ genres: ['B'], userRating: 4.0 });
    for (let i = 0; i < 6; i++) films.push({ genres: ['C'], userRating: 3.0 });
    films.push({ genres: ['Niche1'], userRating: 5.0 });
    films.push({ genres: ['Niche2'], userRating: 1.0 });

    // Force Fisher-Yates to swap index 2->0, index 1->0: ['B','C','A'] -> ['A','C','B'] -> ['C','A','B']
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const result = generateGenreGame(films, { limit: 3 });

    expect(result.actualRanking).toEqual(['B', 'C', 'A']);
    expect(result.genres.map((g) => g.id)).toEqual(['C', 'A', 'B']);
    expect(result.genres.map((g) => g.id)).not.toEqual(result.actualRanking);
  });

  it('breaks equal average rating ties by watch count and counts unrated films toward popularity', () => {
    const films = [
      // Drama: 4 watched (2 rated @ 4.0, 2 unrated) -> popular, avg 4.0
      { genres: ['Drama'], userRating: 4.0 },
      { genres: ['Drama'], userRating: 4.0 },
      { genres: ['Drama'], userRating: null },
      { genres: ['Drama'], userRating: null },
      // Sci-Fi: 3 watched (3 rated @ 4.0) -> popular, avg 4.0
      { genres: ['Sci-Fi'], userRating: 4.0 },
      { genres: ['Sci-Fi'], userRating: 4.0 },
      { genres: ['Sci-Fi'], userRating: 4.0 },
      // Horror & Western: 1 each -> niche
      { genres: ['Horror'], userRating: 5.0 },
      { genres: ['Western'], userRating: 5.0 },
    ];

    const result = generateGenreGame(films);
    expect(result.actualRanking).toEqual(['Drama', 'Sci-Fi']);
  });

  it('respects default limit (8), custom limit, and caps at available popular genres', () => {
    const twentyGenres = Array.from({ length: 20 }, (_, i) => ({ genres: [`Genre${i}`] }));
    expect(generateGenreGame(twentyGenres).genres).toHaveLength(8);

    const custom = generateGenreGame(twentyGenres, { limit: 5 });
    expect(custom.genres).toHaveLength(5);
    expect(custom.actualRanking).toHaveLength(5);

    const few = generateGenreGame(
      [
        { genres: ['Action'] },
        { genres: ['Action'] },
        { genres: ['Drama'] },
        { genres: ['Comedy'] },
      ],
      { limit: 10 }
    );
    // 3 genres -> ceil(3/2) = 2 popular
    expect(few.genres).toHaveLength(2);
    expect(few.actualRanking).toHaveLength(2);
  });

  it('returns empty arrays for empty input or films missing genres', () => {
    expect(generateGenreGame([])).toEqual({ genres: [], actualRanking: [] });
    expect(generateGenreGame([{ genres: [] }, { title: 'No genres field' }])).toEqual({
      genres: [],
      actualRanking: [],
    });
  });
});
