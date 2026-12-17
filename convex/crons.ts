import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Look for changed events after each publish (it does nothing when there's no new publish)
crons.interval("sync event changes from Framer", { minutes: 15 }, internal.eventSync.sync, {});

crons.daily("delete old flyer uploads", { hourUTC: 7, minuteUTC: 0 }, internal.aiFlyer.cleanup, {});

export default crons;
