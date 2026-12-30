import { describe, it, expect } from 'vitest';
import { generateRatingGame } from '../ratingGame.js';

describe('generateRatingGame', () => {
  it('throws if user has fewer than 5 rated films (ignoring unrated entries)', async () => {
    const userFilms = [
      { slug: 'movie-1', userRating: 4.0 },
      { slug: 'movie-2', userRating: 3.5 },
      { slug: 'movie-3', userRating: null },
      { slug: 'movie-4', userRating: 5.0 },
      { slug: 'movie-5', userRating: null },
      { slug: 'movie-6', userRating: 2.5 },
    ];

    await expect(generateRatingGame(userFilms, new Map())).rejects.toThrow(
      'User needs at least 5 rated films'
    );
  });

  it('returns 5 unique movies with merged metadata and poster fallback', async () => {
    const userFilms = [
      { slug: 'dune-2021', userRating: 5.0, posterUrl: 'fallback-poster.jpg' },
      ...createMockFilms(4, 2),
    ];
    const metadataMap = new Map([
      [
        'dune-2021',
        {
          title: 'Dune',
          year: '2021',
          director: 'Denis Villeneuve',
          averageRating: 4.1,
          posterUrl: null, // Should fall back to film.posterUrl
          runtime: 155,
        },
      ],
      ...createMockMetadataEntries(createMockFilms(4, 2)),
    ]);

    const result = await generateRatingGame(userFilms, metadataMap);

    expect(result.movies).toHaveLength(5);
    expect(new Set(result.movies.map((m) => m.movieId)).size).toBe(5);

    const duneMovie = result.movies.find((m) => m.movieId === 'dune-2021');
    expect(duneMovie).toEqual({
      movieId: 'dune-2021',
      userRating: 5.0,
      communityRating: 4.1,
      releaseYear: '2021',
      runtimeMinutes: 155,
      title: 'Dune',
      director: 'Denis Villeneuve',
      poster: 'fallback-poster.jpg',
    });
  });

  it('skips films with missing or placeholder ("????") year metadata and fills from valid candidates', async () => {
    const validFilms = createMockFilms(5, 1);
    const invalidFilms = [
      { slug: 'missing-meta', userRating: 4.0 },
      { slug: 'placeholder-year', userRating: 4.5 },
    ];
    const metadataMap = new Map([
      ...createMockMetadataEntries(validFilms),
      ['placeholder-year', { title: 'Unknown', year: '????', director: 'Dir', averageRating: 3.0 }],
    ]);

    const result = await generateRatingGame([...invalidFilms, ...validFilms], metadataMap);

    expect(result.movies).toHaveLength(5);
    const ids = result.movies.map((m) => m.movieId);
    expect(ids).not.toContain('missing-meta');
    expect(ids).not.toContain('placeholder-year');
  });

  it('throws when fewer than 5 rated films have valid metadata', async () => {
    const userFilms = createMockFilms(6, 1);
    // Only 3 films have valid metadata
    const metadataMap = new Map(createMockMetadataEntries(userFilms.slice(0, 3)));

    await expect(generateRatingGame(userFilms, metadataMap)).rejects.toThrow(
      'Could only load 3 movies. Need at least 5.'
    );
  });

  it('selects unique movies efficiently from a large (2,000-film) catalog', async () => {
    const userFilms = createMockFilms(2000, 1);
    const metadataMap = new Map(createMockMetadataEntries(userFilms));

    const result = await generateRatingGame(userFilms, metadataMap);

    expect(result.movies).toHaveLength(5);
    expect(new Set(result.movies.map((m) => m.movieId)).size).toBe(5);
  });
});

function createMockFilms(count, startIndex = 1) {
  return Array.from({ length: count }, (_, i) => ({
    slug: `movie-${startIndex + i}`,
    userRating: 3.0 + (i % 5) * 0.5,
    posterUrl: `poster-${startIndex + i}.jpg`,
  }));
}

function createMockMetadataEntries(films) {
  return films.map((f) => [
    f.slug,
    {
      title: `Title for ${f.slug}`,
      year: '2023',
      director: 'Test Director',
      averageRating: 3.5,
      posterUrl: f.posterUrl,
      runtime: 120,
    },
  ]);
}
