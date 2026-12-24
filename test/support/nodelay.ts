// Test-only preload (B18, D40): turns off Nagle's algorithm on every TCP socket this process creates, client side
// (imapflow, nodemailer) and server side (hoodiecrow-imap, smtp-server, the tests' own mocks), so a small write on
// loopback is not held back for Linux's delayed ACK. `npm test` loads it with `node --import`; `node --test` passes
// that on to each test file's process. The tests run the MCP server in this process (InMemoryTransport), so its
// imapflow and nodemailer sockets are covered; the code in src/ is not changed (D40).
import diagnosticsChannel from "node:diagnostics_channel";
import net from "node:net";

// A client socket is published when its connect() is called, before it has a handle; Node keeps the setting and
// applies it once connected.
diagnosticsChannel.subscribe("net.client.socket", (message) =>
	(message as { socket: net.Socket }).socket.setNoDelay(true),
);

// A server's accepted sockets: `noDelay` (net.createServer's option) is applied to each before 'connection' is
// emitted, so even a greeting written in the connection handler goes out at once. tls.Server inherits this.
const listen = net.Server.prototype.listen as (...args: unknown[]) => net.Server;
net.Server.prototype.listen = function (this: net.Server & { noDelay?: boolean }, ...args: unknown[]): net.Server {
	this.noDelay = true;
	return listen.apply(this, args);
};
