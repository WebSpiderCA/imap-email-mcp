// Test support, loaded with --import before the entry point: once the server runs, a promise that nothing waits for is
// rejected, as by a mistake in this server or a library. The error holds what FATAL_ECHO names in its message, in a field
// as nodemailer's and imapflow's errors have it, and in its cause.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const start = StdioServerTransport.prototype.start;
StdioServerTransport.prototype.start = async function (this: StdioServerTransport): Promise<void> {
	await start.call(this);
	const reply = `the server said ${process.env.FATAL_ECHO}`;
	const lost = Object.assign(new Error(reply, { cause: new Error(reply) }), { response: reply });
	// After the startup line, which is written once this has resolved.
	setTimeout(() => void Promise.reject(lost), 200);
};
