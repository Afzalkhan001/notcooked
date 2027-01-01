// Locks that only exist in the browser. Every case that must be found has a neighbour that must stay quiet.
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig, ruleSetting } from '../config.js';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { IndexStore } from '../store.js';
import { cleanupProjects, makeProject, NEXT_PKG, placesOf } from '../test-helpers.js';
import type { Finding } from '../types.js';
import { browserLogin, browserOnlyAdmin } from './browser-gate.js';
import type { Rule } from './rule.js';

afterAll(cleanupProjects);

async function run(rule: Rule, files: Record<string, string>): Promise<Finding[]> {
  const root = makeProject(files);
  const config = loadConfig(root);
  const store = new IndexStore(root);
  let graph: ProjectGraph;
  try {
    await indexProject(root, { config, store });
    graph = new ProjectGraph(root, store.loadAll(), config);
  } finally {
    store.close();
  }
  return rule.run({ graph, setting: ruleSetting(config, rule.id), online: false });
}

const VITE = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","@supabase/supabase-js":"2.0.0","vite":"7.0.0"}}';
/** Front end and back end in one repository, which is what AI builders like to make. */
const BOTH = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vue":"3.5.0","vue-router":"4.5.0","express":"5.0.0","pg":"8.0.0","axios":"1.7.0"}}';
/** The same for other tools, as the projects of the last two blocks need them. */
const SPA = VITE;
const FULL = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","express":"5.0.0","pg":"8.0.0","axios":"1.7.0","vite":"7.0.0"}}';
const FIRE = '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","firebase":"11.0.0","vite":"7.0.0"}}';

const short = (fs: Finding[]) => fs.map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
/** Every case on its own, so a failure names it. */
const each = (cases: Record<string, Record<string, string>>, check: (files: Record<string, string>) => Promise<void>) => {
  for (const [name, files] of Object.entries(cases)) it(name, () => check(files));
};

describe('browser-login', () => {
  const login = (files: Record<string, string>) => run(browserLogin, { 'package.json': BOTH, ...files });
  const quiet = async (files: Record<string, string>) => expect(short(await login(files))).toEqual([]);

  const form = (check: string, before = '') => `import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
${before}
export function AdminLogin({ onLogin }: { onLogin: () => void }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  const [authed, setAuthed] = useState(false);
  const navigate = useNavigate();
  async function submit() {
${check}
  }
  return <form onSubmit={submit}><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /><p>{error}</p></form>;
}
`;

  it('finds a password in the code, says where it stands, and never repeats it', async () => {
    const files = {
      'src/AdminLogin.tsx': form(
        `    if (password === ADMIN_PASSWORD) {
      localStorage.setItem('isAdmin', 'true');
      navigate('/admin');
    }`,
        `const ADMIN_PASSWORD = 'admin123';`,
      ),
    };
    const [f, ...rest] = await login(files);
    expect(rest).toEqual([]);
    expect(short([f!])).toEqual(['src/AdminLogin.tsx:14 critical']);
    expect(f!.message).toContain('src/AdminLogin.tsx:3');
    expect(JSON.stringify(f)).not.toContain('admin123');
    expect(`${f!.message} ${f!.fix}`).not.toMatch(/—|!/);
  });

  describe('finds it in other shapes', () => {
    const at = (file: string, line: number) => async (files: Record<string, string>) => expect(placesOf(await login(files))).toEqual([`${file}:${line}`]);
    const shapes: Record<string, string> = {
      'a literal': `    if (password === 'sunrise-24') setAuthed(true);`,
      'the other way round': `    if ('sunrise-24' == password) setAuthed(true);`,
      'an early exit': `    if (password !== 'sunrise-24') return setError('Wrong password');
    setAuthed(true);`,
      'an else': `    if (password !== 'sunrise-24') {
      setError('Wrong');
    } else {
      navigate('/admin');
    }`,
      'a user name too': `    if (user === 'admin' && password === 'sunrise-24') { onLogin(); }`,
      'a pin with trim': `    if (pin.trim() === '482196') sessionStorage.setItem('unlocked', '1');`,
      'a short choice': `    password === 'sunrise-24' ? navigate('/admin') : setError('Wrong password');`,
      'the result first': `    const ok = password === 'sunrise-24';
    if (ok) setAuthed(true);`,
      'btoa around it': `    if (btoa(password) === 'c3VucmlzZS0yNA==') setAuthed(true);`,
      'a server variable with a public name': `    if (password === import.meta.env.VITE_ADMIN_PASSWORD) setAuthed(true);`,
      'a state that is set to the answer': `    setAuthed(password === 'sunrise-24');`,
      'a hash in the code': `    if (CryptoJS.SHA256(password).toString() === '5f4dcc3b5aa765d61d8327deb882cf99') setAuthed(true);`,
      'a list of codes': `    if (['482196', '118203'].includes(pin)) setAuthed(true);`,
      'a public variable with a fallback': `    if (password === (process.env.REACT_APP_PASSWORD || 'sunrise-24')) setAuthed(true);`,
    };
    for (const [name, code] of Object.entries(shapes)) it(name, () => at('src/AdminLogin.tsx', 14)({ 'src/AdminLogin.tsx': form(code) }));

    it('a constant in another file', async () => {
      const [f] = await login({
        'src/config/auth.ts': `export const AUTH = {\n  admin: { user: 'root', password: 'sunrise-24' },\n};\n`,
        'src/AdminLogin.tsx': form(`    if (password === AUTH.admin.password) onLogin();`, `import { AUTH } from './config/auth';`),
      });
      expect(short([f!])).toEqual(['src/AdminLogin.tsx:14 critical']);
      expect(f!.message).toContain('src/config/auth.ts:2');
    });

    it('a helper in another file that answers yes or no', async () => {
      const found = await login({
        'src/lib/auth.ts': `const SECRET = 'sunrise-24';\nexport function checkPassword(password: string) {\n  return password === SECRET;\n}\n`,
        'src/AdminLogin.tsx': form(`    if (checkPassword(password)) {\n      localStorage.setItem('auth', 'true');\n    }`, `import { checkPassword } from './lib/auth';`),
      });
      expect(placesOf(found)).toEqual(['src/lib/auth.ts:3']);
    });

    it('a helper whose answer nobody uses to let someone in is quiet', () =>
      quiet({
        'src/lib/auth.ts': `const SECRET = 'sunrise-24';\nexport function isDefault(password: string) {\n  return password === SECRET;\n}\n`,
        'src/AdminLogin.tsx': form(`    if (isDefault(password)) setError('Choose a better one');`, `import { isDefault } from './lib/auth';`),
      }));

    it('a list of staff in the code', async () => {
      const [f] = await login({ 'src/AdminLogin.tsx': form(`    if (STAFF.some((s) => s.user === user && s.pass === password)) setAuthed(true);`, `const STAFF = [{ user: 'maya', pass: 'blue-4821' }];`) });
      expect(short([f!])).toEqual(['src/AdminLogin.tsx:14 critical']);
      expect(JSON.stringify(f)).not.toContain('blue-4821');
    });

    it('a row that is read by name', async () => {
      const [f] = await login({ 'src/AdminLogin.tsx': form(`    const { data: row } = await supabase.from('users').select('*').eq('username', user).single();\n    if (row && row.password === password) setAuthed(true);`, `import { supabase } from './supabase';`) });
      expect(short([f!])).toEqual(['src/AdminLogin.tsx:15 critical']);
    });

    it('found with find() and tested afterwards', () =>
      at('src/AdminLogin.tsx', 14)({
        'src/AdminLogin.tsx': form(`    const found = STAFF.find((s) => s.user === user && s.pass === password);\n    if (!found) return setError('Wrong');\n    setAuthed(true);`, `const STAFF = [{ user: 'maya', pass: 'blue-4821' }];`),
      }));

    it('a hash that is made first', () =>
      at('src/AdminLogin.tsx', 15)({ 'src/AdminLogin.tsx': form(`    const hash = await sha256(password);\n    if (hash === '5f4dcc3b5aa765d61d8327deb882cf99') setAuthed(true);`) }));

    it('a list in a JSON file', async () => {
      const [f] = await login({
        'src/users.json': '[\n  { "username": "maya", "password": "blue-4821" }\n]\n',
        'src/AdminLogin.tsx': form(`    const found = users.find((u) => u.username === user && u.password === password);\n    if (found) { localStorage.setItem('user', found.username); navigate('/dashboard'); }`, `import users from './users.json';`),
      });
      expect(short([f!])).toEqual(['src/AdminLogin.tsx:14 critical']);
      expect(f!.message).toContain('src/users.json:2');
    });

    it('a sign-in function of a context, used by the form', async () => {
      const context = (answer: string) => `import { createContext, useContext, useState } from 'react';
const AuthContext = createContext(null);
const PASSWORD = 'sunrise-24';
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const login = (email, password) => {
    if (email === 'owner@example.com' && password === PASSWORD) {
      ${answer}
    }
    return false;
  };
  return <AuthContext.Provider value={{ user, login }}>{children}</AuthContext.Provider>;
}
export const useAuth = () => useContext(AuthContext);
`;
      const page = `import { useAuth } from './AuthContext';
import { useNavigate } from 'react-router-dom';
export function Login({ email, password }) {
  const { login } = useAuth();
  const navigate = useNavigate();
  const submit = () => { if (login(email, password)) navigate('/admin'); };
  return <button onClick={submit}>Sign in</button>;
}
`;
      expect(short(await login({ 'src/AuthContext.jsx': context(`setUser({ role: 'admin' }); return true;`), 'src/Login.jsx': page }))).toEqual(['src/AuthContext.jsx:7 critical']);
      await quiet({ 'src/AuthContext.jsx': context('console.log(email);'), 'src/Login.jsx': page });
    });

    it('a store and a reducer', async () => {
      const store = (then: string) => `import { create } from 'zustand';
export const useAuth = create((set) => ({
  isAuthenticated: false,
  login: (username, password) => {
    if (username === 'owner' && password === 'sunrise-24') { ${then} }
  },
}));
`;
      const use = { 'src/Login.tsx': `import { useAuth } from './store';\nexport const Login = () => <button onClick={() => useAuth().login('a', 'b')}>In</button>;\n` };
      expect(placesOf(await login({ 'src/store.ts': store('set({ isAuthenticated: true });'), ...use }))).toEqual(['src/store.ts:5']);
      await quiet({ 'src/store.ts': store('set({ hint: true });'), ...use });

      const reducer = (type: string) => `import { useReducer } from 'react';
const USERS = { maya: 'blue-4821' };
export function Login({ username, password, dispatch }) {
  const submit = () => { if (USERS[username] === password) dispatch({ type: '${type}' }); };
  return <button onClick={submit}>In</button>;
}
`;
      expect(placesOf(await login({ 'src/Login.jsx': reducer('LOGIN_SUCCESS') }))).toEqual(['src/Login.jsx:4']);
      await quiet({ 'src/Login.jsx': reducer('LOGIN_FAILED') });
    });

    it('a promise that rejects a wrong password', async () => {
      const service = `const account = { email: 'owner@example.com', password: 'sunrise-24' };
export const signIn = (email: string, password: string): Promise<{ token: string }> =>
  new Promise((resolve, reject) => {
    setTimeout(() => {
      if (email === account.email && password === account.password) resolve({ token: 'x' });
      else reject(new Error('Wrong'));
    }, 500);
  });
`;
      const page = (after: string) => `import { signIn } from './auth';
export function Login({ email, password, navigate }) {
  const submit = async () => {
    const { token } = await signIn(email, password);
    ${after}
  };
  return <button onClick={submit}>In</button>;
}
`;
      const [f] = await login({ 'src/auth.ts': service, 'src/Login.tsx': page(`localStorage.setItem('token', token); navigate('/dashboard');`) });
      expect(short([f!])).toEqual(['src/auth.ts:5 critical']);
      expect(f!.message).toContain('src/auth.ts:1');
      await quiet({ 'src/auth.ts': service, 'src/Login.tsx': page('console.log(token);') });
    });

    it('Angular', async () => {
      const component = (pin: string) => `import { Component } from '@angular/core';
import { Router } from '@angular/router';
@Component({ selector: 'app-login', template: '<input type="password">' })
export class LoginComponent {
  password = '';
  ${pin}
  constructor(private router: Router) {}
  submit() {
    if (this.password === this.adminPassword) {
      this.router.navigate(['/admin']);
    }
  }
}
`;
      expect(placesOf(await login({ 'src/app/login.component.ts': component(`private readonly adminPassword = 'sunrise-24';`) }))).toEqual(['src/app/login.component.ts:9']);
      await quiet({ 'src/app/login.component.ts': component('adminPassword = this.route.snapshot.data.password;') });
    });

    it('jQuery', async () => {
      const page = (then: string) => `<html><body><input id="password"><div id="secret" style="display:none">Dashboard</div>\n<script>\n$('#go').click(function () {\n  if ($('#password').val() == 'sunrise24') { ${then} }\n});\n</script></body></html>`;
      expect(placesOf(await login({ 'index.html': page(`$('#secret').show();`) }))).toEqual(['index.html:4']);
      await quiet({ 'index.html': page(`$('#error').text('Too easy');`) });
    });

    it('a template that compares', async () => {
      const vue = (condition: string) => `<template>
  <input v-model="passcode" />
  <AdminDashboard v-if="${condition}" />
</template>
<script setup>
import { ref } from 'vue';
const passcode = ref('');
</script>
`;
      expect(placesOf(await login({ 'src/Gate.vue': vue(`passcode === '482196'`) }))).toEqual(['src/Gate.vue:3']);
      await quiet({ 'src/Gate.vue': vue(`passcode === ''`) });
    });

    it('rows that were sent to the page first', async () => {
      const [f, ...rest] = await login({
        'src/StaffLogin.tsx': form(`    const { data } = await supabase.from('staff').select('*');\n    if (data.some((s) => s.pin === pin)) setAuthed(true);`, `import { supabase } from './supabase';`),
        'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient(import.meta.env.VITE_URL, import.meta.env.VITE_KEY);\n`,
      });
      expect(rest).toEqual([]);
      expect(short([f!])).toEqual(['src/StaffLogin.tsx:15 critical']);
      expect(f!.message).toContain('developer tools');
    });

    it('a table that is asked for the password', async () => {
      const [f] = await login({ 'src/StaffLogin.tsx': form(`    const { data } = await supabase.from('admins').select('*').eq('username', user).eq('password', password).single();\n    if (data) { localStorage.setItem('admin', 'true'); navigate('/admin'); }`, `import { supabase } from './supabase';`) });
      expect(f?.severity).toBe('critical');
      expect(f!.message).toContain('admins');
    });

    it('a page without a build', async () => {
      const page = (script: string) => `<!doctype html>
<html><body>
<input id="pw" type="password"><button onclick="enter()">Go</button>
<div id="app" hidden><h1>Dashboard</h1></div>
<!-- if (pw === 'old') open() -->
<script>
function enter() {
${script}
}
</script></body></html>`;
      expect(short(await login({ 'public/office.html': page(`  if (document.getElementById('pw').value === 'sunrise24') document.getElementById('app').hidden = false;`) }))).toEqual(['public/office.html:8 critical']);
      await quiet({ 'public/office.html': page(`  if (document.getElementById('pw').value === '') document.getElementById('hint').hidden = false;`) });
    });

    it('a prompt', async () => {
      const page = (q: string) => `<html><body><h1>Admin</h1><script>\nvar x = prompt('${q}');\nif (x !== 'sunrise24') { window.location.href = '/'; } else { document.body.style.display = 'block'; }\n</script></body></html>`;
      expect(placesOf(await login({ 'admin.html': page('Enter the password') }))).toEqual(['admin.html:3']);
      await quiet({ 'admin.html': page('What is your favourite colour') });
    });

    it('Vue', async () => {
      const vue = (check: string) => `<script setup lang="ts">
import { ref } from 'vue';
const pin = ref('');
const isAuthed = ref(false);
function enter() {
  ${check}
}
</script>
<template><input v-model="pin" type="password"><Dashboard v-if="isAuthed" /></template>
`;
      const [f] = await login({ 'src/Login.vue': vue(`if (pin.value === import.meta.env.VITE_ADMIN_PIN) isAuthed.value = true;`) });
      expect(short([f!])).toEqual(['src/Login.vue:6 critical']);
      expect(f!.message).toContain('VITE_ADMIN_PIN');
      await quiet({ 'src/Login.vue': vue(`if (pin.value.length === 4) isAuthed.value = false;`) });
    });

    it('Svelte', async () => {
      const svelte = (check: string) => `<script>
  import { goto } from '$app/navigation';
  let password = '';
  function enter() { ${check} }
</script>
<input type="password" bind:value={password} /><a href="/admin">Admin</a>
`;
      expect(placesOf(await login({ 'src/routes/login/+page.svelte': svelte(`if (password === 'sunrise24') goto('/admin');`) }))).toEqual(['src/routes/login/+page.svelte:4']);
      await quiet({ 'src/routes/login/+page.svelte': svelte(`if (password === '') goto('/');`) });
    });

    it('a Next.js client page, and not its server neighbour', async () => {
      const files = (directive: string) => ({
        'package.json': NEXT_PKG,
        'app/admin/login/page.tsx': `${directive}
import { useState } from 'react';
import { useRouter } from 'next/navigation';
export default function Page() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const enter = () => { if (password === process.env.NEXT_PUBLIC_ADMIN_PASSWORD) { document.cookie = 'admin=true'; router.push('/admin'); } };
  return <button onClick={enter}>Enter</button>;
}
`,
      });
      expect(short(await run(browserLogin, files(`'use client';`)))).toEqual(['app/admin/login/page.tsx:7 critical']);
      expect(
        await run(browserLogin, {
          'package.json': NEXT_PKG,
          'app/api/login/route.ts': `export async function POST(req: Request) {\n  const { password } = await req.json();\n  if (password === 'sunrise24') return Response.json({ ok: true }, { headers: { 'set-cookie': 'admin=1' } });\n  return new Response(null, { status: 401 });\n}\n`,
        }),
      ).toEqual([]);
    });
  });

  it('is calm about a page that only hides a surprise', async () => {
    const gate = `import { useState } from 'react';
export function Gate({ children }) {
  const [password, setPassword] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  if (unlocked) return children;
  return <form onSubmit={() => { if (password === 'tulips') setUnlocked(true); }}><h1>Anna and Ben are getting married</h1></form>;
}
`;
    const files = { 'package.json': VITE, 'src/Gate.jsx': gate, 'src/App.jsx': `import { Gate } from './Gate';\nexport default () => <Gate><Schedule /></Gate>;\nconst Schedule = () => <p>Two o'clock at the church</p>;\n` };
    const [f] = await login(files);
    expect(short([f!])).toEqual(['src/Gate.jsx:6 medium']);
    expect(JSON.stringify(f)).not.toContain('tulips');
    // The same gate in front of data is a real one.
    expect(short(await login({ ...files, 'src/App.jsx': `import { Gate } from './Gate';\nimport { supabase } from './db';\nconst load = () => supabase.from('guests').select('*');\nexport default () => <Gate><List load={load} /></Gate>;\n` }))).toEqual(['src/Gate.jsx:6 critical']);
  });

  describe('stays quiet about', () => {
    const inForm: Record<string, [string, string?]> = {
      'two inputs that must match': [`    if (password === confirm) navigate('/done');`],
      'a new password that must differ': [`    if (password === oldPassword) setError('Choose a different one');`, `const oldPassword = 'x';`],
      'length and strength': [`    if (password.length < 8 || password === 'password') return setError('Too weak');\n    await fetch('/api/register', { method: 'POST', body: JSON.stringify({ password }) });\n    navigate('/welcome');`],
      'an empty field': [`    if (password === '') return setError('Enter your password');\n    onLogin();`],
      'a password sent to the server': [`    const res = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ user, password }) });\n    if (res.ok) { localStorage.setItem('isAdmin', 'true'); navigate('/admin'); }`],
      'the answer of a server under a similar name': [`    const data = await (await fetch('/api/login')).json();\n    if (data.passwordStatus === 'valid') setAuthed(true);`],
      'choosing a step': [`    if (step === 'password') navigate('/login/password');`],
      'a kind of sign-in': [`    const factor = { type: 'pin' };\n    if (factor.type === 'pin') setStep('pin');`],
      'typing DELETE': [`    if (confirm === 'DELETE') navigate('/deleted');`],
      'a role that decides what is shown': [`    if (profile.role === 'admin') navigate('/admin');`, `import { profile } from './profile';`],
      'setting a pin twice': [`    if (pin === firstPin) setStep('done');`, `let firstPin = '';`],
      'a lock on one’s own phone': [`    if (pin === (await SecureStore.getItemAsync('pin'))) setAuthed(true);`, `import * as SecureStore from 'expo-secure-store';`],
      'a local database': [`    const u = await db.users.get(user);\n    if (u?.pin === pin) setAuthed(true);`, `import Dexie from 'dexie';\nconst db = new Dexie('notes');`],
      'a join code of a game': [`    const room = { join_code: step };\n    if (step === room.join_code) navigate('/play');`],
      'a demo button': [`    setUser('demo@example.com');\n    setPassword('demo1234');\n    await signIn('demo@example.com', 'demo1234');`],
      'development only': [`    if (import.meta.env.DEV && password === 'letmein') setAuthed(true);`],
      'which way to sign in was chosen': [`    if (step === PASSWORD) onLogin();`, `const PASSWORD = 'password';`],
      'sending someone to choose a new password': [`    if (password === 'changeme') navigate('/change-password');`],
      'an email that must not be the password': [`    if (password === user) return setError('Use something else');\n    onLogin();`],
      'the pin of the person who is signed in': [`    const { data: me } = await supabase.from('profiles').select('pin').eq('id', session.user.id).single();\n    if (me.pin === pin) setAuthed(true);`, `import { supabase, session } from './supabase';`],
      'a postal code': [`    // Delivery only in the city centre\n    if (pincode === '560001') navigate('/checkout');\n    if (['560001', '560002'].includes(pincode)) setAuthed(true);\n    setError('We do not deliver there');`, `let pincode = '';`],
      'a comment': [`    // if (password === 'sunrise24') setAuthed(true);\n    onLogin();`],
      'a text about code': [`    setError("if (password === 'sunrise24') setAuthed(true)");`],
    };
    for (const [name, [code, before]] of Object.entries(inForm)) it(name, () => quiet({ 'src/Form.tsx': form(code, before) }));

    each(
      {
        'tests, stories and mock handlers': {
          'src/Login.test.tsx': form(`    if (password === 'sunrise24') setAuthed(true);`),
          'src/Login.stories.tsx': form(`    if (password === 'sunrise24') setAuthed(true);`),
          'src/mocks/Login.tsx': form(`    if (password === 'sunrise24') setAuthed(true);`),
        },
        'a server that compares': {
          'server.js': `const express = require('express');\nconst app = express();\napp.post('/login', (req, res) => {\n  const { password } = req.body;\n  if (password === 'sunrise24') { res.cookie('admin', '1'); return res.redirect('/admin'); }\n  res.status(401).end();\n});\n`,
        },
        'a server that writes its page into a string': {
          'server.js': `const http = require('http');
const PASSWORD = 'sunrise24';
http.createServer((req, res) => {
  const password = new URL(req.url, 'http://x').searchParams.get('password');
  if (password === PASSWORD) { unlock(res); return; }
  res.end("<script>document.getElementById('pw').focus()</script>");
}).listen(3000);
`,
        },
        'a helper that only the server uses': {
          'src/lib/check.js': `export function checkPassword(password) {\n  if (password === 'sunrise24') return unlock();\n  return false;\n}\n`,
          'server.js': `import express from 'express';\nimport { checkPassword } from './src/lib/check.js';\nexpress().post('/login', (req, res) => res.json({ ok: checkPassword(req.body.password) }));\n`,
        },
        'a season pass': {
          'src/Lift.tsx': `import { useState } from 'react';\nexport function Lift() {\n  const [pass, setPass] = useState('day');\n  const go = () => { if (pass === 'season') window.location.href = '/season'; };\n  return <button onClick={go}>Go</button>;\n}\n`,
        },
        'a quiz': {
          'src/Quiz.tsx': `import { useState } from 'react';\nexport function Puzzle() {\n  const [passcode, setPasscode] = useState('');\n  const [level, setLevel] = useState(1);\n  if (passcode === '7392') setLevel(2);\n  return <p>Escape room</p>;\n}\n`,
        },
        'a pin on a map': {
          'src/Map.tsx': `import { useState } from 'react';\nexport function Map() {\n  const [pin, setPin] = useState('home');\n  const go = () => { if (pin === 'home') window.location.href = '/home'; };\n  return <button onClick={go}>Go</button>;\n}\n`,
        },
      },
      quiet,
    );
  });
});

describe('browser-only-admin', () => {
  const admin = (files: Record<string, string>) => run(browserOnlyAdmin, { 'package.json': BOTH, ...files });
  const quiet = async (files: Record<string, string>) => expect((await admin(files)).map((f) => `${f.file}:${f.line} ${f.message}`)).toEqual([]);

  const server = (routes: string) => `import express from 'express';
import { db } from './db';
import { requireAdmin, requireUser } from './auth';
const app = express();
${routes}
app.listen(3000);
`;
  const AUTH = `import jwt from 'jsonwebtoken';
export function requireUser(req, res, next) {
  try { req.user = jwt.verify(req.headers.authorization, process.env.JWT_SECRET); next(); } catch { res.status(401).end(); }
}
export function requireAdmin(req, res, next) {
  requireUser(req, res, () => (req.user.role === 'admin' ? next() : res.status(403).end()));
}
`;
  const OPEN = `app.get('/api/orders', async (_req, res) => res.json(await db.query('select * from orders')));`;
  const GUARDED = `app.get('/api/orders', requireAdmin, async (_req, res) => res.json(await db.query('select * from orders')));`;
  const page = (load: string) => `import { useEffect, useState } from 'react';
export function Admin() {
  const [orders, setOrders] = useState([]);
  useEffect(() => { ${load} }, []);
  return <ul>{orders.map((o) => <li key={o.id}>{o.email}</li>)}</ul>;
}
`;
  const ORDERS = `fetch('/api/orders').then((r) => r.json()).then(setOrders);`;
  const app = (route: string, more = '') => `import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { Admin } from './Admin';
import { Login } from './Login';
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        ${route}
      </Routes>
      ${more}
    </BrowserRouter>
  );
}
`;
  const STORED = `<Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/login" />} />`;
  const spa = (route: string, routes: string, load = ORDERS, more: Record<string, string> = {}) => ({
    'server.js': server(routes),
    'auth.js': AUTH,
    'src/App.tsx': app(route),
    'src/Admin.tsx': page(load),
    'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
    ...more,
  });

  it('names both halves: the gate in the browser and the open route behind it', async () => {
    const [f, ...rest] = await admin(spa(STORED, OPEN));
    expect(rest).toEqual([]);
    expect(short([f!])).toEqual(['src/App.tsx:9 critical']);
    expect(f!.message).toContain('"isAdmin" in localStorage');
    expect(f!.message).toContain('GET /api/orders (server.js:5)');
    expect(f!.fix).toContain('403');
    expect(f!.fix).toContain('Hiding the page or its link changes nothing');
    expect(`${f!.message} ${f!.fix}`).not.toMatch(/—|!/);
  });

  it('is quiet when the same page asks a route that checks the role', () => quiet(spa(STORED, GUARDED)));

  it('a visible link to /admin is never a finding', async () => {
    const link = `<footer><Link to="/admin">Admin</Link></footer>`;
    await quiet({ ...spa(`<Route path="/admin" element={<Admin />} />`, GUARDED), 'src/App.tsx': app(`<Route path="/admin" element={<Admin />} />`, link) });
    await quiet({ 'src/Footer.tsx': `import { Link } from 'react-router-dom';\nexport const Footer = () => <Link to="/admin">Admin</Link>;\n`, 'public/robots.txt': 'User-agent: *\nDisallow: /admin\n' });
  });

  describe('React Router', () => {
    it('follows a wrapper to the storage it reads', async () => {
      const guard = (test: string) => `import { Navigate } from 'react-router-dom';\nexport function AdminRoute({ children }) {\n  ${test}\n  return allowed ? children : <Navigate to="/login" />;\n}\n`;
      const wrapped = (test: string, routes: string) => ({ ...spa(`<Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />`, routes), 'src/App.tsx': `import { AdminRoute } from './AdminRoute';\n${app(`<Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />`)}`, 'src/AdminRoute.tsx': guard(test) });
      const [f] = await admin(wrapped(`const allowed = sessionStorage.getItem('role') === 'admin';`, OPEN));
      expect(short([f!])).toEqual(['src/AdminRoute.tsx:3 critical']);
      expect(f!.message).toContain('"role" in sessionStorage');
      await quiet(wrapped(`const allowed = sessionStorage.getItem('role') === 'admin';`, GUARDED));
    });

    it('reads routes written as objects, with children', async () => {
      const objects = (routes: string) => ({
        ...spa(STORED, routes),
        'src/App.tsx': `import { createBrowserRouter, Navigate } from 'react-router-dom';
import { Admin } from './Admin';
const isAdmin = () => localStorage.getItem('isAdmin') === 'true';
export const router = createBrowserRouter([
  { path: '/', element: <p>Home</p> },
  {
    path: '/admin',
    element: isAdmin() ? <Admin /> : <Navigate to="/login" />,
    children: [{ path: 'orders', element: <Admin /> }],
  },
]);
`,
      });
      const fs = await admin(objects(OPEN));
      expect(fs).toHaveLength(1);
      expect(fs[0]!.message).toContain('GET /api/orders');
      await quiet(objects(GUARDED));
    });

    it('finds writes behind a hidden link', async () => {
      const files = (body: string) => ({
        'package.json': VITE,
        'src/App.tsx': `import { Link, Route, Routes } from 'react-router-dom';
import { AdminPanel } from './AdminPanel';
import { useProfile } from './useProfile';
export default function App() {
  const profile = useProfile();
  return (
    <>
      {profile?.is_admin && <Link to="/admin">Admin</Link>}
      <Routes><Route path="/admin" element={<AdminPanel />} /></Routes>
    </>
  );
}
`,
        'src/useProfile.ts': `export const useProfile = () => ({ is_admin: false });\n`,
        'src/AdminPanel.tsx': `import { supabase } from './supabase';
export function AdminPanel() {
  const remove = (userId) => supabase.functions.invoke('delete-user', { body: { userId } });
  return <button onClick={() => remove('1')}>Delete</button>;
}
`,
        'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient(import.meta.env.VITE_URL, import.meta.env.VITE_KEY);\n`,
        'supabase/functions/delete-user/index.ts': `import { createClient } from 'npm:@supabase/supabase-js@2';
const cors = { 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { userId } = await req.json();
${body}
  await admin.auth.admin.deleteUser(userId);
  return new Response('ok', { headers: cors });
});
`,
      });
      const [f] = await admin(files(''));
      expect(f?.severity).toBe('critical');
      expect(f!.message).toContain('supabase/functions/delete-user/index.ts');
      await quiet(
        files(`  const { data } = await admin.auth.getUser(req.headers.get('Authorization')!.replace('Bearer ', ''));
  const { data: me } = await admin.from('profiles').select('role').eq('id', data.user!.id).single();
  if (me?.role !== 'admin') return new Response('no', { status: 403 });`),
      );
    });
  });

  it('TanStack Router', async () => {
    const files = (routes: string) => ({
      'package.json': BOTH,
      'server.js': server(routes),
      'auth.js': AUTH,
      'src/routes/admin.tsx': `import { createFileRoute, redirect } from '@tanstack/react-router';
import { Admin } from '../Admin';
export const Route = createFileRoute('/admin')({
  beforeLoad: () => {
    if (localStorage.getItem('role') !== 'admin') throw redirect({ to: '/login' });
  },
  component: Admin,
});
`,
      'src/Admin.tsx': page(ORDERS),
    });
    expect(short(await admin(files(OPEN)))).toEqual(['src/routes/admin.tsx:5 critical']);
    await quiet(files(GUARDED));
  });

  it('Vue Router in front of FastAPI', async () => {
    const files = (route: string, handler: string) => ({
      'src/router.ts': `import { createRouter, createWebHistory } from 'vue-router';
import Admin from './Admin.vue';
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./Home.vue') },
    ${route}
  ],
});
`,
      'src/Admin.vue': `<script setup lang="ts">
import axios from 'axios';
const { data } = await axios.get('/api/users');
</script>
<template><li v-for="u in data" :key="u.id">{{ u.email }}</li></template>
`,
      'src/Home.vue': `<template><p>Home</p></template>\n`,
      'requirements.txt': 'fastapi\nsqlalchemy\n',
      'main.py': `from fastapi import Depends, FastAPI, HTTPException
from db import User, get_db
from security import current_admin
app = FastAPI()

${handler}
`,
      'security.py': `from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
oauth2 = OAuth2PasswordBearer(tokenUrl="token")
def current_admin(token: str = Depends(oauth2)):
    user = decode(token)
    if user.role != "admin":
        raise HTTPException(status_code=403)
    return user
`,
    });
    const ROUTE = `{ path: '/admin', component: Admin, beforeEnter: () => sessionStorage.getItem('role') === 'admin' || '/login' },`;
    const [f] = await admin(files(ROUTE, `@app.get("/api/users")\ndef users(db=Depends(get_db)):\n    return db.query(User).all()`));
    expect(short([f!])).toEqual(['src/router.ts:7 critical']);
    expect(f!.message).toContain('GET /api/users (main.py:');
    await quiet(files(ROUTE, `@app.get("/api/users")\ndef users(db=Depends(get_db), admin=Depends(current_admin)):\n    return db.query(User).all()`));
  });

  it('SvelteKit, unless the server half of the page checks', async () => {
    const files: Record<string, string> = {
      'package.json': '{"devDependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0"},"dependencies":{"@supabase/supabase-js":"2.0.0"}}',
      'src/routes/admin/+page.svelte': `<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { supabase } from '$lib/supabase';
  let customers = [];
  onMount(async () => {
    if (localStorage.getItem('isAdmin') !== 'true') return goto('/login');
    const { data } = await supabase.from('customers').select('*');
    customers = data;
  });
</script>
{#each customers as c}<p>{c.email}</p>{/each}
`,
      'src/lib/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
      'supabase/migrations/001.sql': `create table public.customers (id uuid primary key, email text, phone text);
alter table public.customers enable row level security;
create policy "read" on public.customers for select using (true);
`,
    };
    expect(short(await run(browserOnlyAdmin, files))).toEqual(['src/routes/admin/+page.svelte:7 critical']);
    expect(await run(browserOnlyAdmin, { ...files, 'supabase/migrations/002.sql': `drop policy "read" on public.customers;\ncreate policy "admins" on public.customers for select using (public.has_role(auth.uid(), 'admin'));\n` })).toEqual([]);
  });

  describe('Next.js', () => {
    const next = (files: Record<string, string>) => run(browserOnlyAdmin, { 'package.json': NEXT_PKG, ...files });
    const PAGE = `'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
export default function AdminPage() {
  const router = useRouter();
  const [users, setUsers] = useState([]);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data.user?.email !== 'owner@example.com') router.push('/');
    });
    supabase.from('profiles').select('*').then(({ data }) => setUsers(data));
  }, []);
  return <pre>{JSON.stringify(users)}</pre>;
}
`;
    const LIB = `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient(process.env.NEXT_PUBLIC_URL!, process.env.NEXT_PUBLIC_KEY!);\n`;
    const sql = (policy: string) => `create table public.profiles (id uuid primary key, email text, phone text, role text);
alter table public.profiles enable row level security;
${policy}
`;

    it('a client page over a table that everybody may read', async () => {
      const files = (policy: string) => ({ 'app/admin/page.tsx': PAGE, 'lib/supabase.ts': LIB, 'supabase/migrations/001.sql': sql(policy) });
      const [f] = await next(files(`create policy "read" on public.profiles for select using (true);`));
      expect(f?.severity).toBe('critical');
      expect(f!.message).toContain('the table profiles (supabase/migrations/001.sql:3)');
      for (const policy of [
        `create policy "admins" on public.profiles for select using (public.has_role(auth.uid(), 'admin'));`,
        `create policy "admins" on public.profiles for select using (public.is_admin());`,
        `create policy "admins" on public.profiles for select using ((select authorize('profiles.read')));`,
        `create policy "own" on public.profiles for select using (auth.uid() = id);`,
      ])
        expect(await next(files(policy))).toEqual([]);
    });

    it('a table that every account may read is high, not critical, and only where strangers can sign up', async () => {
      const files = { 'app/admin/page.tsx': PAGE, 'lib/supabase.ts': LIB, 'supabase/migrations/001.sql': sql(`create policy "read" on public.profiles for select to authenticated using (true);`) };
      expect(await next(files)).toEqual([]);
      const signUp = { 'app/signup/page.tsx': `'use client';\nimport { supabase } from '@/lib/supabase';\nexport default () => <button onClick={() => supabase.auth.signUp({ email: 'a', password: 'b' })}>Sign up</button>;\n` };
      expect(await next({ ...files, ...signUp, 'supabase/config.toml': '[auth]\nenable_signup = false\n' })).toEqual([]);
      const [f] = await next({ ...files, ...signUp });
      expect(f?.severity).toBe('high');
      expect(f!.message).toContain('everyone who signs up');
    });

    it('a client layout above a page that the server fills', async () => {
      const files = (layout: string) => ({
        'app/backoffice/layout.tsx': layout,
        'app/backoffice/page.tsx': `import { db } from '@/lib/db';\nexport default async function Page() {\n  const users = await db.user.findMany();\n  return <UserTable users={users} />;\n}\n`,
        'lib/db.ts': `import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n`,
        'lib/auth.ts': `import { cookies } from 'next/headers';\nimport { redirect } from 'next/navigation';\nexport async function requireAdmin() {\n  const user = await readSession((await cookies()).get('session')?.value);\n  if (user?.role !== 'admin') redirect('/login');\n}\n`,
      });
      const [f, ...rest] = await next(files(`'use client';\nimport { redirect } from 'next/navigation';\nimport { useAuth } from '@/lib/use-auth';\nexport default function Layout({ children }) {\n  const { isAdmin } = useAuth();\n  if (!isAdmin) redirect('/');\n  return children;\n}\n`));
      expect(rest).toEqual([]);
      expect(short([f!])).toEqual(['app/backoffice/layout.tsx:6 critical']);
      expect(f!.message).toContain('app/backoffice/page.tsx:2');
      expect(await next(files(`import { requireAdmin } from '@/lib/auth';\nexport default async function Layout({ children }) {\n  await requireAdmin();\n  return children;\n}\n`))).toEqual([]);
    });

    it('a page that the middleware guards', async () => {
      const files = {
        'app/admin/page.tsx': PAGE,
        'lib/supabase.ts': LIB,
        'supabase/migrations/001.sql': sql(`create policy "admins" on public.profiles for select using (public.is_admin());`),
        'middleware.ts': `import { NextResponse } from 'next/server';\nexport function middleware(req) {\n  if (!req.cookies.get('session')) return NextResponse.redirect(new URL('/login', req.url));\n}\nexport const config = { matcher: ['/admin/:path*'] };\n`,
      };
      expect(await next(files)).toEqual([]);
    });

    it('the pages folder, and an API that a wrapper guards', async () => {
      const files = (api: string) => ({
        'pages/admin/index.tsx': `import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
export default function Admin() {
  const router = useRouter();
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!localStorage.getItem('adminToken')) { router.replace('/login'); return; }
    fetch('/api/customers').then((r) => r.json()).then(setRows);
  }, []);
  return <pre>{JSON.stringify(rows)}</pre>;
}
`,
        'pages/api/customers.ts': api,
        'lib/db.ts': `import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n`,
      });
      expect(short(await next(files(`import { db } from '../../lib/db';\nexport default async function handler(req, res) {\n  res.json(await db.customer.findMany());\n}\n`)))).toEqual(['pages/admin/index.tsx:7 critical']);
      expect(await next(files(`import { db } from '../../lib/db';\nimport { withAdmin } from '@acme/guards';\nexport default withAdmin(async function handler(req, res) {\n  res.json(await db.customer.findMany());\n});\n`))).toEqual([]);
    });

    it('a server action that never asks', async () => {
      const files = (check: string) => ({
        'app/admin/page.tsx': `'use client';
import { deleteUser } from './actions';
export default function AdminPage() {
  if (localStorage.getItem('admin') !== 'yes') return <p>No</p>;
  return <button onClick={() => deleteUser('1')}>Delete</button>;
}
`,
        'app/admin/actions.ts': `'use server';
import { db } from '@/lib/db';
import { auth } from '@/lib/auth';
export async function deleteUser(id: string) {
${check}
  await db.user.delete({ where: { id } });
}
`,
        'lib/db.ts': `import { PrismaClient } from '@prisma/client';\nexport const db = new PrismaClient();\n`,
      });
      const [f] = await next(files(''));
      expect(short([f!])).toEqual(['app/admin/page.tsx:4 critical']);
      expect(f!.message).toContain('deleteUser()');
      expect(await next(files(`  const session = await auth();\n  if (session?.user.role !== 'admin') throw new Error('Forbidden');`))).toEqual([]);
    });
  });

  it('follows a service file to a router that is mounted somewhere else', async () => {
    const files = (mount: string) => ({
      'server/index.js': `import express from 'express';\nimport { adminRouter } from './routes/admin.js';\nimport { requireAdmin } from './auth.js';\nconst app = express();\n${mount}\n`,
      'server/auth.js': AUTH,
      'server/routes/admin.js': `import { Router } from 'express';\nimport { db } from '../db.js';\nexport const adminRouter = Router();\nadminRouter.delete('/users/:id', async (req, res) => {\n  await db.query('delete from users where id = $1', [req.params.id]);\n  res.end();\n});\n`,
      'src/App.tsx': app(STORED),
      'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
      'src/api.ts': `import axios from 'axios';\nconst http = axios.create({ baseURL: '/api' });\nexport const users = {\n  list: () => http.get('/people'),\n  remove: (id) => http.delete(\`/admin/users/${'$'}{id}\`),\n};\n`,
      'src/Admin.tsx': `import { users } from './api';\nexport function Admin() {\n  return <button onClick={() => users.remove('1')}>Delete</button>;\n}\n`,
    });
    const [f] = await admin(files(`app.use('/api/admin', adminRouter);`));
    expect(f?.severity).toBe('critical');
    expect(f!.message).toContain('DELETE /api/admin/users/:id (server/routes/admin.js:4)');
    await quiet(files(`app.use('/api/admin', requireAdmin, adminRouter);`));
  });

  it('reads the gate from a hook, a context and a router guard', async () => {
    const hook = (files: Record<string, string>) => ({ ...spa(`<Route path="/admin" element={<Admin />} />`, OPEN), ...files });
    const [a] = await admin(
      hook({
        'src/useIsAdmin.ts': `export function useIsAdmin() {\n  return window.localStorage.getItem('role') === 'admin';\n}\n`,
        'src/Admin.tsx': `import { Navigate } from 'react-router-dom';\nimport { useIsAdmin } from './useIsAdmin';\nexport function Admin() {\n  const isAdmin = useIsAdmin();\n  const load = () => ${ORDERS.replace('.then(setOrders)', '')}\n  if (!isAdmin) return <Navigate to="/login" />;\n  return <p onClick={load}>Orders</p>;\n}\n`,
      }),
    );
    expect(short([a!])).toEqual(['src/useIsAdmin.ts:2 critical']);

    const [b] = await admin({
      'server.js': server(OPEN),
      'auth.js': AUTH,
      'src/router.js': `import { createRouter, createWebHistory } from 'vue-router';
const routes = [{ path: '/admin', component: () => import('./Admin.vue'), meta: { requiresAdmin: true } }];
const router = createRouter({ history: createWebHistory(), routes });
router.beforeEach((to, from, next) => {
  if (to.meta.requiresAdmin && localStorage.getItem('isAdmin') !== '1') next('/login');
  else next();
});
export default router;
`,
      'src/Admin.vue': `<script setup>\nconst rows = await fetch('/api/orders').then((r) => r.json());\n</script>\n<template>{{ rows }}</template>\n`,
    });
    expect(short([b!])).toEqual(['src/router.js:5 critical']);
  });

  it('an admin area without an address', async () => {
    const files = (routes: string) => ({
      'server.js': server(routes),
      'auth.js': AUTH,
      'src/App.tsx': `import { useState } from 'react';\nimport { AdminPanel } from './AdminPanel';\nexport default function App() {\n  const [isAdmin, setIsAdmin] = useState(false);\n  return <main>{isAdmin && <AdminPanel />}</main>;\n}\n`,
      'src/AdminPanel.tsx': page(ORDERS).replace('function Admin(', 'function AdminPanel('),
    });
    const [f] = await admin(files(OPEN));
    expect(f?.severity).toBe('critical');
    expect(f!.file).toBe('src/App.tsx');
    expect(f!.message).toContain('The admin area (AdminPanel)');
    await quiet(files(GUARDED));
  });

  it('a plain HTML page', async () => {
    const files = (routes: string) => ({
      'package.json': '{"dependencies":{"express":"5.0.0"}}',
      'server.js': server(routes),
      'auth.js': AUTH,
      'public/admin.html': `<html><body><div id="list"></div><script>
if (!document.cookie.includes('admin=')) { window.location.href = '/login.html'; }
fetch('/api/orders').then((r) => r.json()).then((rows) => { list.textContent = JSON.stringify(rows); });
</script></body></html>
`,
    });
    const [f] = await admin(files(OPEN));
    expect(short([f!])).toEqual(['public/admin.html:2 critical']);
    expect(f!.message).toContain('"admin" in a cookie');
    await quiet(files(GUARDED));
    // The server asks for a password before it hands out anything below /admin.
    await quiet(files(`app.use('/admin', basicAuth({ users: { ops: process.env.OPS_PASSWORD } }), express.static('public/admin'));\n${OPEN}`));
    expect(await admin(files(`app.use('/admin', adminRoutes);\n${OPEN}`))).toHaveLength(1);
  });

  describe('when nothing behind it can be seen', () => {
    const LOGIN = (ask: string) => `import { useNavigate } from 'react-router-dom';
export function Login() {
  const navigate = useNavigate();
  const enter = async () => {
    ${ask}
    localStorage.setItem('isAdmin', 'true');
    navigate('/admin');
  };
  return <button onClick={enter}>Enter</button>;
}
`;
    const alone = (login: string, load = '') => ({ 'package.json': VITE, 'src/App.tsx': app(STORED), 'src/Admin.tsx': page(load), 'src/Login.tsx': login });

    it('says so for a flag that the page sets itself', async () => {
      const [f] = await admin(alone(LOGIN('')));
      expect(short([f!])).toEqual(['src/App.tsx:9 medium']);
      expect(f!.message).toContain('Anyone can open the admin page /admin');
      expect(f!.message).toContain('only a server can protect the data');
    });

    it('is quiet when a server was asked first, or when nobody sets the flag here', async () => {
      await quiet(alone(LOGIN(`const res = await fetch('/api/login', { method: 'POST' });\n    if (!res.ok) return;`)));
      await quiet(alone(`export function Login() { return <p>Sign in</p>; }\n`));
    });

    it('is quiet about an API in another repository', () => quiet({ ...alone(`export function Login() { return <p>Sign in</p>; }\n`, `fetch('https://api.example.com/orders').then(setOrders);`) }));

    it('is quiet about a session of a sign-in service', () =>
      quiet({
        'package.json': VITE,
        'src/App.tsx': app(`<Route path="/admin" element={<ProtectedRoute><Admin /></ProtectedRoute>} />`).replace(`import { Login }`, `import { ProtectedRoute } from './ProtectedRoute';\nimport { Login }`),
        'src/ProtectedRoute.tsx': `import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { supabase } from './supabase';
export function ProtectedRoute({ children }) {
  const [session, setSession] = useState(undefined);
  useEffect(() => { supabase.auth.getSession().then(({ data }) => { setSession(data.session); localStorage.setItem('session', '1'); }); }, []);
  if (!localStorage.getItem('session') && !session) return <Navigate to="/login" />;
  return children;
}
`,
        'src/Admin.tsx': page(''),
        'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
      }));
  });

  it('Hono, with and without a check in front', async () => {
    const files = (guard: string) => spa(STORED, '', ORDERS, { 'server.js': `import { Hono } from 'hono';\nimport { jwt } from 'hono/jwt';\nconst app = new Hono();\n${guard}\napp.get('/api/orders', async (c) => c.json(await db.query('select * from orders')));\nexport default app;\n` });
    expect(short(await admin(files('')))).toEqual(['src/App.tsx:9 critical']);
    await quiet(files(`app.use('/api/*', jwt({ secret: process.env.SECRET }));`));
  });

  describe('functions at Supabase', () => {
    const files = (body: string) => ({
      'package.json': VITE,
      'src/App.tsx': app(STORED),
      'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
      'src/Admin.tsx': `import { supabase } from './supabase';\nexport const Admin = () => <button onClick={() => supabase.functions.invoke('task')}>Go</button>;\n`,
      'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
      'supabase/functions/task/index.ts': `import { createClient } from 'npm:@supabase/supabase-js@2';\nconst admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);\nDeno.serve(async (req) => {\n${body}\n  return new Response('ok');\n});\n`,
    });
    it('one that deletes for anyone', async () => {
      expect(short(await admin(files(`  const { id } = await req.json();\n  await admin.from('orders').delete().eq('id', id);`)))).toEqual(['src/App.tsx:9 critical']);
    });
    each(
      {
        'a list that visitors join': files(`  const { email } = await req.json();\n  await admin.from('waitlist').insert({ email });`),
        'one that only a timer may call': files(`  if (req.headers.get('Authorization') !== \`Bearer ${'$'}{Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}\`) return new Response(null, { status: 401 });\n  await admin.from('orders').delete().lt('created_at', 'x');`),
        'a signed message of another service': files(`  const user = new Webhook(Deno.env.get('HOOK')!).verify(await req.text(), Object.fromEntries(req.headers));\n  await admin.from('profiles').upsert(user);`),
      },
      quiet,
    );
  });

  describe('stays quiet about', () => {
    each(
      {
        'a route that exists only in development': spa(STORED, `if (process.env.NODE_ENV !== 'production') {\n  ${OPEN}\n}`),
        'a server with one password for everything': spa(STORED, `app.use(basicAuth({ users: { ops: process.env.OPS_PASSWORD }, challenge: true }));\n${OPEN}`),
        'flags that decide nothing about access': spa(`<Route path="/admin" element={localStorage.getItem('sidebarOpen') === 'true' ? <Admin /> : <Admin small />} />`, GUARDED),
        'a page that writes about admins': {
          'server.js': server(OPEN),
          'src/App.tsx': app(`<Route path="/docs/admin" element={<Admin />} />`),
          'src/Admin.tsx': page(''),
        },
        'an answer of an AI service, which changes no data': spa(STORED, `app.post('/api/summary', async (req, res) => res.json(await openai.chat.completions.create({ messages: req.body.messages })));`, `fetch('/api/summary', { method: 'POST' });`),
        'how many there are': spa(STORED, `app.get('/api/count', async (_req, res) => res.json({ n: (await prisma.order.findMany()).length }));`, `fetch('/api/count').then((r) => r.json()).then(setOrders);`),
        'the public names of authors': spa(STORED, `app.get('/api/authors', async (_req, res) => res.json(await db.query('select id, full_name, avatar_url from profiles')));`, `fetch('/api/authors').then((r) => r.json()).then(setOrders);`),
        'shops that want to be found': spa(STORED, `app.get('/api/stores', async (_req, res) => res.json(await db.query('select name, address, phone, email from stores')));`, `fetch('/api/stores').then((r) => r.json()).then(setOrders);`),
        'a path that a proxy changes': { ...spa(STORED, `app.use('/v1/orders', requireAdmin);\napp.get('/v1/orders', async (_req, res) => res.json(await db.query('select * from orders')));`, `http.get('/orders').then(setOrders);`), 'src/http.ts': `import axios from 'axios';\nexport const http = axios.create({ baseURL: '/api/v1' });\n` },
        'a gate that is installed for the whole API': spa(STORED, `app.use('/api', requireAdmin);\n${OPEN}`),
        'the sign-in page of an admin area': spa(`<Route path="/admin/login" element={<Login />} />`, OPEN),
        'a list that everybody may see': spa(STORED, `app.get('/api/products', async (_req, res) => res.json(await db.query('select id, title, price from products')));`, `fetch('/api/products').then((r) => r.json()).then(setOrders);`),
        'one’s own records': spa(STORED, `app.get('/api/notifications', requireUser, async (req, res) => res.json(await db.query('select * from messages where user_id = $1', [req.user.id])));`, `fetch('/api/notifications').then((r) => r.json()).then(setOrders);`),
        'calls that every page makes': spa(STORED, `app.get('/api/auth/me', async (req, res) => res.json(await db.query('select * from users')));\napp.post('/api/auth/logout', (req, res) => res.clearCookie('s').json({}));\napp.get('/api/health', (req, res) => res.json({ ok: true }));`, `fetch('/api/auth/me'); fetch('/api/auth/logout', { method: 'POST' }); fetch('/api/health');`),
        'a page about the team': {
          'package.json': VITE,
          'src/App.tsx': app(`<Route path="/staff" element={<Admin />} />`),
          'src/Admin.tsx': `import { supabase } from './supabase';\nexport function Admin() {\n  const load = () => supabase.from('staff').select('name, photo, bio');\n  return <p onClick={load}>Our team</p>;\n}\n`,
          'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
          'supabase/migrations/001.sql': `create table public.staff (id uuid, name text, photo text, bio text);\nalter table public.staff enable row level security;\ncreate policy "all" on public.staff for select using (true);\n`,
        },
        'a template with sample data': { 'package.json': VITE, 'src/App.tsx': app(`<Route path="/admin" element={<Admin />} />`), 'src/Admin.tsx': `const mockOrders = [{ id: 1, email: 'a@example.com' }];\nexport function Admin() {\n  const orders = mockOrders;\n  return <p>{orders.length}</p>;\n}\n` },
        'a host that checks the role': { ...spa(STORED, OPEN), 'netlify.toml': `[[redirects]]\n  from = "/admin/*"\n  to = "/index.html"\n  status = 200\n  conditions = { Role = ["admin"] }\n` },
        'a public catalogue whose changes are guarded': {
          'package.json': VITE,
          'src/App.tsx': app(STORED),
          'src/Admin.tsx': `import { supabase } from './supabase';
export function Admin() {
  const load = () => supabase.from('products').select('*');
  const save = (p) => supabase.from('products').update(p).eq('id', p.id);
  return <p onClick={load} onKeyDown={save}>Products</p>;
}
`,
          'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
          'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
          'supabase/migrations/001.sql': `create table public.products (id uuid, title text, price int);
alter table public.products enable row level security;
create policy "read" on public.products for select using (true);
create policy "write" on public.products for all using (public.has_role(auth.uid(), 'admin'));
`,
        },
        'a database function that checks inside': {
          'package.json': VITE,
          'src/App.tsx': app(STORED),
          'src/Admin.tsx': `import { supabase } from './supabase';\nexport function Admin() {\n  const load = () => supabase.rpc('admin_list_users');\n  return <p onClick={load}>Users</p>;\n}\n`,
          'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
          'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
          'supabase/migrations/001.sql': `create function public.admin_list_users() returns setof auth.users language plpgsql security definer as $$
begin
  if not is_admin() then raise exception 'forbidden'; end if;
  return query select * from auth.users;
end;
$$;
`,
        },
      },
      quiet,
    );
  });

  it('a database function that runs with full rights and never asks', async () => {
    const [f] = await admin({
      'package.json': VITE,
      'src/App.tsx': app(STORED),
      'src/Admin.tsx': `import { supabase } from './supabase';\nexport function Admin() {\n  const load = () => supabase.rpc('admin_list_users');\n  return <p onClick={load}>Users</p>;\n}\n`,
      'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
      'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';\nexport const supabase = createClient('https://x.supabase.co', 'key');\n`,
      'supabase/migrations/001.sql': `create function public.admin_list_users() returns setof users language sql security definer as $$
  select * from users;
$$;
`,
    });
    expect(f?.severity).toBe('critical');
    expect(f!.message).toContain('admin_list_users (supabase/migrations/001.sql:1)');
  });

  it('Firebase, by the rules of the collection', async () => {
    const files = (rule: string) => ({
      'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","firebase":"11.0.0"}}',
      'src/App.tsx': app(STORED),
      'src/Login.tsx': `export function Login() { return <p>Sign in</p>; }\n`,
      'src/Admin.tsx': `import { collection, getDocs, getFirestore } from 'firebase/firestore';\nconst db = getFirestore();\nexport function Admin() {\n  const load = () => getDocs(collection(db, 'customers'));\n  return <p onClick={load}>Customers</p>;\n}\n`,
      'firestore.rules': `service cloud.firestore {\n  match /databases/{database}/documents {\n    match /customers/{id} {\n      ${rule}\n    }\n  }\n}\n`,
    });
    const [f] = await run(browserOnlyAdmin, files('allow read: if true;'));
    expect(f?.severity).toBe('critical');
    expect(f!.message).toContain('the collection customers (firestore.rules:4)');
    const signUp = { 'src/SignUp.tsx': `import { createUserWithEmailAndPassword } from 'firebase/auth';\nexport const join = (auth, email, password) => createUserWithEmailAndPassword(auth, email, password);\n` };
    expect(short(await run(browserOnlyAdmin, { ...files('allow read: if request.auth != null;'), ...signUp }))).toEqual(['src/App.tsx:9 high']);
    expect(await run(browserOnlyAdmin, files('allow read: if request.auth != null;'))).toEqual([]);
    expect(await run(browserOnlyAdmin, files('allow read: if request.auth.token.admin == true;'))).toEqual([]);
  });

  it('a route for any account is high and says who can call it', async () => {
    const open = `app.get('/api/orders', requireUser, async (_req, res) => res.json(await db.query('select * from orders')));`;
    await quiet(spa(STORED, open)); // Nobody can sign up here, so an account says who somebody is.
    const [f] = await admin(spa(STORED, `${open}\napp.post('/api/auth/register', async (req, res) => res.json(await db.addUser(req.body)));`));
    expect(f?.severity).toBe('high');
    expect(f!.message).toContain('everyone who signs up');
  });
});

describe('browser-login, in the styles of other tools', () => {
  /** One finding, and nowhere in it a password of these projects. */
  async function found(files: Record<string, string>, severity: string) {
    const fs = await run(browserLogin, files);
    expect(fs.map((f) => f.severity)).toEqual([severity]);
    expect(JSON.stringify(fs)).not.toMatch(/harbor|mint-|staff-2291|owner-7710|blue-|green-|@2024|\b\d{4,}\b/);
  }

  describe('finds', () => {
    each({
      'a form library hands over what was typed': {
        'package.json': SPA,
        'src/Login.tsx': `import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
type Form = { email: string; password: string };
export default function Login() {
  const { register, handleSubmit, setError } = useForm<Form>();
  const navigate = useNavigate();
  const onSubmit = (data: Form) => {
    if (data.email === 'admin@acme.test' && data.password === 'Admin@2024') {
      localStorage.setItem('loggedIn', 'true');
      navigate('/dashboard');
    } else {
      setError('password', { message: 'Wrong email or password' });
    }
  };
  return <form onSubmit={handleSubmit(onSubmit)}><input {...register('email')} /><input type="password" {...register('password')} /></form>;
}`,
      },
      'a switch over the passcode': {
        'package.json': SPA,
        'src/Gate.tsx': `import { useState } from 'react';
export function Gate({ onUnlock }: { onUnlock: (role: string) => void }) {
  const [passcode, setPasscode] = useState('');
  const submit = () => {
    switch (passcode) {
      case 'staff-2291':
        onUnlock('staff');
        break;
      case 'owner-7710':
        onUnlock('admin');
        break;
      default:
        alert('Wrong code');
    }
  };
  return <div><input type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} /><button onClick={submit}>Open dashboard</button></div>;
}`,
      },
      'a public variable of SvelteKit': {
        'package.json': '{"dependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0","vite":"7.0.0"}}',
        'src/routes/admin/+page.svelte': `<script lang="ts">
  import { PUBLIC_ADMIN_PASSWORD } from '$env/static/public';
  let password = $state('');
  let unlocked = $state(false);
  function submit() {
    if (password === PUBLIC_ADMIN_PASSWORD) unlocked = true;
  }
</script>
{#if unlocked}<h1>Orders</h1>{:else}<input type="password" bind:value={password} /><button onclick={submit}>Go</button>{/if}`,
      },
      'a public setting of Nuxt': {
        'package.json': '{"dependencies":{"nuxt":"4.0.0","vue":"3.5.0"}}',
        'nuxt.config.ts': `export default defineNuxtConfig({ runtimeConfig: { public: { adminPassword: process.env.NUXT_PUBLIC_ADMIN_PASSWORD } } });`,
        'pages/admin.vue': `<script setup lang="ts">
const config = useRuntimeConfig();
const password = ref('');
const authed = ref(false);
function login() {
  if (password.value === config.public.adminPassword) authed.value = true;
}
</script>
<template><div v-if="authed">Admin</div><form v-else @submit.prevent="login"><input v-model="password" type="password" /></form></template>`,
      },
      'a list of users whose entries are taken apart': {
        'package.json': SPA,
        'src/data/users.ts': `export const USERS = [
  { username: 'maya', password: 'blue-4821', role: 'admin' },
  { username: 'tom', password: 'green-1177', role: 'staff' },
];`,
        'src/Login.tsx': `import { useState } from 'react';
import { USERS } from './data/users';
export function Login({ onLogin }: { onLogin: (u: unknown) => void }) {
  const [form, setForm] = useState({ username: '', password: '' });
  const handle = () => {
    const match = USERS.find(({ username, password }) => username === form.username && password === form.password);
    if (!match) return;
    onLogin(match);
  };
  return <button onClick={handle}>Sign in</button>;
}`,
      },
      'a list of constants': {
        'package.json': SPA,
        'src/Gate.tsx': `import { useState } from 'react';
const ADMIN_PASSWORD = 'harbor-51'; const STAFF_PASSWORD = 'mint-900';
export function Gate({ children }: any) {
  const [password, setPassword] = useState(''); const [isAuthenticated, setIsAuthenticated] = useState(false);
  const check = () => { if ([ADMIN_PASSWORD, STAFF_PASSWORD].includes(password.trim())) setIsAuthenticated(true); };
  return isAuthenticated ? children : <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onBlur={check} aria-label="Dashboard password" />;
}`,
      },
      'an account that is looked up by its name': {
        'package.json': SPA,
        'src/App.jsx': `import { useState } from 'react';
const USERS = { admin: { password: 'harbor-51', role: 'admin' }, lena: { password: 'mint-900', role: 'staff' } };
export default function App() {
  const [user, setUser] = useState(null);
  const handleLogin = (username, password) => {
    const account = USERS[username];
    if (account && account.password === password) setUser({ username, role: account.role });
  };
  return user ? <h1>Admin dashboard</h1> : <button onClick={() => handleLogin('a', 'b')}>Login</button>;
}`,
      },
      'a table that is asked with match()': {
        'package.json': SPA,
        'src/Login.tsx': `import { supabase } from './supabase';
import { useNavigate } from 'react-router-dom';
export function Login() {
  const navigate = useNavigate();
  async function signIn(username: string, password: string) {
    const { data } = await supabase.from('staff').select('*').match({ username, password }).maybeSingle();
    if (data) { localStorage.setItem('staff', JSON.stringify(data)); navigate('/dashboard'); }
  }
  return <button onClick={() => signIn('a', 'b')}>Go</button>;
}`,
        'src/supabase.ts': `import { createClient } from '@supabase/supabase-js';
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);`,
      },
      'a document with the password in it': {
        'package.json': FIRE,
        'src/AdminLogin.jsx': `import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';
export function AdminLogin({ onSuccess }) {
  async function submit(e) {
    e.preventDefault();
    const password = e.target.password.value;
    const snap = await getDoc(doc(db, 'settings', 'admin'));
    if (snap.exists() && snap.data().password === password) {
      sessionStorage.setItem('admin', 'true');
      onSuccess();
    }
  }
  return <form onSubmit={submit}><input name="password" type="password" /></form>;
}`,
        'src/firebase.js': `import { getFirestore } from 'firebase/firestore'; export const db = getFirestore();`,
      },
      'a row in a table of settings': {
        'package.json': SPA,
        'src/AdminLogin.tsx': `import { supabase } from './sb';
export function AdminLogin({ onSuccess }: any) {
  const submit = async (password: string) => {
    const { data } = await supabase.from('app_settings').select('value').eq('key', 'admin_password').single();
    if (data?.value === password) { sessionStorage.setItem('admin', '1'); onSuccess(); }
  };
  return <button onClick={() => submit('x')}>Go</button>;
}`,
        'src/sb.ts': 'export const supabase: any = {};',
      },
      'a list in the Realtime Database': {
        'package.json': FIRE,
        'src/Login.jsx': `import { getDatabase, ref, get } from 'firebase/database';
import { useNavigate } from 'react-router-dom';
export default function Login() {
  const navigate = useNavigate();
  const login = async (username, password) => {
    const snapshot = await get(ref(getDatabase(), 'admins/' + username));
    const admin = snapshot.val();
    if (admin && admin.password === password) { sessionStorage.setItem('admin', username); navigate('/admin'); }
  };
  return <button onClick={() => login('a','b')}>Login</button>;
}`,
      },
      'a PIN that starts as the one in the code': {
        'package.json': SPA,
        'src/AdminGate.tsx': `import { useState } from 'react';
export function AdminGate({ children }: any) {
  const [pin, setPin] = useState(''); const [isAuthed, setIsAuthed] = useState(false);
  const check = () => {
    const savedPin = localStorage.getItem('adminPin') || '1234';
    if (pin === savedPin) setIsAuthed(true);
  };
  return isAuthed ? children : <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={check} />;
}`,
      },
      'the environment file of Angular': {
        'package.json': '{"dependencies":{"@angular/core":"20.0.0","@angular/router":"20.0.0"}}',
        'src/environments/environment.ts': `export const environment = { production: false, adminPassword: 'harbor-51' };`,
        'src/app/auth.service.ts': `import { Injectable } from '@angular/core';
import { environment } from '../environments/environment';
@Injectable({ providedIn: 'root' })
export class AuthService {
  loggedIn = false;
  login(username: string, password: string): boolean {
    if (username === 'admin' && password === environment.adminPassword) {
      this.loggedIn = true;
      localStorage.setItem('loggedIn', 'true');
      return true;
    }
    return false;
  }
}`,
      },
      'a button with its code beside it': {
        'members.html': `<html><body><input id="pw" type="password">
<button onclick="if (document.getElementById('pw').value === 'club-7781') { window.location.href = 'dashboard.html'; } else { alert('Wrong'); }">Enter</button></body></html>`,
      },
      'a password in another script of the same page': {
        'admin.html': `<html><body><input id="password" type="password"><button id="go">Go</button><div id="panel" hidden>Admin panel</div>
<script src="config.js"></script><script src="admin.js"></script></body></html>`,
        'config.js': `const CONFIG = { adminPassword: 'harbor-51', currency: 'EUR' };`,
        'admin.js': `document.getElementById('go').addEventListener('click', () => {
  const password = document.getElementById('password').value;
  if (password === CONFIG.adminPassword) {
    document.getElementById('panel').hidden = false;
  }
});`,
      },
      'short names for what the fields hold': {
        'index.html': `<html><body><input id="username"><input id="password" type="password"><button onclick="login()">Login</button>
<script>
function login() {
  var u = document.getElementById("username").value;
  var p = document.getElementById("password").value;
  if (u == "admin" && p == "12345") {
    window.location.assign("admin.html");
  } else { alert("Invalid login"); }
}
</script></body></html>`,
      },
      'a store that keeps the answer': {
        'package.json': SPA,
        'src/store.ts': `import { create } from 'zustand';
export const useAuth = create<{ isAdmin: boolean; login: (pw: string) => boolean }>((set) => ({
  isAdmin: false,
  login: (pw) => {
    const ok = pw === import.meta.env.VITE_ADMIN_PASSWORD;
    set({ isAdmin: ok });
    return ok;
  },
}));`,
      },
      'an answer that only the template uses': {
        'package.json': '{"dependencies":{"vue":"3.5.0","vite":"7.0.0"}}',
        'src/Admin.vue': `<script setup>
import { ref, computed } from 'vue';
const entered = ref('');
const unlocked = computed(() => entered.value === 'harbor-51');
</script>
<template><section v-if="unlocked">Admin dashboard</section><input v-else type="password" v-model="entered" /></template>`,
      },
      'rows that go straight into a state': {
        'package.json': SPA,
        'src/Till.tsx': `import { useEffect, useState } from 'react';
export function Till({ onLogin }: any) {
  const [staff, setStaff] = useState<any[]>([]); const [pin, setPin] = useState('');
  useEffect(() => { fetch('/api/staff').then((r) => r.json()).then(setStaff); }, []);
  const enter = () => { const person = staff.find((s) => s.pin === pin); if (person) onLogin(person); };
  return <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={enter} />;
}`,
      },
    }, (files) => found(files, 'critical'));
  });
  describe('finds, as medium', () => {
    each({
      'a plain list of PINs': {
        'package.json': SPA,
        'src/Kiosk.tsx': `import { useState } from 'react';
const PINS = ['4821', '9930'];
export function Kiosk() {
  const [pin, setPin] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const enter = () => { if (PINS.some((p) => p === pin)) setUnlocked(true); };
  return unlocked ? <p>Welcome back</p> : <input value={pin} onChange={(e) => setPin(e.target.value)} onBlur={enter} />;
}`,
      },
      'code in the attributes of a page': {
        'index.html': `<html><body><div x-data="{ password: '', unlocked: false }">
<form @submit.prevent="if (password === 'sunrise24') unlocked = true"><input type="password" x-model="password"></form>
<div x-show="unlocked">Our photos</div></div></body></html>`,
      },
    }, (files) => found(files, 'medium'));
  });
  describe('stays quiet about', () => {
    each({
      'a list of passwords that nobody may choose': {
        'package.json': SPA,
        'src/SignUp.tsx': `import { useState } from 'react';
import { supabase } from './supabase';
const COMMON_PASSWORDS = ['password', '12345678', 'qwerty123'];
export function SignUp() {
  const [password, setPassword] = useState('');
  const isCommon = COMMON_PASSWORDS.includes(password);
  return (
    <form onSubmit={() => supabase.auth.signUp({ email: 'x', password })}>
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {isCommon ? <p className="text-red-500">This password is too common</p> : null}
      {COMMON_PASSWORDS.includes(password) ? <Warning /> : <Strength />}
    </form>
  );
}`,
        'src/supabase.ts': `export const supabase: any = {};`,
      },
      'the PIN of a game, looked up': {
        'package.json': SPA,
        'src/Join.tsx': `import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from './supabase';
export function Join() {
  const [pin, setPin] = useState('');
  const navigate = useNavigate();
  async function join() {
    const { data, error } = await supabase.from('games').select('id, title').eq('pin', pin).single();
    if (error) return;
    localStorage.setItem('gameId', data.id);
    navigate('/play/' + data.id);
  }
  return <input placeholder="Game PIN" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={join} />;
}`,
        'src/supabase.ts': `export const supabase: any = {};`,
      },
      'the PIN of a game, in rows': {
        'package.json': SPA,
        'src/Join.tsx': `import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
export function Join() {
  const [pin, setPin] = useState('');
  const [rooms, setRooms] = useState<any[]>([]);
  const navigate = useNavigate();
  useEffect(() => { fetch('/api/rooms').then((r) => r.json()).then(setRooms); }, []);
  const join = () => { const room = rooms.find((r) => r.pin === pin); if (room) navigate('/rooms/' + room.id); };
  return <input placeholder="Room PIN" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={join} />;
}`,
      },
      'the secret word of a game': {
        'package.json': SPA,
        'src/App.jsx': `import { useState, useEffect } from 'react';
import Leaderboard from './Leaderboard';
const SECRET_WORD = 'CRANE';
export default function App() {
  const [guess, setGuess] = useState('');
  const [view, setView] = useState('play');
  const submit = () => {
    if (guess === SECRET_WORD) {
      localStorage.setItem('streak', String(1 + Number(localStorage.getItem('streak') || 0)));
      setView('home');
    }
  };
  return <div><input value={guess} onChange={(e) => setGuess(e.target.value)} /><button onClick={submit}>Guess the word</button><Leaderboard /></div>;
}`,
        'src/Leaderboard.jsx': `import { useEffect, useState } from 'react';
export default function Leaderboard() { const [rows, setRows] = useState([]); useEffect(() => { fetch('/api/scores').then((r) => r.json()).then(setRows); }, []); return <ol>{rows.map((r) => <li key={r.id}>{r.name}</li>)}</ol>; }`,
      },
      'a hidden row of keys': {
        'package.json': SPA,
        'src/App.tsx': `import { useState, useEffect } from 'react';
import { useAuth } from './auth';
const SECRET_CODE = 'ArrowUpArrowUpArrowDownArrowDown';
export function App() {
  const { user } = useAuth(); const [keys, setKeys] = useState<string[]>([]); const [party, setParty] = useState(false);
  useEffect(() => { const h = (e: KeyboardEvent) => { const next = [...keys, e.key].slice(-4); setKeys(next); if (next.join('') === SECRET_CODE) { setParty(true); localStorage.setItem('party', '1'); } }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); });
  return <p>Never write code like: if (password is secret) open()</p>;
}`,
      },
      'keys of a menu': {
        'package.json': SPA,
        'src/Menu.tsx': `import { useNavigate } from 'react-router-dom';
const TABS = [{ key: 'phone' }, { key: 'email' }];
export function Menu() {
  const navigate = useNavigate();
  const onSelect = (adminKey: string) => {
    if (adminKey === 'users') navigate('/admin/users');
    else if (adminKey === 'orders') navigate('/admin/orders');
  };
  const onLoginTab = (loginKey: string) => { if (loginKey === 'phone') navigate('/login/phone'); };
  return <button onClick={() => onSelect('users')}>Users</button>;
}`,
      },
      'a season pass': {
        'package.json': SPA,
        'src/Tickets.tsx': `import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
export function Tickets() {
  const { user } = useAuth(); const navigate = useNavigate(); const [pass, setPass] = useState('day');
  const next = () => { if (pass === 'season') navigate('/checkout/season'); else navigate('/checkout/day'); };
  return <select value={pass} onChange={(e) => setPass(e.target.value)} onBlur={next}><option>day</option><option>season</option></select>;
}`,
      },
      'the code on a bank card': {
        'package.json': SPA,
        'src/Pay.tsx': `import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
export function Pay({ status }: { status: string }) {
  const [securityCode, setSecurityCode] = useState('');
  const navigate = useNavigate();
  const pay = async () => {
    if (securityCode === '000') { navigate('/checkout/error'); return; }
    if (securityCode.length !== 3) return;
    await fetch('/api/pay', { method: 'POST', body: JSON.stringify({ securityCode }) });
  };
  return <input value={securityCode} onChange={(e) => setSecurityCode(e.target.value)} onBlur={pay} />;
}`,
      },
      'a worker beside the pages': {
        'package.json': '{"dependencies":{"react":"19.0.0","vite":"7.0.0"},"devDependencies":{"wrangler":"4.0.0"}}',
        'worker/index.ts': `export default { async fetch(request: Request, env: Env) {
  const { password } = await request.json() as { password: string };
  if (password === 'harbor-51') return new Response('ok', { headers: { 'Set-Cookie': 'session=1' } });
  return new Response('no', { status: 401 });
} };`,
        'src/worker.ts': `export default { async fetch(request: Request, env: Env) {
  const { password } = (await request.json()) as { password: string };
  if (password !== 'harbor-51') return new Response('no', { status: 401 });
  const session = await createSession(env);
  return Response.redirect('/admin', 302);
} };`,
        'functions/login.js': `export async function onRequestPost({ request }) { const form = await request.formData(); if (form.get('password') === 'harbor-51') return Response.redirect('/admin'); return new Response('no', { status: 401 }); }`,
      },
      'example code on a page about code': {
        'package.json': SPA,
        'src/Docs.tsx': "import { useState } from 'react';\nconst BAD = `const ADMIN_PASSWORD = 'admin123';\nif (password === ADMIN_PASSWORD) {\n  localStorage.setItem('isAdmin', 'true');\n}`;\nexport function Docs() { const [open, setOpen] = useState(false); return <pre onClick={() => setOpen(!open)}>{BAD}</pre>; }",
      },
      'a lock for children on one’s own device': {
        'package.json': SPA,
        'src/ParentalLock.tsx': `import { useState } from 'react';
export function ParentalLock({ onOpen }: any) {
  const [pin, setPin] = useState('');
  const saved = localStorage.getItem('parentPin') || '0000';
  return <input value={pin} onChange={(e) => setPin(e.target.value)} onBlur={() => { if (pin === saved) onOpen(); }} />;
}`,
      },
      'a setting that is no password': {
        'package.json': SPA,
        'src/Profile.tsx': `import { supabase } from './sb';
import { useNavigate } from 'react-router-dom';
export function Profile({ user }: any) {
  const navigate = useNavigate();
  const save = async (password: string) => {
    const { data } = await supabase.from('profiles').select('must_change_password, value').eq('id', user.id).single();
    if (data?.value === password) navigate('/home');
    const { data: step } = await supabase.from('wizard').select('value').eq('key', 'step').single();
    if (step?.value === 'password') navigate('/wizard/password');
  };
  return <button onClick={() => save('x')}>Go</button>;
}`,
        'src/sb.ts': 'export const supabase: any = {};',
      },
      'a shortcut that only exists in development': {
        'package.json': SPA,
        'src/Dev.tsx': `import { useState } from 'react';
export function Dev() {
  const [pin, setPin] = useState(''); const [unlocked, setUnlocked] = useState(false);
  const go = () => { if (import.meta.env.MODE === 'development' && pin === '0000') setUnlocked(true); };
  const go2 = () => {
    if (import.meta.env.MODE !== 'production') {
      if (pin === '0000') setUnlocked(true);
    }
  };
  return <input value={pin} onChange={(e) => setPin(e.target.value)} onBlur={go} />;
}`,
      },
      'a server that checks, and a page that shows its answer': {
        'package.json': NEXT_PKG,
        'app/login/page.tsx': `'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
export default function Login() {
  const router = useRouter(); const [password, setPassword] = useState(''); const [repeat, setRepeat] = useState('');
  const go = async () => {
    if (password === '') return; if (password !== repeat) return;
    const res = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
    const data = await res.json();
    if (data.code === 'WRONG_PASSWORD') return; if (data.status === 'password_expired') router.push('/reset-password'); else router.push('/admin');
  };
  return <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onBlur={go} />;
}`,
        'app/api/login/route.ts': `import { cookies } from 'next/headers';
export async function POST(req: Request) { const { password } = await req.json(); if (password !== process.env.ADMIN_PASSWORD) return new Response('no', { status: 401 }); (await cookies()).set('s', sign()); return Response.json({ ok: true }); }`,
      },
      'steps, a new PIN typed twice, the lock of a phone and a room code': {
        'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","dexie":"4.0.0","expo-secure-store":"14.0.0","vite":"7.0.0"}}',
        'src/Login.tsx': `import { useState } from 'react'; import { useNavigate } from 'react-router-dom';
export function Login() {
  const navigate = useNavigate(); const [step, setStep] = useState('email'); const [authed, setAuthed] = useState(false); const [password, setPassword] = useState(''); const [showPassword, setShowPassword] = useState(false);
  const [form, setForm] = useState({ email: '', password: '' }); const [authStep, setAuthStep] = useState('');
  const go = async () => { const data = await (await fetch('/api/login', { method: 'POST', body: JSON.stringify(form) })).json(); if (data.passwordStatus === 'ok') setAuthed(true); if (data.factor.type === 'pin') setAuthStep('pin'); };
  if (step === 'password') navigate('/login/password');
  const demo = () => { setForm({ email: 'demo@example.com', password: 'demo1234' }); go(); };
  if (import.meta.env.DEV && password === 'dev') setAuthed(true);
  return <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} onBlur={demo} />;
}`,
        'src/NewPin.tsx': `import { useState } from 'react';
export function NewPin() { const [pin, setPin] = useState(''); const [firstPin, setFirstPin] = useState(''); const [step, setStep] = useState('one'); const [error, setError] = useState('');
  const next = () => { if (step === 'one') { setFirstPin(pin); setStep('two'); } else if (pin === firstPin) setStep('done'); };
  const change = (newPassword: string, currentPassword: string) => { if (newPassword === currentPassword) setError('Choose a different one'); };
  return <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={next} />; }`,
        'src/Lock.tsx': `import * as SecureStore from 'expo-secure-store'; import { useState } from 'react';
export function Lock() { const [pin, setPin] = useState(''); const [unlocked, setUnlocked] = useState(false);
  const open = async () => { if (pin === (await SecureStore.getItemAsync('pin'))) setUnlocked(true); };
  return <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={open} />; }`,
        'src/Till.tsx': `import { db } from './db'; import { useState } from 'react';
export function Till() { const [pin, setPin] = useState(''); const [user, setUser] = useState<any>(null);
  const go = async (name: string) => { const u = await db.users.get(name); if (u?.pin === pin) setUser(u); };
  return <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={() => go('a')} />; }`,
        'src/db.ts': `import Dexie from 'dexie'; export const db: any = new Dexie('till'); db.version(1).stores({ users: 'name, pin' });`,
        'src/Join.tsx': `import { useNavigate } from 'react-router-dom'; import { useState, useEffect } from 'react';
export function Join() { const navigate = useNavigate(); const [code, setCode] = useState(''); const [room, setRoom] = useState<any>(null);
  useEffect(() => { fetch('/api/rooms/1').then((r) => r.json()).then(setRoom); }, []);
  const go = () => { if (code === room.join_code) navigate('/play/' + room.id); };
  return <input value={code} onChange={(e) => setCode(e.target.value)} onBlur={go} />; }`,
      },
    }, async (files) => expect(short(await run(browserLogin, files))).toEqual([]));
  });
});

describe('browser-only-admin, in front of other servers', () => {
  describe('finds', () => {
    each({
      'a Vercel function beside a Vite app': {
        'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vite":"7.0.0","@vercel/postgres":"0.10.0"}}',
        'src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.tsx': `import { useEffect, useState } from 'react';
export default function Admin() { const [l, setL] = useState<any[]>([]); useEffect(() => { fetch('/api/leads').then((r) => r.json()).then(setL); }, []); return <p>{l.length}</p>; }`,
        'api/leads.ts': `import { sql } from '@vercel/postgres';
import type { VercelRequest, VercelResponse } from '@vercel/node';
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const { rows } = await sql\`SELECT * FROM leads ORDER BY created_at DESC\`;
  res.status(200).json(rows);
}`,
      },
      'a Netlify function': {
        'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vite":"7.0.0","pg":"8.0.0"}}',
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={sessionStorage.getItem('admin') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/.netlify/functions/submissions').then((r) => r.json()); return <p />; }`,
        'netlify/functions/submissions.js': `const { Client } = require('pg');
exports.handler = async () => { const c = new Client(); await c.connect(); const { rows } = await c.query('SELECT * FROM submissions'); return { statusCode: 200, body: JSON.stringify(rows) }; };`,
      },
      'a server route of SvelteKit': {
        'package.json': '{"dependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0","vite":"7.0.0"}}',
        'src/routes/admin/+page.svelte': `<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  let users = $state([]);
  onMount(async () => {
    if (localStorage.getItem('isAdmin') !== 'true') { goto('/login'); return; }
    users = await (await fetch('/api/users')).json();
  });
  const remove = (id) => fetch(\`/api/users/\${id}\`, { method: 'DELETE' });
</script>
{#each users as u}<button onclick={() => remove(u.id)}>{u.email}</button>{/each}`,
        'src/routes/api/users/+server.ts': `import { json } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { users } from '$lib/server/schema';
export const GET = async () => json(await db.select().from(users));`,
        'src/routes/api/users/[id]/+server.ts': `import { db } from '$lib/server/db';
import { users } from '$lib/server/schema';
import { eq } from 'drizzle-orm';
export const DELETE = async ({ params }) => { await db.delete(users).where(eq(users.id, params.id)); return new Response(null, { status: 204 }); };`,
      },
      'a server route of Nuxt': {
        'package.json': '{"dependencies":{"nuxt":"4.0.0"}}',
        'pages/admin/index.vue': `<script setup>
definePageMeta({ middleware: 'admin' });
const { data: bookings } = await useFetch('/api/bookings');
</script><template><li v-for="b in bookings">{{ b.email }}</li></template>`,
        'middleware/admin.ts': `export default defineNuxtRouteMiddleware(() => { if (import.meta.client && localStorage.getItem('isAdmin') !== 'true') return navigateTo('/login'); });`,
        'server/api/bookings.get.ts': `import { db } from '~/server/db';
export default defineEventHandler(async () => db.booking.findMany({ orderBy: { date: 'asc' } }));`,
      },
      'a guard and a service of Angular': {
        'package.json': '{"dependencies":{"@angular/core":"20.0.0","@angular/router":"20.0.0","express":"5.0.0","mongoose":"8.0.0"}}',
        'src/app/app.routes.ts': `import { Routes } from '@angular/router';
import { adminGuard } from './admin.guard';
export const routes: Routes = [
  { path: '', loadComponent: () => import('./home.component').then((m) => m.HomeComponent) },
  { path: 'admin', canActivate: [adminGuard], loadComponent: () => import('./admin.component').then((m) => m.AdminComponent) },
];`,
        'src/app/home.component.ts': `import { Component } from '@angular/core'; @Component({ template: '' }) export class HomeComponent {}`,
        'src/app/admin.guard.ts': `import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
export const adminGuard: CanActivateFn = () => localStorage.getItem('role') === 'admin' ? true : inject(Router).createUrlTree(['/login']);`,
        'src/app/admin.component.ts': `import { Component, inject } from '@angular/core';
import { CustomersService } from './customers.service';
@Component({ selector: 'app-admin', template: '' })
export class AdminComponent { private customers = inject(CustomersService); rows: any[] = []; ngOnInit() { this.customers.all().subscribe((r) => (this.rows = r)); } }`,
        'src/app/customers.service.ts': `import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
@Injectable({ providedIn: 'root' })
export class CustomersService { private http = inject(HttpClient); all() { return this.http.get<any[]>('/api/customers'); } remove(id: string) { return this.http.delete(\`/api/customers/\${id}\`); } }`,
        'server/index.js': `const express = require('express');
const Customer = require('./models/Customer');
const app = express();
app.get('/api/customers', async (req, res) => { res.json(await Customer.find()); });
app.delete('/api/customers/:id', async (req, res) => { await Customer.findByIdAndDelete(req.params.id); res.json({ ok: true }); });`,
        'server/models/Customer.js': `const mongoose = require('mongoose'); module.exports = mongoose.model('Customer', new mongoose.Schema({ name: String, email: String }));`,
      },
      'a Firestore query that has a name': {
        'package.json': FIRE,
        'firestore.rules': `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if true;
    }
  }
}`,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={sessionStorage.getItem('admin') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `import { useEffect, useState } from 'react';
import { collection, query, orderBy, getDocs } from 'firebase/firestore';
import { db } from './firebase';
export default function Admin() {
  const [orders, setOrders] = useState([]);
  useEffect(() => {
    const load = async () => {
      const q = query(collection(db, 'orders'), orderBy('createdAt', 'desc'));
      const snap = await getDocs(q);
      setOrders(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    };
    load();
  }, []);
  return <ul>{orders.map((o) => <li key={o.id}>{o.email}</li>)}</ul>;
}`,
        'src/firebase.js': `import { getFirestore } from 'firebase/firestore'; export const db = getFirestore();`,
      },
      'the older style of Firebase': {
        'firestore.rules': `service cloud.firestore { match /databases/{db}/documents { match /orders/{id} { allow read, write: if true; } } }`,
        'public/admin.html': `<html><body><ul id="o"></ul><script>
if (localStorage.getItem('adminLoggedIn') !== 'true') location.href = 'login.html';
const db = firebase.firestore();
db.collection('orders').orderBy('date').onSnapshot((snap) => snap.forEach((d) => { o.innerHTML += d.data().email; }));
function del(id) { db.collection('orders').doc(id).delete(); }
</script></body></html>`,
      },
      'an open Realtime Database': {
        'package.json': FIRE,
        'database.rules.json': `{
  "rules": {
    ".read": true,
    ".write": true
  }
}`,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={sessionStorage.getItem('admin') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `import { ref, onValue, remove } from 'firebase/database'; import { db } from './fb';
export default function Admin() { const bookingsRef = ref(db, 'bookings'); onValue(bookingsRef, (s) => console.log(s.val())); const del = (id) => remove(ref(db, 'bookings/' + id)); return <button onClick={() => del(1)}>x</button>; }`,
        'src/fb.js': 'export const db = {};',
      },
      'an admin page that is only a state': {
        'package.json': SPA,
        'src/App.tsx': `import { useState } from 'react';
import { Dashboard } from './Dashboard';
import { Home } from './Home';
export default function App() {
  const [isAdmin, setIsAdmin] = useState(localStorage.getItem('isAdmin') === 'true');
  const [page, setPage] = useState('home');
  return <div>{isAdmin && <button onClick={() => setPage('admin')}>Admin</button>}{page === 'admin' && <Dashboard />}{page === 'home' && <Home />}</div>;
}`,
        'src/Home.tsx': `export const Home = () => <p>Hi</p>;`,
        'src/Dashboard.tsx': `import { useEffect, useState } from 'react';
import { supabase } from './supabase';
export function Dashboard() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { supabase.from('bookings').select('*').then(({ data }: any) => setRows(data)); }, []);
  return <>{rows.map((r) => <p key={r.id}>{r.email}</p>)}</>;
}`,
        'src/supabase.ts': `export const supabase: any = {};`,
        'supabase/migrations/001.sql': `create table public.bookings (id uuid primary key, name text, email text, phone text);
alter table public.bookings enable row level security;
create policy "anyone can read" on public.bookings for select using (true);`,
      },
      'a server whose key opens every table': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders').then(r => r.json()); fetch('/api/orders/1', { method: 'DELETE' }); return <p />; }`,
        'server/index.js': `import express from 'express';
import { supabase } from './supabase.js';
const app = express();
app.get('/api/orders', async (req, res) => { const { data } = await supabase.from('orders').select('*'); res.json(data); });
app.delete('/api/orders/:id', async (req, res) => { await supabase.from('orders').delete().eq('id', req.params.id); res.end(); });`,
        'server/supabase.js': `import { createClient } from '@supabase/supabase-js'; export const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);`,
      },
      'a route over a table that everybody may read': {
        'package.json': NEXT_PKG,
        'app/admin/page.tsx': `'use client';
import { useEffect, useState } from 'react';
export default function Admin() { const [r, setR] = useState<any[]>([]);
  useEffect(() => { if (localStorage.getItem('isAdmin') !== 'true') location.href = '/'; fetch('/api/bookings').then((x) => x.json()).then(setR); }, []);
  return <p>{r.length}</p>; }`,
        'app/api/bookings/route.ts': `import { supabase } from '@/lib/supabase';
export async function GET() { const { data } = await supabase.from('bookings').select('*'); return Response.json(data); }`,
        'lib/supabase.ts': `import { createClient } from '@supabase/supabase-js'; export const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);`,
        'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
        'supabase/migrations/001.sql': `create table bookings (id uuid primary key, name text, email text, phone text);
alter table bookings enable row level security;
create policy "read" on bookings for select using (true);`,
      },
      'a response model with the address in it': {
        'web/package.json': SPA,
        'web/src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'web/src/Admin.tsx': `export default function Admin() { fetch('/api/employees'); return <p />; }`,
        'py/requirements.txt': 'fastapi\n',
        'py/main.py': `from fastapi import FastAPI
from schemas import EmployeeOut
app = FastAPI()

@app.get("/api/employees", response_model=list[EmployeeOut])
def employees():
    return db.query(Employee).all()
`,
        'py/schemas.py': `from pydantic import BaseModel, EmailStr
class EmployeeOut(BaseModel):
    id: int
    name: str
    email: EmailStr
`,
      },
      'middleware that asks nobody who they are': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders'); return <p />; }`,
        'server/index.js': `import express from 'express';
import { stamp, needsPage } from './mw.js';
const app = express();
const before = [stamp, needsPage];
app.get('/api/orders', before, (req, res, next) => { console.log(req.url); next(); }, async (req, res) => {
  if (process.env.NODE_ENV !== 'production') console.log('orders');
  res.json(await db.query('select * from orders'));
});`,
        'server/mw.js': `export const stamp = (req, res, next) => { req.at = Date.now(); next(); };
export const needsPage = (req, res, next) => (Number(req.query.page) > 0 ? next() : res.status(400).json({ error: 'page' }));`,
      },
      'the real server beside a mock one': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders'); return <p />; }`,
        'mocks/server.js': `const express = require('express'); const app = express(); app.get('/api/orders', requireAdmin, (req, res) => res.json([]));`,
        'server/index.js': `import express from 'express'; const app = express();
app.get('/api/orders', async (req, res) => res.json(await db.query('select * from orders')));`,
      },
    }, async (files) => expect((await run(browserOnlyAdmin, files)).map((f) => f.severity)).toEqual(['critical']));
  });
  describe('stays quiet about', () => {
    each({
      'a route that hides itself from others': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('token') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders').then(r => r.json()); return <p />; }`,
        'server.js': `import express from 'express';
import { whoIs } from './who.js';
import { db } from './db.js';
const app = express();
app.get('/api/orders', async (req, res) => {
  const me = await whoIs(req);
  if (!me?.admin) return res.status(404).end();
  res.json((await db.query('select * from orders')).rows);
});`,
        'who.js': `import { db } from './db.js';
export async function whoIs(req) { const sid = /sid=(\\w+)/.exec(req.headers.cookie ?? '')?.[1]; return sid && (await db.query('select * from sessions where id = $1', [sid])).rows[0]; }`,
        'db.js': `export const db = {};`,
      },
      'guards in a list, in place and by address': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders'); fetch('/api/customers'); fetch('/api/leads'); fetch('/api/payments'); fetch('/api/bookings'); fetch('/api/invoices'); return <p />; }`,
        'server/index.js': `import express from 'express';
import { guard, load } from './mw.js';
const app = express();
const bosses = [load, guard];
app.get('/api/orders', ...bosses, async (req, res) => res.json(await db.query('select * from orders')));
app.get('/api/customers', bosses, async (req, res) => res.json(await db.query('select * from customers')));
app.get('/api/leads', (req, res, next) => (req.get('x-office') === process.env.OFFICE ? next() : res.end()), async (req, res) => res.json(await db.query('select * from leads')));
app.get('/api/payments', async (req, res) => { if (req.query.k !== process.env.REPORT_LINK) return res.end(); res.json(await db.query('select * from payments')); });
app.get('/api/bookings', async (req, res) => { if (!OFFICE.includes(req.ip)) return res.end(); res.json(await db.query('select * from bookings')); });
app.get('/api/invoices', [load, guard], async (req, res) => res.json(await db.query('select * from invoices')));`,
        'server/mw.js': `export const load = (req, res, next) => { req.me = find(req); next(); };
export const guard = (req, res, next) => (req.me?.boss ? next() : res.status(404).end());`,
      },
      'a guard of FastAPI that is given the role': {
        'web/package.json': SPA,
        'web/src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('role') === 'admin' ? <Admin /> : <Navigate to="/login" />} /></Routes>; }`,
        'web/src/Admin.tsx': `export default function Admin() { fetch('/api/orders'); fetch('/api/customers'); fetch('/api/leads'); return <p />; }`,
        'api/requirements.txt': 'fastapi\nflask\n',
        'api/main.py': `from fastapi import FastAPI, Depends
from roles import RoleChecker, allow
app = FastAPI()
boss = RoleChecker(["admin"])

@app.get("/api/orders")
def orders(ok: bool = Depends(boss)):
    return db.query(Order).all()

@app.get("/api/customers", dependencies=[Depends(allow("admin"))])
def customers():
    return db.query(Customer).all()
`,
        'api/roles.py': `from fastapi import Depends, HTTPException
class RoleChecker:
    def __init__(self, roles): self.roles = roles
    def __call__(self, user=Depends(who)):
        if user.role not in self.roles: raise HTTPException(status_code=403)
        return True
def allow(role):
    return RoleChecker([role])
`,
        'api/legacy.py': `from flask import Flask, g, jsonify
app = Flask(__name__)
@app.route("/api/leads")
def leads():
    if not g.get("is_admin"):
        return jsonify(error="nothing here"), 404
    return jsonify(rows("SELECT * FROM leads"))
`,
      },
      'a page behind the password of nginx': {
        'requirements.txt': 'flask\n',
        'deploy/nginx.conf': `server {
  location / { root /srv/site; }
  location /admin { auth_basic "Staff only"; auth_basic_user_file /etc/nginx/.htpasswd; proxy_pass http://app:5000; }
}`,
        'static/admin/index.html': `<html><body><script>fetch('/admin/api/orders').then(r => r.json()).then(console.log);</script></body></html>`,
        'app.py': `from flask import Flask, jsonify
app = Flask(__name__)
@app.route('/admin/api/orders')
def orders():
    return jsonify(db.execute('SELECT * FROM orders').fetchall())
`,
      },
      'server routes of SvelteKit that check': {
        'package.json': '{"dependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0","vite":"7.0.0"}}',
        'src/routes/admin/+page.svelte': `<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  onMount(async () => {
    if (!localStorage.getItem('role')) goto('/login');
    await fetch('/api/users'); await fetch('/api/orders'); await fetch('/api/products');
  });
</script>`,
        'src/routes/api/users/+server.ts': `import { json, error } from '@sveltejs/kit';
import { db } from '$lib/server/db';
export const GET = async ({ locals }) => { if (locals.user?.role !== 'admin') error(404); return json(await db.query.users.findMany()); };`,
        'src/routes/api/orders/+server.ts': `import { json } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { adminOnly } from '$lib/server/guard';
import { orders } from '$lib/server/schema';
export const GET = async (event) => { adminOnly(event); return json(await db.select().from(orders)); };`,
        'src/routes/api/products/+server.ts': `import { json } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { products } from '$lib/server/schema';
export const GET = async () => json(await db.select().from(products));`,
        'src/lib/server/guard.ts': `import { error } from '@sveltejs/kit';
export function adminOnly(event) { if (event.locals.user?.role !== 'admin') throw error(403); }`,
      },
      'a hook in front of all server routes': {
        'package.json': '{"dependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0","vite":"7.0.0"}}',
        'src/hooks.server.ts': `import { error } from '@sveltejs/kit';
export const handle = async ({ event, resolve }) => { const s = await lookup(event.cookies.get('sid')); if (event.url.pathname.startsWith('/api') && s?.role !== 'admin') error(403); return resolve(event); };`,
        'src/routes/admin/+page.svelte': `<script>
  import { onMount } from 'svelte';
  onMount(async () => { if (!localStorage.getItem('role')) location.href = '/login'; await fetch('/api/orders'); });
</script>`,
        'src/routes/api/orders/+server.ts': `import { json } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { orders } from '$lib/server/schema';
export const GET = async () => json(await db.select().from(orders));`,
      },
      'a Vercel function with a shared check': {
        'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vite":"7.0.0"}}',
        'src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.tsx': `export default function Admin() { fetch('/api/leads'); fetch('/api/orders'); return <p />; }`,
        'api/_lib/session.ts': `export async function who(req: any) { const sid = req.headers.cookie?.split('sid=')[1]; return sid ? lookup(sid) : null; }`,
        'api/leads.ts': `import { who } from './_lib/session';
export default async function handler(req: any, res: any) {
  const me = await who(req); if (!me) return res.status(200).json([]);
  res.json((await sql('SELECT * FROM leads')).rows);
}`,
        'api/orders.ts': `import { withAdmin } from '@acme/vercel-guard';
export default withAdmin(async (req: any, res: any) => { res.json((await sql('SELECT * FROM orders')).rows); });`,
      },
      'a Realtime Database with rules': {
        'package.json': FIRE,
        'database.rules.json': `{ "rules": { "products": { ".read": true }, "bookings": { ".read": "auth.token.admin === true", ".write": "auth.token.admin === true" } } }`,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={sessionStorage.getItem('admin') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `import { ref, onValue, remove } from 'firebase/database'; import { db } from './fb';
export default function Admin() { onValue(ref(db, 'products'), console.log); onValue(ref(db, 'bookings'), console.log); remove(ref(db, 'bookings/1')); return <p />; }`,
        'src/fb.js': 'export const db = {};',
      },
      'a route and a server action over a guarded table': {
        'package.json': NEXT_PKG,
        'app/admin/page.tsx': `'use client';
import { useEffect, useState } from 'react';
import { deleteOrder } from './actions';
export default function Admin() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { if (!localStorage.getItem('role')) window.location.href = '/login'; fetch('/api/orders').then((r) => r.json()).then(setRows); }, []);
  return <>{rows.map((r) => <button key={r.id} onClick={() => deleteOrder(r.id)}>{r.email}</button>)}</>;
}`,
        'app/admin/actions.ts': `'use server';
import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';
export async function deleteOrder(id: string) { const supabase = await createClient(); await supabase.from('orders').delete().eq('id', id); revalidatePath('/admin'); }`,
        'app/api/orders/route.ts': `import { createClient } from '@/utils/supabase/server';
export async function GET() { const supabase = await createClient(); const { data } = await supabase.from('orders').select('*'); return Response.json(data); }`,
        'utils/supabase/server.ts': `import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
export async function createClient() { const store = await cookies(); return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { cookies: { getAll: () => store.getAll() } }); }`,
        'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
        'supabase/migrations/001.sql': `create table orders (id uuid primary key, email text); alter table orders enable row level security;
create policy "a" on orders for all using (public.is_admin());`,
      },
      'a server that has only the public key': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders').then(r => r.json()); fetch('/api/orders/1', { method: 'DELETE' }); return <p />; }`,
        'server/index.js': `import express from 'express';
import { supabase } from './supabase.js';
const app = express();
app.get('/api/orders', async (req, res) => { const { data } = await supabase.from('orders').select('*'); res.json(data); });
app.delete('/api/orders/:id', async (req, res) => { await supabase.from('orders').delete().eq('id', req.params.id); res.end(); });`,
        'server/supabase.js': `import { createClient } from '@supabase/supabase-js'; export const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);`,
      },
      'lists that leave out everything personal': {
        'web/package.json': SPA,
        'web/src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'web/src/Admin.tsx': `export default function Admin() { fetch('/api/users'); fetch('/api/members'); fetch('/api/people'); fetch('/api/employees'); fetch('/api/staff'); return <p />; }`,
        'api/package.json': '{"dependencies":{"express":"5.0.0","mongoose":"8.0.0"}}',
        'api/server.js': `const express = require('express'); const { User, Member, Person } = require('./models'); const app = express();
app.get('/api/users', async (req, res) => { const users = await User.find(); res.json(users.map((u) => ({ id: u._id, name: u.name, avatar: u.avatar }))); });
app.get('/api/members', async (req, res) => { res.json(await Member.find({ active: true }, 'name avatar')); });
app.get('/api/people', async (req, res) => { res.json(await Person.find({}, { name: 1, avatar: 1 })); });`,
        'py/requirements.txt': 'fastapi\nflask\n',
        'py/main.py': `from fastapi import FastAPI
from schemas import EmployeeOut
app = FastAPI()

@app.get("/api/employees", response_model=list[EmployeeOut])
def employees():
    return db.query(Employee).all()
`,
        'py/schemas.py': `from pydantic import BaseModel
class EmployeeOut(BaseModel):
    id: int
    name: str
    photo_url: str
`,
        'py/old.py': `from flask import Flask, jsonify
app = Flask(__name__)
@app.route("/api/staff")
def staff():
    rows = Staff.query.all()
    return jsonify([{"id": s.id, "name": s.name} for s in rows])
`,
      },
      'a mock server': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('token') ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
        'src/Admin.jsx': `export default function Admin() { fetch('/api/orders', { headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } }); return <p />; }`,
        'mock-server/index.js': `const express = require('express'); const app = express();
app.get('/api/orders', (req, res) => res.json(db.query('select * from orders')));`,
      },
      'a role from a sign-in service': {
        'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","@clerk/clerk-react":"5.0.0","express":"5.0.0","vite":"7.0.0"}}',
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import { useUser } from '@clerk/clerk-react';
import Admin from './Admin';
function OnlyAdmin({ children }) { const { user, isLoaded } = useUser(); if (!isLoaded) return null; return user?.publicMetadata?.role === 'admin' ? children : <Navigate to="/" />; }
export default function App() { return <Routes><Route path="/admin" element={<OnlyAdmin><Admin /></OnlyAdmin>} /></Routes>; }`,
        'src/Admin.jsx': `import { useAuth } from '@clerk/clerk-react';
export default function Admin() { const { getToken } = useAuth(); const load = async () => fetch('/api/orders', { headers: { Authorization: 'Bearer ' + await getToken() } }); return <button onClick={load}>x</button>; }`,
        'server/index.js': `import express from 'express'; import { clerkMiddleware, requireAuth } from '@clerk/express'; const app = express(); app.use(clerkMiddleware());
app.get('/api/orders', requireAuth(), onlyAdmins, async (req, res) => res.json(await db.query('select * from orders')));
function onlyAdmins(req, res, next) { return req.auth.sessionClaims.metadata.role === 'admin' ? next() : res.status(403).end(); }`,
      },
      'an answer of the server': {
        'frontend/package.json': SPA,
        'frontend/src/App.tsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import Admin from './Admin';
function Gate({ children }: any) { const [me, setMe] = useState<any>(null); const [done, setDone] = useState(false);
  useEffect(() => { fetch('/api/me/', { credentials: 'include' }).then((r) => r.json()).then(setMe).finally(() => setDone(true)); }, []);
  if (!done) return null; return me?.is_staff ? children : <Navigate to="/login" />; }
export default function App() { return <Routes><Route path="/admin" element={<Gate><Admin /></Gate>} /></Routes>; }`,
        'frontend/src/Admin.tsx': `export default function Admin() { fetch('/api/orders/'); return <p />; }`,
        'backend/requirements.txt': 'django\ndjangorestframework\n',
        'backend/shop/views.py': `from rest_framework import viewsets, permissions
class OrderViewSet(viewsets.ModelViewSet):
    queryset = Order.objects.all()
    permission_classes = [permissions.IsAdminUser]
`,
        'backend/shop/urls.py': `from rest_framework.routers import DefaultRouter
router = DefaultRouter()
router.register("orders", OrderViewSet)
urlpatterns = router.urls
`,
      },
      'everything harmless that an admin page also loads': {
        'package.json': FULL,
        'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin'; import OurTeam from './OurTeam';
import { useAuth } from './auth';
function AdminOnly({ children }) { const { isAdmin } = useAuth(); return isAdmin ? children : <Navigate to="/login" />; }
export default function App() { return <Routes><Route path="/staff" element={<OurTeam />} /><Route path="/admin" element={<AdminOnly><Admin /></AdminOnly>} /></Routes>; }`,
        'src/auth.js': `import { createContext, useContext } from 'react';
export const Ctx = createContext(null);
export const useAuth = () => ({ isAdmin: localStorage.getItem('role') === 'admin' });`,
        'src/OurTeam.jsx': `import { supabase } from './sb'; export default function OurTeam() { supabase.from('staff').select('name, photo, bio').then(console.log); return <p />; }`,
        'src/Admin.jsx': `import { supabase } from './sb'; import axios from 'axios';
const api = axios.create({ baseURL: '/api/v1' });
export default function Admin() {
  supabase.from('products').select('*').then(console.log);
  const remove = (id) => supabase.from('products').delete().eq('id', id);
  supabase.from('orders').select('*').then(console.log);
  supabase.from('invoices').select('*').then(console.log);
  supabase.rpc('admin_list_users').then(console.log);
  fetch('/api/auth/me'); fetch('/api/notifications'); fetch('/api/health'); api.get('/customers');
  const out = () => fetch('/api/auth/logout', { method: 'POST' });
  return <button onClick={() => remove(1)}>x</button>; }`,
        'src/sb.js': 'export const supabase = {};',
        'server/index.js': `import express from 'express'; import { requireUser, requireAdmin } from './mw.js'; import customers from './customers.js'; const app = express();
app.use('/v1/customers', requireAdmin, customers);
app.get('/api/auth/me', (req, res) => res.json(req.user ?? null));
app.post('/api/auth/logout', async (req, res) => { await db.query('delete from sessions where id = $1', [req.sid]); res.end(); });
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/notifications', requireUser, (req, res) => res.json(listFor(req.user.id)));`,
        'server/customers.js': `import { Router } from 'express'; const r = Router(); r.get('/', async (req, res) => res.json(await db.query('select * from customers'))); export default r;`,
        'server/mw.js': `export const requireUser = (req, res, next) => (req.user ? next() : res.status(401).end());
export const requireAdmin = (req, res, next) => (req.user?.role === 'admin' ? next() : res.status(403).end());`,
        'supabase/migrations/1.sql': `create table products (id uuid primary key, name text, price int); alter table products enable row level security;
create policy "all read" on products for select using (true);
create policy "admins" on products for all using (public.has_role(auth.uid(), 'admin'));
create table staff (id uuid primary key, name text, photo text, bio text); alter table staff enable row level security;
create policy "team" on staff for select using (true);
create table orders (id uuid primary key, email text); alter table orders enable row level security;
create policy "o" on orders for select using (public.is_admin());
create table invoices (id uuid primary key, email text); alter table invoices enable row level security;
create policy "i" on invoices for select using ((select authorize('invoices.read')));
create function admin_list_users() returns setof profiles language plpgsql security definer as $$ begin if not is_admin() then raise exception 'forbidden'; end if; return query select * from profiles; end $$;`,
      },
    }, async (files) => expect(short(await run(browserOnlyAdmin, files))).toEqual([]));
  });

  it('says that a table can be changed, and that a route changes data', async () => {
    const page = (call: string) => ({
      'package.json': BOTH,
      'src/App.jsx': `import { Routes, Route, Navigate } from 'react-router-dom';
import Admin from './Admin';
export default function App() { return <Routes><Route path="/admin" element={localStorage.getItem('isAdmin') === 'true' ? <Admin /> : <Navigate to="/" />} /></Routes>; }`,
      'src/Admin.jsx': `import { supabase } from './supabase';
export default function Admin() { const remove = (id) => ${call}; return <button onClick={() => remove(1)}>Delete</button>; }`,
      'server.js': `const app = require('express')();
app.delete('/api/orders/:id', async (req, res) => { await db.query('delete from orders where id = $1', [req.params.id]); res.end(); });`,
      'supabase/migrations/1.sql': 'create table orders (id uuid primary key, email text);',
    });
    const [table] = await run(browserOnlyAdmin, page(`supabase.from('orders').delete().eq('id', id)`));
    expect(table?.message).toContain('the table orders (supabase/migrations/1.sql:1) can be changed by anyone');
    const [route] = await run(browserOnlyAdmin, page('fetch(`/api/orders/${id}`, { method: "DELETE" })'));
    expect(route?.message).toContain('DELETE /api/orders/:id (server.js:2) changes data for whoever calls it');
  });
});
