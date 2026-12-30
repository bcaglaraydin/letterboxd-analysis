import { describe, it, expect, vi, beforeEach } from 'vitest';

// Explicit factory avoids loading letterboxd-scraper-engine / playwright-core during unit tests
vi.mock('../../utils/browser.js', () => ({
  fetchHtmlWithBrowser: vi.fn(),
}));

import { fetchSoulmates } from '../tasteMatchService.js';
import { fetchHtmlWithBrowser } from '../../utils/browser.js';

describe('tasteMatchService', () => {
  const mockUsername = 'testuser';

  const mockSearchHtmlA =
    '<html><body><div class="results"><div class="person-summary"><a href="/userA/" class="name">User A</a><img src="avatarA.jpg"></div></div></body></html>';
  const mockSearchHtmlB =
    '<html><body><div class="results"><div class="person-summary"><a href="/userB/" class="name">User B</a><img src="avatarB.jpg"></div></div></body></html>';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('fetchSoulmates', () => {
    it('returns empty immediately without browser calls when fewer than 2 favorite slugs exist', async () => {
      expect(await fetchSoulmates(mockUsername, ['only-one'])).toEqual({
        matches: [],
        matchCount: 0,
      });
      expect(fetchHtmlWithBrowser).not.toHaveBeenCalled();
    });

    it('aggregates unique matches across combinations at the first matching level and stops before lower levels', async () => {
      vi.mocked(fetchHtmlWithBrowser)
        .mockResolvedValueOnce('<html><body><div class="results"></div></body></html>') // Level 4 (0 results)
        .mockResolvedValueOnce(mockSearchHtmlA) // Level 3 Combo 1
        .mockResolvedValueOnce(mockSearchHtmlB) // Level 3 Combo 2
        .mockResolvedValueOnce(mockSearchHtmlA) // Level 3 Combo 3 (dup)
        .mockResolvedValueOnce(mockSearchHtmlB); // Level 3 Combo 4 (dup)

      const result = await fetchSoulmates(mockUsername, ['f1', 'f2', 'f3', 'f4']);

      expect(fetchHtmlWithBrowser).toHaveBeenCalledTimes(5);
      expect(result.matches).toHaveLength(2);
      expect(result.matchCount).toBe(3);
    });

    it('stops immediately when highest-level matches are found', async () => {
      vi.mocked(fetchHtmlWithBrowser).mockResolvedValueOnce(mockSearchHtmlA);

      const result = await fetchSoulmates(mockUsername, ['f1', 'f2', 'f3', 'f4']);

      expect(result.matchCount).toBe(4);
      expect(result.matches).toHaveLength(1);
      expect(fetchHtmlWithBrowser).toHaveBeenCalledTimes(1);
    });

    it('excludes the requesting user case-insensitively from match results', async () => {
      const mockSearchWithSelf = `
        <html><body><div class="results">
          <div class="person-summary"><a href="/TestUser/" class="name">Me</a></div>
          <div class="person-summary"><a href="/other-user/" class="name">Other</a></div>
        </div></body></html>
      `;
      vi.mocked(fetchHtmlWithBrowser).mockResolvedValueOnce(mockSearchWithSelf);

      const result = await fetchSoulmates(mockUsername, ['f1', 'f2']);

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0].name).toBe('Other');
    });
  });
});
