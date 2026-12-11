import crypto from "crypto";
import { Resend } from "resend";
import { getPrismaClient } from "./prisma";

export type EmailDispatchState =
  | "PENDING"
  | "SENDING"
  | "ACCEPTED"
  | "DELIVERED"
  | "FAILED"
  | "BOUNCED"
  | "UNCONFIGURED";

export interface EmailSendResult {
  accepted: boolean;
  delivered: boolean;
  status: EmailDispatchState;
  provider: "resend" | "unconfigured";
  providerMessageId?: string;
  dispatchId?: string;
  reason?: string;
}

export interface ResendSendPayload {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
}

export type ResendTransport = (
  payload: ResendSendPayload,
  apiKey: string
) => Promise<{ id?: string; error?: { message?: string; statusCode?: number } | null }>;

let testTransportOverride: ResendTransport | null = null;

export function setResendTransportForTests(fn: ResendTransport | null) {
  testTransportOverride = fn;
}

export function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function hashRecipientEmail(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function validateEmailFrom(rawFrom?: string): { valid: boolean; value: string; reason?: string } {
  const value = (rawFrom || process.env.EMAIL_FROM || "RentiGo <no-reply@rentigo.in>").trim();
  const simpleEmailRe = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  const displayEmailRe = /^[^<>]+<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>$/;
  if (simpleEmailRe.test(value) || displayEmailRe.test(value)) {
    return { valid: true, value };
  }
  return { valid: false, value, reason: "Invalid EMAIL_FROM sender address format." };
}

export function resolveSafeAppBaseUrl(rawBaseUrl?: string): { valid: boolean; baseUrl: string; reason?: string } {
  const candidate = (
    rawBaseUrl ||
    process.env.APP_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000"
  ).trim();

  try {
    const parsed = new URL(candidate);
    const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (process.env.NODE_ENV === "production" && !isLocal && parsed.protocol !== "https:") {
      return { valid: false, baseUrl: "", reason: "APP_BASE_URL must use HTTPS in production." };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, baseUrl: "", reason: "APP_BASE_URL must use http or https." };
    }
    return { valid: true, baseUrl: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` };
  } catch {
    return { valid: false, baseUrl: "", reason: "APP_BASE_URL is not a valid URL." };
  }
}

export function buildSafeActionUrl(path: string, token: string, baseUrlOverride?: string): string {
  const base = resolveSafeAppBaseUrl(baseUrlOverride);
  if (!base.valid) {
    throw new Error(base.reason || "Invalid APP_BASE_URL");
  }
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${base.baseUrl}${cleanPath}`);
  url.searchParams.set("token", token);
  return url.toString();
}

function isRetryableError(statusCode?: number, errMessage?: string): boolean {
  if (typeof statusCode === "number") {
    return statusCode === 429 || statusCode >= 500;
  }
  const msg = (errMessage || "").toLowerCase();
  return msg.includes("timeout") || msg.includes("network") || msg.includes("econn") || msg.includes("fetch");
}

async function callResendWithTimeout(
  payload: ResendSendPayload,
  apiKey: string,
  timeoutMs: number
): Promise<{ id?: string; error?: { message?: string; statusCode?: number } | null }> {
  const transport: ResendTransport =
    testTransportOverride ||
    (async (p, key) => {
      const resend = new Resend(key);
      const res = await resend.emails.send({
        from: p.from,
        to: p.to,
        subject: p.subject,
        html: p.html,
        text: p.text,
      });
      return {
        id: res.data?.id,
        error: res.error
          ? {
              message: res.error.message,
              statusCode: (res.error as any).statusCode,
            }
          : null,
      };
    });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      transport(payload, apiKey),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Email provider request timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  emailType?: string;
  userId?: string;
  timeoutMs?: number;
  maxRetries?: number;
}): Promise<EmailSendResult> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const sender = validateEmailFrom();
  const recipientHash = hashRecipientEmail(params.to);
  const prisma = getPrismaClient();

  let dispatchId: string | undefined;
  if (prisma) {
    try {
      const row = await prisma.emailDispatch.create({
        data: {
          userId: params.userId || null,
          emailType: params.emailType || "TRANSACTIONAL",
          recipientHash,
          status: resendKey ? "PENDING" : "FAILED",
          provider: "resend",
          errorMessage: resendKey ? null : "RESEND_API_KEY is not configured.",
        },
      });
      dispatchId = row.id;
    } catch {
      // Non-fatal if outbox logging fails
    }
  }

  if (!resendKey) {
    return {
      accepted: false,
      delivered: false,
      status: "UNCONFIGURED",
      provider: "unconfigured",
      dispatchId,
      reason: "Transactional email provider (RESEND_API_KEY) is not configured.",
    };
  }

  if (!sender.valid) {
    if (prisma && dispatchId) {
      await prisma.emailDispatch
        .update({
          where: { id: dispatchId },
          data: { status: "FAILED", errorMessage: sender.reason || "Invalid EMAIL_FROM" },
        })
        .catch(() => {});
    }
    return {
      accepted: false,
      delivered: false,
      status: "FAILED",
      provider: "resend",
      dispatchId,
      reason: sender.reason,
    };
  }

  const timeoutMs = params.timeoutMs ?? Number(process.env.EMAIL_TIMEOUT_MS || 8000);
  const maxRetries = params.maxRetries ?? Number(process.env.EMAIL_MAX_RETRIES || 2);
  let lastError = "Failed to send email via Resend.";

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (prisma && dispatchId) {
      await prisma.emailDispatch
        .update({
          where: { id: dispatchId },
          data: { status: "SENDING", attempts: attempt, lastAttemptAt: new Date() },
        })
        .catch(() => {});
    }

    try {
      const result = await callResendWithTimeout(
        {
          from: sender.value,
          to: [params.to.trim().toLowerCase()],
          subject: params.subject,
          html: params.html,
          text: params.text,
        },
        resendKey,
        timeoutMs
      );

      if (!result.error && result.id) {
        if (prisma && dispatchId) {
          await prisma.emailDispatch
            .update({
              where: { id: dispatchId },
              data: {
                status: "ACCEPTED",
                providerMessageId: result.id,
                errorMessage: null,
              },
            })
            .catch(() => {});
        }
        return {
          accepted: true,
          delivered: false, // Delivery is only confirmed via Resend webhook
          status: "ACCEPTED",
          provider: "resend",
          providerMessageId: result.id,
          dispatchId,
        };
      }

      lastError = result.error?.message || "Email provider rejected request.";
      if (!isRetryableError(result.error?.statusCode, lastError) || attempt > maxRetries) {
        break;
      }
    } catch (err: any) {
      lastError = err?.message || "Failed to reach transactional email provider.";
      if (!isRetryableError(undefined, lastError) || attempt > maxRetries) {
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 150 * attempt));
  }

  if (prisma && dispatchId) {
    await prisma.emailDispatch
      .update({
        where: { id: dispatchId },
        data: { status: "FAILED", errorMessage: lastError.slice(0, 500) },
      })
      .catch(() => {});
  }

  return {
    accepted: false,
    delivered: false,
    status: "FAILED",
    provider: "resend",
    dispatchId,
    reason: lastError,
  };
}

export function renderVerificationEmailTemplate(params: {
  firstName?: string;
  verificationUrl: string;
  expiresHours?: number;
}) {
  const safeName = escapeHtml(params.firstName || "there");
  const safeUrl = escapeHtml(params.verificationUrl);
  const hours = params.expiresHours ?? 24;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden;">
          <tr>
            <td style="background:#2563eb;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:800;letter-spacing:-0.02em;">
              RentiGo
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Verify your email address</h1>
              <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
                Hi ${safeName}, welcome to RentiGo. Please confirm your email address to activate your account security settings.
              </p>
              <p style="margin:24px 0;">
                <a href="${safeUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:8px;">
                  Verify Email Address
                </a>
              </p>
              <p style="margin:0 0 12px;font-size:13px;color:#475569;">
                This verification link expires in <strong>${hours} hours</strong> and can only be used once.
              </p>
              <p style="margin:0 0 12px;font-size:12px;color:#64748b;word-break:break-all;">
                If the button does not work, copy and paste this link into your browser:<br>${safeUrl}
              </p>
              <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;">
              <p style="margin:0;font-size:12px;color:#64748b;">
                If you did not create a RentiGo account, you can safely ignore this email. No changes will be made.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hi ${params.firstName || "there"},`,
    "",
    "Welcome to RentiGo. Please verify your email address using the single-use link below:",
    params.verificationUrl,
    "",
    `This link expires in ${hours} hours.`,
    "If you did not register for RentiGo, you can safely ignore this email.",
  ].join("\n");

  return { subject: "Verify your RentiGo email address", html, text };
}

export function renderPasswordResetEmailTemplate(params: {
  firstName?: string;
  resetUrl: string;
  expiresMinutes?: number;
}) {
  const safeName = escapeHtml(params.firstName || "there");
  const safeUrl = escapeHtml(params.resetUrl);
  const minutes = params.expiresMinutes ?? 30;

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0;overflow:hidden;">
          <tr>
            <td style="background:#2563eb;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:800;letter-spacing:-0.02em;">
              RentiGo
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Reset your RentiGo password</h1>
              <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
                Hi ${safeName}, we received a request to reset the password for your RentiGo account.
              </p>
              <p style="margin:24px 0;">
                <a href="${safeUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:8px;">
                  Reset Password
                </a>
              </p>
              <p style="margin:0 0 12px;font-size:13px;color:#475569;">
                This reset link expires in <strong>${minutes} minutes</strong> and can only be used once. Resetting your password will sign out all active sessions.
              </p>
              <p style="margin:0 0 12px;font-size:12px;color:#64748b;word-break:break-all;">
                If the button does not work, copy and paste this link into your browser:<br>${safeUrl}
              </p>
              <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;">
              <p style="margin:0;font-size:12px;color:#64748b;">
                Security notice: If you did not request a password reset, please ignore this email and review your account security settings.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `Hi ${params.firstName || "there"},`,
    "",
    "We received a request to reset your RentiGo password. Use the single-use link below:",
    params.resetUrl,
    "",
    `This link expires in ${minutes} minutes and revokes all active sessions upon completion.`,
    "If you did not request this, you can safely ignore this email.",
  ].join("\n");

  return { subject: "Reset your RentiGo password", html, text };
}

export async function sendVerificationEmail(
  to: string,
  verificationUrl: string,
  opts?: { firstName?: string; userId?: string; expiresHours?: number }
): Promise<EmailSendResult> {
  const tpl = renderVerificationEmailTemplate({
    firstName: opts?.firstName,
    verificationUrl,
    expiresHours: opts?.expiresHours,
  });
  return sendTransactionalEmail({
    to,
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text,
    emailType: "EMAIL_VERIFICATION",
    userId: opts?.userId,
  });
}

export async function sendPasswordResetEmail(
  to: string,
  resetUrl: string,
  opts?: { firstName?: string; userId?: string; expiresMinutes?: number }
): Promise<EmailSendResult> {
  const tpl = renderPasswordResetEmailTemplate({
    firstName: opts?.firstName,
    resetUrl,
    expiresMinutes: opts?.expiresMinutes,
  });
  return sendTransactionalEmail({
    to,
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text,
    emailType: "PASSWORD_RESET",
    userId: opts?.userId,
  });
}

export function verifyResendWebhookSignature(params: {
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  secret: string;
  nowMs?: number;
}): boolean {
  const { rawBody, svixId, svixTimestamp, svixSignature, secret } = params;
  if (!rawBody || !svixId || !svixTimestamp || !svixSignature || !secret) return false;

  const tsSec = Number(svixTimestamp);
  if (!Number.isFinite(tsSec)) return false;
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSec - tsSec) > 300) return false;

  const secretKey = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedSig = crypto.createHmac("sha256", secretKey).update(signedContent).digest("base64");

  const candidates = svixSignature.split(" ").map((part) => {
    const [, sig] = part.split(",");
    return sig || part;
  });

  return candidates.some((candidate) => {
    try {
      const a = Buffer.from(candidate, "base64");
      const b = Buffer.from(expectedSig, "base64");
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  });
}

const DISPATCH_STATUS_RANK: Record<string, number> = {
  PENDING: 0,
  SENDING: 1,
  ACCEPTED: 2,
  DELIVERED: 3,
  BOUNCED: 3,
  FAILED: 3,
};

export async function processResendWebhookEvent(event: any): Promise<{ updated: boolean; reason?: string }> {
  const prisma = getPrismaClient();
  if (!prisma) return { updated: false, reason: "Database unavailable" };

  const type = String(event?.type || "");
  const messageId = event?.data?.email_id || event?.data?.id;
  if (!messageId) return { updated: false, reason: "Missing email_id" };

  const dispatch = await prisma.emailDispatch.findUnique({
    where: { providerMessageId: String(messageId) },
  });
  if (!dispatch) return { updated: false, reason: "Unknown providerMessageId" };

  let nextStatus: "ACCEPTED" | "DELIVERED" | "BOUNCED" | "FAILED" | null = null;
  if (type === "email.delivered") nextStatus = "DELIVERED";
  else if (type === "email.bounced") nextStatus = "BOUNCED";
  else if (type === "email.failed" || type === "email.complained") nextStatus = "FAILED";
  else if (type === "email.sent") nextStatus = "ACCEPTED";

  if (!nextStatus) return { updated: false, reason: "Unhandled event type" };

  const curRank = DISPATCH_STATUS_RANK[dispatch.status] ?? 0;
  const nextRank = DISPATCH_STATUS_RANK[nextStatus] ?? 0;
  if (nextRank <= curRank) {
    // Idempotent / out-of-order guard: never regress a terminal state or duplicate
    return { updated: false, reason: "Duplicate or out-of-order event ignored" };
  }

  await prisma.emailDispatch.update({
    where: { id: dispatch.id },
    data: {
      status: nextStatus,
      deliveredAt: nextStatus === "DELIVERED" ? new Date() : dispatch.deliveredAt,
    },
  });
  return { updated: true };
}
