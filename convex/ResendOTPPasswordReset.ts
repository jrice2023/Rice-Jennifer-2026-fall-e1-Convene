import Resend from "@auth/core/providers/resend";

/**
 * Emails a one-time code for "Forgot password". Uses the Resend API
 * (https://resend.com). Needs the AUTH_RESEND_KEY environment variable on the
 * Convex deployment; AUTH_EMAIL_FROM optionally sets the sender address.
 */
export const ResendOTPPasswordReset = Resend({
  id: "resend-otp-password-reset",
  apiKey: process.env.AUTH_RESEND_KEY,
  maxAge: 60 * 15, // codes expire after 15 minutes
  async generateVerificationToken() {
    const n = new Uint32Array(1);
    crypto.getRandomValues(n);
    return String(n[0] % 100_000_000).padStart(8, "0");
  },
  async sendVerificationRequest({ identifier: email, provider, token }) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.AUTH_EMAIL_FROM ?? "Convene <onboarding@resend.dev>",
        to: [email],
        subject: "Your Convene password reset code",
        text:
          `Your Convene password reset code is ${token}\n\n` +
          `Enter it on the site to choose a new password. It expires in 15 minutes.\n` +
          `If you didn't ask to reset your password, you can ignore this email.`,
      }),
    });
    if (!res.ok) throw new Error("Could not send reset email");
  },
});
