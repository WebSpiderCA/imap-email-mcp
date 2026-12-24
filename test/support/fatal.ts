// Test support, loaded with --import before the entry point: connecting to stdio fails, so index.ts ends as on any fatal
// error. The error's causes hold what FATAL_ECHO names, as a server's reply would, and the last one's cause is the first.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

StdioServerTransport.prototype.start = async (): Promise<void> => {
	// Set by the test: a JSON list of texts.
	const echoes = JSON.parse(process.env.FATAL_ECHO as string) as string[];
	const replies = echoes.map((echo) => new Error(`the server said ${echo}`));
	const fatal = new Error("can't start");
	[fatal, ...replies].forEach((err, i, all) => (err.cause = all[i + 1] ?? fatal));
	throw fatal;
};
