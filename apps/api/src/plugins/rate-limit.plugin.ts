import { Elysia } from "elysia";
import { rateLimit } from "elysia-rate-limit";
import { RateLimitError } from "@/lib/core/errors";
import { getClientIp } from "@/lib/domain/client-ip";
import { RedisRateLimitContext } from "@/plugins/redis-rate-limit-context";

const WINDOW_MS = 60_000;

const ipContext = new RedisRateLimitContext("ip");
const userContext = new RedisRateLimitContext("user");
const locContext = new RedisRateLimitContext("loc");

function skipLowRiskPaths(request: Request): boolean {
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/health") {
      return true;
    }
    if (pathname === "/docs" || pathname.startsWith("/docs/")) {
      return true;
    }
    if (pathname === "/ws/tracking" || pathname.startsWith("/ws/")) {
      return true;
    }
    if (pathname === "/tracking/session-status") {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * The limiters run before the `auth` macro resolves `authUser`, so the user id comes from
 * the verified access token. Without a valid token the key is empty and `auth` answers 401.
 */
async function authenticatedUserKey(request: Request, derived: unknown): Promise<string> {
  const { accessJwt } = derived as {
    accessJwt?: { verify: (token?: string) => Promise<false | Record<string, unknown>> };
  };
  const header = request.headers.get("authorization");
  if (!accessJwt || !header?.startsWith("Bearer ")) return "";
  const verified = await accessJwt.verify(header.slice("Bearer ".length).trim());
  return verified !== false && typeof verified.sub === "string" ? `uid:${verified.sub}` : "";
}

/**
 * 100 req/min per IP (Redis + elysia-rate-limit) for the routes that need no access token.
 * Keep it off the tracking routes: many phones can share one IP.
 */
export function publicIpRateLimitPlugin() {
  return new Elysia({ name: "rate-limit-ip-public" })
    .derive(({ request, server }) => ({
      clientIp: getClientIp(request, server?.requestIP(request)?.address),
    }))
    .use(
      rateLimit({
        duration: WINDOW_MS,
        max: 100,
        scoping: "scoped",
        /* Refunding failures would let invalid bodies reset the count. */
        countFailedRequest: true,
        context: ipContext,
        headers: true,
        skip: (request) => skipLowRiskPaths(request),
        generator: (_request, _server, derived) => (derived as { clientIp: string }).clientIp,
        errorResponse: new RateLimitError(Math.ceil(WINDOW_MS / 1000)),
      }),
    )
    .as("scoped");
}

/** 300 req/min per authenticated user — mount after `accessJwtPlugin`. */
export function authenticatedUserRateLimitPlugin() {
  return new Elysia({ name: "rate-limit-user" }).use(
    rateLimit({
      duration: WINDOW_MS,
      max: 300,
      scoping: "scoped",
      countFailedRequest: false,
      context: userContext,
      headers: true,
      skip: (request, clientKey) => skipLowRiskPaths(request) || clientKey === "",
      generator: (request, _server, derived) => authenticatedUserKey(request, derived),
      errorResponse: new RateLimitError(Math.ceil(WINDOW_MS / 1000)),
    }),
  ).as("scoped");
}

/**
 * 60 req/min per authenticated user for `POST /tracking/location` (keyed by userId, not IP).
 * Not mounted: a phone sending one position per second already sits on this limit, and a second
 * device on the same account goes over it. The route is under the 300 req/min user limit instead.
 */
export function trackingLocationRateLimitPlugin() {
  return new Elysia({ name: "rate-limit-tracking-location" }).use(
    rateLimit({
      duration: WINDOW_MS,
      max: 60,
      scoping: "scoped",
      countFailedRequest: false,
      context: locContext,
      headers: true,
      skip: (_request, clientKey) => clientKey === "",
      generator: (request, _server, derived) => authenticatedUserKey(request, derived),
      errorResponse: new RateLimitError(Math.ceil(WINDOW_MS / 1000)),
    }),
  ).as("scoped");
}
