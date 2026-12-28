// Every tool end to end on both IMAP layouts: listing, reading, search, drafts, replies, moves, deletes, sending.
// End-to-end: the MCP server runs in-process against a mock IMAP server (hoodiecrow-imap)
// and a capturing SMTP server (smtp-server). Two IMAP layouts are covered:
//   gmail - "/" separator, [Gmail]/... special-use folders, UIDPLUS and MOVE
//   plain - "." separator, INBOX.Drafts/Sent/Trash, no SPECIAL-USE, UIDPLUS or MOVE
import { ImapFlow } from 'imapflow';
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { loginError, withImap } from '../server.js';
import { call, connectMcp, envFor, sendEnv } from './support/mcp.js';
import { LAYOUTS, startImap, startSmtp } from './support/mocks.js';

// The 2.3 live check: every tool reported a refused login as only "Error: Command failed". imapflow's error carries
// authenticationFailed and the server's text; withImap's error names the account and quotes that text, never the
// password.
for (const layout of Object.keys(LAYOUTS)) {
  describe(`${layout} layout: a refused login names the account and the server's reason (2.3 live check)`, () => {
    const PASSWORD = 'wrong-Secret-9';
    const TOOLS = [
      ['list_folders', {}],
      ['list_emails', {}],
      ['search_emails', { subject: 'x' }],
      ['get_email', { uid: 1 }],
      ['get_thread', { uid: 1 }],
      ['list_drafts', {}],
    ];
    const REFUSED = 'Error: Login failed: Login failed: authentication failure';
    const refusedLogin = async (plugins, check) => {
      const imap = await startImap(layout, plugins);
      const mcp = await connectMcp(envFor(imap.address().port, { IMAP_PASSWORD: PASSWORD }));
      try {
        for (const [tool, args] of TOOLS) {
          const res = await call(mcp, tool, args);
          check(res.error, tool);
          assert.ok(!res.error.includes(PASSWORD), `${tool}: no password`);
        }
      } finally {
        await mcp.close();
        await new Promise((resolve) => imap.close(resolve));
      }
    };

    it('every tool says "Login failed: <the server\'s text>"', async () => {
      await refusedLogin([], (error, tool) => assert.equal(error, REFUSED, tool));
    });

    it('a server listing X-GM-EXT-1 adds that Gmail needs an app password', async () => {
      const advice = 'Gmail needs an app password (2-step verification on); see the README';
      await refusedLogin(['X-GM-EXT-1'], (error, tool) => assert.equal(error, `${REFUSED}. ${advice}`, tool));
    });
  });
}

describe('loginError: what a refused login says (2.3 live check)', () => {
  const config = (host, pass = 'pw-Secret') => ({ name: 'work', imap: { host, pass } });
  const refused = (props) => Object.assign(new Error('Command failed'), { authenticationFailed: true, ...props });
  /** The message for a refused login whose server text is `responseText`. */
  const said = (responseText, { host = 'mail.example.com', pass, caps = new Map() } = {}) =>
    loginError(config(host, pass), caps, refused({ responseText })).message;
  const PREFIX = 'Login failed: ';
  const ADVICE = 'Gmail needs an app password (2-step verification on); see the README';

  it('the server\'s response text for the bare "Command failed"; imapflow\'s own message otherwise', () => {
    assert.equal(said('Invalid credentials (Failure)'), `${PREFIX}Invalid credentials (Failure)`);
    const own = Object.assign(new Error('No password configured'), { authenticationFailed: true });
    assert.equal(loginError(config('mail.example.com'), new Map(), own).message, `${PREFIX}No password configured`);
    const bare = loginError({ imap: { host: 'h' } }, new Map(), refused({})).message;
    assert.equal(bare, 'Login failed: the server refused the login');
  });

  it('a Gmail host gets the app-password advice, by name or by X-GM-EXT-1', () => {
    for (const host of ['imap.gmail.com', 'IMAP.Gmail.com ', 'imap.googlemail.com']) {
      assert.equal(said('Invalid credentials (Failure)', { host }), `${PREFIX}Invalid credentials (Failure). ${ADVICE}`, host);
    }
    assert.equal(said('No', { caps: new Map([['X-GM-EXT-1', true]]) }), `${PREFIX}No. ${ADVICE}`);
    assert.doesNotMatch(said('No'), /Gmail/);
  });

  it('a server text that ends a sentence gets the advice without a second period (SWEEP-2.3 review)', () => {
    assert.equal(said('Invalid credentials (Failure).', { host: 'imap.gmail.com' }), `${PREFIX}Invalid credentials (Failure). ${ADVICE}`);
    assert.equal(said('Try again!', { host: 'imap.gmail.com' }), `${PREFIX}Try again! ${ADVICE}`);
  });

  it('an echoed password replaced, one line, at most 300 characters of the server\'s text; any other error unchanged', () => {
    assert.equal(said('bad password pw-Secret\r\nfor\u{202E} you'), `${PREFIX}bad password [password] for you`);
    assert.equal(said('x'.repeat(1000)), `${PREFIX}${'x'.repeat(300)}...`);
    const other = new Error('Connection timed out');
    assert.equal(loginError(config('h'), new Map(), other), other);
  });

  it('the 300 are code points: a character outside the BMP counts once and is never split (SWEEP-2.3 review)', () => {
    const smile = '\u{1F600}';
    assert.equal(said(smile.repeat(400)), `${PREFIX}${smile.repeat(300)}...`);
    assert.equal(said(`${'x'.repeat(299)}${smile}${smile}`), `${PREFIX}${'x'.repeat(299)}${smile}...`);
  });

  // SWEEP-2.3 review: the replacement was exact (case-sensitive) and ran after the text was put on one line, so a
  // password with a run of spaces or a tab, echoed as sent, came back with its spacing collapsed.
  it('the password is replaced in any letter case, as sent or with its spacing put on one line, and only as itself', () => {
    assert.equal(said('bad PW-SECRET and pw-secret'), `${PREFIX}bad [password] and [password]`);
    assert.equal(said('bad a  b\tc x', { pass: 'a  b\tc' }), `${PREFIX}bad [password] x`);
    assert.equal(said('bad a\r\n b c x', { pass: 'a  b\tc' }), `${PREFIX}bad [password] x`);
    assert.equal(said('p.a$s(1) and pXa$s(1)', { pass: 'p.a$s(1)' }), `${PREFIX}[password] and pXa$s(1)`);
  });

  // 2.3 audit, AC6: the forms imapflow itself sends were shown: LOGIN's quoted string, AUTHENTICATE's base64.
  it('the password is replaced as LOGIN quotes it and as AUTHENTICATE PLAIN and LOGIN send it in base64', () => {
    const pass = 'pa"ss\\word';
    assert.equal(said('Invalid arguments: LOGIN "me" "pa\\"ss\\\\word"', { pass }), `${PREFIX}Invalid arguments: LOGIN "me" "[password]"`);
    const plain = Buffer.from('\0u\0hunter2').toString('base64');
    const alone = Buffer.from('hunter2').toString('base64');
    const loginAs = (responseText) => loginError({ name: 'work', imap: { host: 'h', user: 'u', pass: 'hunter2' } }, new Map(), refused({ responseText })).message;
    assert.equal(loginAs(`Invalid response ${plain}`), `${PREFIX}Invalid response [password]`);
    assert.equal(loginAs(`Invalid response ${alone}`), `${PREFIX}Invalid response [password]`);
    // The user's own base64 (AUTHENTICATE LOGIN's first step) is not the password.
    const user = Buffer.from('u').toString('base64');
    assert.equal(loginAs(`Invalid user ${user}`), `${PREFIX}Invalid user ${user}`);
  });

  // SWEEP-2.3 review: withImap's 'error' listener logged the event's message as it was.
  it('the connection error log replaces an echoed password too', async () => {
    const { connect } = ImapFlow.prototype;
    const { error } = console;
    const logged = [];
    ImapFlow.prototype.connect = async function () {
      this.emit('error', new Error('socket said PW-Secret'));
      throw refused({ responseText: 'no' });
    };
    console.error = (line) => logged.push(String(line));
    try {
      const imap = { host: 'mail.example.com', port: 993, secure: true, user: 'u', pass: 'pw-Secret', requireTls: true };
      await assert.rejects(withImap({ name: 'work', imap }, async () => {}), { message: `${PREFIX}no` });
    } finally {
      ImapFlow.prototype.connect = connect;
      console.error = error;
    }
    assert.deepEqual(logged, ['[imap-email-mcp] IMAP connection error: socket said [password]']);
  });

  // The sweep review's N2: the log replaced only the password as sent, not its one-line spelling or encoded forms.
  it('the connection error log replaces the password\'s one-line spelling and base64 too', async () => {
    const { connect } = ImapFlow.prototype;
    const { error } = console;
    const logged = [];
    const pass = 'a  b\tc';
    ImapFlow.prototype.connect = async function () {
      this.emit('error', new Error(`socket said A B C and ${Buffer.from(pass).toString('base64')}`));
      throw refused({ responseText: 'no' });
    };
    console.error = (line) => logged.push(String(line));
    try {
      const imap = { host: 'mail.example.com', port: 993, secure: true, user: 'u', pass, requireTls: true };
      await assert.rejects(withImap({ name: 'work', imap }, async () => {}), { message: `${PREFIX}no` });
    } finally {
      ImapFlow.prototype.connect = connect;
      console.error = error;
    }
    assert.deepEqual(logged, ['[imap-email-mcp] IMAP connection error: socket said [password] and [password]']);
  });
});

describe("what the mail server refuses is named (3.0's audit)", () => {
  const refusedFolder =
    'Error: Could not open the folder "Nope": the mail server refused (the server said "Mailbox does not exist"). Check its name (list_folders has them all)';

  it("a folder that isn't there, in every tool that takes one", async (t) => {
    const imap = await startImap('gmail');
    t.after(() => imap.close());
    const mcp = await connectMcp(envFor(imap.address().port));
    t.after(() => mcp.close());
    const reply = { to: 'a@example.com', subject: 's', body: 'x' };
    for (const [tool, args] of [
      ['list_emails', { folder: 'Nope' }],
      ['get_email', { uid: 1, folder: 'Nope' }],
      ['search_emails', { folder: 'Nope', subject: 'x' }],
      ['get_thread', { uid: 1, folder: 'Nope' }],
      ['mark_email', { uid: 1, folder: 'Nope', seen: true }],
      ['mark_email', { uids: [1, 2], folder: 'Nope', seen: true }],
      ['move_email', { uid: 1, source_folder: 'Nope', target_folder: 'Archive' }],
      ['delete_email', { uid: 1, folder: 'Nope' }],
      ['create_draft', { ...reply, reply_to_uid: 1, reply_to_folder: 'Nope' }],
      ['create_draft', { ...reply, forward_uid: 1, forward_folder: 'Nope' }],
    ]) {
      assert.equal((await call(mcp, tool, args)).error, refusedFolder, `${tool} ${JSON.stringify(args)}`);
    }
  });

  it("a draft and a Sent copy that aren't saved, with the server's reason, or that the mailbox is full", async (t) => {
    let isFull = false;
    let isRefusing = false;
    const refuseSave = (server) => {
      const append = server.getCommandHandler('APPEND');
      server.setCommandHandler('APPEND', (connection, parsed, data, callback) => {
        if (!isRefusing) return append(connection, parsed, data, callback);
        const code = isFull ? [{ type: 'SECTION', section: [{ type: 'ATOM', value: 'OVERQUOTA' }] }] : [];
        const attributes = [...code, { type: 'TEXT', value: 'own words of the server' }];
        connection.send({ tag: parsed.tag, command: 'NO', attributes }, 'REFUSED', parsed, data);
        return callback();
      });
    };
    const imap = await startImap('gmail', [refuseSave]);
    t.after(() => imap.close());
    const smtp = await startSmtp();
    t.after(() => smtp.server.close());
    const mcp = await connectMcp(envFor(imap.address().port, sendEnv(smtp)));
    t.after(() => mcp.close());
    const { drafts, sent } = LAYOUTS.gmail;
    const message = { to: 'a@example.com', subject: 's', body: 'x' };
    const { uid } = await call(mcp, 'create_draft', message);
    isRefusing = true;
    for (const reason of [' (the server said "own words of the server")', ': the mailbox is full']) {
      isFull = reason.startsWith(':');
      const created = await call(mcp, 'create_draft', message);
      assert.equal(created.error, `Error: Server refused to save the draft in "${drafts}"${reason}`);
      assert.equal(
        (await call(mcp, 'update_draft', { uid, body: 'y' })).error,
        `Error: Server refused to save the new draft in "${drafts}"; the old draft is unchanged${reason}`
      );
      const copy = `failed: the mail server refused to save the copy in "${sent}"${reason}`;
      assert.equal((await call(mcp, 'send_email', message)).sent_copy, copy);
    }
  });

  it('a draft that is larger than the server says it takes (APPENDLIMIT)', async (t) => {
    const limit = (server) => server.registerCapability('APPENDLIMIT=1000');
    const imap = await startImap('gmail', [limit]);
    t.after(() => imap.close());
    const mcp = await connectMcp(envFor(imap.address().port));
    t.after(() => mcp.close());
    const { uid } = await call(mcp, 'create_draft', { to: 'a@example.com', subject: 's', body: 'x' });
    assert.equal(
      (await call(mcp, 'update_draft', { uid, body: 'y'.repeat(2000) })).error,
      `Error: Server refused to save the new draft in "${LAYOUTS.gmail.drafts}"; the old draft is unchanged: it is larger than the server takes`
    );
  });
});
