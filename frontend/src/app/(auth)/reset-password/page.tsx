"use client";

import React, { useEffect, useState, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiRequest } from "../../../lib/api";
import { Button } from "../../../components/ui/Button";
import { KeyRound, CheckCircle2, AlertCircle } from "lucide-react";
import { toast } from "sonner";

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const urlToken = searchParams.get("token") || "";

  const [token, setToken] = useState(urlToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [status, setStatus] = useState<"IDLE" | "SUBMITTING" | "DONE" | "ERROR">("IDLE");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (urlToken && typeof window !== "undefined") {
      setToken(urlToken);
      window.history.replaceState({}, "", "/reset-password");
    }
  }, [urlToken]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage("");
    if (newPassword.length < 8) {
      setStatus("ERROR");
      setMessage("Password must be at least 8 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus("ERROR");
      setMessage("Passwords do not match.");
      return;
    }

    setStatus("SUBMITTING");
    try {
      const res = await apiRequest<{ message?: string }>("/auth/reset-password", {
        method: "POST",
        requiresAuth: false,
        body: JSON.stringify({ token: token.trim(), newPassword }),
      });
      setStatus("DONE");
      setMessage(res?.message || "Password reset successfully. Please sign in.");
      toast.success("Password updated!");
    } catch (err: any) {
      setStatus("ERROR");
      setMessage(err.message || "Invalid or expired password reset token.");
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center py-12 px-4">
      <div className="w-full max-w-md rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-5">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white">
            <KeyRound className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-black text-gray-950 dark:text-white">
            Reset Password
          </h1>
          <p className="mt-1 text-xs text-gray-500">
            Choose a strong password (minimum 8 characters).
          </p>
        </div>

        {status === "DONE" ? (
          <div
            role="status"
            className="rounded-xl bg-emerald-50 p-4 text-center text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 space-y-3"
          >
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
            <p className="font-semibold">{message}</p>
            <Link href="/login">
              <Button className="w-full font-bold mt-2">Continue to Sign In</Button>
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 text-xs">
            {status === "ERROR" && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300 flex items-center gap-2"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{message}</span>
              </div>
            )}

            {!token && (
              <div>
                <label htmlFor="reset-token" className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                  Reset Token
                </label>
                <input
                  id="reset-token"
                  type="text"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste your password reset token"
                  className="w-full rounded-lg border border-gray-300 p-2.5 font-mono dark:bg-gray-800 dark:border-gray-700"
                />
              </div>
            )}

            <div>
              <label htmlFor="new-password" className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                New Password
              </label>
              <input
                id="new-password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-lg border border-gray-300 p-2.5 dark:bg-gray-800 dark:border-gray-700"
              />
            </div>

            <div>
              <label htmlFor="confirm-password" className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">
                Confirm New Password
              </label>
              <input
                id="confirm-password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-lg border border-gray-300 p-2.5 dark:bg-gray-800 dark:border-gray-700"
              />
            </div>

            <Button type="submit" isLoading={status === "SUBMITTING"} className="w-full font-bold">
              Update Password
            </Button>

            <div className="text-center pt-2">
              <Link href="/login" className="text-blue-600 hover:underline font-semibold">
                Back to Sign In
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-sm text-gray-500">Loading...</div>}>
      <ResetPasswordContent />
    </Suspense>
  );
}
