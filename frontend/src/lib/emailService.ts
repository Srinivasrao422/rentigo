export interface EmailSendResult {
  delivered: boolean;
  provider: "resend" | "unconfigured";
  reason?: string;
}

export async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  html: string;
}): Promise<EmailSendResult> {
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || "RentiGo <no-reply@rentigo.in>";

  if (!resendKey) {
    return {
      delivered: false,
      provider: "unconfigured",
      reason: "Transactional email provider (RESEND_API_KEY) is not configured.",
    };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
      }),
    });

    if (!res.ok) {
      return {
        delivered: false,
        provider: "resend",
        reason: `Email provider returned HTTP ${res.status}`,
      };
    }

    return { delivered: true, provider: "resend" };
  } catch {
    return {
      delivered: false,
      provider: "resend",
      reason: "Failed to reach transactional email provider",
    };
  }
}

export async function sendVerificationEmail(to: string, verificationUrl: string): Promise<EmailSendResult> {
  return sendTransactionalEmail({
    to,
    subject: "Verify your RentiGo email address",
    html: `<p>Welcome to RentiGo.</p><p>Click the link below to verify your email address (valid for 24 hours):</p><p><a href="${verificationUrl}">${verificationUrl}</a></p>`,
  });
}

export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<EmailSendResult> {
  return sendTransactionalEmail({
    to,
    subject: "Reset your RentiGo password",
    html: `<p>A password reset was requested for your RentiGo account.</p><p>Click the link below to set a new password (valid for 15 minutes):</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
  });
}
