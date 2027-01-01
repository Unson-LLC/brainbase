const MAX_ATTEMPTS = 5;

/**
 * Checks that a port can be opened again after its server closed, without failing when another process or
 * a parallel test takes that port in between (the OS may hand a released port to anyone asking for port 0).
 *
 * `release` opens a server on port 0, closes it and returns the port it had; `reopen` listens on that port.
 * Only EADDRINUSE from `reopen` for that same port starts over, with a new port from `release`. A server that
 * never frees its port fails every attempt, so the last EADDRINUSE is thrown. Any other error is thrown at once.
 */
export async function reopenReleasedPort<T>(
  release: () => Promise<number>,
  reopen: (port: number) => Promise<T>,
): Promise<{ port: number; reopened: T }> {
  for (let attempt = 1; ; attempt += 1) {
    const port = await release();
    try {
      return { port, reopened: await reopen(port) };
    } catch (error) {
      const { code, port: busyPort } = error as { code?: unknown; port?: unknown };
      if (code !== 'EADDRINUSE' || busyPort !== port || attempt >= MAX_ATTEMPTS) throw error;
    }
  }
}
