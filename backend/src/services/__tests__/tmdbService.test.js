import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
  },
}));

vi.mock('dotenv/config', () => ({}));

import axios from 'axios';
import { getActorPhotoUrl, clearActorPhotoCache } from '../tmdbService.js';

describe('tmdbService.getActorPhotoUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearActorPhotoCache();
    process.env.API_READ_ACCESS_TOKEN = 'test-token';
  });

  it('caches successful lookups case-insensitively and avoids duplicate HTTP calls', async () => {
    axios.get.mockResolvedValueOnce({
      data: { results: [{ profile_path: '/actor.jpg' }] },
    });

    const first = await getActorPhotoUrl('Willem Dafoe');
    const second = await getActorPhotoUrl('  willem dafoe  ');

    expect(first).toBe('https://image.tmdb.org/t/p/w500/actor.jpg');
    expect(second).toBe(first);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent in-flight requests for the same actor', async () => {
    let resolveReq;
    axios.get.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReq = resolve;
      })
    );

    const p1 = getActorPhotoUrl('Emma Stone');
    const p2 = getActorPhotoUrl('emma stone');

    resolveReq({ data: { results: [{ profile_path: '/emma.jpg' }] } });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe('https://image.tmdb.org/t/p/w500/emma.jpg');
    expect(r2).toBe(r1);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  it('does not cache transient errors so subsequent lookups recover', async () => {
    axios.get.mockRejectedValueOnce(new Error('ETIMEDOUT')).mockResolvedValueOnce({
      data: { results: [{ profile_path: '/recovered.jpg' }] },
    });

    expect(await getActorPhotoUrl('Brad Pitt')).toBeNull();
    expect(await getActorPhotoUrl('Brad Pitt')).toBe(
      'https://image.tmdb.org/t/p/w500/recovered.jpg'
    );
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('returns null without calling TMDB when API token is missing', async () => {
    delete process.env.API_READ_ACCESS_TOKEN;

    expect(await getActorPhotoUrl('Any Actor')).toBeNull();
    expect(axios.get).not.toHaveBeenCalled();
  });
});
