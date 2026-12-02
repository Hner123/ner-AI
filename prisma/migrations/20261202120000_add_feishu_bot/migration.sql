-- Optional per-account Feishu bots; bot secrets and setup device codes are encrypted.
CREATE TABLE "FeishuBot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "appSecretEnc" TEXT NOT NULL,
    "ownerOpenId" TEXT NOT NULL,
    "conversationId" TEXT,
    "lastConnectedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeishuBot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeishuBotSetup" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceCodeEnc" TEXT NOT NULL,
    "qrUrl" TEXT NOT NULL,
    "intervalSec" INTEGER NOT NULL,
    "nextPollAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeishuBotSetup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FeishuBot_userId_key" ON "FeishuBot"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FeishuBot_appId_key" ON "FeishuBot"("appId");

-- CreateIndex
CREATE UNIQUE INDEX "FeishuBotSetup_userId_key" ON "FeishuBotSetup"("userId");

-- AddForeignKey
ALTER TABLE "FeishuBot" ADD CONSTRAINT "FeishuBot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeishuBotSetup" ADD CONSTRAINT "FeishuBotSetup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
