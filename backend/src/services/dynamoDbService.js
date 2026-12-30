import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  BatchWriteCommand,
  BatchGetCommand,
  GetCommand,
  DeleteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { Logger } from '../utils/logger.js';

export const client = new DynamoDBClient();
export const docClient = DynamoDBDocumentClient.from(client);

/** Minimal projection for existence/readiness checks (excludes ~96% of item wire bytes). */
export const FILM_STATUS_PROJECTION = {
  projectionExpression: 'slug, #yr, #st',
  expressionAttributeNames: { '#yr': 'year', '#st': 'status' },
};

/** Full game/stats projection (excludes unused plot, backdropUrl, studios, url, scrapedAt, watchedCount, ttl). */
export const FILM_FULL_PROJECTION = {
  projectionExpression:
    'slug, title, #yr, director, posterUrl, averageRating, ratingCount, runtime, genres, themes, countries, #cst, #st',
  expressionAttributeNames: { '#yr': 'year', '#cst': 'cast', '#st': 'status' },
};

const DEFAULT_BATCH_GET_CONCURRENCY = 4;

export async function putItem(tableName, item, options = {}) {
  const commandInput = {
    TableName: tableName,
    Item: item,
  };

  if (options.conditionExpression) {
    commandInput.ConditionExpression = options.conditionExpression;
  }

  const command = new PutCommand(commandInput);
  return docClient.send(command);
}

export async function updateItem(
  tableName,
  key,
  updateExpression,
  expressionAttributeValues,
  expressionAttributeNames
) {
  const commandInput = {
    TableName: tableName,
    Key: key,
    UpdateExpression: updateExpression,
    ExpressionAttributeValues: expressionAttributeValues,
  };

  if (expressionAttributeNames) {
    commandInput.ExpressionAttributeNames = expressionAttributeNames;
  }

  const command = new UpdateCommand(commandInput);
  return docClient.send(command);
}

export async function getItem(tableName, key, options = {}) {
  const commandInput = {
    TableName: tableName,
    Key: key,
  };
  if (options.projectionExpression) {
    commandInput.ProjectionExpression = options.projectionExpression;
  }
  if (options.expressionAttributeNames) {
    commandInput.ExpressionAttributeNames = options.expressionAttributeNames;
  }
  const command = new GetCommand(commandInput);
  const response = await docClient.send(command);
  return response.Item;
}

export async function deleteItem(tableName, key) {
  const command = new DeleteCommand({
    TableName: tableName,
    Key: key,
  });
  return docClient.send(command);
}

export async function batchWrite(tableName, items) {
  if (!items || items.length === 0) return;

  // DynamoDB BatchWrite limit is 25
  const batchSize = 25;
  for (let i = 0; i < items.length; i += batchSize) {
    let batch = items.slice(i, i + batchSize);
    let attempt = 0;

    while (batch.length > 0 && attempt < 3) {
      const putRequests = batch.map((item) => ({
        PutRequest: {
          Item: item,
        },
      }));

      const command = new BatchWriteCommand({
        RequestItems: {
          [tableName]: putRequests,
        },
      });

      try {
        const response = await docClient.send(command);

        if (response.UnprocessedItems && response.UnprocessedItems[tableName]) {
          const unprocessed = response.UnprocessedItems[tableName];
          Logger.warn(`BatchWrite: ${unprocessed.length} items unprocessed. Retrying...`);
          // Extract the original items from the PutRequest objects to retry
          batch = unprocessed.map((req) => req.PutRequest.Item);
          attempt++;
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt)); // Exponential backoffish
        } else {
          batch = []; // All done
        }

        if (attempt === 0) {
          Logger.info(`Wrote batch of ${putRequests.length} items to ${tableName}.`);
        }
      } catch (error) {
        Logger.error(`Error batch writing to ${tableName}`, error);
        throw error;
      }
    }

    if (batch.length > 0) {
      Logger.error(`Failed to write ${batch.length} items to ${tableName} after 3 attempts.`);
    }
  }
}

export async function batchGet(tableName, keys, options = {}) {
  if (!keys || keys.length === 0) return [];

  const batchSize = 100;
  const chunks = [];
  for (let i = 0; i < keys.length; i += batchSize) {
    chunks.push(keys.slice(i, i + batchSize));
  }

  const { projectionExpression, expressionAttributeNames } = options;
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency || DEFAULT_BATCH_GET_CONCURRENCY, chunks.length)
  );

  const MAX_ATTEMPTS = 5;

  const fetchChunk = async (batchKeys) => {
    let attempt = 0;
    const items = [];
    let currentKeys = batchKeys;

    while (currentKeys.length > 0 && attempt < MAX_ATTEMPTS) {
      const tableRequest = { Keys: currentKeys };
      if (projectionExpression) {
        tableRequest.ProjectionExpression = projectionExpression;
      }
      if (expressionAttributeNames) {
        tableRequest.ExpressionAttributeNames = expressionAttributeNames;
      }

      const command = new BatchGetCommand({
        RequestItems: {
          [tableName]: tableRequest,
        },
      });

      try {
        Logger.debug(`[BatchGet] Requesting ${currentKeys.length} keys from ${tableName}`);
        const response = await docClient.send(command);
        if (response.Responses && response.Responses[tableName]) {
          const found = response.Responses[tableName];
          Logger.debug(`[BatchGet] Got ${found.length} items from ${tableName}`);
          items.push(...found);
        }

        const unprocessed = response.UnprocessedKeys?.[tableName];
        if (unprocessed?.Keys?.length > 0) {
          currentKeys = unprocessed.Keys;
          attempt++;
          if (attempt < MAX_ATTEMPTS) {
            Logger.warn(
              `BatchGet: ${unprocessed.Keys.length} keys unprocessed. Retrying (attempt ${attempt})...`
            );
            const backoffMs = Math.round(
              250 * Math.pow(2, attempt - 1) * (0.75 + Math.random() * 0.5)
            );
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
          }
        } else {
          currentKeys = [];
        }
      } catch (error) {
        Logger.error(`Error batch getting from ${tableName}`, error);
        throw error;
      }
    }

    if (currentKeys.length > 0) {
      const err = new Error(
        `Failed to get batch from ${tableName} after ${MAX_ATTEMPTS} attempts. Missing ${currentKeys.length} unprocessed items.`
      );
      Logger.error(err.message, err);
      throw err;
    }

    return items;
  };

  const results = new Array(chunks.length);
  let nextIndex = 0;
  let aborted = false;

  const worker = async () => {
    while (!aborted && nextIndex < chunks.length) {
      const idx = nextIndex++;
      try {
        results[idx] = await fetchChunk(chunks[idx]);
      } catch (error) {
        aborted = true;
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return results.flat();
}
