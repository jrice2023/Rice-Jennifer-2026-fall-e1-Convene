import { Password } from "@convex-dev/auth/providers/Password";
import { convexAuth } from "@convex-dev/auth/server";
import type { Value } from "convex/values";
import type { DataModel } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { ResendOTPPasswordReset } from "./ResendOTPPasswordReset";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

function requiredText(value: Value | undefined, label: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`${label} is required.`);
  if (text.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return text;
}

// Email + password sign-in. Passwords are hashed (Scrypt) by Convex Auth.
// "Forgot password" emails a one-time code via Resend (see ResendOTPPasswordReset.ts).
// Sign-up also collects first/last name, a unique username and an email opt-in.
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    Password<DataModel>({
      reset: ResendOTPPasswordReset,
      profile(params) {
        const email = requiredText(params.email, "Email", 254).toLowerCase();
        if (params.flow !== "signUp") return { email };

        const firstName = requiredText(params.firstName, "First name", 50);
        const lastName = requiredText(params.lastName, "Last name", 50);
        const username = requiredText(params.username, "Username", 20).toLowerCase();
        if (!USERNAME_PATTERN.test(username)) {
          throw new Error("Username must be 3–20 characters: letters, numbers or underscores.");
        }
        return {
          email,
          firstName,
          lastName,
          username,
          name: `${firstName} ${lastName}`,
          marketingOptIn: params.marketingOptIn === true,
          termsAcceptedAt: Date.now(),
        };
      },
    }),
  ],
  callbacks: {
    // New accounts: make sure the username isn't taken, then create the user
    // with the profile fields above. Existing users signing in are unchanged.
    async createOrUpdateUser(ctx, { existingUserId, profile }) {
      if (existingUserId) return existingUserId;
      const db = ctx.db as unknown as MutationCtx["db"];
      const { emailVerified, phoneVerified, ...fields } = profile;
      if (typeof fields.username === "string") {
        const username = fields.username;
        const taken = await db
          .query("users")
          .withIndex("by_username", (q) => q.eq("username", username))
          .first();
        if (taken) throw new Error("That username is already taken.");
      }
      return await db.insert("users", fields);
    },
  },
});
