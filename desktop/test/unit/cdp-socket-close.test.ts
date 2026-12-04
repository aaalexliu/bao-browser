import assert from "node:assert/strict";
import { createConnection, createServer, type AddressInfo, type Socket } from "node:net";
import test from "node:test";
import { CdpSocket, connectCdp } from "../../src/cdp-live/socket";
import { scaledMs } from "../runtime";

for (const mode of ["remote-end", "transport-error"] as const) {
  test(`raw CDP rejects pending commands and reports disconnect after ${mode}`, { timeout: scaledMs(5000) }, async () => {
    const server = createServer();
    let peer!: Socket;
    const connected = new Promise<void>(resolve => {
      server.once("connection", socket => { peer = socket; resolve(); });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const socket = createConnection({ host: "127.0.0.1", port: (server.address() as AddressInfo).port });
    await connected;
    const cdp = new CdpSocket(socket);
    try {
      const rejected = assert.rejects(cdp.send("Browser.getVersion"), /cdp closed/);
      if (mode === "remote-end") peer.end();
      else socket.destroy(new Error("fixture transport failure"));
      await cdp.disconnected;
      await rejected;
      assert.equal(cdp.isOpen, false);
      await assert.rejects(cdp.send("Browser.getVersion"), /cdp closed before/);
      cdp.close();
    } finally {
      cdp.close();
      peer.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}

test("an oversized frame after the upgrade closes the CDP socket and rejects the pending command with the decode error", { timeout: scaledMs(5000) }, async () => {
  const peers: Socket[] = [];
  const server = createServer(socket => {
    peers.push(socket);
    let request = "";
    let upgraded = false;
    socket.on("data", chunk => {
      if (upgraded) {
        // Answer the first command with a frame header that claims 2 GiB.
        const header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 127;
        header.writeBigUInt64BE(2n ** 31n, 2);
        socket.write(header);
        return;
      }
      request += chunk.toString("latin1");
      if (!request.includes("\r\n\r\n")) return;
      upgraded = true;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const cdp = await connectCdp((server.address() as AddressInfo).port, "/devtools/browser/oversized");
  try {
    const error = await cdp.send("Browser.getVersion").then(() => assert.fail("the command resolved"), (err: unknown) => err as Error);
    assert.match(error.message, /cdp closed/);
    assert.match((error.cause as Error | undefined)?.message ?? "", /cdp frame too large/);
    await cdp.disconnected;
    assert.equal(cdp.isOpen, false);
  } finally {
    cdp.close();
    for (const peer of peers) peer.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
