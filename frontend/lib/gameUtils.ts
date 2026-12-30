/**
 * Game utility functions
 * Extracted from store files to maintain separation of concerns
 */

/**
 * Generate consistent color from genre name
 */
export const genreToColor = (name: string): string => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 40%, 42%)`; // Earthy saturation/lightness
};

/**
 * Calculate score based on ranking distance (0-100)
 * Each position error costs points. Closer = more points.
 */
export const calculateRankingScore = (userRanking: string[], actualRanking: string[]): number => {
  const n = userRanking.length;
  if (n === 0) return 0;
  if (n === 1) return actualRanking[0] === userRanking[0] ? 100 : 0;

  let totalError = 0;

  for (let i = 0; i < n; i++) {
    const genreId = userRanking[i];
    const actualPosition = actualRanking.indexOf(genreId);
    totalError += actualPosition === -1 ? n - 1 : Math.abs(i - actualPosition);
  }

  // Maximum possible displacement error for any permutation of length n is floor(n^2 / 2)
  // (e.g. 32 for n=8, 12 for n=5, 2 for n=2)
  const maxError = Math.floor((n * n) / 2);
  const score = Math.max(0, Math.round(100 - (totalError / maxError) * 100));

  return score;
};
