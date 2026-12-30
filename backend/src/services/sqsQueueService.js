import { SQSClient, SendMessageCommand, SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { Logger } from '../utils/logger.js';

const sqsClient = new SQSClient({ region: process.env.AWS_REGION || 'eu-west-1' });
const DEFAULT_SQS_BATCH_CONCURRENCY = 4;
const MAX_FAILED_ENTRY_RETRIES = 3;

/**
 * Sends a single message to an SQS queue.
 * @param {string} queueUrl - The URL of the SQS queue.
 * @param {Object} message - The message body object (will be JSON stringified).
 */
export async function sendMessage(queueUrl, message, attributes = {}) {
  const command = new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify(message),
    MessageAttributes: attributes,
  });

  try {
    const result = await sqsClient.send(command);
    Logger.info(`Sent message to SQS: ${result.MessageId}`);
    return result;
  } catch (error) {
    Logger.error('Error sending SQS message', error);
    throw error;
  }
}

/**
 * Sends a batch of messages to an SQS queue.
 * @param {string} queueUrl - The URL of the SQS queue.
 * @param {Array} messages - Array of message objects (must be JSON serializable).
 */
export async function sendMessageBatch(queueUrl, messages, attributes = {}) {
  if (!messages || messages.length === 0) return;

  // SQS Batch limit is 10
  const batchSize = 10;
  const batches = [];
  for (let i = 0; i < messages.length; i += batchSize) {
    const batch = messages.slice(i, i + batchSize);
    batches.push(
      batch.map((msg, index) => ({
        Id: `${i + index}`,
        MessageBody: JSON.stringify(msg),
        MessageAttributes: attributes,
      }))
    );
  }

  const sendWithRetry = async (initialEntries) => {
    let pendingEntries = initialEntries;
    let attempt = 0;

    while (pendingEntries.length > 0 && attempt <= MAX_FAILED_ENTRY_RETRIES) {
      const command = new SendMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: pendingEntries,
      });

      const response = await sqsClient.send(command);
      const failed = response?.Failed || [];
      if (failed.length === 0) {
        Logger.debug(`Sent batch of ${pendingEntries.length} messages to SQS.`);
        return;
      }

      // Fail fast on non-retryable sender faults (malformed/oversized/invalid entries)
      const senderFaults = failed.filter((f) => f.SenderFault === true);
      if (senderFaults.length > 0) {
        const err = new Error(
          `SQS SendMessageBatch rejected ${senderFaults.length} entries with SenderFault`
        );
        Logger.error('SQS batch failed with non-retryable SenderFault', err, {
          failed: senderFaults,
        });
        throw err;
      }

      const failedIds = new Set(failed.map((f) => f.Id));
      const retryableEntries = pendingEntries.filter((e) => failedIds.has(e.Id));
      attempt++;

      if (attempt > MAX_FAILED_ENTRY_RETRIES) {
        const err = new Error(
          `SQS SendMessageBatch failed for ${retryableEntries.length} entries after ${MAX_FAILED_ENTRY_RETRIES} retries`
        );
        Logger.error('SQS batch partially failed after retries', err, { failed });
        throw err;
      }

      Logger.warn(
        `SQS SendMessageBatch: ${retryableEntries.length} entries failed. Retrying (attempt ${attempt})...`
      );
      pendingEntries = retryableEntries;
      await new Promise((resolve) => setTimeout(resolve, 200 * Math.pow(2, attempt - 1)));
    }
  };

  const concurrency = Math.min(DEFAULT_SQS_BATCH_CONCURRENCY, batches.length);
  let nextIndex = 0;
  let aborted = false;

  const worker = async () => {
    while (!aborted && nextIndex < batches.length) {
      const idx = nextIndex++;
      try {
        await sendWithRetry(batches[idx]);
      } catch (error) {
        aborted = true;
        Logger.error('Error sending SQS batch', error);
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  Logger.info(`Sent ${messages.length} messages to SQS across ${batches.length} batches.`);
}
