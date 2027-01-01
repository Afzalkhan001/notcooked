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

  it('sees the signature checked further on, by hand or in a helper', () =>
    checkMarked('jwt-unverified', {
      'src/links.ts': `
import { createHmac, timingSafeEqual } from 'node:crypto';
const seal = (text: string) => createHmac('sha256', process.env.LINK_KEY!).update(text).digest();
export function readLink(token: string) {
  const [body, mark] = token.split('.');
  if (!timingSafeEqual(Buffer.from(mark, 'base64url'), seal(body))) return null;
  return JSON.parse(Buffer.from(body, 'base64url').toString());
}
export function readLinkByText(token: string) {
  const [body, mark] = token.split('.');
  if (mark !== seal(body).toString('hex')) throw new Error('This link is wrong');
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
}
export async function readSession(token: string) {
  const [head, body, mark] = token.split('.');
  if (!(await crypto.subtle.verify('HMAC', key, bytes(mark), bytes(head + '.' + body)))) return null;
  return JSON.parse(atob(body));
}
// A key and a function that signs are in this file, and nobody asks them.
export function readQuickly(token: string) {
  const [body] = token.split('.');
  return JSON.parse(Buffer.from(body, 'base64url').toString()); // BUG
}
`,
      'links.py': `
import base64, hashlib, hmac, json

def seal(text):
    return hmac.new(KEY, text.encode(), hashlib.sha256).hexdigest()

def read_link(token):
    if not secrets_match(seal(token.split(".")[0]), token.split(".")[2]):
        return None
    return json.loads(base64.urlsafe_b64decode(token.split(".")[1]))

def read_quickly(token):
    return json.loads(base64.urlsafe_b64decode(token.split(".")[1]))  # BUG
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

  it('finds them in handlers that the framework calls with the error', () =>
    checkMarked('error-leak', {
      'flask_app.py': `
from flask import Flask, jsonify
app = Flask(__name__)

@app.errorhandler(Exception)
def on_failure(problem):
    return jsonify({"error": str(problem)}), 500  # BUG

@app.errorhandler(404)
def missing(problem):
    return jsonify({"error": str(problem)}), 404

@app.errorhandler(OrderError)
def refused(problem):
    return jsonify({"error": str(problem)}), 500
`,
      'api/errors.py': `
import logging
from fastapi import status
from fastapi.responses import JSONResponse

async def broken_row(request, exc):
    logging.error("row", exc_info=exc)
    return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={"detail": f"Not saved: {exc.orig}"})  # BUG

async def unknown(request, exc):
    logging.error(str(exc))
    return JSONResponse(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, content={"detail": "Not saved"})

async def refused(request, exc):
    return JSONResponse(status_code=403, content={"detail": str(exc)})

def setup(app):
    app.add_exception_handler(IntegrityError, broken_row)
    app.add_exception_handler(Exception, unknown)
    app.add_exception_handler(Refused, refused)
`,
      'shop/middleware.py': `
from django.http import JsonResponse

class Errors:
    def process_exception(self, request, exception):
        return JsonResponse({"error": "Failed: %s" % exception}, status=500)  # BUG

class Quiet:
    def process_exception(self, request, exception):
        if settings.DEBUG:
            return JsonResponse({"error": repr(exception)}, status=500)
        return JsonResponse({"error": "Something went wrong"}, status=500)
`,
      'src/hono.ts': `
import { Hono } from 'hono';
const app = new Hono();
app.onError((problem, c) => {
  console.error(problem);
  return c.json({ error: problem.message }, 500); // BUG
});
`,
      'src/fastify.ts': `
const server = fastify();
server.setErrorHandler(function (problem, request, reply) {
  reply.status(500).send({ error: problem.message }); // BUG
});
server.setErrorHandler((problem, request, reply) => {
  request.log.error(problem);
  reply.status(500).send({ error: 'Something went wrong' });
});
`,
    }));

  it('accepts code that only looks into the error and answers with words of its own', () =>
    checkMarked('error-leak', {
      'app.py': `
@app.exception_handler(IntegrityError)
async def taken(request, exc):
    field = "email" if "email" in str(exc.orig) else "name"
    return JSONResponse({"detail": f"This {field} is already in use."}, status_code=409)

@app.exception_handler(OperationalError)
async def busy(request, exc):
    return JSONResponse({"busy": "timeout" in str(exc)}, status_code=503)

@app.exception_handler(DatabaseError)
async def told(request, exc):
    reason = "busy" if "timeout" in str(exc) else str(exc)
    return JSONResponse({"detail": reason}, status_code=500)  # BUG

@app.exception_handler(ProgrammingError)
async def shown(request, exc):
    return JSONResponse({"detail": str(exc) if request.app.state.verbose else "Failed"}, status_code=500)  # BUG
`,
      'src/express.js': `
app.get('/a', async (req, res) => {
  try { res.json(await load()); } catch (err) {
    res.status(500).json({ error: err.message.includes('timeout') ? 'Too slow, try again' : 'Something went wrong' });
  }
});
app.get('/b', async (req, res) => {
  try { res.json(await load()); } catch (err) {
    res.status(500).json({ error: /timeout/.test(err.message) ? 'Too slow, try again' : 'Something went wrong' });
  }
});
app.get('/c', async (req, res) => {
  try { res.json(await load()); } catch (err) {
    res.status(500).json({ error: err.message.includes('timeout') ? 'Too slow, try again' : err.message }); // BUG
  }
});
`,
    }));

  it('finds the text of a database error also in answers that blame the caller', () =>
    checkMarked('error-leak', {
      'app.py': `
from sqlalchemy.exc import IntegrityError
from fastapi import HTTPException

def add(db, row):
    try:
        db.add(row)
        db.commit()
    except IntegrityError as e:
        raise HTTPException(status_code=400, detail=str(e))  # BUG

def add_quietly(db, row):
    try:
        db.add(row)
        db.commit()
    except IntegrityError as e:
        log.warning("double row: %s", e)
        raise HTTPException(status_code=409, detail="This name is taken")

def add_text(db, row):
    try:
        db.add(row)
    except DatabaseError as e:
        reason = f"Could not save: {e}"
        return JSONResponse({"detail": reason}, status_code=HTTPStatus.INTERNAL_SERVER_ERROR)  # BUG
`,
    }));
});
