import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';

const DAYS = 60;
const TRIES = 5;
const LOCK_MS = 15 * 60_000;

/** Also makes a new signing secret, so changing the password signs everyone out. */
export function writePassword(file, password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  writeFileSync(file, JSON.stringify({ salt, hash, secret: randomBytes(32).toString('hex') }), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function openAuth(file) {
  const { salt, hash, secret } = JSON.parse(readFileSync(file, 'utf8'));
  const fails = new Map();
  const sign = (s) => createHmac('sha256', secret).update(s).digest('hex');
  const same = (x, y) => x.length === y.length && timingSafeEqual(Buffer.from(x), Buffer.from(y));

  return {
    maxAge: DAYS * 86400,
    issue: () => { const exp = String(Date.now() + DAYS * 86400_000); return `${exp}.${sign(exp)}`; },
    valid: (token = '') => {
      const [exp, sig = ''] = token.split('.');
      return same(sig, sign(exp)) && Number(exp) > Date.now();
    },
    /** 'ok', 'wrong' or 'locked' (five wrong tries from one address in 15 minutes). */
    login: (password, ip) => {
      const now = Date.now();
      for (const [k, f] of fails) if (f.until < now) fails.delete(k);
      const f = fails.get(ip) ?? { n: 0, until: 0 };
      if (f.n >= TRIES) return 'locked';
      if (same(scryptSync(password, salt, 64).toString('hex'), hash)) { fails.delete(ip); return 'ok'; }
      fails.set(ip, { n: f.n + 1, until: now + LOCK_MS });
      return 'wrong';
    },
  };
}
