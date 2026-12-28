/**
 * IMAP Email MCP Server: the mail server's own words when it refuses an IMAP command (B101). imapflow words every
 * refusal only as "Command failed", and for some commands gives just false, so the words are taken where each command
 * ends.
 *
 * @license MIT
 */

import { getErrorField, getErrorMessage, ImapError, serverText } from './errors.js';

/** Each connection's last refusal of a command: what it said (serverSaid's text), and whether it only asks to wait; by command. None once an operation starts. */
const refusals = new WeakMap();

/** What each refused command's own error said, so that an error is never given another one's words. */
const refusedErrors = new WeakMap();

/**
 * imapflow's operations that give a refusal as just false. Some give false without sending anything, such as a flag that the
 * folder doesn't take, so each starts without the words of an earlier one. messageDelete is messageFlagsAdd and then EXPUNGE.
 */
const OPERATIONS = ['messageCopy', 'messageDelete', 'messageFlagsAdd', 'messageFlagsRemove', 'search'];

/** A command's name without "UID", in upper case. */
const commandName = (command) => command.toUpperCase().replace(/^UID /, '');

/** Whether an error is the mail server's NO or BAD to a command. */
function hasNoAnswer(err) {
  const status = getErrorField(err, 'responseStatus');
  return status === 'NO' || status === 'BAD';
}

/** Whether the server only asks to wait: Microsoft 365 answers BAD when an account sends commands too fast. */
export const isThrottled = (err) => getErrorField(err, 'code') === 'ETHROTTLE';

/**
 * Whether an error is the mail server's NO or BAD to a command, and not a lost connection, a timeout or a request to wait.
 *
 * @param err The error, as caught.
 * @return True for a refusal.
 */
export function isRefusal(err) {
  return hasNoAnswer(err) && !isThrottled(err);
}

/**
 * What the server said with an error, for the text of another.
 *
 * @param err The error, as caught.
 * @param secret The account's user and password, which are replaced.
 * @return ` (the server said "<text>")`, on one line, a double quote in it made single; "" when it gave no reason.
 */
function quotedWords(err, secret) {
  const text = getErrorField(err, 'responseText');
  const words = typeof text === 'string' ? serverText(text, secret).replaceAll('"', "'") : '';
  return words ? ` (the server said "${words}")` : '';
}

/**
 * The error of a server that asks to wait. A result of something that is done gives it without the advice (messageWithoutAdvice).
 *
 * @param words What the server said: ` (the server said "<text>")`, or "".
 * @param undone What wasn't done for it, such as `UID 5 was not moved`; "" (the default) says nothing of it.
 * @param err The error to word; a new one unless it is given.
 * @param step What it asks to wait before: a `command`, or the `login`.
 * @return The error.
 */
function waitError(words, undone = '', err = new ImapError(''), step = 'command') {
  const message = `The mail server asks to wait before the next ${step}${words}`;
  refusedErrors.set(err, { words, message });
  err.message = `${message}${undone && `, so ${undone}`}: try again in a few minutes`;
  return err;
}

/**
 * What an error says after a NO to a FETCH: Gmail refuses the whole read when another program moves or deletes one of the
 * emails at that moment. It speaks only of reading.
 */
const READ_AGAIN = '. If an email was moved or deleted at that moment, reading again works';

/**
 * Keep the mail server's words of each command that it refuses on this connection, for serverSaid, and put them in the
 * error in place of imapflow's "Command failed". The words are the server's text on one line, with the password replaced
 * and at most 300 characters (serverText), a double quote made single so that they end where the quote does.
 *
 * @param client The client, once logged in: a refused login is worded by loginError.
 * @param secret The account's user and password.
 */
export function nameRefusals(client, secret) {
  const connection = client;
  const said = new Map();
  refusals.set(client, said);
  for (const name of OPERATIONS) {
    const operation = client[name].bind(client);
    Object.assign(client, {
      /**
       * Runs the operation as imapflow does, without the words of an earlier one.
       *
       * @param args imapflow's arguments, passed on as they are.
       * @return imapflow's own promise.
       */
      [name]: (...args) => {
        said.clear();
        return operation(...args);
      },
    });
  }
  const exec = connection.exec.bind(connection);
  /**
   * Runs a command as imapflow does; only the error's message is changed, before anyone reads it.
   *
   * @param command The command, such as `UID FETCH`.
   * @param rest imapflow's other arguments, passed on as they are.
   * @return imapflow's own promise.
   */
  connection.exec = (command, ...rest) => {
    const name = commandName(command);
    said.delete(name);
    const result = exec(command, ...rest);
    result.catch((err) => {
      if (!hasNoAnswer(err)) return;
      const quoted = quotedWords(err, secret);
      said.set(name, { words: quoted, isWait: isThrottled(err) });
      if (!(err instanceof Error)) return;
      if (isThrottled(err)) {
        waitError(quoted, '', err);
        return;
      }
      const isRead = name === 'FETCH';
      const message = `The mail server refused ${isRead ? 'to give the emails asked for' : `the command ${name}`}${quoted}`;
      refusedErrors.set(err, { words: quoted, message });
      err.message = isRead && getErrorField(err, 'responseStatus') === 'NO' ? message + READ_AGAIN : message;
    });
    return result;
  };
}

/**
 * What the mail server said when it last refused a command on this connection, for a refusal that imapflow gives as just
 * false. It follows the words that say who refused what: `The server refused to search "INBOX"` and then this.
 *
 * @param client The connection's client.
 * @param command The command that was refused just now.
 * @return ` (the server said "<text>")`, with a space before it; "" when the server gave no reason, or didn't refuse.
 */
export const serverSaid = (client, command) => refusals.get(client)?.get(command)?.words ?? '';

/**
 * Whether the mail server refused a command of the operation that ran just now, with or without words.
 *
 * @param client The connection's client.
 * @param command The one to look for, such as EXPUNGE after a messageDelete that gave false.
 * @return True when it was refused; false when it went well, wasn't sent, or got no answer (a lost connection).
 */
export const wasRefused = (client, command) => refusals.get(client)?.has(command) ?? false;

/**
 * The error for a login that the server only asked to wait before.
 *
 * @param err The login's error (isThrottled).
 * @param secret The account's user and password.
 * @return The error, `err` its cause.
 */
export function loginWaitError(err, secret) {
  return waitError(quotedWords(err, secret), '', new ImapError('', { cause: err }), 'login');
}

/**
 * The error for an operation that imapflow gives as refused (just false) where the server only asked to wait.
 *
 * @param client The connection's client.
 * @param command The command that failed just now.
 * @param undone What wasn't done for it, for the message.
 * @return The error; null when the server refused the command, or didn't answer it.
 */
export function askedToWait(client, command, undone) {
  const refusal = refusals.get(client)?.get(command);
  return refusal?.isWait ? waitError(refusal.words, undone) : null;
}

/** What is known of a refusal by its error, or by the error that is its cause (openFolder's and saveMessage's). */
const refusalOf = (err) =>
  [err, getErrorField(err, 'cause')]
    .map((one) => (one instanceof Error ? refusedErrors.get(one) : undefined))
    .find((refusal) => refusal !== undefined);

/**
 * What the mail server said with this very error, when a command was refused.
 *
 * @param err The error, as caught, or one that has it as its cause.
 * @return serverSaid's text; "" when the server gave no reason, or the error isn't a refusal.
 */
export const refusalWords = (err) => refusalOf(err)?.words ?? '';

/**
 * An error's message for a result of something that is done, such as a sent email: without the advice to read again, which
 * could be taken for advice to send it again.
 *
 * @param err The error, as caught.
 * @return The message, as getErrorMessage gives it but for that advice; a fixed text when it can't be made text. It never
 *   throws.
 */
export function messageWithoutAdvice(err) {
  try {
    return `${(err instanceof Error ? refusedErrors.get(err)?.message : undefined) ?? getErrorMessage(err)}`;
  } catch {
    // Its `message`, or the value itself, can't be made text (an object without a prototype).
    return 'an error without a readable message';
  }
}

/**
 * Put the mail server's words in a text, before what follows in brackets, such as its advice.
 *
 * @param text The text, such as `still in Drafts: … (do not retry)`.
 * @param words serverSaid's or refusalWords' text.
 * @return The text with the words before its first bracket, or at its end when it has none.
 */
export function withWords(text, words) {
  const advice = text.indexOf(' (');
  return advice < 0 ? `${text}${words}` : `${text.slice(0, advice)}${words}${text.slice(advice)}`;
}
