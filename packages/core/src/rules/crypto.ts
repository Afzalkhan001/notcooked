// Encryption that was fine once and is not any more: old SSL/TLS versions, retired ciphers and hashes, short keys,
// weak certificates. Each limit comes from a published standard, named next to it.
//   TLS 1.0/1.1: RFC 8996. SSLv3: RFC 7568. RC4: RFC 7465. 3DES: NIST SP 800-131A Rev. 2. SHA-1: NIST, December 2022.
//   RSA keys under 2048 bits: NIST SP 800-131A Rev. 2. PBKDF2: OWASP Password Storage Cheat Sheet.
//   RSA and elliptic curves after 2030/2035: NIST IR 8547 (October 2026).
import { X509Certificate } from 'node:crypto';
import { lineAt, maskComments, splitArgs } from '../code.js';
import type { ProjectGraph } from '../graph.js';
import type { Finding, Severity } from '../types.js';
import { isTestFile } from '../util.js';
import { callsTo, inString } from './injection.js';
import { finding, type Rule } from './rule.js';
import { flowOf, type Unit } from './taint.js';

/** Adds a finding unless the rule already reported that line. */
function reporter(rule: Rule, out: Finding[]) {
  return (file: string, line: number, message: string, fix: string, severity?: Severity) => {
    if (!out.some((o) => o.file === file && o.line === line)) out.push(finding(rule, file, line, message, fix, severity));
  };
}

/** Blanks `#` comments. Server config files have no other kind. */
const maskHash = (text: string) => text.replace(/(^|\s)#[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));

/** A number written in place, or the constant it names in the same file. */
function numberOf(fileText: string, expr: string | undefined): number | undefined {
  const e = expr?.trim().replace(/_/g, '');
  if (!e) return undefined;
  if (/^\d+$/.test(e)) return Number(e);
  const power = /^(?:2\*\*(\d+)|1<<(\d+))$/.exec(e.replace(/\s/g, ''));
  if (power) return 2 ** Number(power[1] ?? power[2]);
  const name = expr!.trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return undefined;
  const def = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$&')}\\s*(?::\\s*\\w+\\s*)?=\\s*([\\d_]+)\\s*(?:[;,\\n)]|$)`).exec(fileText)?.[1];
  return def ? Number(def.replace(/_/g, '')) : undefined;
}

// ---------------------------------------------------------------------------
// old-tls
// ---------------------------------------------------------------------------

/** Cipher lists name what is allowed; `!RC4` and `-RC4` remove it. */
const OLD_CIPHER = /(?:^|[:\s,+])((?:[A-Z0-9]+-)*(?:RC4|DES|3DES|NULL|aNULL|eNULL|EXPORT|EXP|MD5|ADH|LOW|SSLv2|SSLv3)(?:-[A-Z0-9]+)*)(?=$|[:\s,+])/;
const oldCipher = (list: string) => OLD_CIPHER.exec(list.replace(/(^|[:\s,+])[!-][\w+-]+/g, '$1'))?.[1];

const TLS_FIX = 'Allow only TLS 1.2 and 1.3. Every current browser and client supports them.';
const versionName = (s: string) => {
  const v = /ssl/i.test(s) && !/tls/i.test(s) ? 'SSL' : 'TLS';
  if (v === 'SSL') return `SSL ${/2/.test(s) ? '2.0' : '3.0'}`;
  return `TLS ${/1[._]1/.test(s) ? '1.1' : '1.0'}`;
};
const RETIRED = 'which was retired in 2021 (RFC 8996) because its handshake relies on SHA-1';

/** Settings in server, proxy and cloud config. Group 1 is the value. */
const CONFIG_PATTERNS: Array<{ files: RegExp; re: RegExp; old: (value: string) => string | undefined }> = [
  { files: /nginx|\.conf(?:\.\w+)?$|(?:^|\/)sites-(?:available|enabled)\//i, re: /\bssl_protocols\s+([^;]+);/g, old: (v) => /\bSSLv[23]\b|\bTLSv1(?:\.1)?(?![.\d])/.exec(v)?.[0] },
  { files: /\.conf(?:\.\w+)?$|(?:^|\/)\.htaccess$|apache|httpd/i, re: /^[ \t]*SSLProtocol\s+([^\n]+)/gm, old: apacheProtocol },
  { files: /haproxy|\.cfg$/i, re: /\b(ssl-min-ver\s+(?:SSLv3|TLSv1\.[01])\b|force-(?:sslv3|tlsv1[01])\b)/g, old: (v) => /SSLv3|TLSv1\.[01]|sslv3|tlsv1[01]/.exec(v)?.[0].replace(/v1([01])$/, 'v1.$1') },
  { files: /(?:^|\/)Caddyfile|\.caddy$/, re: /^[ \t]*protocols\s+(tls1\.[01])\b/gm, old: (v) => v },
  { files: /openssl[\w.-]*\.cnf$|\.cnf$/i, re: /\bMinProtocol\s*=\s*(SSLv3|TLSv1(?:\.1)?)(?![.\d])/g, old: (v) => v },
  { files: /postgresql\.conf/i, re: /\bssl_min_protocol_version\s*=\s*'?(TLSv1(?:\.1)?)(?![.\d])/g, old: (v) => v },
  // Terraform, CloudFormation, Bicep, Pulumi YAML
  { files: /\.(?:tf|tfvars|ya?ml|json|bicep)$/, re: /\b(?:minimum_protocol_version|MinimumProtocolVersion|min_tls_version|minimum_tls_version|minTlsVersion|minimumTlsVersion|security_policy)["']?\s*[:=]\s*["']?(SSLv3|TLSv1(?:_2016|\.1_2016)?|TLS_?1_[01]|1\.[01])(?![.\d_])/g, old: (v) => (/^1\./.test(v) ? `TLSv${v}` : v) },
  { files: /\.(?:tf|tfvars|ya?ml|json)$/, re: /\b(?:ssl_policy|SslPolicy)["']?\s*[:=]\s*["']?(ELBSecurityPolicy-(?:2016-08|TLS-1-[01]-2017-01|FS-2018-06|TLS13-1-[01]-2021-06))\b/g, old: (v) => v },
];

function apacheProtocol(value: string): string | undefined {
  const on = new Set<string>();
  const every = ['SSLv3', 'TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
  for (const token of value.trim().split(/\s+/)) {
    const name = token.replace(/^[+-]/, '');
    const list = /^all$/i.test(name) ? every : every.filter((p) => p.toLowerCase() === name.toLowerCase());
    if (token.startsWith('-')) for (const p of list) on.delete(p);
    else for (const p of list) on.add(p);
  }
  return ['SSLv3', 'TLSv1', 'TLSv1.1'].find((p) => on.has(p));
}

const LOCAL_HOST = /@(?:localhost|127\.0\.0\.1|\[::1\]|db|postgres|postgresql|database|mysql|host\.docker\.internal)(?=[:/?]|$)/i;

export const oldTls: Rule = {
  id: 'old-tls',
  family: 'security',
  severity: 'high',
  title: 'Old SSL or TLS version, or an unencrypted database connection',
  description: 'SSL 3.0, TLS 1.0 and TLS 1.1 are retired, and RC4, DES and export ciphers can be broken. A server that still accepts them can be talked down to them.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = reporter(this, out);
    const flow = flowOf(graph);
    const version = (file: string, line: number, name: string) => {
      if (/^ELBSecurityPolicy/.test(name)) return add(file, line, `The load balancer policy ${name} still accepts TLS 1.0 or 1.1, which were retired in 2021 (RFC 8996).`, 'Use a policy that starts at TLS 1.2, such as ELBSecurityPolicy-TLS13-1-2-2021-06.');
      const v = versionName(name);
      add(file, line, v.startsWith('SSL') ? `${v} is allowed. It is broken and has been forbidden since 2015 (RFC 7568).` : `${v} is allowed, ${RETIRED}.`, TLS_FIX);
    };
    const cipher = (file: string, line: number, list: string) => {
      const bad = oldCipher(list);
      if (bad) add(file, line, `The cipher list allows ${bad}, which is broken or gives no protection at all.`, 'Remove the custom list and use the defaults, or allow only AES-GCM and ChaCha20-Poly1305 suites with ECDHE.');
    };

    for (const u of flow.units) {
      if (!/TLS|SSL|tls|ssl|cipher/.test(u.text)) continue;
      const at = (i: number) => flow.line(u, i);
      if (u.lang === 'js') {
        for (const m of u.text.matchAll(/\b(?:minVersion|maxVersion|DEFAULT_MIN_VERSION|DEFAULT_MAX_VERSION)['"]?\s*[:=]\s*['"](SSLv3|TLSv1(?:\.1)?)['"]/g)) version(u.file, at(m.index), m[1]!);
        for (const m of u.text.matchAll(/\bsecureProtocol['"]?\s*[:=]\s*['"]((?:SSLv[23]|TLSv1(?:_1)?)(?:_client|_server)?_method)['"]/g)) version(u.file, at(m.index), m[1]!.replace(/_(?:client|server)?_?method$/, ''));
        for (const m of u.text.matchAll(/\bciphers['"]?\s*[:=]\s*['"`]([^'"`]+)['"`]/g)) cipher(u.file, at(m.index), m[1]!);
      } else {
        for (const m of u.text.matchAll(/\bPROTOCOL_(SSLv[23]|TLSv1(?:_1)?)(?![\w])/g)) if (!inString(u.text, m.index)) version(u.file, at(m.index), m[1]!);
        for (const m of u.text.matchAll(/\b(?:minimum|maximum)_version\s*=\s*(?:ssl\s*\.\s*)?TLSVersion\s*\.\s*(SSLv3|TLSv1(?:_1)?)(?!\w)/g)) version(u.file, at(m.index), m[1]!);
        for (const m of u.text.matchAll(/\bset_ciphers\s*\(\s*["']([^"']+)["']/g)) cipher(u.file, at(m.index), m[1]!);
      }
    }

    for (const [rel, f] of graph.files) {
      if (f.lang === 'env' && !f.ignored) {
        for (const d of f.facts.envDefs) {
          if (/--tls-min-v1\.[01]\b/.test(d.value)) version(rel, d.line, `TLSv${/v(1\.[01])/.exec(d.value)![1]}`);
          if (/^(?:postgres(?:ql)?|mysql):\/\//.test(d.value) && /[?&]ssl-?mode=disable\b/i.test(d.value) && !LOCAL_HOST.test(d.value)) add(rel, d.line, `${d.name} turns encryption off for the database connection (sslmode=disable), so passwords and rows cross the network as plain text.`, 'Use sslmode=verify-full with the provider’s certificate, or at least sslmode=require.');
        }
        continue;
      }
      if (isTestFile(rel) || f.size > 300_000 || ['ts', 'tsx', 'js', 'py', 'sql'].includes(f.lang)) continue;
      const patterns = CONFIG_PATTERNS.filter((p) => p.files.test(rel));
      const image = /(^|\/)(?:Dockerfile[\w.-]*|package\.json)$/.test(rel);
      if (!patterns.length && !image) continue;
      const text = f.lang === 'json' ? graph.read(rel) : maskHash(graph.read(rel));
      for (const p of patterns)
        for (const m of text.matchAll(p.re)) {
          const old = p.old(m[1]!);
          if (old) version(rel, lineAt(text, m.index + m[0].search(/\S/)), old);
        }
      if (patterns.length) for (const m of text.matchAll(/\b(?:ssl_ciphers|SSLCipherSuite|ssl-default-bind-ciphers)\s+["']?([^"';\n]+)/g)) cipher(rel, lineAt(text, m.index), m[1]!);
      for (const m of text.matchAll(/--tls-min-v(1\.[01])\b/g)) version(rel, lineAt(text, m.index), `TLSv${m[1]}`);
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// old-crypto
// ---------------------------------------------------------------------------

const SMALL_CURVE = /['"`](?:secp1(?:12|28|60|92)\w+|sect1\d\d\w+|prime192v\d|P-?192|brainpoolP(?:160|192)\w*)['"`]|\bec\s*\.\s*(SECP192R1|SECT163\w+)\b/;

export const oldCrypto: Rule = {
  id: 'old-crypto',
  family: 'security',
  severity: 'high',
  title: 'Retired encryption, short key or weak certificate',
  description: 'Triple DES, SHA-1 signatures, RSA keys under 2048 bits and repeated IVs are no longer safe, and standards bodies have withdrawn them.',
  run({ graph }) {
    const out: Finding[] = [];
    const add = reporter(this, out);
    const flow = flowOf(graph);
    const RSA_FIX = 'Create a new key of at least 3072 bits, or use Ed25519 for signatures, and replace the old key everywhere it is trusted.';
    const CIPHER_FIX = 'Encrypt with AES-256-GCM and a new random 12-byte IV for each message. Keep the old cipher only to read old data while you re-encrypt it.';

    for (const u of flow.units) {
      if (!/crypt|cipher|hash|sign|rsa|key|DES|\biv\b|hmac/i.test(u.text)) continue;
      const whole = flow.text(u.file);
      const at = (i: number) => flow.line(u, i);
      const each = (re: RegExp, fn: (m: RegExpMatchArray & { index: number }) => void) => {
        for (const m of u.text.matchAll(re)) if (!inString(u.text, m.index)) fn(m as RegExpMatchArray & { index: number });
      };
      const shortRsa = (i: number, bits: number | undefined) => {
        if (bits && bits < 2048) add(u.file, at(i), `This makes an RSA key of ${bits} bits. NIST no longer allows new keys under 2048 bits.`, RSA_FIX);
      };

      if (u.lang === 'js') {
        each(/\bmodulusLength\s*:\s*([\w$]+)/g, (m) => shortRsa(m.index, numberOf(whole, m[1])));
        each(/\bnew\s+(?:NodeRSA|JSEncrypt)\s*\(\s*\{\s*(?:b|default_key_size)\s*:\s*['"]?(\w+)/g, (m) => shortRsa(m.index, numberOf(whole, m[1])));
        each(/\b(?:rsa|pki\s*\.\s*rsa)\s*\.\s*generateKeyPair\w*\s*\(\s*(?:\{\s*bits\s*:\s*)?(\d+)/g, (m) => shortRsa(m.index, Number(m[1])));
        each(/\bcreate(Sign|Verify)\s*\(\s*['"`]((?:RSA-|DSA-|ecdsa-with-)?(?:SHA-?1|MD5))['"`]/gi, (m) =>
          add(u.file, at(m.index), `${m[1]!.toLowerCase() === 'sign' ? 'Signatures are made' : 'Signatures are accepted'} with ${m[2]!.replace(/^.*-(?=SHA|MD5)/i, '').toUpperCase()}, where two different messages can be given the same signature.`, 'Sign with SHA-256 or Ed25519.', m[1]!.toLowerCase() === 'sign' ? undefined : 'medium'),
        );
        each(/\bcreateHmac\s*\(\s*['"`]md5['"`]/gi, (m) => add(u.file, at(m.index), 'This check uses HMAC with MD5, which current standards no longer accept.', 'Use HMAC with SHA-256.', 'medium'));
        each(/\bCryptoJS\s*\.\s*(DES|TripleDES|RC4|RC4Drop|Rabbit|RabbitLegacy)\s*\.\s*(?:encrypt|decrypt)\s*\(/g, (m) => add(u.file, at(m.index), `${m[1]} is a retired cipher.`, CIPHER_FIX, /decrypt/.test(m[0]) ? 'medium' : undefined));
        for (const c of callsTo(flow, u, /\bcreateCipheriv\s*\(/g)) {
          const iv = splitArgs(c.args)[2]?.trim() ?? '';
          // The IV itself, or the variable that holds it.
          const value = /^[A-Za-z_$][\w$]*$/.test(iv) ? (new RegExp(`(?<![\\w$.])${iv.replace(/\$/g, '\\$&')}\\s*(?::\\s*\\w+\\s*)?=\\s*([^;\\n]+)`).exec(whole)?.[1] ?? '') : iv;
          if (/^Buffer\s*\.\s*alloc\s*\(\s*\d+\s*(?:,\s*0\s*)?\)|^new\s+Uint8Array\s*\(\s*\d+\s*\)$|^['"`][^'"`$]{8,}['"`]$|^Buffer\s*\.\s*from\s*\(\s*['"`][^'"`$]+['"`]/.test(value.trim())) add(u.file, c.line, 'The same IV is used for every message. With AES-GCM this can expose the key that protects against tampering; with CBC equal messages look equal.', 'Make a new IV each time with `crypto.randomBytes(12)` and store it next to the encrypted text.');
        }
        for (const c of callsTo(flow, u, /\b(?:publicEncrypt|privateDecrypt)\s*\(/g)) if (/RSA_(?:PKCS1|NO)_PADDING\b/.test(c.args)) add(u.file, c.line, 'RSA encryption with the old PKCS#1 v1.5 padding can be undone by someone who can send many guesses (the Bleichenbacher attack).', 'Use `crypto.constants.RSA_PKCS1_OAEP_PADDING` with `oaepHash: "sha256"`.');
        for (const c of callsTo(flow, u, /\bpbkdf2(?:Sync)?\s*\(/g)) slow(u, c.line, numberOf(whole, splitArgs(c.args)[2]));
        each(/\bcreateDiffieHellman\s*\(\s*(\d+)\s*[,)]|\b(?:getDiffieHellman|createDiffieHellmanGroup)\s*\(\s*['"]modp([125])['"]/g, (m) => {
          if (m[2] || Number(m[1]) < 2048) add(u.file, at(m.index), `This key exchange uses ${m[2] ? `the group modp${m[2]}` : `${m[1]} bits`}, which is under the 2048 bits NIST requires.`, 'Use X25519: `crypto.generateKeyPairSync("x25519")` with `crypto.diffieHellman()`.');
        });
      } else {
        each(/\b(?:RSA|DSA)\s*\.\s*generate\s*\(\s*(\w+)/g, (m) => shortRsa(m.index, numberOf(whole, m[1])));
        each(/\bgenerate_private_key\s*\(/g, (m) => {
          const bits = /\bkey_size\s*=\s*(\w+)/.exec(u.text.slice(m.index, m.index + 300))?.[1];
          shortRsa(m.index, numberOf(whole, bits));
        });
        each(/\balgorithms\s*\.\s*(TripleDES|ARC4|Blowfish|IDEA|CAST5|SEED)\s*\(|\b(ARC2|Blowfish|CAST)\s*\.\s*new\s*\(/g, (m) => add(u.file, at(m.index), `${m[1] ?? m[2]} is a retired cipher${m[1] === 'TripleDES' ? '. NIST has not allowed it for new data since the end of 2023' : ''}.`, CIPHER_FIX));
        each(/\.\s*sign\s*\(/g, (m) => {
          const args = u.text.slice(m.index, m.index + 300);
          const weak = /\bhashes\s*\.\s*(SHA1|MD5)\s*\(/.exec(args.slice(0, args.indexOf('\n\n') > 0 ? args.indexOf('\n\n') : undefined))?.[1];
          if (weak) add(u.file, at(m.index), `Signatures are made with ${weak}, where two different messages can be given the same signature.`, 'Sign with SHA-256 or Ed25519.');
        });
        each(/\bPKCS1_v1_5\s*\.\s*new\s*\(/g, (m) => {
          if (/Cipher\s+import[^\n]*PKCS1_v1_5|Cipher\.PKCS1_v1_5/.test(whole)) add(u.file, at(m.index), 'RSA encryption with the old PKCS#1 v1.5 padding can be undone by someone who can send many guesses (the Bleichenbacher attack).', 'Use `PKCS1_OAEP` with SHA-256.');
        });
        for (const c of callsTo(flow, u, /\bpbkdf2_hmac\s*\(/g)) slow(u, c.line, numberOf(whole, splitArgs(c.args)[3]?.replace(/^\s*iterations\s*=/, '')));
        for (const c of callsTo(flow, u, /\bPBKDF2HMAC\s*\(/g)) slow(u, c.line, numberOf(whole, /\biterations\s*=\s*(\w+)/.exec(c.args)?.[1]));
      }
      for (const m of u.text.matchAll(new RegExp(SMALL_CURVE, 'g'))) add(u.file, at(m.index), 'This elliptic curve gives less than 112 bits of security, the minimum NIST accepts.', 'Use X25519 or Ed25519, or P-256 where a standard asks for it.');
    }

    function slow(u: Unit, line: number, rounds: number | undefined): void {
      if (rounds && rounds < 100_000) add(u.file, line, `PBKDF2 runs ${rounds.toLocaleString('en')} rounds. OWASP asks for 600,000 with SHA-256, because graphics cards guess passwords much faster than they used to.`, 'Raise it to 600,000, or move to argon2id. Rehash each password the next time its owner signs in.', 'medium');
    }

    for (const [rel, f] of graph.files) {
      if (isTestFile(rel)) continue;
      if (f.lang === 'sql') {
        const text = maskComments(graph.read(rel), 'sql');
        for (const m of text.matchAll(/\bgen_salt\s*\(\s*'(des|xdes|md5)'/gi)) add(rel, lineAt(text, m.index), `Passwords are hashed in the database with ${m[1]!.toUpperCase()}, which is fast to guess.`, "Use `crypt(password, gen_salt('bf', 12))`.");
        for (const m of text.matchAll(/\bpgp_sym_encrypt\w*\s*\([^;]*?cipher-algo\s*=\s*(3des|bf|cast5)|(?<![\w.])(?:encrypt|encrypt_iv)\s*\([^;]*?'(3?des|bf)(?:-\w+)?'\s*\)/gi)) add(rel, lineAt(text, m.index), `Data is encrypted in the database with ${(m[1] ?? m[2])!.toUpperCase()}, a retired cipher.`, "Use `pgp_sym_encrypt(data, key, 'cipher-algo=aes256')`.");
        for (const m of text.matchAll(/\bmd5\s*\(\s*(?:\w+\.)?\w*passw\w*/gi)) add(rel, lineAt(text, m.index), 'Passwords are hashed with MD5, which can be guessed at billions of tries per second.', "Use `crypt(password, gen_salt('bf', 12))`.");
      }
      if (/\.(?:pem|crt|cer)$/i.test(rel) && f.size < 200_000) certificate(rel);
    }

    /** A committed certificate says exactly what it uses, so there is nothing to guess. */
    function certificate(rel: string): void {
      const text = graph.read(rel);
      for (const m of text.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)) {
        let cert: X509Certificate;
        try {
          cert = new X509Certificate(m[0]);
        } catch {
          continue;
        }
        const line = lineAt(text, m.index);
        const bits = cert.publicKey.asymmetricKeyType === 'rsa' ? cert.publicKey.asymmetricKeyDetails?.modulusLength : undefined;
        const algorithm = (cert as { signatureAlgorithm?: string }).signatureAlgorithm ?? '';
        if (bits && bits < 2048) add(rel, line, `This certificate has an RSA key of ${bits} bits. NIST no longer allows new keys under 2048 bits, and browsers refuse them.`, 'Ask for a new certificate with a new key of at least 2048 bits, or an elliptic-curve key.');
        // A root vouches for itself, so nobody relies on its signature.
        else if (/sha1|md5/i.test(algorithm) && cert.issuer !== cert.subject) add(rel, line, `This certificate is signed with ${/md5/i.test(algorithm) ? 'MD5' : 'SHA-1'}, which can be forged, and browsers refuse it.`, 'Ask for a new certificate. Every public authority signs with SHA-256 or better.');
        else if (new Date(cert.validTo).getTime() < Date.now()) add(rel, line, `This certificate expired on ${new Date(cert.validTo).toISOString().slice(0, 10)}.`, 'Replace it, or delete the file if nothing uses it. Automatic renewal (ACME) stops this from happening again.', 'low');
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// Inventory for the move to post-quantum cryptography
// ---------------------------------------------------------------------------

export interface CryptoUse {
  file: string;
  line: number;
  algorithm: string;
  purpose: 'signatures' | 'encryption' | 'key exchange';
}

const INVENTORY: Array<{ re: RegExp; algorithm: (m: RegExpMatchArray) => string; purpose: CryptoUse['purpose'] }> = [
  { re: /['"`](RS|PS|ES)(?:256|384|512)['"`]|['"`](EdDSA)['"`]/g, algorithm: (m) => (m[2] ? 'EdDSA' : m[1] === 'ES' ? 'ECDSA' : 'RSA'), purpose: 'signatures' },
  { re: /\bgenerateKeyPair(?:Sync)?\s*\(\s*['"`](rsa|ec|ed25519|ed448)['"`]/g, algorithm: (m) => ({ rsa: 'RSA', ec: 'elliptic curve' })[m[1]!] ?? 'EdDSA', purpose: 'signatures' },
  { re: /\bgenerateKeyPair(?:Sync)?\s*\(\s*['"`](?:x25519|dh)['"`]|\bcreateECDH\s*\(|\bcreateDiffieHellman\w*\s*\(|\bX25519PrivateKey\b|\bec\s*\.\s*ECDH\s*\(/g, algorithm: () => 'Diffie-Hellman', purpose: 'key exchange' },
  { re: /\bpublicEncrypt\s*\(|\bPKCS1_OAEP\s*\.\s*new\s*\(|\bpadding\s*\.\s*OAEP\s*\(|['"`]RSA-OAEP(?:-256)?['"`]/g, algorithm: () => 'RSA', purpose: 'encryption' },
  { re: /\brsa\s*\.\s*generate_private_key\s*\(|\bRSA\s*\.\s*generate\s*\(/g, algorithm: () => 'RSA', purpose: 'signatures' },
  { re: /\bEd25519PrivateKey\b|\bec\s*\.\s*generate_private_key\s*\(/g, algorithm: (m) => (m[0].startsWith('Ed') ? 'EdDSA' : 'elliptic curve'), purpose: 'signatures' },
];

/** Where the project itself uses RSA or elliptic curves. Not a problem today, so this is a list and not a finding. */
export function quantumVulnerable(graph: ProjectGraph): CryptoUse[] {
  const flow = flowOf(graph);
  const out: CryptoUse[] = [];
  for (const u of flow.units)
    for (const { re, algorithm, purpose } of INVENTORY)
      for (const m of u.text.matchAll(re)) {
        const line = flow.line(u, m.index);
        if (!out.some((o) => o.file === u.file && o.line === line)) out.push({ file: u.file, line, algorithm: algorithm(m), purpose });
      }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
