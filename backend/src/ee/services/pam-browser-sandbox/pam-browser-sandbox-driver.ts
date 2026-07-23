import crypto from "node:crypto";

import { getConfig, TEnvConfig } from "@app/lib/config/env";
import { BadRequestError, InternalServerError } from "@app/lib/errors";
import { logger } from "@app/lib/logger";

import { BrowserSandboxDriverType, BrowserSandboxStatus } from "./pam-browser-sandbox-enums";
import { TBrowserSandboxDriver, TBrowserSandboxEndpoint, TBrowserSandboxHandle } from "./pam-browser-sandbox-types";

const parseEndpoint = (raw: string): TBrowserSandboxEndpoint => {
  // Accept "host:port"; tolerate a scheme prefix for convenience.
  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const lastColon = withoutScheme.lastIndexOf(":");
  if (lastColon === -1) {
    throw new BadRequestError({ message: `Invalid browser sandbox endpoint '${raw}', expected host:port` });
  }
  const host = withoutScheme.slice(0, lastColon);
  const port = parseInt(withoutScheme.slice(lastColon + 1), 10);
  if (!host || Number.isNaN(port)) {
    throw new BadRequestError({ message: `Invalid browser sandbox endpoint '${raw}', expected host:port` });
  }
  return { host, port };
};

// Dev/test driver: every session is pointed at one long-lived sandbox endpoint. Provision and
// teardown are effectively no-ops beyond bookkeeping, since the endpoint is externally managed
// (e.g. a docker-compose service). Useful for exercising the full pixel/recording path locally.
export const staticBrowserSandboxDriver = (opts: {
  endpoint: string;
  rdpUsername: string;
  rdpPassword: string;
}): TBrowserSandboxDriver => {
  const rdp = parseEndpoint(opts.endpoint);

  return {
    type: BrowserSandboxDriverType.Static,
    provision: async (spec): Promise<TBrowserSandboxHandle> => {
      const now = new Date();
      logger.info(
        { sessionId: spec.sessionId, targetUrl: spec.targetUrl },
        "staticBrowserSandboxDriver: provisioning sandbox"
      );
      return {
        sandboxId: `static-${crypto.randomUUID()}`,
        status: BrowserSandboxStatus.Ready,
        rdp,
        rdpUsername: opts.rdpUsername,
        rdpPassword: opts.rdpPassword,
        createdAt: now,
        expiresAt: new Date(now.getTime() + spec.ttlMs)
      };
    },
    teardown: async (sandboxId): Promise<void> => {
      logger.info({ sandboxId }, "staticBrowserSandboxDriver: teardown (no-op for static endpoint)");
    },
    getStatus: async (): Promise<BrowserSandboxStatus> => BrowserSandboxStatus.Ready
  };
};

// Selects the sandbox driver from configuration. The kubernetes driver (ephemeral pod per session)
// is introduced with the sandbox image work; until then it fails loudly rather than silently
// falling back to the shared static endpoint.
export const createBrowserSandboxDriver = (appCfg: TEnvConfig = getConfig()): TBrowserSandboxDriver => {
  switch (appCfg.PAM_BROWSER_SANDBOX_DRIVER) {
    case BrowserSandboxDriverType.Static: {
      if (!appCfg.PAM_BROWSER_SANDBOX_STATIC_ENDPOINT) {
        // Defer the hard error to provision time so the app can still boot without web-app accounts.
        return {
          type: BrowserSandboxDriverType.Static,
          provision: async () => {
            throw new BadRequestError({
              message:
                "Browser isolation is not configured. Set PAM_BROWSER_SANDBOX_STATIC_ENDPOINT to a sandbox host:port."
            });
          },
          teardown: async () => {},
          getStatus: async () => BrowserSandboxStatus.Failed
        };
      }
      return staticBrowserSandboxDriver({
        endpoint: appCfg.PAM_BROWSER_SANDBOX_STATIC_ENDPOINT,
        rdpUsername: appCfg.PAM_BROWSER_SANDBOX_RDP_USERNAME,
        rdpPassword: appCfg.PAM_BROWSER_SANDBOX_RDP_PASSWORD ?? ""
      });
    }
    case BrowserSandboxDriverType.Kubernetes:
      throw new InternalServerError({
        message: "The kubernetes browser sandbox driver is not yet implemented"
      });
    default:
      throw new InternalServerError({
        message: `Unknown browser sandbox driver '${appCfg.PAM_BROWSER_SANDBOX_DRIVER}'`
      });
  }
};
