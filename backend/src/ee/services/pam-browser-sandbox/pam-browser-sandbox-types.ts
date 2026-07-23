import { BrowserSandboxDriverType, BrowserSandboxStatus } from "./pam-browser-sandbox-enums";

// What the orchestrator asks a driver to stand up for a single PAM web session.
export type TBrowserSandboxSpec = {
  sessionId: string;
  projectId: string;
  // The internal web application URL the isolated browser opens on start.
  targetUrl: string;
  // Whether the sandbox should verify the target's TLS certificate (https targets only).
  verifyTls: boolean;
  // Optional PEM-encoded CA the sandbox trusts when verifying the target.
  caCertificate?: string;
  // Hostnames the sandbox is permitted to reach; egress to anything else is blocked.
  allowedHosts: string[];
  // Hard lifetime after which the sandbox must be destroyed.
  ttlMs: number;
};

export type TBrowserSandboxEndpoint = {
  host: string;
  port: number;
};

// A live sandbox the backend can bridge a user's pixel stream to.
export type TBrowserSandboxHandle = {
  sandboxId: string;
  status: BrowserSandboxStatus;
  // RDP endpoint of the isolated desktop running the kiosk browser.
  rdp: TBrowserSandboxEndpoint;
  // Ephemeral RDP credentials for the isolated desktop. These never leave the backend/gateway.
  rdpUsername: string;
  rdpPassword: string;
  createdAt: Date;
  expiresAt: Date;
};

// Pluggable backend that knows how to create and destroy sandboxes (docker/static, k8s, ...).
export interface TBrowserSandboxDriver {
  readonly type: BrowserSandboxDriverType;
  provision: (spec: TBrowserSandboxSpec) => Promise<TBrowserSandboxHandle>;
  teardown: (sandboxId: string) => Promise<void>;
  getStatus: (sandboxId: string) => Promise<BrowserSandboxStatus>;
}
