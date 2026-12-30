import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn(() => ({})),
}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: vi.fn(() => ({ send: mockSend })) },
  PutCommand: vi.fn((input) => ({ input })),
  BatchWriteCommand: vi.fn((input) => ({ input })),
  BatchGetCommand: vi.fn((input) => ({ input })),
  GetCommand: vi.fn((input) => ({ input })),
  DeleteCommand: vi.fn((input) => ({ input })),
  UpdateCommand: vi.fn((input) => ({ input })),
}));

import { batchGet } from '../dynamoDbService.js';

describe('dynamoDbService.batchGet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty array without DynamoDB calls for empty key list', async () => {
    expect(await batchGet('Films-dev', [])).toEqual([]);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('chunks >100 keys and forwards ProjectionExpression across UnprocessedKeys retries', async () => {
    vi.useFakeTimers();
    try {
      const keys = Array.from({ length: 105 }, (_, i) => ({ slug: `film-${i}` }));
      const options = {
        projectionExpression: 'slug, #yr',
        expressionAttributeNames: { '#yr': 'year' },
        concurrency: 2,
      };

      mockSend.mockImplementation(async (cmd) => {
        const req = cmd.input.RequestItems['Films-dev'];
        // Trigger one UnprocessedKeys retry on the first 100-key chunk
        if (req.Keys.length === 100) {
          return {
            Responses: { 'Films-dev': req.Keys.slice(0, 99).map((k) => ({ ...k, year: '2024' })) },
            UnprocessedKeys: { 'Films-dev': { Keys: [req.Keys[99]] } },
          };
        }
        return {
          Responses: { 'Films-dev': req.Keys.map((k) => ({ ...k, year: '2024' })) },
        };
      });

      const promise = batchGet('Films-dev', keys, options);
      await vi.runAllTimersAsync();
      const items = await promise;

      expect(items).toHaveLength(105);
      // 2 initial chunks (100 + 5) + 1 retry for the single unprocessed key = 3 DynamoDB calls
      expect(mockSend).toHaveBeenCalledTimes(3);
      for (const [cmd] of mockSend.mock.calls) {
        const req = cmd.input.RequestItems['Films-dev'];
        expect(req.ProjectionExpression).toBe('slug, #yr');
        expect(req.ExpressionAttributeNames).toEqual({ '#yr': 'year' });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws when UnprocessedKeys remain after exhausting all retry attempts', async () => {
    vi.useFakeTimers();
    try {
      mockSend.mockResolvedValue({
        Responses: { 'Films-dev': [] },
        UnprocessedKeys: { 'Films-dev': { Keys: [{ slug: 'stuck-film' }] } },
      });

      const promise = batchGet('Films-dev', [{ slug: 'stuck-film' }]);
      const assertion = expect(promise).rejects.toThrow(/Unprocessed|Failed|missing|exhaust/i);
      await vi.runAllTimersAsync();
      await assertion;
      expect(mockSend).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });
});
