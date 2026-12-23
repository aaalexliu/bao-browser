import { createServer, type AddressInfo } from "node:net";

let trap: Promise<number> | undefined;

export function trapPort(): Promise<number> {
  trap ??= new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      process.exitCode = 1;
      process.stderr.write("trap port: a test connected to a fake Chrome endpoint; a mock fell through to a real socket\n");
      socket.destroy();
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      resolve((server.address() as AddressInfo).port);
    });
  });
  return trap;
}
