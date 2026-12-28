// A process of its own that marks folders checked, for the tests in which several share one state folder (B66). Started
// with child_process.fork. Its argument is JSON, all of it optional:
//   module   the checkState to use, as a URL (this repository's when not given);
//   stopAt   [name, n]: this process stops, as if suspended, just before its nth call of that node:fs function: it
//            writes "stopped" to its output and does nothing more until the file `goOn` exists;
//   clock    milliseconds added to its Date.now().
// It says "ready", then for each message { dir, folders } marks the folders in turn and answers { marked, errors }: the
// folders whose mark succeeded, and the other marks' messages. It ends when its parent disconnects.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

/** The argument: see above. */

/** A message: the state folder, and the mail folders to mark in it. */

const options = JSON.parse(process.argv[2] ?? '{}');
const { module = '../../src/lib/checkState.js', stopAt, goOn, clock = 0 } = options;

if (clock) {
  const now = Date.now;
  Date.now = () => now() + clock;
}
if (stopAt) {
  const [name, nth] = stopAt;
  // node:fs by name, so that a test can stop at any of its functions.
  const functions = fs;
  const original = functions[name];
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let calls = 0;
  functions[name] = (...args) => {
    calls += 1;
    if (calls === nth) {
      fs.writeSync(1, 'stopped');
      // Bounded: a test that never lets it go on leaves a process that ends by itself.
      for (let i = 0; i < 1500 && !fs.existsSync(goOn); i++) Atomics.wait(wait, 0, 0, 20);
    }
    return original(...args);
  };
  syncBuiltinESMExports();
}

const { markChecked } = await import(module);

process.on('message', async ({ dir, folders }) => {
  const marked = [];
  const errors = [];
  for (const folder of folders) {
    try {
      await markChecked(dir, { account: 'work', server: '0123456789abcdef', folder, uidvalidity: '1', uid: 5 });
      marked.push(folder);
    } catch (err) {
      errors.push(err.message);
    }
  }
  process.send?.({ marked, errors });
});
process.send?.('ready');
