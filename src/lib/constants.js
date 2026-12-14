/**
 * IMAP Email MCP Server: the version, the size of a message that may be sent, and nodemailer's content access, shared
 * by several modules.
 *
 * @license MIT
 */

export const VERSION = '2.2.0';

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
 * fetched. Attachments are always bytes already read.
 */
export const NO_CONTENT_ACCESS = { disableFileAccess: true, disableUrlAccess: true };
