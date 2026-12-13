import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("fail stale jobs", { minutes: 1 }, internal.stale.failStale, {});

crons.interval("prune diagnostics", { minutes: 1 }, internal.diagnostics.prune, {});

crons.interval("end expired sessions", { minutes: 1 }, internal.sessions.prune, {});

crons.interval("check project tokens", { hours: 6 }, internal.projectTokens.checkAll, {});

crons.interval("refresh model catalog", { hours: 12 }, internal.openrouterCatalog.scheduledRefresh, {});

export default crons;
