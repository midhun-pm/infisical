import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { BrowserSandboxDriverType, BrowserSandboxStatus } from "./pam-browser-sandbox-enums";
import { pamBrowserSandboxServiceFactory } from "./pam-browser-sandbox-service";
import { TBrowserSandboxDriver, TBrowserSandboxSpec } from "./pam-browser-sandbox-types";

// The shared logger is only initialized at app boot; stub it for unit tests.
// vi.mock is hoisted above the imports above, so the service sees the stub.
vi.mock("@app/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

const makeSpec = (sessionId: string, ttlMs = 60_000): TBrowserSandboxSpec => ({
  sessionId,
  projectId: "project-1",
  targetUrl: "http://wiki.internal.corp",
  verifyTls: true,
  allowedHosts: ["wiki.internal.corp"],
  ttlMs
});

type FakeDriver = TBrowserSandboxDriver & {
  provisionCount: () => number;
  toreDown: () => string[];
};

const makeFakeDriver = (opts?: { failProvision?: boolean; failTeardown?: boolean }): FakeDriver => {
  let provisionCount = 0;
  const toreDown: string[] = [];

  return {
    type: BrowserSandboxDriverType.Static,
    provision: async (spec) => {
      provisionCount += 1;
      if (opts?.failProvision) throw new Error("provision boom");
      const now = new Date();
      return {
        sandboxId: `sbx-${provisionCount}`,
        status: BrowserSandboxStatus.Ready,
        rdp: { host: "10.0.0.1", port: 3389 },
        rdpUsername: "infisical",
        rdpPassword: "secret",
        createdAt: now,
        expiresAt: new Date(now.getTime() + spec.ttlMs)
      };
    },
    teardown: async (sandboxId) => {
      if (opts?.failTeardown) throw new Error("teardown boom");
      toreDown.push(sandboxId);
    },
    getStatus: async () => BrowserSandboxStatus.Ready,
    provisionCount: () => provisionCount,
    toreDown: () => toreDown
  };
};

describe("pamBrowserSandboxService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  test("provisions a sandbox and tracks it as active", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    const handle = await svc.provisionForSession(makeSpec("s1"));

    expect(handle.sandboxId).toBe("sbx-1");
    expect(handle.rdp).toEqual({ host: "10.0.0.1", port: 3389 });
    expect(svc.getSandbox("s1")).toBe(handle);
    expect(svc.activeCount()).toBe(1);
  });

  test("is idempotent: re-provisioning the same session reuses the sandbox", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    const first = await svc.provisionForSession(makeSpec("s1"));
    const second = await svc.provisionForSession(makeSpec("s1"));

    expect(second).toBe(first);
    expect(driver.provisionCount()).toBe(1);
    expect(svc.activeCount()).toBe(1);
  });

  test("teardown destroys the sandbox and is idempotent", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    await svc.provisionForSession(makeSpec("s1"));
    await svc.teardownForSession("s1");

    expect(driver.toreDown()).toEqual(["sbx-1"]);
    expect(svc.getSandbox("s1")).toBeNull();
    expect(svc.activeCount()).toBe(0);

    // Second teardown is a no-op and must not call the driver again.
    await svc.teardownForSession("s1");
    expect(driver.toreDown()).toEqual(["sbx-1"]);
  });

  test("tearing down an unknown session is a no-op", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    await expect(svc.teardownForSession("does-not-exist")).resolves.toBeUndefined();
    expect(driver.toreDown()).toEqual([]);
  });

  test("automatically tears down the sandbox when its TTL elapses", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    await svc.provisionForSession(makeSpec("s1", 5_000));
    expect(svc.activeCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_001);

    expect(driver.toreDown()).toEqual(["sbx-1"]);
    expect(svc.getSandbox("s1")).toBeNull();
    expect(svc.activeCount()).toBe(0);
  });

  test("clamps the TTL to the configured hard maximum", async () => {
    const driver = makeFakeDriver();
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 10_000 });

    // Request a TTL far beyond the cap.
    await svc.provisionForSession(makeSpec("s1", 60 * 60 * 1000));
    expect(svc.activeCount()).toBe(1);

    // Just before the cap: still alive.
    await vi.advanceTimersByTimeAsync(9_999);
    expect(svc.activeCount()).toBe(1);

    // At the cap: torn down.
    await vi.advanceTimersByTimeAsync(2);
    expect(svc.activeCount()).toBe(0);
    expect(driver.toreDown()).toEqual(["sbx-1"]);
  });

  test("propagates provision failures and leaves no active sandbox", async () => {
    const driver = makeFakeDriver({ failProvision: true });
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    await expect(svc.provisionForSession(makeSpec("s1"))).rejects.toThrow("provision boom");
    expect(svc.getSandbox("s1")).toBeNull();
    expect(svc.activeCount()).toBe(0);
  });

  test("teardown failures are swallowed but still drop the sandbox from tracking", async () => {
    const driver = makeFakeDriver({ failTeardown: true });
    const svc = pamBrowserSandboxServiceFactory({ driver, maxTtlMs: 3_600_000 });

    await svc.provisionForSession(makeSpec("s1"));
    await expect(svc.teardownForSession("s1")).resolves.toBeUndefined();

    expect(svc.getSandbox("s1")).toBeNull();
    expect(svc.activeCount()).toBe(0);
  });
});
