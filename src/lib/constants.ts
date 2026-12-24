/**
 * IMAP Email MCP Server (Enterprise Fork): the display name, the version, the size of a message that may be sent, and
 * nodemailer's content access, shared by several modules.
 *
 * @license MIT
 */

/**
 * The name people see (D28): the MCP handshake's `title` (server.ts) and the startup line (index.ts). The handshake's
 * `name`, the credential marker (credentials.ts) and the IMAP ID (imapClient.ts) are `imap-email-mcp`, and stay so.
 */
export const DISPLAY_NAME = "IMAP Email MCP Server (Enterprise Fork)";

/**
 * The server's version, as the MCP handshake (server.ts), the IMAP ID (imapClient.ts) and the startup line (index.ts)
 * report it. It is package.json's version, written here so no module reads package.json at runtime; the test "VERSION
 * matches package.json" fails when the two differ.
 */
export const VERSION = "3.0.0";

/** The highest UID IMAP has, 2^32 - 1: RFC 3501's UIDs are 32-bit unsigned numbers. */
export const MAX_UID = 4294967295;

// The size of a message that may be sent, and the share of it that files may take. A message over a limit is refused
// whole before anything is sent or saved, never cut short: send_draft checks the draft's size before sending
// (tools/send.ts), and a message carrying files from outbox/ or a forward's attachments is checked as it is built
// (attachments.ts, compose.ts).

/** The largest message send_draft sends: 25 MiB (26,214,400 bytes), about the limit most providers put on one message. */
export const MAX_SEND_BYTES = 25 * 1024 * 1024;

/** MAX_SEND_BYTES as the descriptions and errors write it. */
export const MAX_SEND_MIB = `${MAX_SEND_BYTES / (1024 * 1024)} MiB`;

/**
 * About the most bytes of files a message of MAX_SEND_BYTES carries once base64-encoded (4 characters per 3 bytes, a
 * line break per 76 characters), less 64 KiB for the headers and text: the real cap the attachments description
 * states (2.1.1, CO7).
 */
export const MAX_ENCODED_FILE_BYTES = Math.floor(((MAX_SEND_BYTES - 64 * 1024) * 3 * 76) / (4 * 78));

/**
 * nodemailer never reads a local file or fetches a URL for any message this server builds or sends: a message part
 * given as { path } or { href } (a body argument that isn't text, say) is an error, never a file read or a URL
 * fetched. Attachments are always bytes already read. It is spread into MailComposer's options (compose.ts,
 * tools/drafts.ts), the SMTP transport's and each sendMail's (smtpClient.ts). `as const` keeps both switches the
 * literal `true`, which each of those nodemailer option types (`boolean | undefined`) takes, and makes the object
 * read-only to the type checker, so no module can turn a switch off through it.
 */
export const NO_CONTENT_ACCESS = { disableFileAccess: true, disableUrlAccess: true } as const;
