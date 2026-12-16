import crypto from "crypto";
import { NextRequest } from "next/server";
import { getPrismaClient } from "./prisma";
import { hashPasswordSync, verifyPasswordSync, signToken, verifyToken } from "./serverAuth";
import {
  generateBase32Secret,
  verifyTotpCode,
  buildOtpAuthUrl,
  generateRecoveryCodes,
  hashTokenSha256,
  encryptMfaSecret,
  decryptMfaSecret,
} from "./totp";
import { sendVerificationEmail, sendPasswordResetEmail, buildSafeActionUrl } from "./emailService";

export function sanitizePgUser(user: any) {
  if (!user) return null;
  const {
    password: _pw,
    refreshToken: _rt,
    mfaSecret: _ms,
    pendingMfaSecret: _pms,
    mfaRecoveryCodes: _mrc,
    emailVerifyTokenHash: _evth,
    passwordResetTokenHash: _prth,
    ...safe
  } = user;
  return safe;
}

export function isBetaInviteOnlyEnabled(): boolean {
  const raw = process.env.BETA_INVITE_ONLY;
  if (raw === "true") return true;
  if (raw === "false") return false;
  // Fail closed in production or Vercel environments
  return process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
}

export async function pgRegister(body: any, request: NextRequest) {
  const prisma = getPrismaClient()!;
  const inviteOnly = isBetaInviteOnlyEnabled();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
    return { status: 400, message: "Valid email and password (minimum 8 characters) are required" };
  }

  const requestedRole = String(body.role || "CUSTOMER").toUpperCase();
  if (inviteOnly && requestedRole === "ADMIN") {
    return { status: 403, message: "Administrator registration is not permitted" };
  }

  const safeRole: "CUSTOMER" | "AGENCY_OWNER" =
    requestedRole === "AGENCY_OWNER" ? "AGENCY_OWNER" : "CUSTOMER";
  const agencyInput = body.agency && typeof body.agency === "object" ? body.agency : {};
  const agencyName = String(agencyInput.name || body.agencyName || "").trim();
  if (safeRole === "AGENCY_OWNER" && !agencyName) {
    return { status: 400, message: "Agency business name is required for rental agency registration" };
  }

  const rawInviteToken = String(body.invitationToken || "").trim();
  if (inviteOnly && !rawInviteToken) {
    return { status: 403, message: "Valid beta invitation required for registration" };
  }

  const rawVerifyToken = crypto.randomBytes(32).toString("hex");
  const verifyHours = Number(process.env.EMAIL_VERIFY_TTL_HOURS || 24);

  let created: { user: any; accessToken: string; refreshToken: string };
  try {
    created = await prisma.$transaction(async (tx) => {
      const now = new Date();
      let inviteId: string | null = null;

      if (inviteOnly) {
        const tokenHash = hashTokenSha256(rawInviteToken);
        const invite = await tx.betaInvitation.findUnique({ where: { tokenHash } });
        if (
          !invite ||
          invite.status !== "PENDING" ||
          invite.expiresAt <= now ||
          invite.emailNormalized !== email ||
          invite.role !== safeRole
        ) {
          throw { status: 403, message: "Invalid, expired, or mismatched beta invitation" };
        }
        inviteId = invite.id;
      }

      const existing = await tx.user.findUnique({ where: { email } });
      if (existing) {
        throw {
          status: inviteOnly ? 403 : 400,
          message: inviteOnly
            ? "Invalid, expired, or mismatched beta invitation"
            : "Email is already registered",
        };
      }

      const user = await tx.user.create({
        data: {
          email,
          password: hashPasswordSync(password),
          firstName: body.firstName || "User",
          lastName: body.lastName || "",
          phone: body.phone || null,
          role: safeRole,
          isActive: true,
          emailVerified: false,
          emailVerifyTokenHash: hashTokenSha256(rawVerifyToken),
          emailVerifyExpiresAt: new Date(Date.now() + verifyHours * 60 * 60 * 1000),
          emailVerifyResentAt: new Date(),
          mfaEnabled: false,
          mfaRecoveryCodes: [],
          ...(safeRole === "AGENCY_OWNER"
            ? {
                agency: {
                  create: {
                    name: agencyName,
                    description: agencyInput.description || "Independent rental fleet on RentiGo.",
                    address: agencyInput.address || body.address || "100 Main St",
                    city: agencyInput.city || body.city || "Bengaluru",
                    state: agencyInput.state || body.state || "KA",
                    postalCode: agencyInput.postalCode || body.postalCode || "560001",
                    contactPhone: agencyInput.contactPhone || body.phone || "+91 98000 00000",
                    contactEmail: agencyInput.contactEmail || email,
                    isApproved: false,
                  },
                },
              }
            : {}),
        },
        include: { agency: true },
      });

      if (inviteOnly && inviteId) {
        const claimed = await tx.betaInvitation.updateMany({
          where: {
            id: inviteId,
            status: "PENDING",
            expiresAt: { gt: now },
            redeemedAt: null,
          },
          data: {
            status: "REDEEMED",
            redeemedAt: now,
            redeemedByUserId: user.id,
          },
        });
        if (claimed.count !== 1) {
          throw { status: 403, message: "Invalid, expired, or mismatched beta invitation" };
        }
      }

      const session = await tx.userSession.create({
        data: {
          userId: user.id,
          refreshTokenHash: "pending",
          userAgent: request.headers.get("user-agent") || "Unknown browser",
          ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1",
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
      });

      const tokenPayload = {
        id: user.id,
        email: user.email,
        role: user.role as any,
        firstName: user.firstName,
        lastName: user.lastName,
        agencyId: user.agency?.id,
        sid: session.id,
      };

      const accessToken = signToken(tokenPayload, "access");
      const refreshToken = signToken(tokenPayload, "refresh");

      await tx.userSession.update({
        where: { id: session.id },
        data: { refreshTokenHash: hashTokenSha256(refreshToken) },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { refreshToken: hashTokenSha256(refreshToken) },
      });

      return { user, accessToken, refreshToken };
    });
  } catch (err: any) {
    if (err?.status && err?.message) {
      return { status: err.status, message: err.message };
    }
    if (err?.code === "P2002") {
      return {
        status: inviteOnly ? 403 : 400,
        message: inviteOnly
          ? "Invalid, expired, or mismatched beta invitation"
          : "Email is already registered",
      };
    }
    throw err;
  }

  const verifyUrl = buildSafeActionUrl("/verify-email", rawVerifyToken);
  const emailDelivery = await sendVerificationEmail(created.user.email, verifyUrl, {
    firstName: created.user.firstName,
    userId: created.user.id,
    expiresHours: verifyHours,
    role: created.user.role,
  });

  return {
    status: 201,
    data: {
      user: sanitizePgUser(created.user),
      accessToken: created.accessToken,
      refreshToken: created.refreshToken,
      emailDelivery,
    },
    message: emailDelivery.accepted
      ? "Registration successful. Please check your email to verify your account."
      : "Registration successful. Email verification is pending (email provider not configured or unavailable).",
  };
}

export async function pgLogin(body: any, request: NextRequest) {
  const prisma = getPrismaClient()!;
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!email || !password) {
    return { status: 400, message: "Email and password are required" };
  }

  const user = await prisma.user.findUnique({
    where: { email },
    include: { agency: true },
  });

  if (!user || !user.isActive || !verifyPasswordSync(password, user.password)) {
    return { status: 401, message: "Invalid email or password" };
  }

  if (user.mfaEnabled && user.mfaSecret) {
    const mfaCode = body.mfaCode ? String(body.mfaCode).trim() : "";
    if (!mfaCode) {
      return { status: 403, message: "Multi-factor authentication code required", mfaRequired: true };
    }
    const plainSecret = decryptMfaSecret(user.mfaSecret);
    const totpOk = verifyTotpCode(plainSecret, mfaCode);
    let recoveryOk = false;
    if (!totpOk && Array.isArray(user.mfaRecoveryCodes)) {
      const hashedCode = hashTokenSha256(mfaCode.toUpperCase());
      const idx = user.mfaRecoveryCodes.indexOf(hashedCode);
      if (idx !== -1) {
        recoveryOk = true;
        const remaining = [...user.mfaRecoveryCodes];
        remaining.splice(idx, 1);
        await prisma.user.update({
          where: { id: user.id },
          data: { mfaRecoveryCodes: remaining },
        });
      }
    }
    if (!totpOk && !recoveryOk) {
      return { status: 401, message: "Invalid MFA verification code" };
    }
  }

  const session = await prisma.userSession.create({
    data: {
      userId: user.id,
      refreshTokenHash: "pending",
      userAgent: request.headers.get("user-agent") || "Unknown browser",
      ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });

  const tokenPayload = {
    id: user.id,
    email: user.email,
    role: user.role as any,
    firstName: user.firstName,
    lastName: user.lastName,
    agencyId: user.agency?.id,
    sid: session.id,
  };
  const accessToken = signToken(tokenPayload, "access");
  const refreshToken = signToken(tokenPayload, "refresh");

  await prisma.$transaction([
    prisma.userSession.update({
      where: { id: session.id },
      data: { refreshTokenHash: hashTokenSha256(refreshToken) },
    }),
    prisma.user.update({
      where: { id: user.id },
      data: { refreshToken: hashTokenSha256(refreshToken) },
    }),
  ]);

  return {
    status: 200,
    message: "Login successful",
    data: { user: sanitizePgUser(user), accessToken, refreshToken },
  };
}

export async function pgRefreshToken(incomingRefreshToken: string) {
  const prisma = getPrismaClient()!;
  const payload = verifyToken(String(incomingRefreshToken), "refresh");
  if (!payload) {
    return { status: 401, message: "Invalid or expired refresh token" };
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.id },
    include: { agency: true },
  });
  const incomingHash = hashTokenSha256(incomingRefreshToken);

  if (!user || !user.isActive || user.refreshToken !== incomingHash) {
    return { status: 401, message: "Refresh token revoked or user inactive" };
  }

  if (payload.sid) {
    const sess = await prisma.userSession.findUnique({ where: { id: payload.sid } });
    if (!sess || sess.revokedAt || sess.expiresAt < new Date()) {
      return { status: 401, message: "Session has been revoked or expired" };
    }
  }

  const tokenPayload = {
    id: user.id,
    email: user.email,
    role: user.role as any,
    firstName: user.firstName,
    lastName: user.lastName,
    agencyId: user.agency?.id,
    sid: payload.sid,
  };
  const newAccessToken = signToken(tokenPayload, "access");
  const newRefreshToken = signToken(tokenPayload, "refresh");
  const newHash = hashTokenSha256(newRefreshToken);

  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { refreshToken: newHash } }),
    ...(payload.sid
      ? [prisma.userSession.update({ where: { id: payload.sid }, data: { refreshTokenHash: newHash } })]
      : []),
  ]);

  return { status: 200, data: { accessToken: newAccessToken, refreshToken: newRefreshToken } };
}

export async function pgLogout(userId: string, sid?: string) {
  const prisma = getPrismaClient()!;
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { refreshToken: null } }),
    ...(sid
      ? [prisma.userSession.updateMany({ where: { id: sid, userId }, data: { revokedAt: new Date() } })]
      : []),
  ]);
}

export async function pgVerifyEmail(token: string) {
  const prisma = getPrismaClient()!;
  const cleanToken = String(token || "").trim();
  if (!cleanToken) {
    return { status: 400, message: "Invalid or expired email verification token" };
  }
  const tokenHash = hashTokenSha256(cleanToken);
  const res = await prisma.user.updateMany({
    where: {
      emailVerifyTokenHash: tokenHash,
      emailVerifyExpiresAt: { gt: new Date() },
      emailVerified: false,
    },
    data: {
      emailVerified: true,
      emailVerifiedAt: new Date(),
      emailVerifyTokenHash: null,
      emailVerifyExpiresAt: null,
    },
  });
  if (res.count !== 1) {
    return { status: 400, message: "Invalid or expired email verification token" };
  }
  return { status: 200, message: "Email address verified successfully" };
}

export async function pgResendVerification(email: string) {
  const prisma = getPrismaClient()!;
  const normalized = String(email || "").trim().toLowerCase();
  const genericResponse = {
    status: 200,
    message: "If an unverified account exists for that email, a verification email has been sent.",
  };

  if (!normalized) return genericResponse;
  const user = await prisma.user.findUnique({ where: { email: normalized } });
  if (!user || user.emailVerified) {
    return genericResponse;
  }

  const now = new Date();
  const cooldownCutoff = new Date(now.getTime() - 60 * 1000);
  const rawVerifyToken = crypto.randomBytes(32).toString("hex");
  const verifyHours = Number(process.env.EMAIL_VERIFY_TTL_HOURS || 24);

  const rotated = await prisma.user.updateMany({
    where: {
      id: user.id,
      emailVerified: false,
      OR: [{ emailVerifyResentAt: null }, { emailVerifyResentAt: { lt: cooldownCutoff } }],
    },
    data: {
      emailVerifyTokenHash: hashTokenSha256(rawVerifyToken),
      emailVerifyExpiresAt: new Date(now.getTime() + verifyHours * 60 * 60 * 1000),
      emailVerifyResentAt: now,
    },
  });

  if (rotated.count !== 1) {
    const waitSec = user.emailVerifyResentAt
      ? Math.max(1, Math.ceil((60 * 1000 - (now.getTime() - user.emailVerifyResentAt.getTime())) / 1000))
      : 60;
    return { status: 429, message: `Please wait ${waitSec} seconds before requesting another verification email.` };
  }

  const verifyUrl = buildSafeActionUrl("/verify-email", rawVerifyToken);
  const emailDelivery = await sendVerificationEmail(user.email, verifyUrl, {
    firstName: user.firstName,
    userId: user.id,
    expiresHours: verifyHours,
    role: user.role,
  });
  return {
    status: 200,
    message: emailDelivery.accepted
      ? "If an unverified account exists for that email, a verification email has been sent."
      : "Verification token rotated, but email provider could not accept the message.",
    data: { emailDelivery },
  };
}

export async function pgForgotPassword(email: string) {
  const prisma = getPrismaClient()!;
  const normalized = String(email || "").trim().toLowerCase();
  const user = normalized ? await prisma.user.findUnique({ where: { email: normalized } }) : null;
  let emailDelivery: any = undefined;
  if (user && user.isActive) {
    const rawToken = crypto.randomBytes(32).toString("hex");
    const resetMinutes = Number(process.env.PASSWORD_RESET_TTL_MINUTES || 30);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetTokenHash: hashTokenSha256(rawToken),
        passwordResetExpiresAt: new Date(Date.now() + resetMinutes * 60 * 1000),
      },
    });
    const resetUrl = buildSafeActionUrl("/reset-password", rawToken);
    emailDelivery = await sendPasswordResetEmail(user.email, resetUrl, {
      firstName: user.firstName,
      userId: user.id,
      expiresMinutes: resetMinutes,
    });
  }
  return {
    status: 200,
    message: "If an account exists for that email, a password reset link has been issued.",
    ...(emailDelivery ? { data: { emailDelivery } } : {}),
  };
}

export async function pgResetPassword(token: string, newPassword: string) {
  const prisma = getPrismaClient()!;
  const cleanToken = String(token || "").trim();
  if (!cleanToken) {
    return { status: 400, message: "Invalid or expired password reset token" };
  }
  if (!newPassword || newPassword.length < 8) {
    return { status: 400, message: "New password must be at least 8 characters" };
  }

  const tokenHash = hashTokenSha256(cleanToken);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({
      where: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!user) {
      return { status: 400, message: "Invalid or expired password reset token" };
    }

    const consumed = await tx.user.updateMany({
      where: {
        id: user.id,
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { gt: new Date() },
      },
      data: {
        password: hashPasswordSync(newPassword),
        refreshToken: null,
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    });
    if (consumed.count !== 1) {
      return { status: 400, message: "Invalid or expired password reset token" };
    }

    await tx.userSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { status: 200, message: "Password reset successfully. Please sign in." };
  });
}

export async function pgMfaSetup(userId: string, email: string) {
  const prisma = getPrismaClient()!;
  const secret = generateBase32Secret();
  const otpauthUrl = buildOtpAuthUrl(email, secret, "RentiGo");
  const recovery = generateRecoveryCodes(8);

  await prisma.user.update({
    where: { id: userId },
    data: {
      pendingMfaSecret: encryptMfaSecret(secret),
      mfaRecoveryCodes: recovery.hashed,
    },
  });

  return { secret, otpauthUrl, recoveryCodes: recovery.plain };
}

export async function pgMfaVerify(userId: string, code: string) {
  const prisma = getPrismaClient()!;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.pendingMfaSecret) {
    return { status: 400, message: "No pending MFA setup found. Start setup first." };
  }
  const plainSecret = decryptMfaSecret(user.pendingMfaSecret);
  if (!verifyTotpCode(plainSecret, code)) {
    return { status: 400, message: "Invalid 6-digit authenticator code" };
  }
  await prisma.user.update({
    where: { id: userId },
    data: {
      mfaSecret: user.pendingMfaSecret,
      pendingMfaSecret: null,
      mfaEnabled: true,
    },
  });
  return { status: 200, message: "Multi-factor authentication enabled", data: { mfaEnabled: true } };
}

export async function pgMfaDisable(userId: string, password: string, code: string) {
  const prisma = getPrismaClient()!;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !verifyPasswordSync(password, user.password)) {
    return { status: 401, message: "Current password verification failed" };
  }
  if (user.mfaEnabled && user.mfaSecret) {
    const plainSecret = decryptMfaSecret(user.mfaSecret);
    const totpOk = verifyTotpCode(plainSecret, code);
    const recIdx = (user.mfaRecoveryCodes || []).indexOf(hashTokenSha256(code.toUpperCase()));
    if (!totpOk && recIdx === -1) {
      return { status: 401, message: "Valid MFA or recovery code required" };
    }
  }
  await prisma.user.update({
    where: { id: userId },
    data: { mfaEnabled: false, mfaSecret: null, pendingMfaSecret: null, mfaRecoveryCodes: [] },
  });
  return { status: 200, message: "Multi-factor authentication disabled", data: { mfaEnabled: false } };
}

export async function pgChangePassword(userId: string, currentSid: string | undefined, currentPassword: string, newPassword: string) {
  const prisma = getPrismaClient()!;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !verifyPasswordSync(currentPassword, user.password)) {
    return { status: 401, message: "Current password is incorrect" };
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { password: hashPasswordSync(newPassword) } }),
    prisma.userSession.updateMany({
      where: { userId, revokedAt: null, ...(currentSid ? { id: { not: currentSid } } : {}) },
      data: { revokedAt: new Date() },
    }),
  ]);
  return { status: 200, message: "Password changed and other sessions revoked." };
}

export async function pgGetSessions(userId: string, currentSid?: string) {
  const prisma = getPrismaClient()!;
  const rows = await prisma.userSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((s) => ({
    id: s.id,
    userAgent: s.userAgent,
    ipAddress: s.ipAddress,
    createdAt: s.createdAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    isCurrent: s.id === currentSid,
  }));
}

export async function pgRevokeSession(userId: string, sid: string) {
  const prisma = getPrismaClient()!;
  const existing = await prisma.userSession.findFirst({ where: { id: sid, userId } });
  if (!existing) return false;
  await prisma.userSession.update({ where: { id: sid }, data: { revokedAt: new Date() } });
  return true;
}

export async function pgRevokeOtherSessions(userId: string, currentSid?: string) {
  const prisma = getPrismaClient()!;
  const res = await prisma.userSession.updateMany({
    where: { userId, revokedAt: null, ...(currentSid ? { id: { not: currentSid } } : {}) },
    data: { revokedAt: new Date() },
  });
  return res.count;
}

export async function pgDeleteAccountRequest(userId: string, password: string) {
  const prisma = getPrismaClient()!;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !verifyPasswordSync(password, user.password)) {
    return { status: 401, message: "Password verification failed" };
  }
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { deletionRequestedAt: new Date(), isActive: false, refreshToken: null },
    }),
    prisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
  return { status: 200, message: "Account deletion requested and active sessions revoked." };
}

export async function pgUpdateProfile(userId: string, body: any) {
  const prisma = getPrismaClient()!;
  const data: any = {};
  if (typeof body.firstName === "string" && body.firstName.trim()) {
    data.firstName = body.firstName.trim();
  }
  if (typeof body.lastName === "string") {
    data.lastName = body.lastName.trim();
  }
  if (body.phone !== undefined) {
    data.phone = body.phone ? String(body.phone).trim() : null;
  }
  const updated = await prisma.user.update({
    where: { id: userId },
    data,
    include: { agency: true },
  });
  return sanitizePgUser(updated);
}

/**
 * Persistent PostgreSQL-backed rate limiter (shared across serverless instances).
 */
export async function checkPgRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return false;
  const now = new Date();
  const nextReset = new Date(now.getTime() + windowMs);

  // Opportunistic cleanup of expired buckets (~5% of requests) to bound table growth
  if (Math.random() < 0.05) {
    prisma.rateLimitBucket.deleteMany({ where: { resetAt: { lt: now } } }).catch(() => {});
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.rateLimitBucket.findUnique({ where: { key } });
    if (!existing || existing.resetAt <= now) {
      await tx.rateLimitBucket.upsert({
        where: { key },
        create: { key, count: 1, resetAt: nextReset },
        update: { count: 1, resetAt: nextReset },
      });
      return true;
    }
    if (existing.count >= maxRequests) {
      return false;
    }
    await tx.rateLimitBucket.update({
      where: { key },
      data: { count: { increment: 1 } },
    });
    return true;
  });
}

const SAFE_INVITE_SELECT = {
  id: true,
  emailNormalized: true,
  role: true,
  status: true,
  expiresAt: true,
  redeemedAt: true,
  redeemedByUserId: true,
  createdByAdminId: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
};

export async function pgCreateBetaInvitation(adminUser: any, body: any) {
  const prisma = getPrismaClient()!;
  const emailNormalized = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNormalized)) {
    return { status: 400, message: "Valid recipient email address is required" };
  }

  const role = String(body.role || "CUSTOMER").toUpperCase();
  if (role !== "CUSTOMER" && role !== "AGENCY_OWNER") {
    return { status: 400, message: "Invitation role must be CUSTOMER or AGENCY_OWNER" };
  }

  const rawDays = Number(body.expiresInDays ?? 7);
  const expiresInDays = Number.isFinite(rawDays) ? Math.min(30, Math.max(1, Math.floor(rawDays))) : 7;
  const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashTokenSha256(rawToken);

  const invitation = await prisma.$transaction(async (tx) => {
    const created = await tx.betaInvitation.create({
      data: {
        tokenHash,
        emailNormalized,
        role: role as any,
        status: "PENDING",
        expiresAt,
        createdByAdminId: adminUser.id,
      },
      select: SAFE_INVITE_SELECT,
    });

    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: "BETA_INVITATION_CREATED",
        entity: "BetaInvitation",
        entityId: created.id,
        details: { role, expiresAt: expiresAt.toISOString() },
      },
    });

    return created;
  });

  return {
    status: 201,
    data: {
      invitation,
      invitationToken: rawToken,
      emailSent: false,
      notice: "Email delivery is not configured on staging; copy and share this one-time invitation token securely.",
    },
  };
}

export async function pgListBetaInvitations() {
  const prisma = getPrismaClient()!;
  return prisma.betaInvitation.findMany({
    select: SAFE_INVITE_SELECT,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function pgRevokeBetaInvitation(adminUser: any, id: string) {
  const prisma = getPrismaClient()!;
  const existing = await prisma.betaInvitation.findUnique({
    where: { id },
    select: SAFE_INVITE_SELECT,
  });
  if (!existing) {
    return { status: 404, message: "Beta invitation not found" };
  }
  if (existing.status !== "PENDING") {
    return { status: 400, message: `Cannot revoke invitation in ${existing.status} state` };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const inv = await tx.betaInvitation.update({
      where: { id },
      data: { status: "REVOKED", revokedAt: new Date() },
      select: SAFE_INVITE_SELECT,
    });

    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: "BETA_INVITATION_REVOKED",
        entity: "BetaInvitation",
        entityId: id,
        details: { role: existing.role },
      },
    });

    return inv;
  });

  return { status: 200, data: updated };
}
