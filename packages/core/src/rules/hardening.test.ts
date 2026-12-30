// Each hardening rule: code with the hole, and code that looks similar but is fine.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('weak-crypto', () => {
  it('finds fast password hashes, guessable tokens and broken ciphers', () =>
    checkMarked('weak-crypto', {
      'src/a.js': `
const crypto = require('crypto');
function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex'); // BUG
}
function makeToken() {
  return Math.random().toString(36).slice(2); // BUG
}
function login(user, password) {
  return user.password === password; // BUG
}
const cipher = crypto.createCipheriv('aes-256-ecb', KEY, null); // BUG
const etag = crypto.createHash('md5').update(body).digest('hex');
const color = COLORS[Math.floor(Math.random() * 5)];
const fine = crypto.createHash('sha256').update(token).digest('hex');
function same(password, confirmPassword) {
  return password === confirmPassword;
}
`,
      'app.py': `
import hashlib, random, secrets

def hash_password(password):
    return hashlib.md5(password.encode()).hexdigest()  # BUG

def reset_code():
    return str(random.randint(100000, 999999))  # BUG

def ok(body):
    token = secrets.token_urlsafe(32)
    return hashlib.md5(body).hexdigest(), random.choice(GREETINGS)
`,
    }));
});

describe('jwt-unverified', () => {
  it('finds tokens that are read but not checked', () =>
    checkMarked('jwt-unverified', {
      'src/a.js': `
const jwt = require('jsonwebtoken');
function currentUser(req) {
  return jwt.decode(req.headers.authorization); // BUG
}
function byHand(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString()); // BUG
}
function ok(token) {
  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
}
function none(token) {
  return jwt.verify(token, KEY, { algorithms: ['HS256', 'none'] }); // BUG
}
`,
      'app.py': `
import jwt

def user(token):
    return jwt.decode(token, options={"verify_signature": False})  # BUG

def ok(token):
    return jwt.decode(token, KEY, algorithms=["HS256"])
`,
    }));
});

describe('tls-off', () => {
  it('finds certificate checks that are switched off', () =>
    checkMarked('tls-off', {
      'src/a.js': `
const https = require('https');
const agent = new https.Agent({ rejectUnauthorized: false }); // BUG
const good = new https.Agent({ rejectUnauthorized: true });


process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // BUG


if (process.env.NODE_ENV !== 'production') {
  options.rejectUnauthorized = { rejectUnauthorized: false };
}
`,
      'app.py': `
import requests

def a():
    return requests.get("https://partner.example.com", verify=False)  # BUG

def ok():
    return requests.get("https://partner.example.com", verify="/etc/ca.pem")
`,
    }));
});

describe('insecure-cookie', () => {
  it('finds session cookies without their protections', () =>
    checkMarked('insecure-cookie', {
      'src/a.js': `
const OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax' };
function login(res, token) {
  res.cookie('session', token); // BUG
  res.cookie('session', token, { httpOnly: false, secure: true }); // BUG
  res.cookie('session', token, { httpOnly: true, secure: true, sameSite: 'lax' });
  res.cookie('session', token, OPTIONS);
  res.cookie('session', token, { ...OPTIONS, maxAge: 1000 });
  res.cookie('theme', 'dark');
  res.cookie('session', '', { maxAge: 0 });
}
`,
      'app.py': `
def login(resp, token):
    resp.set_cookie("session_token", token)  # BUG
    resp.set_cookie("session_token", token, httponly=True, secure=True, samesite="Lax")
    resp.set_cookie("theme", "dark")
`,
    }));
});

describe('debug-mode', () => {
  it('finds debug switched on in the code', () =>
    checkMarked('debug-mode', {
      'app.py': `
import os
from flask import Flask
app = Flask(__name__)
if __name__ == "__main__":
    app.run(debug=True)  # BUG
`,
      'ok.py': `
import os
from flask import Flask
app = Flask(__name__)
app.run(debug=os.getenv("APP_DEBUG") == "1")
`,
      'site/settings.py': `
INSTALLED_APPS = []
DEBUG = True  # BUG
`,
      'conf/config.py': `
class DevelopmentConfig:
    DEBUG = True

class ProductionConfig:
    DEBUG = False
`,
    }));
});

describe('error-leak', () => {
  it('finds stack traces and raw errors in answers', () =>
    checkMarked('error-leak', {
      'src/a.js': `
app.use((err, req, res, next) => {
  res.status(500).json({ error: err.message, stack: err.stack }); // BUG
});
async function a(req, res) {
  try {
    await work();
  } catch (error) {
    res.status(500).json({ error: error.message }); // BUG
  }
}
async function ok(req, res) {
  try {
    await work();
  } catch (error) {
    console.error(error.stack);
    res.status(500).json({ error: 'Something went wrong' });
  }
}
async function invalid(req, res) {
  try {
    parse();
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
}
`,
      'app.py': `
import traceback
from fastapi import FastAPI, HTTPException
app = FastAPI()

@app.get("/a")
def a():
    try:
        work()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))  # BUG

@app.get("/b")
def b():
    try:
        work()
    except Exception:
        return {"error": traceback.format_exc()}  # BUG

@app.get("/ok")
def ok():
    try:
        work()
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
`,
    }));
});
