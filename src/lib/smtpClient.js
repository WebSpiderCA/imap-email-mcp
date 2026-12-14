/**
 * IMAP Email MCP Server: the SMTP transport and sendMessage: STARTTLS required unless turned off, and D13's "unknown
 * whether it was sent" when the connection fails after the server had the message. No tool rules.
 *
 * @license MIT
 */

import nodemailer from 'nodemailer';
import { accountName } from './config.js';
import { NO_CONTENT_ACCESS } from './constants.js';
import { certificateAdvice, serverText, TLS_CERT_ERROR } from './errors.js';

/** STARTTLS is required on a plain-text start (SMTP_SECURE=false) unless SMTP_REQUIRE_TLS=false. */
function smtpRequiresStartTls(config) {
  return !config.smtp.secure && config.smtp.requireTls;
}

function smtpTransport(config) {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    // nodemailer then sends STARTTLS even when EHLO doesn't list it, and fails (ETLS) before AUTH if it doesn't work.
    ...(smtpRequiresStartTls(config) ? { requireTLS: true } : {}),
    auth: { user: config.smtp.user, pass: config.smtp.pass },
    tls: { rejectUnauthorized: config.smtp.rejectUnauthorized },
    // Every message's parts are bytes or text: nothing is read from a path or fetched from a URL.
    ...NO_CONTENT_ACCESS,
  });
}

/** SMTP_REQUIRE_TLS's advice, after a refused STARTTLS. */
const SMTP_TLS_ADVICE = 'Use SMTP_SECURE=true (port 465), or set SMTP_REQUIRE_TLS=false only for a trusted local server.';

/**
 * sendMail, with a failed required STARTTLS reported naming the setting: ETLS (which nodemailer raises only while
 * upgrading, before AUTH and DATA), or the handshake's certificate error, which nodemailer passes on as ESOCKET with
 * the certificate code in originalCode. The server's reply and the library's reason carry no credential. Any other
 * error is passed on as it is.
 */
async function smtpSend(config, transporter, mail) {
  try {
    return await transporter.sendMail(mail);
  } catch (err) {
    // nodemailer reports a socket error during the upgrade as ESOCKET on the connection (command CONN).
    const certificate = err?.code === 'ESOCKET' && err.command === 'CONN' && TLS_CERT_ERROR.test(String(err.originalCode ?? ''));
    if (!smtpRequiresStartTls(config) || (err?.code !== 'ETLS' && !certificate)) throw err;
    const refused = err.code === 'ETLS' && err.command === 'STARTTLS' && typeof err.response === 'string' && err.response !== '';
    throw new Error(
      refused
        ? `The SMTP server did not offer STARTTLS, so neither the password nor the message was sent. ${SMTP_TLS_ADVICE}`
        : `STARTTLS with the SMTP server failed (${err.message}), so neither the password nor the message was sent. ${certificate ? certificateAdvice('SMTP') : SMTP_TLS_ADVICE}`
    );
  }
}

/**
 * The error for an SMTP failure after the message data was handed over (D13): the server may have the message, so
 * a retry may send it twice. `reason` is the library's message (it carries no credential).
 */
const sendUnknown = (reason) =>
  `The SMTP connection failed after the message was handed over (${reason}), so it is unknown whether it was sent. ` +
  'Check the Sent folder (if your provider files sent mail itself) or with a recipient before retrying: a retry may send it twice.';

/**
 * Whether an SMTP error leaves it unknown whether the message was sent: the message data was handed over (nodemailer
 * pipes it only after the server's 354 to DATA) and the server never answered it (a timeout or a dropped connection:
 * no reply code). A reply refusing the message, a failure before DATA, or our own message stream failing (ESTREAM:
 * the data never ended) means it was not sent.
 */
const outcomeUnknown = (err, handedOver) => handedOver && typeof err?.responseCode !== 'number' && err?.code !== 'ESTREAM';

/**
 * A refused SMTP login (nodemailer's EAUTH, before any message data is sent) as `Login failed for account "<name>"
 * (SMTP): <the server's text>`, the text as the IMAP login error gives it (serverText: an echoed password replaced, on
 * one line, at most 300 code points; 2.3 audit, AC2): the server's reply when nodemailer has it, else nodemailer's
 * message (its own "Missing credentials for ..."). nodemailer's message alone ("Invalid login: <the whole reply>") was
 * passed on unbounded, with any password the server echoed.
 */
function smtpLoginError(config, err) {
  const reply = typeof err.response === 'string' && err.response ? err.response : '';
  const text = serverText(reply || err.message || 'the server refused the login', { user: config.smtp?.user, pass: config.smtp?.pass });
  return new Error(`Login failed for account "${accountName(config)}" (SMTP): ${text}`);
}

/**
 * Send `mail` over SMTP (smtpTransport, smtpSend) with file and URL access off, on the transport and on the message.
 * A failure after the message data was handed over is reported as "unknown whether it was sent" (D13), never as a
 * plain error that invites a retry.
 */
export async function sendMessage(config, mail) {
  const transporter = smtpTransport(config);
  // Set when nodemailer starts writing the message: it pipes the message stream only once the server took DATA.
  let handedOver = false;
  transporter.use('stream', (m, done) => {
    const create = m.message.createReadStream.bind(m.message);
    m.message.createReadStream = (...rest) => {
      const stream = create(...rest);
      const pipe = stream.pipe.bind(stream);
      stream.pipe = (dest, options) => {
        handedOver = true;
        return pipe(dest, options);
      };
      return stream;
    };
    done();
  });
  try {
    return await smtpSend(config, transporter, { ...mail, ...NO_CONTENT_ACCESS });
  } catch (err) {
    if (outcomeUnknown(err, handedOver)) throw Object.assign(new Error(sendUnknown(err?.message ?? String(err))), { outcomeUnknown: true });
    if (err?.code === 'EAUTH') throw smtpLoginError(config, err);
    throw err;
  } finally {
    transporter.close();
  }
}
