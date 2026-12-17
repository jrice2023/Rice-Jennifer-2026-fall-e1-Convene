/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ResendOTPPasswordReset from "../ResendOTPPasswordReset.js";
import type * as admin from "../admin.js";
import type * as aiExtract from "../aiExtract.js";
import type * as aiFixtures from "../aiFixtures.js";
import type * as aiFlyer from "../aiFlyer.js";
import type * as aiPrompt from "../aiPrompt.js";
import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as eventSync from "../eventSync.js";
import type * as fixtureSync from "../fixtureSync.js";
import type * as framerPublish from "../framerPublish.js";
import type * as http from "../http.js";
import type * as notifications from "../notifications.js";
import type * as occurrences from "../occurrences.js";
import type * as savedEvents from "../savedEvents.js";
import type * as submissions from "../submissions.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ResendOTPPasswordReset: typeof ResendOTPPasswordReset;
  admin: typeof admin;
  aiExtract: typeof aiExtract;
  aiFixtures: typeof aiFixtures;
  aiFlyer: typeof aiFlyer;
  aiPrompt: typeof aiPrompt;
  auth: typeof auth;
  crons: typeof crons;
  eventSync: typeof eventSync;
  fixtureSync: typeof fixtureSync;
  framerPublish: typeof framerPublish;
  http: typeof http;
  notifications: typeof notifications;
  occurrences: typeof occurrences;
  savedEvents: typeof savedEvents;
  submissions: typeof submissions;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
