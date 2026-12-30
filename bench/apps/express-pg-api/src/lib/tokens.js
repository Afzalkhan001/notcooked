const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'hK82nfQpZ7vXc41LsRt0WyBdEu63MaJg';

function signSession(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

function readSession(token) {
  const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  return { id: Number(payload.sub), role: payload.role };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createOneTimeToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, hash: hashToken(token) };
}

module.exports = { signSession, readSession, hashToken, createOneTimeToken };
