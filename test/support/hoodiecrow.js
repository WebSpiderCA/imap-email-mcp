// Test support: hoodiecrow-imap, the mock IMAP server, which has no types of its own: those of what the tests use of it.

import { createRequire } from 'node:module';

/** A message of the storage a server starts with. */

/** A folder of the storage: `{}` is an empty one. */

/** The storage a server starts with: INBOX and the namespaces (`""`, `"INBOX."`), by name. */

/** A stored message of a running server. */

/** A folder of a running server. A test may change it. */

/** An item of a command or a response as the server's parser has it: `{ type: "ATOM", value: "UID" }`. */

/** A response a handler sends. */

/** A command a client sent, parsed. */

/** A client's connection. */

/** Answers a command, given parsed and as sent, and calls `callback` once it is done. */

/** A mock IMAP server. */

/** A plugin of the tests' own: it changes the server as it is made, before the storage is read. */

/** What a server is made with. */

const require = createRequire(import.meta.url);

/** Makes a mock IMAP server, not listening yet. */
export const hoodiecrow = require('hoodiecrow-imap');
