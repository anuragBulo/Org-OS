export function startPoller(fn: () => Promise<void>, intervalMs: number): { dispose: () => void } {
  const interval = setInterval(() => {
    fn().catch(() => {
      // Silent fail for background polling
    });
  }, intervalMs);
  return { dispose: () => clearInterval(interval) };
}
