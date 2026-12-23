// Asks for the shared password (hidden) and stores only its hash. Restart the app afterwards.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { writePassword } from '../src/auth.js';

const dir = process.env.DATA_DIR ?? join(import.meta.dirname, '../data');
const mute = new Writable({ write: (_c, _e, done) => done() });
const rl = createInterface({ input: process.stdin, output: mute, terminal: process.stdin.isTTY });
process.stdout.write('New shared password (10+ characters, hidden): ');
const password = await rl.question('');
rl.close();
console.log();
if (password.length < 10) { console.error('Too short: use at least 10 characters.'); process.exit(1); }
mkdirSync(dir, { recursive: true, mode: 0o700 });
writePassword(join(dir, 'password.json'), password);
console.log('Password saved. Restart the app if it is running.');
