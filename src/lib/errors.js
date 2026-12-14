/**
 * IMAP Email MCP Server: the error classes several modules throw or check, and the certificate advice both clients
 * give.
 *
 * @license MIT
 */

export class InputError extends Error {}

/**
 * Node's codes for a certificate that failed verification. Verification happens only in a TLS handshake, and with
 * IMAP_TLS=false or SMTP_SECURE=false the only handshake is the STARTTLS upgrade, before the password is sent.
 */
export const TLS_CERT_ERROR =
  /^(CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|INVALID_CA$|HOSTNAME_MISMATCH$|ERR_TLS_CERT_ALTNAME_INVALID$)/;

/** The advice after a STARTTLS whose certificate failed verification: the setting for a certificate you trust. */
export const certificateAdvice = (prefix) =>
  `If the server uses a self-signed certificate you trust (a local bridge, say), set ${prefix}_TLS_REJECT_UNAUTHORIZED=false; otherwise check its name and certificate.`;

/** A folder that is no longer the one found at startup (moved, removed, unreadable, or replaced by a link or junction). */
export class FolderChanged extends Error {}

/** The server's part header gave another transfer encoding than its structure: what was decoded can't be trusted. */
export class EncodingMismatch extends Error {}
