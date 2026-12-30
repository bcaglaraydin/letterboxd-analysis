/**
 * Integration Test: SQS + Lambda Worker + DynamoDB Flow
 *
 * Run with: npm run test:integration (requires AWS credentials + SQS_QUEUE_URL + FILMS_TABLE)
 */

import 'dotenv/config';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sendMessageBatch } from '../../src/services/sqsQueueService.js';
import { getItem, deleteItem } from '../../src/services/dynamoDbService.js';

const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL;
const FILMS_TABLE = process.env.FILMS_TABLE;
const TEST_SLUG = 'dune-2021';

const shouldRun = !!SQS_QUEUE_URL && !!FILMS_TABLE;

describe.runIf(shouldRun)('Worker Pipeline', () => {
  beforeAll(async () => {
    await deleteItem(FILMS_TABLE, { slug: TEST_SLUG });
  });

  afterAll(async () => {
    await deleteItem(FILMS_TABLE, { slug: TEST_SLUG });
  });

  it('enqueues scrape batch and worker persists complete film metadata within 30s', async () => {
    await sendMessageBatch(SQS_QUEUE_URL, [{ action: 'scrape_batch', slugs: [TEST_SLUG] }]);

    let film = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      film = await getItem(FILMS_TABLE, { slug: TEST_SLUG });
      if (film) break;
      await new Promise((r) => setTimeout(r, 2000));
    }

    expect(film, `Expected ${TEST_SLUG} to be stored in ${FILMS_TABLE}`).toBeDefined();
    expect(film.slug).toBe(TEST_SLUG);
    expect(typeof film.title).toBe('string');
    expect(film.director).toBeDefined();
    expect(Array.isArray(film.genres)).toBe(true);
    expect(Array.isArray(film.themes)).toBe(true);
    expect(typeof film.averageRating).toBe('number');
    expect(typeof film.ratingCount).toBe('number');
    expect(film.scrapedAt).toBeDefined();
    expect(typeof film.ttl).toBe('number');
  }, 35000);
});
