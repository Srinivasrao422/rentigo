-- CreateEnum
CREATE TYPE "BetaInvitationStatus" AS ENUM ('PENDING', 'REDEEMED', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "BetaInvitation" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "emailNormalized" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "status" "BetaInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "redeemedByUserId" TEXT,
    "createdByAdminId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BetaInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BetaInvitation_tokenHash_key" ON "BetaInvitation"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "BetaInvitation_redeemedByUserId_key" ON "BetaInvitation"("redeemedByUserId");

-- CreateIndex
CREATE INDEX "BetaInvitation_emailNormalized_status_idx" ON "BetaInvitation"("emailNormalized", "status");

-- CreateIndex
CREATE INDEX "BetaInvitation_status_expiresAt_idx" ON "BetaInvitation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "BetaInvitation_createdByAdminId_idx" ON "BetaInvitation"("createdByAdminId");
