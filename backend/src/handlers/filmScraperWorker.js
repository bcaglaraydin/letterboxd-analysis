import { scrapeFilmDetails } from 'letterboxd-scraper-engine';
import { putItem, getItem, batchGet, FILM_STATUS_PROJECTION } from '../services/dynamoDbService.js';
import { Logger } from '../utils/logger.js';

const TTL_HOURS = 24;

function isAlreadyResolved(item) {
  return Boolean(item && (item.status === 'failed' || (item.year && item.year !== '????')));
}

export const handler = async (event, context) => {
  Logger.init(event, context);
  Logger.info(`Worker received ${event.Records.length} messages`);

  const batchItemFailures = [];

  await Promise.all(
    event.Records.map(async (record) => {
      try {
        const body = JSON.parse(record.body);

        // --- ACTION: SCRAPE BATCH ---
        if (body.action === 'scrape_batch') {
          const { slugs } = body;
          if (!slugs || !Array.isArray(slugs)) {
            Logger.warn('Batch message missing slugs array', { body });
            return;
          }
          await handleBatchFilmScrape(slugs);
          return;
        }

        // --- ACTION: SCRAPE FILM (Default/Legacy) ---
        // Just in case old messages are still around, or direct invocations
        const slug = body.slug;
        if (slug) {
          await handleFilmScrape(slug);
          return;
        }

        Logger.warn('Message missing slug or unknown action', { body });
      } catch (error) {
        Logger.error(`Error processing message ${record.messageId}`, error);
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    })
  );

  return { batchItemFailures };
};

/**
 * Scrapes a batch of films sequentially in the same Lambda/Browser session.
 * Uses a single projected BatchGet to check existing films instead of N GetItem round trips.
 */
async function handleBatchFilmScrape(slugs) {
  if (!slugs || slugs.length === 0) return;

  const filmsTable = process.env.FILMS_TABLE;
  const uniqueSlugs = [...new Set(slugs)];
  let slugsToScrape = uniqueSlugs;

  if (filmsTable) {
    const existingItems = await batchGet(
      filmsTable,
      uniqueSlugs.map((slug) => ({ slug })),
      FILM_STATUS_PROJECTION
    );
    const resolvedSlugs = new Set(existingItems.filter(isAlreadyResolved).map((item) => item.slug));
    slugsToScrape = uniqueSlugs.filter((slug) => !resolvedSlugs.has(slug));
    if (resolvedSlugs.size > 0) {
      Logger.debug(`Skipping ${resolvedSlugs.size}/${uniqueSlugs.length} already-cached films`);
    }
  }

  if (slugsToScrape.length === 0) {
    Logger.info(`Batch already cached (${uniqueSlugs.length} films skipped).`);
    return;
  }

  Logger.info(`Starting Batch Scrape for ${slugsToScrape.length}/${uniqueSlugs.length} films...`);
  let hasError = false;

  for (const slug of slugsToScrape) {
    try {
      await handleFilmScrape(slug, { skipCacheCheck: true });
    } catch (err) {
      Logger.error(`Failed to scrape ${slug} in batch`, err, { slug });
      hasError = true;
    }
  }

  if (hasError) {
    throw new Error(
      'One or more films in the batch failed to scrape (transient error). Failing SQS message for retry.'
    );
  }

  Logger.info(`Batch Scrape Complete (${slugsToScrape.length} scraped).`);
}

/**
 * Scrapes details for a single film and stores it in FILMS table.
 */
async function handleFilmScrape(slug, options = {}) {
  const filmsTable = process.env.FILMS_TABLE;
  const url = `https://letterboxd.com/film/${slug}/`;

  // 1. Check if film already exists with valid metadata or is permanently failed
  if (filmsTable && !options.skipCacheCheck) {
    const existing = await getItem(filmsTable, { slug }, FILM_STATUS_PROJECTION);
    if (isAlreadyResolved(existing)) {
      Logger.debug(`Film already exists (Skipping): ${slug}`, { slug });
      return;
    }
  }

  // 2. Scrape film details
  Logger.debug(`Scraping details for: ${slug}`, { slug });
  let filmDetails;
  try {
    filmDetails = await scrapeFilmDetails(slug, url);
  } catch (err) {
    const status = err.response?.status;
    if (status === 404 || status === 403) {
      Logger.warn(`Permanent failure (${status}) for ${slug}. Caching as failed.`, { slug });
      if (filmsTable) {
        const ttl = Math.floor(Date.now() / 1000) + TTL_HOURS * 60 * 60;
        await putItem(filmsTable, { slug, status: 'failed', ttl });
      }
      return; // Do not throw, so the batch continues and this film is counted as processed
    }
    throw err; // Re-throw transient errors (like timeouts)
  }

  // 3. Store in DynamoDB with TTL
  const ttl = Math.floor(Date.now() / 1000) + TTL_HOURS * 60 * 60;
  if (filmsTable) {
    await putItem(filmsTable, { ...filmDetails, ttl });
    Logger.debug(`Stored film: ${slug}`, { slug });
  }
}
