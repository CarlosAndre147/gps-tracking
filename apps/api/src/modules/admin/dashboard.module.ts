import { Elysia } from "elysia";
import { ok } from "@/lib/core/response";
import { accessJwtPlugin } from "@/plugins/access-jwt.plugin";
import { authMacroPlugin } from "@/macros/auth.macro";
import { authenticatedUserRateLimitPlugin } from "@/plugins/rate-limit.plugin";
import { systemAdminOnly } from "./model";
import { loadDashboardStats } from "./service";

export const dashboardModule = new Elysia({ name: "dashboard-module" })
  .use(accessJwtPlugin())
  .use(authMacroPlugin())
  .use(authenticatedUserRateLimitPlugin())
  .get(
    "/dashboard/stats",
    async () => {
      return ok(await loadDashboardStats());
    },
    { ...systemAdminOnly },
  );
