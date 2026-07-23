import { getConfig } from "@app/lib/config/env";
import { logger } from "@app/lib/logger";

import { TBrowserSandboxDriver, TBrowserSandboxHandle, TBrowserSandboxSpec } from "./pam-browser-sandbox-types";

type TPamBrowserSandboxServiceFactoryDep = {
  driver: TBrowserSandboxDriver;
  // Hard cap on sandbox lifetime; defaults to the configured value.
  maxTtlMs?: number;
};

export type TPamBrowserSandboxServiceFactory = ReturnType<typeof pamBrowserSandboxServiceFactory>;

type TActiveSandbox = {
  handle: TBrowserSandboxHandle;
  ttlTimer: ReturnType<typeof setTimeout>;
};

// Orchestrates the lifecycle of ephemeral browser sandboxes, one per active PAM web session.
// Sandboxes are tracked in-memory on the instance that owns the session's WebSocket, so teardown
// is co-located with the connection that created it. A hard TTL guarantees a sandbox is destroyed
// even if the owning connection never cleans up (crash, network partition).
export const pamBrowserSandboxServiceFactory = ({ driver, maxTtlMs }: TPamBrowserSandboxServiceFactoryDep) => {
  const hardMaxTtlMs = maxTtlMs ?? getConfig().PAM_BROWSER_SANDBOX_MAX_TTL_MS;
  const active = new Map<string, TActiveSandbox>();

  const teardownForSession = async (sessionId: string): Promise<void> => {
    const entry = active.get(sessionId);
    if (!entry) return; // idempotent: nothing to tear down

    active.delete(sessionId);
    clearTimeout(entry.ttlTimer);

    try {
      await driver.teardown(entry.handle.sandboxId);
      logger.info({ sessionId, sandboxId: entry.handle.sandboxId }, "Browser sandbox torn down");
    } catch (err) {
      // Best-effort: a failed teardown must not surface to the caller (the session is ending
      // regardless), but it must be logged so orphaned sandboxes can be reconciled/alerted on.
      logger.error(err, `Failed to tear down browser sandbox [sessionId=${sessionId}]`);
    }
  };

  const provisionForSession = async (spec: TBrowserSandboxSpec): Promise<TBrowserSandboxHandle> => {
    // Idempotent: relaunch/reconnect for the same session reuses the existing sandbox.
    const existing = active.get(spec.sessionId);
    if (existing) return existing.handle;

    const ttlMs = Math.min(Math.max(1, spec.ttlMs), hardMaxTtlMs);

    let handle: TBrowserSandboxHandle;
    try {
      handle = await driver.provision({ ...spec, ttlMs });
    } catch (err) {
      logger.error(err, `Failed to provision browser sandbox [sessionId=${spec.sessionId}]`);
      throw err;
    }

    // A late-arriving concurrent provision for the same session may have won the race; if so,
    // discard this sandbox and return the winner to preserve one-sandbox-per-session.
    const raceWinner = active.get(spec.sessionId);
    if (raceWinner) {
      void driver.teardown(handle.sandboxId).catch((err) => {
        logger.error(err, `Failed to tear down duplicate browser sandbox [sessionId=${spec.sessionId}]`);
      });
      return raceWinner.handle;
    }

    const ttlTimer = setTimeout(() => {
      void teardownForSession(spec.sessionId);
    }, ttlMs);
    // Don't keep the event loop alive solely for a sandbox TTL timer.
    if (typeof ttlTimer.unref === "function") ttlTimer.unref();

    active.set(spec.sessionId, { handle, ttlTimer });
    logger.info({ sessionId: spec.sessionId, sandboxId: handle.sandboxId, ttlMs }, "Browser sandbox provisioned");

    return handle;
  };

  const getSandbox = (sessionId: string): TBrowserSandboxHandle | null => active.get(sessionId)?.handle ?? null;

  const activeCount = (): number => active.size;

  return {
    provisionForSession,
    teardownForSession,
    getSandbox,
    activeCount
  };
};
