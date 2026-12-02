-- Optional owner-written bot instructions and account-owned long-term memories.
-- AlterTable
ALTER TABLE "FeishuBot" ADD COLUMN     "instructions" TEXT;

-- CreateTable
CREATE TABLE "BotMemory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotMemory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BotMemory_userId_createdAt_idx" ON "BotMemory"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "BotMemory" ADD CONSTRAINT "BotMemory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
