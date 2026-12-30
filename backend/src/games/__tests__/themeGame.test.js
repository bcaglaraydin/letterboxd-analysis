import { describe, it, expect } from 'vitest';
import { generateThemeGame } from '../themeGame.js';

describe('generateThemeGame', () => {
  const mockFilms = [
    {
      slug: 'film-1',
      title: 'Movie 1',
      year: '2020',
      director: 'Dir A',
      posterUrl: '/poster1.jpg',
      userRating: 5.0,
      themes: ['Sci-Fi Adventure', 'Space'],
      genres: ['Sci-Fi', 'Action', 'Adventure', 'Thriller'],
    },
    {
      slug: 'film-2',
      title: 'Movie 2',
      year: '2021',
      director: 'Dir B',
      posterUrl: '/poster2.jpg',
      userRating: 2.0,
      themes: ['Sci-Fi Adventure', 'Dystopian'],
      genres: ['Sci-Fi', 'Thriller'],
    },
    {
      slug: 'film-3',
      title: 'Movie 3',
      year: '2019',
      director: 'Dir C',
      posterUrl: '/poster3.jpg',
      userRating: 1.0,
      themes: ['Dystopian', 'Sadness'],
      genres: ['Drama'],
    },
    {
      slug: 'film-4',
      title: 'Movie 4',
      year: '2022',
      director: 'Dir D',
      posterUrl: '/poster4.jpg',
      userRating: 5.0,
      themes: ['Space', 'Sadness'],
      genres: ['Drama'],
    },
  ];

  it('generates unique rounds capped at limit, slicing hints to max 3 genres and filtering incomplete films', () => {
    const withIncomplete = [
      ...mockFilms,
      { slug: 'no-poster', title: 'Bad', year: '2020', director: 'Dir', themes: ['Space'] },
      {
        slug: 'no-themes',
        title: 'Bad2',
        year: '2020',
        director: 'Dir',
        posterUrl: '/x.jpg',
        themes: [],
      },
    ];

    const { rounds } = generateThemeGame(withIncomplete, { limit: 3 });

    expect(rounds).toHaveLength(3);
    expect(new Set(rounds.map((r) => r.id)).size).toBe(3);
    rounds.forEach((r) => {
      expect(r.id).not.toBe('no-poster');
      expect(r.id).not.toBe('no-themes');
      expect(r.genres.length).toBeLessThanOrEqual(3);
      expect(r.themes.length).toBeLessThanOrEqual(10);
      expect(r.correctMovie).toMatchObject({
        title: expect.any(String),
        year: expect.any(String),
        director: expect.any(String),
        posterUrl: expect.any(String),
      });
    });
  });

  it('generates 10 distinct sortingRounds ordered by average rating with topMovies per theme', () => {
    const { sortingRounds } = generateThemeGame(mockFilms, { limit: 4 });

    // Space: (5+5)/2=5.0, Sci-Fi Adventure: (5+2)/2=3.5, Sadness: (1+5)/2=3.0, Dystopian: (2+1)/2=1.5
    expect(sortingRounds).toHaveLength(10);
    expect(new Set(sortingRounds.map((r) => r.theme)).size).toBe(10);

    const favorites = sortingRounds.filter((r) => r.type === 'favorite');
    const leastFavorites = sortingRounds.filter((r) => r.type === 'least_favorite');

    expect(favorites).toHaveLength(5);
    expect(leastFavorites).toHaveLength(5);

    const space = sortingRounds.find((r) => r.theme === 'Space');
    expect(space.averageRating).toBe(5);
    expect(space.topMovies.map((m) => m.title).sort()).toEqual(['Movie 1', 'Movie 4']);

    const worst = leastFavorites[leastFavorites.length - 1];
    expect(worst.theme).toBe('Dystopian');
    expect(worst.averageRating).toBe(1.5);
  });

  it('keeps only the top 3 highest-rated movies per theme on large catalogs', () => {
    const films = [
      {
        slug: 'f1',
        title: 'Low',
        year: '2020',
        director: 'D',
        posterUrl: '/1.jpg',
        userRating: 1.5,
        themes: ['Noir'],
      },
      {
        slug: 'f2',
        title: 'Mid',
        year: '2020',
        director: 'D',
        posterUrl: '/2.jpg',
        userRating: 3.0,
        themes: ['Noir'],
      },
      {
        slug: 'f3',
        title: 'Top1',
        year: '2020',
        director: 'D',
        posterUrl: '/3.jpg',
        userRating: 5.0,
        themes: ['Noir'],
      },
      {
        slug: 'f4',
        title: 'Top3',
        year: '2020',
        director: 'D',
        posterUrl: '/4.jpg',
        userRating: 4.0,
        themes: ['Noir'],
      },
      {
        slug: 'f5',
        title: 'Top2',
        year: '2020',
        director: 'D',
        posterUrl: '/5.jpg',
        userRating: 4.5,
        themes: ['Noir'],
      },
    ];

    const { sortingRounds } = generateThemeGame(films, { limit: 5 });
    const noir = sortingRounds.find((r) => r.theme === 'Noir');

    expect(noir).toBeDefined();
    expect(noir.averageRating).toBe(3.6);
    expect(noir.topMovies.map((m) => m.title)).toEqual(['Top1', 'Top2', 'Top3']);
  });

  it('handles empty movies safely', () => {
    const { rounds, sortingRounds } = generateThemeGame([], { limit: 5 });
    expect(rounds).toEqual([]);
    expect(sortingRounds).toBeUndefined();
  });
});
