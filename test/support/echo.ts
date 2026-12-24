// Test support: IMAP and SMTP servers that put the login they were sent into what they answer, in every form a client
// sends it in, and the check that none of those forms is in a text.
import assert from "node:assert/strict";
import { createServer } from "node:net";

const base64 = (s) => Buffer.from(s, "utf8").toString("base64");

/** A password as a server can send it back: as it is, quoted as LOGIN has it, and in the base64 of both AUTH kinds. */
const secretForms = ({ user, pass }) => [
	pass,
	pass.replace(/["\\]/g, "\\$&"),
	base64(pass),
	base64(`\0${user}\0${pass}`),
];

/** Fails when `text` has any form of a login's password in it, in any letter case. */
export function assertNoSecret(text, logins, what) {
	const lower = text.toLowerCase();
	for (const login of logins)
		for (const form of secretForms(login))
			assert.ok(!lower.includes(form.toLowerCase()), `${what}: a password in ${JSON.stringify(text)}`);
}

/** Listens on a free port with `serve(socket, onLine)`: `onLine(fn)` calls fn with each line the client sends. */
async function listen(serve) {
	const server = createServer((socket) => {
		socket.on("error", () => {});
		serve(socket, (onLine) => {
			let left = "";
			socket.on("data", (chunk) => {
				const lines = (left + chunk).split("\r\n");
				left = lines.pop();
				for (const line of lines) onLine(line);
			});
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** What the servers say of `login`: every form of its password, then the lines the client sent to log in. */
const echoOf = (login, sent) => `you said ${[...secretForms(login), ...sent].join(" and ")} there`;

/**
 * An IMAP server that refuses the login `login`, echoing it. `auth` is what it offers: "AUTH=PLAIN", "AUTH=LOGIN", or ""
 * for the LOGIN command only. `logins` counts the refusals.
 */
export async function startEchoImap(login, auth) {
	const state = { logins: 0 };
	const server = await listen((socket, onLine) => {
		const sent = [];
		let tag;
		let steps = 0;
		const refuse = () => {
			state.logins++;
			socket.write(`${tag} NO ${echoOf(login, sent)}\r\n`);
		};
		const ask = () => (steps-- > 0 ? socket.write("+ \r\n") : refuse());
		socket.write(`* OK [CAPABILITY IMAP4rev1 ${auth}] ready\r\n`);
		onLine((line) => {
			if (steps >= 0 && sent.length) return void (sent.push(line), ask());
			const [, id, command, rest = ""] = /^(\S+) (\S+) ?(.*)$/.exec(line);
			tag = id;
			if (/^(LOGIN|AUTHENTICATE)$/i.test(command)) {
				sent.push(rest);
				steps = { "AUTH=PLAIN": / /.test(rest) ? 0 : 1, "AUTH=LOGIN": 2 }[auth] ?? 0;
				return void ask();
			}
			if (command.toUpperCase() === "CAPABILITY") socket.write(`* CAPABILITY IMAP4rev1 ${auth}\r\n`);
			socket.write(`${id} OK done\r\n`);
		});
	});
	return { ...server, state };
}

/**
 * An SMTP server that takes `login` with AUTH `auth` (PLAIN or LOGIN) and refuses at `at`, echoing it: "greeting", a
 * command ("EHLO", "AUTH", "MAIL", "RCPT", "DATA"), "message" (once it has it), or "no code" (an answer to the message
 * that is no SMTP reply). At "STARTTLS" its reply is cut off: it closes the connection before the line ends.
 */
export function startEchoSmtp(login, auth, at) {
	return listen((socket, onLine) => {
		const sent = [];
		let steps = 0;
		let isData = false;
		const answer = (stage, reply) => {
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
			const command = line.split(" ")[0].toUpperCase();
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
