import { streamText, type ModelMessage } from "ai";

import { prisma } from "../db";
import { DEFAULT_MODEL, gateway, isAllowedModel } from "../gateway";
import { isDuplicateInsert, messageId, type OwnerMessage, RollingLimit, Cooldown } from "./helpers";

export type Bot = {
  id: string; userId: string; appId: string; appSecretEnc: string; ownerOpenId: string;
};
export type Log = (reason: string) => void;
export const APOLOGY = "Sorry, I couldn't answer that. Please try again.";
const SYSTEM = "You are Nera answering inside a Feishu chat. Reply concisely in plain text, without Markdown tables or images. Do not use tools or web search.";

export function botWhere(bot: Bot) {
  return { id: bot.id, userId: bot.userId, appId: bot.appId,
    appSecretEnc: bot.appSecretEnc, ownerOpenId: bot.ownerOpenId };
}

export async function currentBot(bot: Bot) {
  const current = await prisma.feishuBot.findFirst({ where: botWhere(bot) });
  if (!current || !await prisma.user.findUnique({ where: { id: current.userId }, select: { id: true } })) return null;
  return current;
}

export async function answerOwner(
  bot: Bot,
  message: OwnerMessage,
  limit: RollingLimit,
  limitNotice: Cooldown,
  signal: AbortSignal,
  reply: (text: string) => Promise<void>,
  log: Log,
) {
  if (signal.aborted || !await currentBot(bot)) return;
  const id = messageId(message.id);
  // Check durable dedupe before rate limiting, so a redelivery after restart
  // cannot receive an hourly-limit notice instead of being silently ignored.
  if (await prisma.message.findUnique({ where: { id }, select: { id: true } })) return;
  if (!limit.take()) {
    if (limitNotice.take()) await reply("Hourly limit reached. Please try again later.");
    return;
  }
  if (message.text === null) {
    await reply("I can only read text messages for now.");
    return;
  }
  const text = message.text;
  const isNew = text.toLowerCase() === "/new";
  const createdAt = new Date();
  let turn;
  try {
    turn = await prisma.$transaction(async (tx) => {
      const current = await tx.feishuBot.findFirst({ where: botWhere(bot) });
      if (!current || signal.aborted) return null;
      if (!await tx.user.findUnique({ where: { id: bot.userId }, select: { id: true } })) return null;
      if (await tx.message.findUnique({ where: { id }, select: { id: true } })) return null;
      let conversation = current.conversationId
        ? await tx.conversation.findFirst({ where: { id: current.conversationId, userId: bot.userId } })
        : null;
      if (!conversation) {
        conversation = await tx.conversation.create({ data: {
          userId: bot.userId, title: text.slice(0, 80), model: DEFAULT_MODEL,
        } });
      }
      // A create, never an upsert: only the winner may spend gateway tokens.
      // /new is also stored, making command redelivery safe across restarts.
      await tx.message.create({ data: {
        id, conversationId: conversation.id, role: "user", content: text, createdAt,
      } });
      await tx.feishuBot.update({ where: { id: bot.id }, data: {
        conversationId: isNew ? null : conversation.id,
      } });
      return conversation;
    });
  } catch (error) {
    if (isDuplicateInsert(error)) return;
    throw error;
  }
  if (!turn || signal.aborted) return;
  if (isNew) {
    await reply("Started a new conversation.");
    return;
  }
  const history = await prisma.message.findMany({
    where: { conversationId: turn.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
    select: { role: true, content: true },
  });
  const messages: ModelMessage[] = history.reverse().flatMap((row) =>
    row.content && (row.role === "user" || row.role === "assistant")
      ? [{ role: row.role, content: row.content }] : []);
  const model = isAllowedModel(turn.model) ? turn.model : DEFAULT_MODEL;
  if (signal.aborted || !await currentBot(bot)) return;
  let result;
  try {
    let streamError: { error: unknown } | undefined;
    // The gateway only speaks SSE, even for non-streaming requests.
    const stream = streamText({
      model: gateway(model), system: SYSTEM, messages,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      // Retries consume the shared budget too; the user can send a new message.
      maxRetries: 0,
      onError: (event) => { streamError = event; },
    });
    // Awaiting these consumes the whole stream; onError can otherwise leave
    // partial text looking successful instead of rejecting the result.
    const [text, totalUsage] = await Promise.all([stream.text, stream.totalUsage]);
    if (streamError) throw streamError.error;
    result = { text, totalUsage };
  } catch {
    log("model_failed");
    if (!signal.aborted) await reply(APOLOGY);
    return;
  }
  // Count a completed call even if its conversation was deleted during it.
  const usage = result.totalUsage;
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const totalTokens = usage.totalTokens ?? inputTokens + outputTokens;
  if (totalTokens !== 0) {
    try {
      await prisma.usageEvent.create({ data: {
        userId: bot.userId, model, inputTokens, outputTokens, totalTokens,
      } });
    } catch { log("usage_failed"); }
  }
  if (!result.text.trim()) {
    log("model_empty");
    if (!signal.aborted) await reply(APOLOGY);
    return;
  }
  await prisma.$transaction([
    prisma.message.create({ data: {
      id: `${id}_reply`, conversationId: turn.id, role: "assistant", content: result.text,
      createdAt: new Date(createdAt.getTime() + 1),
    } }),
    prisma.conversation.update({ where: { id: turn.id }, data: { updatedAt: new Date() } }),
  ]);
  if (!signal.aborted) await reply(result.text);
}
