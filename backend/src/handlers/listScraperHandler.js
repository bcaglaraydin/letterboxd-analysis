import { scrapeUserFilmsList } from 'letterboxd-scraper-engine';
import { sendMessageBatch } from '../services/sqsQueueService.js';
import { updateUserJob } from '../services/userJobService.js';
import { batchGet, FILM_STATUS_PROJECTION } from '../services/dynamoDbService.js';
import { fetchFavoriteSlugs, fetchSoulmates } from '../services/tasteMatchService.js';
import { Logger } from '../utils/logger.js';

const FILMS_TABLE = process.env.FILMS_TABLE;

export const handler = async (event, context) => {
  Logger.init(event, context);
  Logger.info(`Received ${event.Records.length} messages`);

  const batchItemFailures = [];

  await Promise.all(
    event.Records.map(async (record) => {
      try {
        const body = JSON.parse(record.body);
        const { action, username } = body;

        if (action !== 'scrape_user_list' || !username) {
          Logger.warn('Invalid message', { body });
          return;
        }

        Logger.info(`Starting list scrape`, { username });

        // 1. Update Job Status -> Processing
        await updateUserJob(username, { status: 'processing' });

        // 2. Scrape List & Extract Favorite Slugs
        let userFilms;
        let favoriteSlugs = [];
        let tasteMatch = { matches: [], matchCount: 0 };
        try {
          userFilms = await scrapeUserFilmsList(username);
          Logger.info(`Found ${userFilms.length} films for user`, { username });

          // Extract favorite slugs from user profile (lightweight, slugs only)
          favoriteSlugs = await fetchFavoriteSlugs(username);
          Logger.info(`Found ${favoriteSlugs.length} favorite slugs for user`, { username });

          // Search for soulmates who share these favorites
          if (favoriteSlugs.length >= 2) {
            tasteMatch = await fetchSoulmates(username, favoriteSlugs);
            Logger.info(`Found ${tasteMatch.matches.length} taste matches for user`, { username });
          }
        } catch (err) {
          Logger.error(`Scraping failed for user`, err, { username });
          await updateUserJob(username, {
            status: 'failed',
            error: err.message || 'Failed to scrape user list',
          });
          throw err; // Retry via SQS DLQ handling
        }

        if (userFilms.length === 0) {
          await updateUserJob(username, {
            status: 'failed',
            error: 'No films found for user',
          });
          return;
        }

        // 3. Dispatch Missing Films to Film Queue
        const uniqueSlugStrings = [...new Set(userFilms.map((f) => f.slug))];
        const uniqueSlugs = uniqueSlugStrings.map((slug) => ({ slug }));

        // Filter out films we already have valid metadata or permanent failure cached for
        let dbItems = [];
        if (FILMS_TABLE) {
          try {
            dbItems = await batchGet(FILMS_TABLE, uniqueSlugs, FILM_STATUS_PROJECTION);
          } catch (err) {
            Logger.error('DynamoDB BatchGet failed', err, { username });
          }
        }

        const resolvedSlugs = new Set(
          dbItems
            .filter((i) => i.status === 'failed' || (i.year && i.year !== '????'))
            .map((i) => i.slug)
        );
        const missingSlugs = uniqueSlugStrings.filter((slug) => !resolvedSlugs.has(slug));

        if (process.env.SQS_QUEUE_URL && missingSlugs.length > 0) {
          Logger.info(`Dispatching ${missingSlugs.length} missing films to worker queue...`, {
            username,
          });
          const BATCH_SIZE = 10;
          const messages = [];
          for (let i = 0; i < missingSlugs.length; i += BATCH_SIZE) {
            const chunk = missingSlugs.slice(i, i + BATCH_SIZE);
            messages.push({ action: 'scrape_batch', slugs: chunk });
          }
          await sendMessageBatch(process.env.SQS_QUEUE_URL, messages);
        } else {
          Logger.info(`All ${uniqueSlugStrings.length} films already cached in DB.`, { username });
        }

        // 4. Update Job with Film Data, Favorite Slugs, and Taste Matches
        await updateUserJob(username, {
          films: userFilms,
          totalFilms: userFilms.length,
          favoriteSlugs,
          tasteMatch,
          updatedAt: Math.floor(Date.now() / 1000),
        });

        Logger.info(`Completed for user`, { username });
      } catch (error) {
        Logger.error(`Error processing message ${record.messageId}`, error);
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    })
  );

  return { batchItemFailures };
};
