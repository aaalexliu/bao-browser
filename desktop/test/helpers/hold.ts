import type { Server } from "node:net";
import type { TestContext } from "node:test";

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    });
  });
}

export function holdServer(t: TestContext, server: Server): void {
  t.after(() => closeServer(server));
}

