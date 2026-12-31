/**
 * IMAP Email MCP Server (Enterprise Fork): mail whose text alone doesn't say what it is (B85): an encrypted email, one that
 * only carries another email, and a mail server's report that an email couldn't be delivered.
 *
 * @license MIT
 */

import type { Attachment, ParsedMail, StructuredHeader } from "mailparser";

import { innerHeaders, type MailText, readMail } from "./mailText.ts";

/** What a message's text needs said about it. Absent for most mail. */
export type TextNotes = {
	/** How the message is encrypted. This server decrypts nothing. */
	encrypted?: "smime" | "pgp";
	/** Why there is no text, or not all of it. */
	no_text?: string;
	/** The text is that of the email this one carries, since it has none of its own. */
	body_from_attached_message?: true;
};

/** What became of an email for one recipient, as the mail server that reports it says (RFC 3464). */
export type DeliveryStatus = { recipient?: string; action?: string; status?: string; diagnostic?: string };

/** The types of an S/MIME message. */
const SMIME_TYPE = /^application\/(?:x-)?pkcs7-mime$/i;

/** The file of an S/MIME message whose type was lost on the way. */
const SMIME_FILE = /^smime\.p7m$/i;

/**
 * The object identifiers that say what an S/MIME message is, as DER writes them: signedData (RFC 5652 5.1), envelopedData
 * (6.1), and authEnvelopedData (RFC 5083 2.1).
 */
const SIGNED_DATA = Buffer.from("06092a864886f70d010702", "hex");
const ENVELOPED_DATA = Buffer.from("06092a864886f70d010703", "hex");
const AUTH_ENVELOPED_DATA = Buffer.from("060b2a864886f70d0109100117", "hex");

/** The most bytes before the end of that identifier: a tag and a length come first. */
const SMIME_START_BYTES = 32;

/** How the text of a PGP message starts (RFC 9580 6.2). */
const PGP_START = /^\s*-----BEGIN PGP MESSAGE-----/;

/** The types of a delivery report's machine-readable part (RFC 3464, and RFC 6533 for addresses outside ASCII). */
const DELIVERY_STATUS = /^message\/(?:global-)?delivery-status$/i;

/** What stands between two groups of a delivery report's fields. */
const GROUP_GAP = /(?:\r?\n){2,}/g;

/** Why a message that is only signed has no text. */
const IN_SIGNATURE = "the text is inside an S/MIME signature, which this server doesn't open";

/** The most recipients of a delivery report that are listed. */
const MAX_REPORTED = 20;

/** The most characters of each of a delivery report's fields. */
const MAX_REPORT_CHARS = 500;

/**
 * Give the type that a header names.
 *
 * @param of The message as mailparser parsed it, or one of its attachments.
 * @return The type in lower case and its parameters; "" for one without that header.
 */
function typeOf(of: Pick<ParsedMail, "headers">): { type: string; params: Record<string, string> } {
	const header = of.headers.get("content-type") as StructuredHeader | undefined;
	return { type: String(header?.value ?? "").toLowerCase(), params: header?.params ?? {} };
}

/**
 * Tell what an S/MIME message is, by its first bytes, or else by what its own header calls it.
 *
 * @param mail The message as mailparser parsed it.
 * @return "encrypted", or "signed" for one whose text is inside its signature; undefined for any other message.
 */
function smimeKind(mail: ParsedMail): "encrypted" | "signed" | undefined {
	const part = mail.attachments.find((a) => SMIME_TYPE.test(a.contentType) || SMIME_FILE.test(a.filename || ""));
	if (!part) return undefined;
	const start = part.content.subarray(0, SMIME_START_BYTES);
	if (start.includes(ENVELOPED_DATA) || start.includes(AUTH_ENVELOPED_DATA)) return "encrypted";
	if (start.includes(SIGNED_DATA)) return "signed";
	const named = typeOf(part).params["smime-type"] ?? "";
	return /enveloped-data$/i.test(named) ? "encrypted" : /^signed-data$/i.test(named) ? "signed" : undefined;
}

/**
 * Tell how a message is encrypted.
 *
 * @param mail The message as mailparser parsed it.
 * @param text Its text.
 * @return The kind; undefined for a message that isn't encrypted, or that has a readable text beside an encrypted file.
 */
function encryptionOf(mail: ParsedMail, text: string): TextNotes["encrypted"] {
	const isBlank = !text.trim();
	const hasPgpPart = mail.attachments.some((a) => a.contentType === "application/pgp-encrypted");
	if (typeOf(mail).type === "multipart/encrypted" || (hasPgpPart && isBlank)) return "pgp";
	if (PGP_START.test(text)) return "pgp";
	return isBlank && smimeKind(mail) === "encrypted" ? "smime" : undefined;
}

/**
 * Read the email that a message carries, for one that has no text of its own.
 *
 * @param attached The attached email.
 * @return A promise of its text below its From, Subject, Date and addresses, and why there is no more. It is read as any other
 *   message, but an email that it carries itself isn't read.
 */
async function attachedText(attached: Attachment): Promise<{ text: string; notes: TextNotes }> {
	const inner = await readMail(attached.content);
	const encrypted = encryptionOf(inner.mail, inner.text);
	const isInSignature = !encrypted && !inner.text.trim() && smimeKind(inner.mail) === "signed";
	return {
		text: `${innerHeaders(inner.mail.headers).trim()}\n\n${inner.text}`,
		notes: {
			body_from_attached_message: true,
			...(encrypted ? { encrypted } : {}),
			...(isInSignature ? { no_text: `the attached email: ${IN_SIGNATURE}` } : {}),
			...(inner.htmlSkipped ? { no_text: `the attached email's HTML is left out: ${inner.htmlSkipped}` } : {}),
		},
	};
}

/**
 * Give the text that a reader of a message needs, and what must be said about it. For most mail that is its own text and
 * nothing more. A message without any text that carries an email (forwarded as an attachment) gets that email's: the first, if it
 * carries more.
 *
 * @param read The message as readMail read it.
 * @return A promise of the text and the notes. An attached email that can't be read leaves the text as it is, and a note says so.
 */
export async function textToShow({ mail, text, htmlSkipped }: MailText): Promise<{ text: string; notes: TextNotes }> {
	const encrypted = encryptionOf(mail, text);
	if (encrypted) return { text, notes: { encrypted } };
	if (text.trim() || htmlSkipped) return { text, notes: {} };
	if (smimeKind(mail) === "signed") return { text, notes: { no_text: IN_SIGNATURE } };
	const attached = mail.attachments.find((a) => a.contentType === "message/rfc822");
	if (!attached?.content.length) return { text, notes: {} };
	try {
		return await attachedText(attached);
	} catch {
		// Such as one with too many parts. The message itself was read, and its attachments are listed.
		return { text, notes: { no_text: "the attached email can't be read" } };
	}
}

/**
 * Read one group of a delivery report's fields.
 *
 * @param group The lines, between two blank ones.
 * @return The recipient, and what is said of it; undefined for a group without a recipient, such as the first.
 */
function reportedRecipient(group: string): DeliveryStatus | undefined {
	const lines = group.replace(/\r?\n(?=[ \t])/g, "").split(/\r?\n/);
	/** Gives a field's value, without the type before it (`rfc822; ann@example.com`) for the fields that have one. */
	const field = (name: string, isTyped = false): string | undefined => {
		const line = lines.find((l) => l.toLowerCase().startsWith(`${name}:`));
		const value = line?.slice(name.length + 1).trim();
		return (isTyped ? value?.slice(value.indexOf(";") + 1).trim() : value)?.slice(0, MAX_REPORT_CHARS) || undefined;
	};
	const recipient = field("final-recipient", true) ?? field("original-recipient", true);
	if (recipient === undefined) return undefined;
	const action = field("action")?.toLowerCase();
	const status = field("status");
	const diagnostic = field("diagnostic-code", true);
	return {
		recipient,
		...(action ? { action } : {}),
		...(status ? { status } : {}),
		...(diagnostic ? { diagnostic } : {}),
	};
}

/**
 * Give what a delivery report says of each recipient. Anyone can write such a report: it is a message like any other.
 *
 * @param read The message as readMail read it.
 * @return The first MAX_REPORTED recipients, in the report's order; [] for a message that is no such report.
 */
export function deliveryStatus({ mail, reports }: Pick<MailText, "mail" | "reports">): DeliveryStatus[] {
	const { type, params } = typeOf(mail);
	if (type !== "multipart/report" || !/^(?:global-)?delivery-status$/i.test(params["report-type"] ?? "delivery-status"))
		return [];
	const attached = mail.attachments.filter((a) => DELIVERY_STATUS.test(a.contentType)).map((a) => a.content.toString());
	const found: DeliveryStatus[] = [];
	for (const report of [...reports, ...attached]) {
		// Group by group, since a report can name hundreds of thousands of recipients.
		for (let start = 0; start < report.length && found.length < MAX_REPORTED; start = GROUP_GAP.lastIndex) {
			GROUP_GAP.lastIndex = start;
			const gap = GROUP_GAP.exec(report);
			const entry = reportedRecipient(report.slice(start, gap?.index));
			if (entry) found.push(entry);
			if (!gap) break;
		}
	}
	return found;
}
