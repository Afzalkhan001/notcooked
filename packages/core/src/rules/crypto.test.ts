// Outdated encryption: old settings that must be found, next to current ones that must not.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { checkMarked, cleanupProjects, findings, makeProject } from '../test-helpers.js';
import { scanProject } from '../scan.js';
import { quantumVulnerable } from './crypto.js';

afterAll(cleanupProjects);

describe('old-tls', () => {
  it('finds old versions and ciphers in code', () =>
    checkMarked('old-tls', {
      'src/server.js': `
const tls = require('tls');
const a = tls.createServer({ minVersion: 'TLSv1' }); // BUG
const b = https.createServer({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' });
const c = new https.Agent({ secureProtocol: 'SSLv3_method' }); // BUG
const d = new https.Agent({ secureProtocol: 'TLSv1_2_method' });
tls.DEFAULT_MIN_VERSION = 'TLSv1.1'; // BUG
const e = tls.connect({ ciphers: 'ECDHE-RSA-AES128-GCM-SHA256:RC4-SHA' }); // BUG
const f = tls.connect({ ciphers: 'HIGH:!aNULL:!MD5:!RC4:!3DES' });
`,
      'app.py': `
import ssl

old = ssl.SSLContext(ssl.PROTOCOL_TLSv1)  # BUG
good = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
new = ssl.SSLContext(ssl.PROTOCOL_TLSv1_2)
ctx = ssl.create_default_context()
ctx.minimum_version = ssl.TLSVersion.TLSv1_1  # BUG
ctx.minimum_version = ssl.TLSVersion.TLSv1_2
ctx.set_ciphers("DES-CBC3-SHA:AES128-GCM-SHA256")  # BUG
`,
    }));

  it('finds old versions in server and cloud config', () =>
    checkMarked('old-tls', {
      'deploy/nginx.conf': `
server {
  ssl_protocols TLSv1 TLSv1.1 TLSv1.2; # BUG
  # ssl_protocols SSLv3;
}
server {
  ssl_protocols TLSv1.2 TLSv1.3;
  ssl_ciphers HIGH:!aNULL:!MD5;
}
`,
      'deploy/apache.conf': `
SSLProtocol all -SSLv3 # BUG
SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1
SSLProtocol -all +TLSv1.2 +TLSv1.3
`,
      'infra/cdn.tf': `
  minimum_protocol_version = "TLSv1" # BUG
  minimum_protocol_version = "TLSv1.2_2021"
  ssl_policy = "ELBSecurityPolicy-2016-08" # BUG
  ssl_policy = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  min_tls_version = "1.2"
`,
      Dockerfile: `
FROM node:24
ENV NODE_OPTIONS=--tls-min-v1.0 # BUG
`,
    }));

  it('finds database connections without encryption, except on this computer', async () => {
    const f = await findings({ 'package.json': '{}', '.env.example': 'DATABASE_URL=postgresql://app@db.example.com:5432/app?sslmode=disable\nLOCAL_URL=postgresql://app@localhost:5432/app?sslmode=disable\n' }, ['old-tls']);
    expect(f.map((x) => x.line)).toEqual([1]);
  });
});

// Public certificates made for this test with openssl. Their private keys were thrown away.
const SHORT_KEY = `-----BEGIN CERTIFICATE-----
MIICDjCCAXegAwIBAgIUGXEqZNSQE9K0PxVsQXUbhFEufPUwDQYJKoZIhvcNAQEL
BQAwGDEWMBQGA1UEAwwNc2hvcnQuZXhhbXBsZTAgFw0yNjEyMzAwNjA4NTBaGA8y
MTI2MTIwNjA2MDg1MFowGDEWMBQGA1UEAwwNc2hvcnQuZXhhbXBsZTCBnzANBgkq
hkiG9w0BAQEFAAOBjQAwgYkCgYEAv2qiqhIODY/hPCPaeTMPdosIBmrLQxCPpubQ
jxjqKSyFCRPmedVZHC17gylNTHhgXTeBwDubImoPiLvnYDBmcfyYkYlhJ+HfneRW
yBV533ncN43MIW7thOQe+IatCEoEVxQcay6bZJi8rM/QyevT7uRq0qIEo+xU/vD4
AVHy2g0CAwEAAaNTMFEwHQYDVR0OBBYEFHnuh3oKDhDYD4h3f/quQBDDs2+sMB8G
A1UdIwQYMBaAFHnuh3oKDhDYD4h3f/quQBDDs2+sMA8GA1UdEwEB/wQFMAMBAf8w
DQYJKoZIhvcNAQELBQADgYEAZs+MmKiBGbT936PqB7iyolYy09J8wPYtd3O2XQzB
0XDc6ki6kmu5LOrVhN1iT5zIh4lHrTM8AJ/bWT6gUqf5My2SCXiH/EZihcvfNvKq
1UXD+ZvZxEZDm1Zia/4gUYDg8ntgsp7Tj2i8sK0++AeBhUcfB1aoQ/tEccoy6idg
9mI=
-----END CERTIFICATE-----
`;
const GOOD = `-----BEGIN CERTIFICATE-----
MIIBhTCCASugAwIBAgIUPkpBIoVCy56voTdzf+UHuq2hRZUwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMZ29vZC5leGFtcGxlMCAXDTI2MTIzMDA2MDg1MFoYDzIxMjYx
MjA2MDYwODUwWjAXMRUwEwYDVQQDDAxnb29kLmV4YW1wbGUwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAAQNW5tA9e44Sot9dH19MHVGhOnvyHmelnYBL5qvr56rx3SS
pcTbLttxT0bhFEhSXytC1iiWMsnHpUuTXfbV8ZVQo1MwUTAdBgNVHQ4EFgQUplTE
cB2S4MtpgA9Hmb+JbVY3ZEAwHwYDVR0jBBgwFoAUplTEcB2S4MtpgA9Hmb+JbVY3
ZEAwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiBV9nOVQfnufZJJ
+pSTSmHu7LQxfozTtFHM2KM/BX5ULQIhALtVLJ4qOutnoFmvSr4PBhIbR5eU4hG0
LCwFvlCYaP3t
-----END CERTIFICATE-----
`;
const EXPIRED = `-----BEGIN CERTIFICATE-----
MIIBiDCCAS+gAwIBAgIUBaQFZHzLFIvTPR3zLnppi3w5hJAwCgYIKoZIzj0EAwIw
GjEYMBYGA1UEAwwPZXhwaXJlZC5leGFtcGxlMB4XDTIwMDEwMTAwMDAwMFoXDTIx
MDEwMTAwMDAwMFowGjEYMBYGA1UEAwwPZXhwaXJlZC5leGFtcGxlMFkwEwYHKoZI
zj0CAQYIKoZIzj0DAQcDQgAEOiYFvNUwaY3Depqo5JqzsrCllH20iqMUwmR4msIv
IjHWVcw2cdDGufZ3AbSz66RzrEdG/gHBR3n3o20ihuEM5qNTMFEwHQYDVR0OBBYE
FKVcX1vgCrGNipRMqaxaG9p9OMFRMB8GA1UdIwQYMBaAFKVcX1vgCrGNipRMqaxa
G9p9OMFRMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgM/exvvRC
Egy5qpQGUGtFvXF0GzKjWx/qBt7ot6OQ4tcCIACZGXuHsjQEiWpEEZksxsG4MQLA
o5KmKwqTJseJwKru
-----END CERTIFICATE-----
`;

describe('old-crypto', () => {
  it('finds retired algorithms, short keys and repeated IVs', () =>
    checkMarked('old-crypto', {
      'src/a.js': `
const crypto = require('crypto');
const ROUNDS = 1000;
const FIXED_IV = Buffer.alloc(16);
const k1 = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }); // BUG
const k2 = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
const s1 = crypto.createSign('RSA-SHA1'); // BUG
const s2 = crypto.createSign('RSA-SHA256');
const totp = crypto.createHmac('sha1', secret).update(counter).digest();
const mac = crypto.createHmac('md5', secret).update(body).digest(); // BUG
function seal(text) {
  return crypto.createCipheriv('aes-256-gcm', KEY, FIXED_IV).update(text); // BUG
}
function sealWell(text) {
  const iv = crypto.randomBytes(12);
  return crypto.createCipheriv('aes-256-gcm', KEY, iv).update(text);
}
const p1 = crypto.pbkdf2Sync(password, salt, ROUNDS, 32, 'sha256'); // BUG
const p2 = crypto.pbkdf2Sync(password, salt, 600_000, 32, 'sha256');
const r1 = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, data); // BUG
const r2 = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, data);
const old = CryptoJS.TripleDES.encrypt(text, key); // BUG
const now = CryptoJS.AES.encrypt(text, key);
const curve = crypto.createECDH('secp160k1'); // BUG
`,
      'app.py': `
import hashlib
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.asymmetric import rsa

weak = rsa.generate_private_key(public_exponent=65537, key_size=1024)  # BUG
fine = rsa.generate_private_key(public_exponent=65537, key_size=3072)
c1 = Cipher(algorithms.TripleDES(key), modes.CBC(iv))  # BUG
c2 = Cipher(algorithms.AES(key), modes.GCM(iv))
h1 = hashlib.pbkdf2_hmac("sha256", password, salt, 10000)  # BUG
h2 = hashlib.pbkdf2_hmac("sha256", password, salt, 600000)
sig = private_key.sign(data, padding.PKCS1v15(), hashes.SHA1())  # BUG
`,
    }));

  it('reads committed certificates', async () => {
    const f = await findings({ 'package.json': '{}', 'certs/short.pem': SHORT_KEY, 'certs/good.pem': GOOD, 'certs/expired.crt': `# old\n${EXPIRED}` }, ['old-crypto']);
    expect(f.map((x) => [x.file, x.line, x.severity])).toEqual([['certs/short.pem', 1, 'high'], ['certs/expired.crt', 2, 'low']]);
    expect(f[0]!.message).toContain('1024 bits');
    expect(f[1]!.message).toContain('expired on 2021-01-01');
  });

  it('finds retired hashes and ciphers in SQL', async () => {
    const f = await findings({ 'package.json': '{}', 'db/a.sql': "select crypt(p, gen_salt('md5'));\nselect crypt(p, gen_salt('bf', 12));\nselect encrypt(card, 'k', '3des');\nselect md5(password) from users;\nselect md5(body) from posts;\n" }, ['old-crypto']);
    expect(f.map((x) => x.line).sort()).toEqual([1, 3, 4]);
  });

  it('lists RSA and elliptic curves without counting them as problems', async () => {
    const root = makeProject({ 'package.json': '{"dependencies":{"jsonwebtoken":"9.0.0"}}', 'src/a.js': "const jwt = require('jsonwebtoken');\nmodule.exports.sign = (p) => jwt.sign(p, KEY, { algorithm: 'RS256' });\nmodule.exports.mac = (p) => jwt.sign(p, KEY, { algorithm: 'HS256' });\n" });
    const r = await scanProject(root, { rules: ['old-crypto', 'old-tls'] });
    expect(r.findings).toEqual([]);
    expect(quantumVulnerable(ProjectGraph.load(root))).toEqual([{ file: 'src/a.js', line: 2, algorithm: 'RSA', purpose: 'signatures' }]);
  });
});
