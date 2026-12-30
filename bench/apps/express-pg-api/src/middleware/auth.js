const { readSession } = require('../lib/tokens');

function readBearer(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

exports.requireAuth = (req, res, next) => {
  const token = readBearer(req);
  if (!token) return res.status(401).json({ error: 'Please sign in' });

  try {
    req.user = readSession(token);
  } catch {
    return res.status(401).json({ error: 'Your session has expired' });
  }
  next();
};

exports.attachUser = (req, res, next) => {
  const token = readBearer(req);
  if (token) {
    try {
      req.user = readSession(token);
    } catch {
      req.user = null;
    }
  }
  next();
};

exports.requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'You do not have access to this' });
  }
  next();
};
