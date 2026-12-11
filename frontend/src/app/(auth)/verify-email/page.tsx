"use client";

import React, { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiRequest } from "../../../lib/api";
import { Button } from "../../../components/ui/Button";
import { CheckCircle2, AlertCircle, MailCheck } from "lucide-react";
import { toast } from "sonner";

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const urlToken = searchParams.get("token") || "";

  const [token, setToken] = useState(urlToken);
  const [status, setStatus] = useState<"IDLE" | "VERIFYING" | "VERIFIED" | "ERROR">("IDLE");
  const [message, setMessage] = useState("");
  const [resendEmail, setResendEmail] = useState("");
  const [isResending, setIsResending] = useState(false);

  const verify = async (t: string) => {
    if (!t.trim()) return;
    setStatus("VERIFYING");
    setMessage("");
    try {
      const res = await apiRequest<{ message?: string }>("/auth/verify-email", {
        method: "POST",
        requiresAuth: false,
        body: JSON.stringify({ token: t.trim() }),
      });
      setStatus("VERIFIED");
      setMessage(res?.message || "Your email address has been verified.");
      toast.success("Email verified!");
    } catch (err: any) {
      setStatus("ERROR");
      setMessage(err.message || "Invalid or expired verification token.");
    }
  };

  useEffect(() => {
    if (urlToken) {
      if (typeof window !== "undefined") {
        window.history.replaceState({}, "", "/verify-email");
      }
      verify(urlToken);
    }
  }, [urlToken]);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsResending(true);
    try {
      const res = await apiRequest<{ message?: string }>("/auth/resend-verification", {
        method: "POST",
        requiresAuth: false,
        body: JSON.stringify({ email: resendEmail }),
      });
      toast.success(res?.message || "Verification email requested.");
    } catch (err: any) {
      toast.error(err.message || "Unable to resend verification email.");
    } finally {
      setIsResending(false);
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center py-12 px-4">
      <div className="w-full max-w-md rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-5">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white">
            <MailCheck className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-black text-gray-950 dark:text-white">
            Email Verification
          </h1>
        </div>

        {status === "VERIFIED" ? (
          <div className="rounded-xl bg-emerald-50 p-4 text-center text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 space-y-3">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
            <p className="font-semibold">{message}</p>
            <Link href="/login">
              <Button className="w-full font-bold mt-2">Continue to Sign In</Button>
            </Link>
          </div>
        ) : (
          <>
            {status === "ERROR" && (
              <div role="alert" className="rounded-xl bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{message}</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                verify(token);
              }}
              className="space-y-3 text-xs"
            >
              <label htmlFor="verify-token" className="block font-semibold text-gray-700 dark:text-gray-300">
                Verification Token
              </label>
              <input
                id="verify-token"
                type="text"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your email verification token"
                className="w-full rounded-lg border border-gray-300 p-2.5 font-mono dark:bg-gray-800 dark:border-gray-700"
              />
              <Button type="submit" isLoading={status === "VERIFYING"} className="w-full font-bold">
                Verify Email
              </Button>
            </form>

            <div className="border-t border-gray-100 pt-4 dark:border-gray-800">
              <form onSubmit={handleResend} className="space-y-2 text-xs">
                <label htmlFor="resend-email" className="block font-semibold text-gray-700 dark:text-gray-300">
                  Need a new verification email?
                </label>
                <div className="flex gap-2">
                  <input
                    id="resend-email"
                    type="email"
                    required
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="flex-1 rounded-lg border border-gray-300 p-2 dark:bg-gray-800 dark:border-gray-700"
                  />
                  <Button type="submit" variant="outline" isLoading={isResending}>
                    Resend
                  </Button>
                </div>
              </form>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="p-10 text-center text-sm">Loading verification...</div>}>
      <VerifyEmailContent />
    </Suspense>
  );
}
