import { generateGenreGame } from '../games/genreGame.js';
import { generateRatingGame } from '../games/ratingGame.js';
import { generateGenreMatchingGame } from '../games/genreMatchingGame.js';
import { generateThemeGame } from '../games/themeGame.js';
import { generateTasteGame } from '../games/tasteGame.js';
import { Logger } from '../utils/logger.js';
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
} from './statsService.js';

export const GameService = {
  /**
   * Generates a rating game for partial_ready state.
   * Filters films to only those with valid metadata before generating.
   * @param {Array} userFilms - List of user's films with basic info (slug, userRating).
   * @param {Map} metadataMap - Map of slug -> full metadata from DB.
   * @param {number} minFilms - Minimum number of rated films required.
   * @returns {Promise<object>} - Rating game data.
   */
  async generatePartialRatingGame(userFilms, metadataMap, minFilms) {
    // Filter for films with valid metadata and ratings
    const partialUserFilms = userFilms.filter((f) => {
      const meta = metadataMap.get(f.slug);
      return meta && meta.year && meta.year !== '????' && f.userRating != null;
    });

    return generateRatingGame(partialUserFilms, metadataMap, {
      minRatedFilms: minFilms,
    });
  },

  /**
   * Generates all games and statistics for a user.
   * @param {Array} userFilms - List of user's films with basic info (slug, userRating).
   * @param {Map} metadataMap - Map of slug -> full metadata from DB.
   * @param {number} minFilms - Minimum number of rated films required for the rating game.
   * @returns {Promise<object>} - object containing userStats, ratingGame, genreGame, genreMatchingGame.
   */
  async generateAll(userFilms, metadataMap, minFilms) {
    const filmCount = userFilms.length;
    const allFilmsWithMeta = new Array(filmCount);
    const userRatings = [];
    const commRatings = [];
    let filmsWithGenres = 0;

    for (let i = 0; i < filmCount; i++) {
      const f = userFilms[i];
      const meta = metadataMap.get(f.slug);
      const genres = meta?.genres || [];
      const themes = meta?.themes || [];
      const poster = meta?.posterUrl || f.posterUrl;
      // Fixed-shape monomorphic object (avoids V8 megamorphic object spread overhead across 5k+ films)
      const merged = {
        slug: f.slug,
        userRating: f.userRating,
        title: meta?.title || f.title || f.slug,
        year: meta?.year,
        director: meta?.director,
        posterUrl: poster,
        poster,
        runtime: meta?.runtime,
        averageRating: meta?.averageRating,
        ratingCount: meta?.ratingCount,
        genres,
        themes,
        cast: meta?.cast,
        countries: meta?.countries,
      };
      allFilmsWithMeta[i] = merged;

      if (genres.length > 0) filmsWithGenres++;
      if (f.userRating !== null && f.userRating !== undefined) {
        userRatings.push(f.userRating);
      }
      if (merged.averageRating != null && merged.averageRating > 0) {
        commRatings.push(merged.averageRating);
      }
    }

    // Generate Genre Game
    const genreGameData = generateGenreGame(allFilmsWithMeta, { limit: 8 });

    // Diagnostic: Log genre game output for debugging empty-genre issues
    Logger.info('Genre game generated', {
      genreCount: genreGameData?.genres?.length ?? 0,
      actualRankingCount: genreGameData?.actualRanking?.length ?? 0,
      inputFilmCount: filmCount,
      filmsWithGenres,
    });

    // Generate Rating Game
    const ratingGameData = await generateRatingGame(userFilms, metadataMap, {
      minRatedFilms: minFilms,
    });

    // Generate Genre Matching Game
    const genreMatchingGameData = generateGenreMatchingGame(allFilmsWithMeta);

    // Generate Theme Guessing Game
    const themeGameData = generateThemeGame(allFilmsWithMeta);

    // Generate Taste Positioning Analysis
    const tasteGameData = generateTasteGame(allFilmsWithMeta);

    // Calculate User Stats
    const ratingDist = calculateRatingDistribution(userRatings);
    const basicStats = calculateBasicStats(userRatings);
    const commStats = calculateCommunityComparison(allFilmsWithMeta);
    const commDist = calculateRatingDistribution(commRatings);

    // Guilty Pleasure and Controversial Picks (avoid cloning all N films; bounded top-5 per bucket)
    const ratingDeviations = findRatingDeviations(allFilmsWithMeta, 5);
    const formatDeviationPick = (m) => ({
      movieId: m.movieId || m.slug,
      slug: m.slug,
      title: m.title,
      director: m.director,
      poster: m.poster || m.posterUrl || null,
      posterUrl: m.posterUrl || m.poster || null,
      userRating: m.userRating,
      communityRating: m.communityRating ?? m.averageRating ?? 0,
      releaseYear: m.releaseYear || m.year,
      runtimeMinutes: m.runtimeMinutes ?? m.runtime ?? null,
    });

    // Calculate Genre Stats
    const genreOverview = calculateGenreStats(allFilmsWithMeta);

    // Calculate Top Actors (Fetching TMDB Profiles)
    const topActors = await calculateTopActors(allFilmsWithMeta);

    // Calculate Duration Distribution with decoy graphs
    const durationData = calculateDurationDistribution(allFilmsWithMeta);

    // Calculate Country Stats
    const countryStats = calculateCountryStats(allFilmsWithMeta);

    // Calculate 5 Comparison Movies for Habits Game
    const comparisonMovies = calculateComparisonMovies(allFilmsWithMeta);

    const userStats = {
      totalMovies: filmCount,
      averageRating: basicStats.average,
      ratingDistribution: ratingDist,
      generosity: {
        median: basicStats.median,
        average: basicStats.average,
        stdDev: basicStats.stdDev,
      },
      communityComparison: commStats,
      communityRatingDistribution: commDist,
      guiltyPleasures: ratingDeviations.guiltyPleasures.slice(0, 5).map(formatDeviationPick),
      controversialPicks: ratingDeviations.controversialPicks.slice(0, 5).map(formatDeviationPick),
      hotTakes: ratingDeviations.hotTakes.slice(0, 5).map(formatDeviationPick),
      skepticPicks: ratingDeviations.skepticPicks.slice(0, 5).map(formatDeviationPick),
      comparisonMovies,
      genreOverview,
      topActors,
      durationDistribution: durationData.graphs,
      countryStats,
    };

    const result = {
      userStats,
      ratingGame: ratingGameData,
      genreGame: genreGameData,
      genreMatchingGame: genreMatchingGameData,
      themeGame: themeGameData,
      tasteGame: tasteGameData,
    };

    // Diagnostic: Log full game data shape for debugging hydration issues
    Logger.info('All games generated', {
      hasUserStats: !!userStats,
      ratingMovies: ratingGameData?.movies?.length ?? 0,
      genreCount: genreGameData?.genres?.length ?? 0,
      matchingRounds: genreMatchingGameData?.rounds?.length ?? 0,
      themeRounds: themeGameData?.rounds?.length ?? 0,
      tasteMovies: tasteGameData?.movies?.length ?? 0,
    });

    return result;
  },
};
