-- Optional Feishu identity links; each side is unique and no tokens are stored.
CREATE TABLE "FeishuAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "openId" TEXT NOT NULL,
    "unionId" TEXT,
    "tenantKey" TEXT NOT NULL,
    "name" TEXT,
    "avatarUrl" TEXT,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeishuAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FeishuAccount_userId_key" ON "FeishuAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FeishuAccount_openId_key" ON "FeishuAccount"("openId");

-- AddForeignKey
ALTER TABLE "FeishuAccount" ADD CONSTRAINT "FeishuAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
