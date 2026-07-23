export enum BrowserSandboxStatus {
  Provisioning = "provisioning",
  Ready = "ready",
  Failed = "failed",
  Terminated = "terminated"
}

export enum BrowserSandboxDriverType {
  // Points every session at a single, long-lived sandbox endpoint (local dev / testing)
  Static = "static",
  // Provisions an ephemeral pod per session (production)
  Kubernetes = "kubernetes"
}
