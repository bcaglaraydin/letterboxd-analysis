import { describe, it, expect, vi, afterEach } from 'vitest';
import { shuffle } from '../array.js';

describe('shuffle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mutates the array in place while preserving all elements', () => {
    const input = [1, 2, 3, 4, 5, 10];
    const result = shuffle(input);

    expect(result).toBe(input);
    expect([...result].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 10]);
  });

  it('handles empty and single-element arrays without mutation issues', () => {
    expect(shuffle([])).toEqual([]);
    expect(shuffle([42])).toEqual([42]);
  });

  it('performs an unbiased Fisher-Yates permutation deterministically', () => {
    // Sequence: i=3 -> j=0, i=2 -> j=1, i=1 -> j=0
    const randomValues = [0, 0.5, 0];
    let idx = 0;
    vi.spyOn(Math, 'random').mockImplementation(() => randomValues[idx++]);

    const result = shuffle([1, 2, 3, 4]);

    // Step i=3, j=floor(0*4)=0: [4, 2, 3, 1]
    // Step i=2, j=floor(0.5*3)=1: [4, 3, 2, 1]
    // Step i=1, j=floor(0*2)=0: [3, 4, 2, 1]
    expect(result).toEqual([3, 4, 2, 1]);
  });
});
