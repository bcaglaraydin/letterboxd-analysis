import { Logger } from '../utils/logger.js';

const MIN_RATED_FILMS = 5;
const GAME_MOVIE_COUNT = 5;

/**
 * Generates data for the Rating Game.
 * @param {Array} userFilms - List of user's films with basic info (slug, userRating).
 * @param {Map} metadataMap - Map of slug -> full metadata from DB.
 * @param {object} options - Configuration options.
 * @param {number} [options.movieCount=5] - Number of movies to include in the game.
 * @returns {Promise<object>} - { movies: [...] }
 */
export const generateRatingGame = async (userFilms, metadataMap, options = {}) => {
  const gameMovieCount = options.movieCount || GAME_MOVIE_COUNT;
  const minRatedFilms = options.minRatedFilms || MIN_RATED_FILMS;

  // 1. Filter for Rated Films
  const ratedFilms = [];
  for (let i = 0; i < userFilms.length; i++) {
    if (userFilms[i].userRating != null) {
      ratedFilms.push(userFilms[i]);
    }
  }
  if (ratedFilms.length < minRatedFilms) {
    throw new Error(`User needs at least ${minRatedFilms} rated films.`);
  }

  // 2. On-demand partial Fisher-Yates selection (O(gameMovieCount) swaps instead of shuffling all N films)
  // and synchronous metadataMap lookup (avoids Promise.all microtask overhead).
  const gameMoviesWithMetadata = [];
  const totalRated = ratedFilms.length;

  for (let i = 0; i < totalRated && gameMoviesWithMetadata.length < gameMovieCount; i++) {
    const j = i + Math.floor(Math.random() * (totalRated - i));
    const film = ratedFilms[j];
    ratedFilms[j] = ratedFilms[i];
    ratedFilms[i] = film;

    const meta = metadataMap.get(film.slug);
    // Skip if valid metadata is missing (do not scrape synchronously!)
    if (!meta || !meta.year || meta.year === '????') {
      Logger.warn(`Skipping game movie due to missing metadata: ${film.slug}`);
      continue;
    }

    gameMoviesWithMetadata.push({
      movieId: film.slug,
      userRating: film.userRating,
      communityRating: meta.averageRating || 0,
      releaseYear: meta.year,
      runtimeMinutes: meta.runtime,
      title: meta.title,
      director: meta.director,
      poster: meta.posterUrl || film.posterUrl,
    });
  }

  // Check if we got enough movies
  if (gameMoviesWithMetadata.length < gameMovieCount) {
    throw new Error(
      `Could only load ${gameMoviesWithMetadata.length} movies. Need at least ${gameMovieCount}.`
    );
  }

  return {
    movies: gameMoviesWithMetadata,
  };
};
