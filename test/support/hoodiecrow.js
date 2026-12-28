// Test support: hoodiecrow-imap, the mock IMAP server.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Makes a mock IMAP server, not listening yet. */
export const hoodiecrow = require('hoodiecrow-imap');
