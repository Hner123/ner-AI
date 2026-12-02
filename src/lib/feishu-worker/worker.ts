import * as lark from "@larksuiteoapi/node-sdk";

import { prisma } from "../db";
import { decryptSecret } from "../feishu-bot-crypto";
import { answerOwner, botWhere, currentBot, type Bot } from "./chat";
import { Cooldown, messageId, ownerMessage, RecentMessages, RollingLimit, SerialQueue, splitReply } from "./helpers";

// SDK Client errors can include Axios request data (credentials/content), and
// WS errors include upstream strings. Never forward any of their arguments.
const silentLogger: lark.Logger = {
  error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, trace: () => {},
};
const sdkLogging = { logger: silentLogger, loggerLevel: lark.LoggerLevel.warn };
const BACKOFF = [60_000, 120_000, 300_000, 600_000];

export function log(reason: string, appId?: string) {
  // appId comes from stored credentials, but still constrain it to one line.
  const safeId = appId?.replace(/[^a-zA-Z0-9_-]/g, "_");
  console.log(`[feishu-worker] ${safeId ? `${safeId} ` : ""}${reason}`);
}

type State = {
  secret: string; failures: number; retryAt: number;
  recent: RecentMessages; limit: RollingLimit; busyNotice: Cooldown; limitNotice: Cooldown;
  ignored_not_owner: Cooldown; ignored_not_private: Cooldown;
};
type Running = {
  bot: Bot; ws: lark.WSClient; queue: SerialQueue; abort: AbortController;
  ready: boolean; failed: boolean; heartbeat: number;
};

export class FeishuWorker {
  private running = new Map<string, Running>();
  private states = new Map<string, State>();
  private stopped = false;
  private syncing = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly key: Buffer) {}

  start() {
    this.timer = setInterval(() => { void this.sync(); }, 5_000);
    void this.sync();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const entry of this.running.values()) this.close(entry);
  }

  private close(entry: Running) {
    entry.abort.abort();
    entry.queue.stop();
    try { entry.ws.close({ force: true }); } catch { log("close_failed", entry.bot.appId); }
    if (this.running.get(entry.bot.id) === entry) this.running.delete(entry.bot.id);
  }

  private async status(bot: Bot, data: { lastError: string | null; lastConnectedAt?: Date }) {
    try { await prisma.feishuBot.updateMany({ where: botWhere(bot), data }); }
    catch { log("status_failed", bot.appId); }
  }

  private async fail(bot: Bot, state: State, reason: string) {
    state.retryAt = Date.now() + BACKOFF[Math.min(state.failures++, BACKOFF.length - 1)];
    log(reason, bot.appId);
    await this.status(bot, { lastError: reason });
  }

  private async sync() {
    if (this.stopped || this.syncing) return;
    this.syncing = true;
    try {
      const bots = await prisma.feishuBot.findMany({ select: {
        id: true, userId: true, appId: true, appSecretEnc: true, ownerOpenId: true,
      } });
      if (this.stopped) return;
      const byId = new Map(bots.map((bot) => [bot.id, bot]));
      for (const entry of this.running.values()) {
        const bot = byId.get(entry.bot.id);
        if (!bot || bot.appSecretEnc !== entry.bot.appSecretEnc || bot.ownerOpenId !== entry.bot.ownerOpenId
          || bot.userId !== entry.bot.userId || bot.appId !== entry.bot.appId) {
          this.close(entry);
          log("disconnected", entry.bot.appId);
        }
      }
      for (const id of this.states.keys()) if (!byId.has(id)) this.states.delete(id);
      // Per-bot awaits run concurrently: one slow status write/start never holds
      // the other connections hostage. Startup itself waits in the background.
      await Promise.all(bots.map(async (bot) => {
        try { await this.syncBot(bot); } catch { log("sync_bot_failed", bot.appId); }
      }));
    } catch { log("sync_failed"); }
    finally { this.syncing = false; }
  }

  private async syncBot(bot: Bot) {
    if (this.stopped) return;
    let state = this.states.get(bot.id);
    if (!state) {
      state = { secret: bot.appSecretEnc, failures: 0, retryAt: 0,
        recent: new RecentMessages(), limit: new RollingLimit(),
        busyNotice: new Cooldown(60_000), limitNotice: new Cooldown(600_000),
        ignored_not_owner: new Cooldown(600_000), ignored_not_private: new Cooldown(600_000) };
      this.states.set(bot.id, state);
    }
    if (state.secret !== bot.appSecretEnc) {
      state.secret = bot.appSecretEnc;
      state.failures = 0;
      state.retryAt = 0;
    }
    const entry = this.running.get(bot.id);
    if (entry) {
      const status = entry.ws.getConnectionStatus().state;
      if (entry.failed || status === "failed" || (entry.ready && status === "idle")) {
        this.close(entry);
        await this.fail(bot, state, "connect_failed");
      } else if (entry.ready && status === "connected" && Date.now() - entry.heartbeat >= 300_000) {
        entry.heartbeat = Date.now();
        await this.status(bot, { lastConnectedAt: new Date(), lastError: null });
      }
      return;
    }
    if (Date.now() < state.retryAt) return;
    // Keep the synchronizer responsive while readiness waits on network IO.
    void this.connect(bot, state).catch(() => { log("connect_task_failed", bot.appId); });
  }

  private async connect(bot: Bot, state: State) {
    let secret: string;
    try { secret = decryptSecret(bot.appSecretEnc, this.key); }
    catch { await this.fail(bot, state, "decrypt_failed"); return; }
    let entry: Running | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const client = new lark.Client({ appId: bot.appId, appSecret: secret, ...sdkLogging });
      const abort = new AbortController();
      const queue = new SerialQueue(() => log("handler_failed", bot.appId));
      const reply = async (id: string, text: string) => {
        if (!text.trim()) return;
        for (const part of splitReply(text)) {
          if (abort.signal.aborted || !await currentBot(bot)) return;
          try {
            const result = await client.im.v1.message.reply({ path: { message_id: id },
              data: { msg_type: "text", content: JSON.stringify({ text: part }) } });
            if (result.code !== 0) { log("reply_failed", bot.appId); return; }
          } catch { log("reply_failed", bot.appId); return; }
        }
        log("answered", bot.appId);
      };
      const dispatcher = new lark.EventDispatcher(sdkLogging).register({
        "im.message.receive_v1": (data) => {
          // No await here: Feishu needs its ACK before the model can answer.
          try {
            if (abort.signal.aborted) return;
            const message = ownerMessage(data, bot.ownerOpenId, (reason) => {
              if (state[reason].take()) log(reason, bot.appId);
            });
            if (!message || !state.recent.claim(message.id)) return;
            const accepted = queue.enqueue(() => answerOwner(bot, message, state.limit, state.limitNotice,
              abort.signal, (text) => reply(message.id, text), (reason) => log(reason, bot.appId)));
            if (!accepted && state.busyNotice.take()) {
              // A persisted redelivery must stay silent even when it arrives
              // after a restart and the queue is already full.
              void prisma.message.findUnique({ where: { id: messageId(message.id) }, select: { id: true } })
                .then((existing) => existing ? undefined : reply(message.id, "I'm still working on your earlier messages."))
                .catch(() => log("reply_failed", bot.appId));
            }
          } catch { log("handler_failed", bot.appId); }
        },
      });
      // start() only launches the SDK's reconnect loop; onReady confirms a
      // handshake. Bound initial discovery too, not just the WS handshake.
      let ready!: () => void;
      let failed!: () => void;
      const connected = new Promise<void>((resolve, reject) => {
        ready = resolve;
        failed = () => reject(new Error("connect_failed"));
        timeout = setTimeout(failed, 20_000);
      });
      const ws = new lark.WSClient({ appId: bot.appId, appSecret: secret, ...sdkLogging,
        handshakeTimeoutMs: 15_000, wsConfig: { pingTimeout: 30 },
        onReady: ready,
        onError: () => { if (entry) entry.failed = true; failed(); },
      });
      entry = { bot, ws, queue, abort, ready: false, failed: false, heartbeat: 0 };
      this.running.set(bot.id, entry);
      abort.signal.addEventListener("abort", failed, { once: true });
      // Attach the rejection handler before start can fail synchronously.
      await Promise.all([connected, ws.start({ eventDispatcher: dispatcher })]);
      if (abort.signal.aborted || this.stopped) return;
      entry.ready = true;
      entry.heartbeat = Date.now();
      state.failures = 0;
      state.retryAt = 0;
      await this.status(bot, { lastConnectedAt: new Date(), lastError: null });
      log("connected", bot.appId);
    } catch {
      const cancelled = this.stopped || entry?.abort.signal.aborted;
      if (entry) this.close(entry);
      if (!cancelled) await this.fail(bot, state, "connect_failed");
    } finally { clearTimeout(timeout); }
  }
}
