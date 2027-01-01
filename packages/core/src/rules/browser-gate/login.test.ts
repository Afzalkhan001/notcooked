// browser-login: what a right password shows, and passwords that come along with the page.
import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings, NEXT_PKG } from '../../test-helpers.js';

afterAll(cleanupProjects);

const SPA = '{"dependencies":{"react":"19.0.0","solid-js":"1.9.0","vue":"3.5.0","svelte":"5.0.0","vite":"7.0.0"}}';
const check = (files: Record<string, string>) => checkMarked('browser-login', { 'package.json': SPA, ...files });
const cases = (all: Record<string, Record<string, string>>) => {
  for (const [name, files] of Object.entries(all)) it(name, () => check(files));
};

describe('a right password that shows what was locked, whatever the switch is called', () => {
  const react = (right: string, shown: string) => `import { useState } from 'react';
export function Cellar() {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState('');
  const check = () => {
    ${right}
  };
  ${shown}
}
`;
  const FIELD = '<input type="password" value={pin} onChange={(e) => setPin(e.target.value)} onBlur={check} />';
  const HIT = `if (pin === '73158') setOpen(true); // BUG`;
  cases({
    'an early return of the form': { 'src/Cellar.jsx': react(HIT, `if (!open) return ${FIELD};\n  return <StockList />;`) },
    'an early return of the page': { 'src/Cellar.jsx': react(HIT, `if (open) {\n    return <StockList />;\n  }\n  return ${FIELD};`) },
    'a part of the page': { 'src/Cellar.jsx': react(HIT, `return <main>${FIELD}{open && <StockList />}</main>;`) },
    'one of two parts': { 'src/Cellar.jsx': react(HIT, `return open ? <StockList /> : ${FIELD};`) },
    'the children of a wrapper': { 'src/Cellar.jsx': react(HIT, `return open ? children : ${FIELD};`).replace('Cellar()', 'Cellar({ children })') },
    'a comparison that is kept first, and letters that do not matter': {
      'src/Cellar.jsx': react(`const same = pin.trim().toLowerCase() === CELLAR_PASSWORD.toLowerCase(); // BUG\n    setOpen(same);`, `if (!open) return ${FIELD};\n  return <StockList />;`).replace('export', `const CELLAR_PASSWORD = 'Old-Oak-Barrel';\nexport`),
    },
    'Solid': {
      'src/Cellar.tsx': `import { createSignal, Show } from 'solid-js';
export function Cellar() {
  const [visible, setVisible] = createSignal(false);
  let field;
  const check = () => { if (field.value === PASSCODE) setVisible(true); }; // BUG
  return <main><input type="password" ref={field} onBlur={check} /><Show when={visible()}><StockList /></Show></main>;
}
const PASSCODE = 'barrel-7';
`,
    },
    'Vue': {
      'src/Cellar.vue': `<script setup>
import { ref } from 'vue';
import StockList from './StockList.vue';
const visible = ref(false);
const pin = ref('');
function check() {
  if (pin.value === '73158') visible.value = true; // BUG
}
</script>
<template>
  <StockList v-if="visible" />
  <form v-else @submit.prevent="check"><input type="password" v-model="pin" /></form>
</template>
`,
    },
    'Svelte': {
      'src/Cellar.svelte': `<script>
  let visible = $state(false);
  let pin = $state('');
  async function check() {
    if ((await sha256(pin)) === PIN_HASH) visible = true; // BUG
  }
  const PIN_HASH = '9b74c9897bac770ffc029102a200c5de';
</script>
{#if visible}
  <StockList />
{:else}
  <input type="password" bind:value={pin} onblur={check} />
{/if}
`,
    },
    'Angular': {
      'src/app/cellar.component.ts': `import { Component } from '@angular/core';
@Component({ selector: 'app-cellar', templateUrl: './cellar.component.html' })
export class CellarComponent {
  visible = false;
  pin = '';
  check() {
    if (this.pin === '73158') this.visible = true; // BUG
  }
}
`,
      'src/app/cellar.component.html': `<app-stock *ngIf="visible"></app-stock>\n<input type="password" [(ngModel)]="pin" (blur)="check()" *ngIf="!visible">\n`,
    },
    'a state that the parent keeps': {
      'src/PinForm.jsx': `import { useState } from 'react';\nexport function PinForm({ setOpen }) {\n  const [pin, setPin] = useState('');\n  const check = () => { if (pin === '73158') setOpen(true); }; // BUG\n  return ${FIELD};\n}\n`,
      'src/Cellar.jsx': `import { useState } from 'react';\nimport { PinForm } from './PinForm';\nexport function Cellar() {\n  const [open, setOpen] = useState(false);\n  return open ? <StockList /> : <PinForm setOpen={setOpen} />;\n}\n`,
    },
    // Look the same and lock nothing.
    'a mark beside the field': { 'src/Cellar.jsx': react(`if (pin === '73158') setOpen(true);`, `return <main>${FIELD}{open && <span>That is right</span>}</main>;`) },
    'a colour': { 'src/Cellar.jsx': react(`if (pin === '73158') setOpen(true);`, `return <main className={open ? 'green' : 'grey'}>${FIELD}</main>;`) },
    'an effect that waits': { 'src/Cellar.jsx': react(`if (pin === '73158') setOpen(true);`, `useEffect(() => {\n    if (!open) return;\n    play();\n  }, [open]);\n  return ${FIELD};`) },
    'a new password that is typed twice': {
      'src/Change.vue': `<script setup>
import { ref } from 'vue';
const password = ref('');
const repeated = ref('');
const same = ref(false);
function check() { if (password.value === repeated.value) same.value = true; }
</script>
<template><input type="password" v-model="password"><input type="password" v-model="repeated"><SaveButton v-if="same" @click="check" /></template>
`,
    },
  });
});

describe('a typed password on its way to the comparison', () => {
  const page = (steps: string) => ({
    'public/prices.html': `<form id="gate"><input id="word" type="password"><button>Open</button></form>
<section id="prices" hidden><h2>Trade prices</h2></section>
<script type="module" src="./prices.js"></script>
`,
    'public/prices.js': steps,
  });
  const SUM = `9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08`;
  cases({
    'a hash in several steps, under plain names': page(`document.getElementById('gate').addEventListener('submit', async (event) => {
  event.preventDefault();
  const typed = document.getElementById('word').value;
  const bytes = new TextEncoder().encode(typed);
  const buffer = await crypto.subtle.digest('SHA-256', bytes);
  const answer = Array.from(new Uint8Array(buffer)).map((x) => x.toString(16).padStart(2, '0')).join('');
  if (answer === '${SUM}') document.getElementById('prices').hidden = false; // BUG
});
`),
    'an element with a type': {
      'src/prices.ts': `import { md5 } from './md5';
const field = document.querySelector<HTMLInputElement>('#password')!;
document.querySelector('#open')!.addEventListener('click', () => {
  const typed = (document.getElementById('password') as HTMLInputElement).value;
  const result = md5(typed);
  if (result !== '098f6bcd4621d373cade4e832627b4f6') return; // BUG
  document.getElementById('prices')!.hidden = false;
});
`,
      'src/md5.ts': `export function md5(text: string): string {\n  return run(text);\n}\n`,
    },
    // The same hash of something that nobody types as a password.
    'the sum of a file': {
      'src/upload.ts': `document.getElementById('file')!.addEventListener('change', async (event) => {
  const file = (event.target as HTMLInputElement).files![0];
  const sum = hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  if (sum === '${SUM}') document.getElementById('sample')!.hidden = false;
});
`,
    },
  });
});

describe('a password that comes along with the page', () => {
  const box = (head: string, name: string) => `'use client';
import { useState } from 'react';
export function Box(${head}) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const check = () => { if (typed === ${name}) setOpen(true); };
  return open ? <Recipe /> : <input type="password" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={check} />;
}
`;
  const BUG = (code: string) => code.replace('setOpen(true); };', 'setOpen(true); }; // BUG');
  const page = (attr: string, before = '') => `import { Box } from '@/components/box';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/session';
export default async function Page({ params }) {
  const recipe = await db.recipe.findUnique({ where: { id: (await params).id } });
  ${before}
  return <Box ${attr} />;
}
`;
  const next = (boxCode: string, pageCode: string) => ({ 'package.json': NEXT_PKG, 'components/box.tsx': boxCode, 'app/recipes/[id]/page.tsx': pageCode });
  cases({
    'a field of a record': next(BUG(box('{ passcode }: { passcode: string }', 'passcode')), page('passcode={recipe.passcode}')),
    'through the props object': next(BUG(box('props: Props', 'props.unlockPin')), page('unlockPin={recipe.pin}')),
    'a setting that only the server should know': next(BUG(box('{ password }: Props', 'password')), page('password={process.env.KITCHEN_PASSWORD}')),
    'unpacked before it is handed on': next(BUG(box('{ passcode }: Props', 'passcode')), page('passcode={passcode}', 'const { passcode } = recipe;')),
    'Svelte': {
      'package.json': '{"devDependencies":{"@sveltejs/kit":"2.0.0","svelte":"5.0.0"}}',
      'src/lib/Box.svelte': `<script>
  let { passcode, children } = $props();
  let typed = $state('');
  let open = $state(false);
  const check = () => { if (typed === passcode) open = true; }; // BUG
</script>
{#if open}{@render children()}{:else}<input type="password" bind:value={typed} onblur={check}>{/if}
`,
      'src/routes/recipes/[id]/+page.svelte': `<script>\n  import Box from '$lib/Box.svelte';\n  let { data } = $props();\n</script>\n<Box passcode={data.recipe.passcode}><p>{data.recipe.text}</p></Box>\n`,
      'src/routes/recipes/[id]/+page.server.js': `import { db } from '$lib/db';\nexport const load = async ({ params }) => ({ recipe: await db.recipe.findUnique({ where: { id: params.id } }) });\n`,
    },
    'Vue': {
      'package.json': '{"dependencies":{"nuxt":"3.15.0","vue":"3.5.0"}}',
      'components/Box.vue': `<script setup lang="ts">
const props = defineProps<{ passcode: string }>();
const typed = ref('');
const open = ref(false);
function check() {
  if (typed.value === props.passcode) open.value = true; // BUG
}
</script>
<template><slot v-if="open" /><input v-else type="password" v-model="typed" @blur="check"></template>
`,
      'pages/recipes/[id].vue': `<script setup>\nconst { data: recipe } = await useFetch('/api/recipes/' + useRoute().params.id);\n</script>\n<template><Box :passcode="recipe.passcode"><p>{{ recipe.text }}</p></Box></template>\n`,
    },
    'a mark that the server writes into the page': {
      'package.json': '{"dependencies":{"express":"5.0.0","ejs":"3.1.0"}}',
      'views/recipe.ejs': `<section id="box" data-passcode="<%= recipe.passcode %>" hidden><%= recipe.text %></section>
<input type="password" id="typed">
<script>
const box = document.getElementById('box');
document.getElementById('typed').addEventListener('change', (event) => {
  if (event.target.value === box.dataset.passcode) box.hidden = false; // BUG
});
</script>
`,
    },
    // Look the same and give nothing away.
    'what was typed in the step before': {
      'src/Steps.jsx': `import { useState } from 'react';
import { Repeat } from './Repeat';
export function Steps() {
  const [form, setForm] = useState({ password: '' });
  return <Repeat password={form.password} onBack={() => setForm({ password: '' })} />;
}
`,
      'src/Repeat.jsx': `import { useState } from 'react';
export function Repeat({ password }) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const check = () => { if (typed === password) setOpen(true); };
  return open ? <SaveButton /> : <input type="password" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={check} />;
}
`,
    },
    'the pin of the one who is signed in': next(box('{ pin }: Props', 'pin'), page('pin={user.pin}', 'const user = await currentUser();')),
    'a pin that nobody fills': { 'src/Box.jsx': box('{ pin }', 'pin') },
    'the code to join a game': next(box('{ passcode }: Props', 'passcode'), page('passcode={game.passcode}', 'const game = await db.game.findFirst();')),
  });

  it('says how the password got there, and names only its field', async () => {
    const [f] = await findings(next(box('{ passcode }: Props', 'passcode'), page('passcode={recipe.passcode}')), ['browser-login']);
    expect(f!.severity).toBe('critical');
    expect(f!.message).toContain('passcode');
    expect(f!.message).toContain('app/recipes/[id]/page.tsx:7');
  });
});
