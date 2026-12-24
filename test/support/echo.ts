// Test support: IMAP and SMTP servers that put the login they were sent into what they answer, in every form a client
// sends it in, and the check that none of those forms is in a text.
import assert from "node:assert/strict";
import { type AddressInfo, createServer, type Socket } from "node:net";

/** The login a server is sent, and echoes. */
export type EchoLogin = { user: string; pass: string };

/** An echoing server, listening on `port`. */
export type EchoServer = { port: number; close: () => Promise<unknown> };

/** Where startEchoSmtp's server refuses. */
export type EchoStage = "greeting" | "EHLO" | "AUTH" | "MAIL" | "RCPT" | "DATA" | "message" | "no code" | "STARTTLS";

/** A text in base64. */
const base64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

/** A password as a server can send it back: as it is, quoted as LOGIN has it, and in the base64 of both AUTH kinds. */
const secretForms = ({ user, pass }: EchoLogin): string[] => [
	pass,
	pass.replace(/["\\]/g, "\\$&"),
	base64(pass),
	base64(`\0${user}\0${pass}`),
];

/**
 * Fails when a text has any form of a login's password in it, in any letter case.
 *
 * @param text The text.
 * @param logins The logins.
 * @param what What the text is, for the failure's message.
 */
export function assertNoSecret(text: string, logins: readonly EchoLogin[], what: string): void {
	const lower = text.toLowerCase();
	for (const login of logins)
		for (const form of secretForms(login))
			assert.ok(!lower.includes(form.toLowerCase()), `${what}: a password in ${JSON.stringify(text)}`);
}

/** Listens on a free port with `serve(socket, onLine)`: `onLine(fn)` calls fn with each line the client sends. */
async function listen(
	serve: (socket: Socket, onLine: (fn: (line: string) => void) => void) => void,
): Promise<EchoServer> {
	const server = createServer((socket) => {
		socket.on("error", () => {});
		serve(socket, (onLine) => {
			let left = "";
			socket.on("data", (chunk) => {
				const lines = (left + chunk).split("\r\n");
				// split gives at least one.
				left = lines.pop() as string;
				for (const line of lines) onLine(line);
			});
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	// Listening on TCP, so the address is an AddressInfo.
	return { port: (server.address() as AddressInfo).port, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** What the servers say of `login`: every form of its password, then the lines the client sent to log in. */
const echoOf = (login: EchoLogin, sent: readonly string[]): string =>
	`you said ${[...secretForms(login), ...sent].join(" and ")} there`;

/**
 * Starts an IMAP server that refuses a login, echoing it.
 *
 * @param login The login.
 * @param auth What it offers: "AUTH=PLAIN", "AUTH=LOGIN", or "" for the LOGIN command only.
 * @return A promise of the server; `state.logins` counts the refusals.
 */
export async function startEchoImap(
	login: EchoLogin,
	auth: "AUTH=PLAIN" | "AUTH=LOGIN" | "",
): Promise<EchoServer & { state: { logins: number } }> {
	const state = { logins: 0 };
	const server = await listen((socket, onLine) => {
		const sent: string[] = [];
		let tag: string;
		let steps = 0;
		const refuse = (): void => {
			state.logins++;
			socket.write(`${tag} NO ${echoOf(login, sent)}\r\n`);
		};
		const ask = (): void => {
			if (steps-- > 0) socket.write("+ \r\n");
			else refuse();
		};
		socket.write(`* OK [CAPABILITY IMAP4rev1 ${auth}] ready\r\n`);
		onLine((line) => {
			if (steps >= 0 && sent.length) return void (sent.push(line), ask());
			// Every line an IMAP client sends here is a command.
			const [, id, command, rest = ""] = /^(\S+) (\S+) ?(.*)$/.exec(line) as unknown as [
				string,
				string,
				string,
				string?,
			];
			tag = id;
			if (/^(LOGIN|AUTHENTICATE)$/i.test(command)) {
				sent.push(rest);
				steps = { "AUTH=PLAIN": / /.test(rest) ? 0 : 1, "AUTH=LOGIN": 2, "": 0 }[auth];
				return void ask();
			}
			if (command.toUpperCase() === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1 ${auth}\r\n`);
			socket.write(`${id} OK done\r\n`);
		});
	});
	return { ...server, state };
}

/**
 * Starts an SMTP server that takes a login, then refuses, echoing it.
 *
 * @param login The login.
 * @param auth The AUTH it offers.
 * @param at Where it refuses: "greeting", a command ("EHLO", "AUTH", "MAIL", "RCPT", "DATA"), "message" (once it has it),
 *   or "no code" (an answer to the message that is no SMTP reply). At "STARTTLS" its reply is cut off: it closes the
 *   connection before the line ends.
 * @return A promise of the server.
 */
export function startEchoSmtp(login: EchoLogin, auth: "PLAIN" | "LOGIN", at: EchoStage): Promise<EchoServer> {
	return listen((socket, onLine) => {
		const sent: string[] = [];
		let steps = 0;
		let isData = false;
		const answer = (stage: string, reply: string): boolean => {
			if (stage !== at) return socket.write(`${reply}\r\n`);
			const echo = echoOf(login, sent);
			return socket.write(at === "no code" ? `${echo}\r\n` : `550-${echo}\r\n550 ${echo}\r\n`);
		};
		answer("greeting", "220 ready");
		onLine((line) => {
			if (isData) {
				if (line === ".") answer(at === "no code" ? at : "message", "250 taken");
				isData &&= line !== ".";
				return;
			}
			if (steps) {
				sent.push(line);
				return void (--steps ? socket.write("334 UGFzc3dvcmQ6\r\n") : answer("AUTH", "235 in"));
			}
			// split gives at least one.
			const command = (line.split(" ")[0] as string).toUpperCase();
			if (command === "STARTTLS" && command === at) return void socket.end(`454 ${echoOf(login, sent)}`);
			if (command === "AUTH") {
				sent.push(line);
				if (auth === "PLAIN") return void answer("AUTH", "235 in");
				steps = 2;
				return void socket.write("334 VXNlcm5hbWU6\r\n");
			}
			if (command === "EHLO" || command === "HELO") return void answer("EHLO", `250-test\r\n250 AUTH ${auth}`);
			isData = command === "DATA" && at !== "DATA";
			answer(command, command === "DATA" ? "354 go on" : "250 ok");
		});
	});
}
