import "dotenv/config";

import { prisma } from "../src/lib/db";
import { getBotEncryptionKey } from "../src/lib/feishu-bot-crypto";
import { FeishuWorker, log } from "../src/lib/feishu-worker/worker";

// Provider warnings may contain response details, just like SDK error logs.
globalThis.AI_SDK_LOG_WARNINGS = false;
process.on("unhandledRejection", () => log("unhandled_rejection"));
process.on("uncaughtException", () => log("uncaught_exception"));

let worker: FeishuWorker | undefined;
let idle: ReturnType<typeof setInterval> | undefined;
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(idle);
  worker?.stop();
  // A stuck database operation must not keep Docker from stopping the worker.
  const deadline = setTimeout(() => { log("shutdown_timeout"); process.exit(0); }, 8000);
  try { await prisma.$disconnect(); } catch { log("disconnect_failed"); }
  clearTimeout(deadline);
  log("stopped");
  process.exit(0);
}
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });

const key = getBotEncryptionKey();
if (!key) {
  console.log("[feishu-worker] disabled: FEISHU_BOT_ENC_KEY is not set");
  // Keep the container alive when optional bot support is disabled. The key
  // is intentionally read only once; changing it requires container recreation.
  idle = setInterval(() => {}, 60_000);
} else {
  worker = new FeishuWorker(key);
  worker.start();
}
