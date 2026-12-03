import { config } from './config.js';
import { WorklogDatabase } from './db/sqlite.js';
import { runScanAndSummarize } from './services/pipeline.js';

async function main() {
  const lookbackArg = process.argv.find((a) => a.startsWith('--hours='));
  const lookbackHours = lookbackArg ? Number(lookbackArg.split('=')[1]) : 168;
  const notifyBot = process.argv.includes('--notify');

  const db = new WorklogDatabase(config.dbPath);
  const result = await runScanAndSummarize(db, { lookbackHours, notifyBot });

  console.log(
    JSON.stringify(
      {
        rawCount: result.rawCount,
        blockCount: result.blockCount,
        insertedCount: result.insertedItems.length,
        usedLlm: result.usedLlm,
        botNotified: result.botNotified,
        botMessage: result.botMessage,
        items: result.insertedItems,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
