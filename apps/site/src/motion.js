// The moving picture behind a page. Every point is one character of the sample shop's real source. On the home page the same
// points form a drum of code (five wheels that turn as NotCooked reads them), a database with a seat belt, a sea and the
// NotCooked mark, as the page scrolls. Other pages show rings, a system or two lanes. Without WebGL the page is a normal page.
// With reduced motion each scene is one still picture.
import { VERTEX, FRAGMENT, LINE_VERTEX, LINE_FRAGMENT } from './shaders.js';

const root = document.documentElement;
const canvas = document.querySelector('#stage');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

// How a point is coloured in one formation. From GROUP up, the point belongs to a part that can be picked out.
const PLAIN = 0;
const ACCENT = 1;
const FADING = 2;
const SEVERITY = { critical: 3, high: 4, medium: 5, low: 6 };
const SEVERITY_COLOURS = { critical: '#ff4a22', high: '#ffb000', medium: '#ffe14d', low: '#8fb4ff' };
const GROUP = 10;

// How a point moves in one formation: 0 stays, above 0 flows from p to q, below 0 turns about z, WAVE rides the sea.
// At WHEEL and below, the point is wrapped around a wheel of the drum: p is x, angle and radius.
const WAVE = 9;
const WHEEL = -20;

const GROUNDS = {
  ink: { bg: '#0a0e17', fg: '#eef0ea', accent: '#ff4a22' },
  red: { bg: '#ff4a22', fg: '#0a0e17', accent: '#ffffff' },
  fog: { bg: '#dbe3ea', fg: '#0a0e17', accent: '#e8330c' },
  blue: { bg: '#2340ff', fg: '#ffffff', accent: '#ffe14d' },
};

// The drum: five wheels side by side, each with the same number of rows of code around it.
const WHEELS = 5;
const ACROSS = 36;
const UNIT = 6.4 / (WHEELS * ACROSS * 0.6 + (WHEELS - 1) * 2.4);
const ROW = 1.35 * UNIT;
const wheelX = (wheel) => (wheel - (WHEELS - 1) / 2) * (ACROSS * 0.6 + 2.4) * UNIT;

/** The shop's lines in the order NotCooked reads the files, with long ones wrapped, dealt out over the wheels. */
function readShop() {
  const { files, findings } = JSON.parse(document.querySelector('#shop').textContent);
  const lines = files.flatMap(([file, code], f) => [
    ...(f ? [{ file, pieces: [''] }] : []),
    ...code.map((text, i) => ({ file, line: i + 1, pieces: text.trimEnd().match(new RegExp(`.{1,${ACROSS}}`, 'g')) ?? [''], finding: findings.find((x) => x.file === file && x.line === i + 1) })),
  ]);
  let total = 0;
  for (const l of lines) {
    l.at = total;
    total += l.pieces.length;
  }
  const per = Math.ceil(total / WHEELS);
  const radius = (per * ROW) / TAU;
  const spot = (at) => ({ wheel: Math.floor(at / per), angle: ((at % per) / per) * TAU });
  // Each wheel comes to rest where it shows the most serious findings.
  const WEIGHT = { critical: 5, high: 3, medium: 2, low: 1 };
  const rest = Array.from({ length: WHEELS }, (_, w) => {
    const here = lines.filter((l) => l.finding && spot(l.at).wheel === w);
    const score = (turn) => here.reduce((s, l) => s + WEIGHT[l.finding.severity] * Math.max(0, Math.cos(spot(l.at).angle + turn)), 0);
    return Array.from({ length: 72 }, (_, i) => (-i / 72) * TAU).reduce((best, turn) => (score(turn) > score(best) + 1e-6 ? turn : best), 0);
  });
  return { lines, total, per, radius, spot, rest };
}

/** The points, and where they stand in each of the named scenes. */
function buildFormations(shop, names) {
  // Every character is there twice: it makes the code on the drum crisp, and gives the other shapes enough points.
  const chars = shop.lines.flatMap((l) => l.pieces.flatMap((piece, k) => [...piece].flatMap((ch, j) => (ch === ' ' ? [] : [0, 1].map(() => ({ ch, l, at: l.at + k, j }))))));
  const n = chars.length;
  // A fixed random sequence, so the picture is the same on every visit.
  let state = 7;
  const random = () => ((state = (state * 16807) % 2147483647) - 1) / 2147483646;
  const seeds = Float32Array.from({ length: n }, random);
  const make = (fn) => {
    const out = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) {
      const { p, q = p, move = 0, arc = 0, tone = PLAIN } = fn(i);
      out.set([...p, move, ...q, arc, tone], i * 9);
    }
    return out;
  };
  const ball = ([x, y, z], r) => {
    const a = random() * TAU;
    const c = random() * 2 - 1;
    const s = Math.sqrt(1 - c * c) * r;
    return [x + Math.cos(a) * s, y + c * r, z + Math.sin(a) * s];
  };
  const near = (p, d) => p.map((v) => v + (random() - 0.5) * d);
  // Points are dealt out to parts in a shuffled order, so a word does not travel as a block.
  const order = seeds.map((_, i) => i).sort((a, b) => seeds[a] - seeds[b]);
  const place = new Float32Array(n);
  order.forEach((i, k) => (place[i] = k / n));

  const RINGS = [0.42, 0.62, 0.82, 1.02, 1.24, 1.46];
  const around = RINGS.reduce((a, b) => a + b);
  const NODES = { visitors: [-2.05, 0, 0], api: [0, 0, 0], tables: [1.75, -0.8, 0], stripe: [1.75, 0.85, 0], messages: [-0.55, 1.3, 0] };

  const shapes = {
    drum: () => make((i) => {
      const { l, at, j } = chars[i];
      const { wheel, angle } = shop.spot(at);
      return { p: [wheelX(wheel) + (j - (ACROSS - 1) / 2) * 0.6 * UNIT, angle, shop.radius], q: [at / shop.total, 0, 0], move: WHEEL - wheel, tone: l.finding ? SEVERITY[l.finding.severity] : PLAIN };
    }),
    // One ring for each method. The four that are past their date have gaps and keep losing pieces.
    rings: () => make((i) => {
      let k = place[i] * around;
      let ring = 0;
      while (ring < 5 && k > RINGS[ring]) k -= RINGS[ring++];
      const past = ring < Number(canvas.dataset.past);
      let a = random() * TAU;
      if (past) a = Math.floor(random() * 5) * (TAU / 5) + random() * (0.62 + ring * 0.1) + ring;
      const radius = RINGS[ring] + (random() - 0.5) * 0.11;
      const p = [Math.cos(a) * radius, Math.sin(a) * radius, (random() - 0.5) * 0.16];
      if (past && random() < 0.24) return { p, q: [p[0] * 1.25 + (random() - 0.5) * 0.5, p[1] - 2.4 - random(), p[2] + (random() - 0.5)], move: 0.05 + random() * 0.07, tone: FADING };
      return { p, move: past ? -0.02 : -0.12 - (5 - ring) * 0.05, tone: GROUP + ring };
    }),
    // The sample booking app: who calls what.
    system: () => make((i) => {
      const k = place[i];
      const flow = (from, to, group, arc) => ({ p: near(NODES[from], 0.14), q: near(NODES[to], 0.14), move: 0.12 + random() * 0.16, arc, tone: GROUP + group });
      if (k < 0.08) return { p: ball(NODES.visitors, 0.24), tone: GROUP };
      if (k < 0.15) return flow('visitors', 'api', 1, 0.1);
      if (k < 0.43) return { p: ball(NODES.api, 0.56), move: 0, tone: GROUP + 2 };
      if (k < 0.5) return flow('api', 'tables', 3, 0.12);
      if (k < 0.72) {
        const disc = Math.floor(random() * 7);
        const a = random() * TAU;
        const r = Math.sqrt(random()) * 0.42;
        return { p: [NODES.tables[0] + Math.cos(a) * r, NODES.tables[1] - 0.36 + disc * 0.12, Math.sin(a) * r], tone: GROUP + 4 };
      }
      if (k < 0.82) return { p: ball(NODES.stripe, 0.28), tone: GROUP + 5 };
      if (k < 0.89) return flow('stripe', 'api', 6, 0.16);
      if (k < 0.95) return { p: ball(NODES.messages, 0.2), tone: GROUP + 7 };
      return flow('api', 'messages', 8, 0.05);
    }),
    // Two sessions head for one file. The second is turned away.
    lanes: () => make((i) => {
      const k = place[i];
      if (k < 0.34) return { p: near([0, 0, 0], 0.01).map((v, j) => v + (random() - 0.5) * [0.72, 1, 0.12][j]), tone: ACCENT };
      const y = (random() - 0.5) * 0.5;
      if (k < 0.68) return { p: [-3.6, y * 2.4, (random() - 0.5) * 0.8], q: [-0.36, y, 0], move: 0.1 + random() * 0.16, tone: PLAIN };
      return { p: [0.62 + random() * 0.1, y, 0], q: [3.6, y * 5, (random() - 0.5) * 1.6], move: 0.1 + random() * 0.16, tone: FADING };
    }),
    sea: () => make((i) => ({ p: [(random() - 0.5) * 11, 0, (random() - 0.5) * 8], move: WAVE })),
    // The NotCooked mark: a pan from above, which is also a magnifying glass, with a whole egg in it.
    mark: () => make((i) => {
      const k = place[i];
      const a = random() * TAU;
      if (k < 0.46) {
        const b = random() * TAU;
        const r = 1.19 + Math.cos(b) * 0.21;
        return { p: [Math.cos(a) * r - 0.2, Math.sin(a) * r + 0.2, Math.sin(b) * 0.21], tone: ACCENT };
      }
      if (k < 0.62) {
        const along = 1.3 + random() * 1.36;
        const across = (random() - 0.5) * 0.58;
        return { p: [(along + across) * Math.SQRT1_2 - 0.2, (across - along) * Math.SQRT1_2 + 0.2, (random() - 0.5) * 0.26], tone: ACCENT };
      }
      const y = random() * 2 - 1;
      const r = Math.sqrt(1 - y * y) * 0.62 * (1 - y * 0.16);
      return { p: [Math.cos(a) * r - 0.2, y * 0.77 + 0.24, Math.sin(a) * r], tone: PLAIN };
    }),
    // A database with a seat belt across it.
    guard: () => make((i) => {
      const k = place[i];
      if (k < 0.3) {
        const a = (random() - 0.5) * 3.3;
        return { p: [Math.sin(a) * 1.07, -0.78 * Math.sin(a) + (random() - 0.5) * 0.34, Math.cos(a) * 1.07], tone: ACCENT };
      }
      if (k < 0.37) return { p: [(random() - 0.5) * 0.56, (random() - 0.5) * 0.6, 1.17], tone: ACCENT };
      for (;;) {
        const a = (random() - 0.5) * 4.2;
        const part = random();
        const disc = Math.floor(random() * 3) - 1;
        // The lid on top, then the edges of the three discs, then their sides. Nobody sees the back.
        if (part < 0.13) {
          const [turn, r] = [random() * TAU, Math.sqrt(random()) * 0.97];
          return { p: [Math.sin(turn) * r, 1.1, Math.cos(turn) * r], tone: PLAIN };
        }
        const edge = part < 0.38;
        const y = disc * 0.8 + (edge ? (random() < 0.5 ? 0.3 : -0.3) : (random() - 0.5) * 0.6);
        // The belt and its buckle cover what is under them.
        if (Math.cos(a) > -0.1 && Math.abs(y + 0.78 * Math.sin(a)) < 0.22) continue;
        if (Math.abs(Math.sin(a)) < 0.33 && Math.cos(a) > 0 && Math.abs(y) < 0.36) continue;
        return { p: [Math.sin(a), y, Math.cos(a)], tone: PLAIN };
      }
    }),
  };
  return { n, chars, seeds, NODES, shapes: Object.fromEntries(names.map((name) => [name, shapes[name]()])) };
}

// Where the camera stands in each scene, on a wide screen. x and y move the picture; far is how far back it stands.
const CAMERAS = {
  drum: { yaw: 0.3, pitch: 0.12, far: 8, x: 0, y: 0.35 },
  breach: { yaw: 0.14, pitch: 0.05, far: 3.3, x: 0.44, y: 0.02 },
  guard: { yaw: -0.32, pitch: 0.26, far: 7.4, x: 0.46, y: 0 },
  rings: { yaw: -0.5, pitch: 0.18, far: 6.6, x: 0.46, y: 0.06 },
  system: { yaw: -0.18, pitch: 0.1, far: 10, x: 0.47, y: 0.04 },
  lanes: { yaw: 0, pitch: 0.16, far: 8.4, x: 0, y: -0.42 },
  sea: { yaw: 0.3, pitch: 0.3, far: 5.4, x: 0, y: -0.52 },
  mark: { yaw: -0.36, pitch: 0.06, far: 8.8, x: 0.48, y: 0 },
};

function program(gl, vertex, fragment) {
  const p = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'The shader did not link.');
  const uniforms = {};
  for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(p, i);
    uniforms[name.replace('[0]', '')] = gl.getUniformLocation(p, name);
  }
  return { p, uniforms, at: (name) => gl.getAttribLocation(p, name) };
}

function drawAtlas(gl) {
  const c = document.createElement('canvas');
  c.width = c.height = 1000;
  const x = c.getContext('2d');
  x.font = '700 74px "Martian Mono", monospace';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  for (let i = 0; i < 95; i++) x.fillText(String.fromCharCode(32 + i), (i % 10) * 100 + 50, Math.floor(i / 10) * 100 + 54);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
}

/** Projection, then the camera's distance and turn, then the point it looks at. Column by column, as WebGL wants it. */
function lookAt({ yaw, pitch, far, aim }, aspect) {
  const f = 1 / Math.tan(0.31);
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const turn = [[cy, sp * sy, -cp * sy], [0, cp, sp], [sy, -sp * cy, cp * cy]];
  const move = [0, 1, 2].map((r) => -(turn[0][r] * aim[0] + turn[1][r] * aim[1] + turn[2][r] * aim[2]) - (r === 2 ? far : 0));
  const NEAR = 0.1;
  const FAR = 40;
  return [...turn, move].flatMap(([x, y, z], c) => [(x * f) / aspect, y * f, ((FAR + NEAR) / (NEAR - FAR)) * z + (c === 3 ? (2 * FAR * NEAR) / (NEAR - FAR) : 0), -z]);
}

// When the reading starts and ends, in seconds after the page opens.
const READ_START = 1.2;
const READ_END = 8.2;

async function start(gl) {
  await document.fonts.load('700 74px "Martian Mono"').catch(() => {});
  const shop = readShop();
  const scenes = [...document.querySelectorAll('[data-scene]')].map((el) => ({ el, name: el.dataset.scene, ground: GROUNDS[el.dataset.ground] }));
  // The close look at a finding is the drum again, from nearer by.
  const form = buildFormations(shop, [...new Set(scenes.map((s) => (s.name === 'breach' ? 'drum' : s.name)))]);
  const points = program(gl, VERTEX, FRAGMENT);
  const lines = program(gl, LINE_VERTEX, LINE_FRAGMENT);
  drawAtlas(gl);

  const buffer = (data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };
  const buffers = Object.fromEntries(Object.entries(form.shapes).map(([k, shape]) => [k, buffer(shape)]));
  buffers.breach = buffers.drum;
  const glyphs = buffer(Float32Array.from({ length: form.n * 2 }, (_, i) => (i % 2 ? form.seeds[i >> 1] : clamp(form.chars[i >> 1].ch.charCodeAt(0) - 32, 0, 94))));

  const spots = [];
  for (let w = 0; w < WHEELS; w++) for (const side of [-1, 1]) {
    const x = wheelX(w) + side * (ACROSS * 0.3 + 0.7) * UNIT;
    const [inner, outer] = [shop.radius * 0.93, shop.radius * 1.02];
    for (let i = 0; i < shop.per; i++) {
      const [a, b] = [(i / shop.per) * TAU, ((i + 1) / shop.per) * TAU];
      spots.push(x, a, outer, w, x, b, outer, w, x, a, inner, w, x, b, inner, w, x, a, inner, w, x, a, outer, w);
    }
  }
  const net = buffer(new Float32Array(spots));

  const pointer = (loc, buf, count, stride, offset) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, count, gl.FLOAT, false, stride * 4, offset * 4);
  };

  // ---------- The page ----------

  const sections = [...document.querySelectorAll('main > section')];
  const bar = document.querySelector('.bar');
  const stages = [...document.querySelectorAll('.steps')].map((el) => ({ el, cards: [...el.querySelectorAll('.card')] }));
  const labels = [...document.querySelectorAll('.label')];
  const aimBox = document.querySelector('.aim');
  const hudFile = document.querySelector('.hud b');
  const hudLabel = document.querySelector('.hud span');
  const verdict = hudFile?.textContent;
  const counts = [...document.querySelectorAll('.hero .tally li')].map((li) => ({ b: li.querySelector('b'), level: li.className }));
  const now = { s: 0, at: 0, time: 2, fg: rgb(scenes[0].ground.fg), accent: rgb(scenes[0].ground.accent), aim: null, sway: [0, 0], turned: Array(WHEELS).fill(0), turns: shop.rest.map((_, w) => 2.4 + w * 0.9), goals: Array(WHEELS).fill(0) };
  const share = root.classList.contains('share');
  let mouse = [0, 0];
  let paused = false;
  let width = 0;
  let height = 0;
  let ratio = 1;
  let ground = '';
  let last = 0;
  let begun = 0;

  const isStill = () => share || reduced.matches || paused;
  const size = () => {
    ratio = Math.min(devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
  };

  /** The camera for one scene, fitted to the window. */
  function camera(name) {
    const c = { ...CAMERAS[name], aim: [0, 0, 0] };
    const aspect = width / height;
    const narrow = width <= 940;
    if (name === 'breach') Object.assign(c, breach());
    if (name === 'drum') return Object.assign(c, fitDrum(narrow));
    c.far *= Math.max(1, (narrow ? 1.12 : 1.5) / aspect) ** (name === 'breach' ? 0.4 : 1);
    if (narrow) Object.assign(c, { x: name === 'breach' ? 0 : c.x * 0.1, y: { sea: -0.5, lanes: -0.3 }[name] ?? 0.46 });
    return c;
  }
  /** Fits the drum between the readout and the headline, whatever the size of the window. */
  function fitDrum(narrow) {
    const edge = (selector, side, otherwise) => { const el = document.querySelector(selector); return el ? el.getBoundingClientRect()[side] + scrollY : otherwise; };
    const top = edge('.readout', 'bottom', 90);
    const bottom = edge('h1', 'top', height / 2);
    const scale = Math.min(((bottom - top) * (narrow ? 0.82 : 0.94)) / (shop.radius * 2.4), (width * (narrow ? 1.7 : 0.9)) / 6.6);
    return { far: (height / 2 / Math.tan(0.31)) / Math.max(20, scale), y: 1 - (top + bottom - (bottom - top) * 0.08) / height };
  }
  /** Looks straight at the line of the finding that is open. */
  function breach() {
    const card = document.querySelector('.case.on') ?? document.querySelector('.case');
    const line = shop.lines.find((l) => l.file === card?.dataset.file && String(l.line) === card?.dataset.line);
    if (!line) return {};
    const { wheel, angle } = shop.spot(line.at + (line.pieces.length - 1) / 2);
    return { line, wheel, angle, aim: [wheelX(wheel), 0, shop.radius] };
  }

  /** Turns the wheels: each one once round as it is read, then to its findings, or to the line that is open. */
  function turnWheels(read, since, open, still, dt) {
    const at = read * shop.total;
    now.goals.forEach((goal, w) => {
      const reading = read < 1 && Math.floor(at / shop.per) === w;
      let want = read * WHEELS < w ? 0 : shop.rest[w] + (still ? 0 : Math.sin(now.time * 0.4 + w * 1.7) * 0.22);
      if (reading) want = -shop.spot(at).angle;
      if (open?.wheel === w) want = -open.angle;
      // The same angle, by the shortest way round.
      goal = want + Math.round((goal - want) / TAU) * TAU;
      // Every few seconds the wheels roll over one after another, as on a lock.
      const turned = Math.max(0, Math.floor((since - READ_END) / 9 - w * 0.022));
      if (turned > now.turned[w] && !open && read === 1) goal -= TAU;
      now.turned[w] = turned;
      now.goals[w] = goal;
      now.turns[w] = mix(now.turns[w], goal, still ? 1 : 1 - Math.exp(-dt * (reading ? 14 : 3)));
    });
  }

  /** Marks the card nearest the middle of the window. The picture follows it. */
  function step({ el, cards }) {
    const box = el.getBoundingClientRect();
    if (box.bottom < 0 || box.top > height) return;
    const off = cards.map((c) => { const b = c.getBoundingClientRect(); return Math.abs((b.top + b.bottom) / 2 - height * 0.55); });
    const n = off.indexOf(Math.min(...off));
    cards.forEach((c, i) => c.classList.toggle('on', i === n));
    el.dataset.hot = cards[n].dataset.hot ?? -1;
  }

  let queued = 0;
  function redraw() {
    queued ||= requestAnimationFrame((ms) => { queued = 0; draw(ms); });
  }

  function draw(ms) {
    const still = isStill();
    const dt = Math.min(0.05, (ms - last) / 1000);
    last = ms;
    begun ||= ms;
    if (!still) now.time += dt;
    // Solid sections hide the picture. It waits there, and is in place at once when the next scene comes up.
    const seen = share || scenes.some(({ el }) => { const b = el.getBoundingClientRect(); return b.bottom > 0 && b.top < height; });
    const follow = (rate) => (still || !seen ? 1 : 1 - Math.exp(-dt * rate));

    // How far down the story the page is: 2.5 is half way from the third scene to the fourth.
    const goal = scenes.slice(1).reduce((s, { el }) => s + clamp((height * 0.92 - el.getBoundingClientRect().top) / (height * 0.72)), 0);
    now.s += ((still ? Math.round(goal) : goal) - now.s) * follow(7);
    if (Math.abs(goal - now.s) < 0.0005) now.s = goal;
    const i = Math.min(Math.floor(now.s), scenes.length - 1);
    const from = scenes[i];
    const to = scenes[Math.min(i + 1, scenes.length - 1)];
    const amount = now.s - i;
    const main = amount > 0.5 ? to : from;
    if (ground !== main.el.dataset.ground) root.dataset.ground = ground = main.el.dataset.ground;
    for (const key of ['fg', 'accent']) now[key] = now[key].map((v, c) => mix(v, rgb(main.ground[key])[c], follow(9)));
    stages.forEach(step);
    // The header takes the colours of the section under it.
    const under = sections.findLast((el) => el.getBoundingClientRect().top <= 40) ?? sections[0];
    if (bar) bar.dataset.ground = under && !under.dataset.scene ? under.dataset.ground : ground;
    if (!seen) return void (now.aim = null);

    const a = camera(from.name);
    const b = camera(to.name);
    const t = ease(amount);
    const cam = Object.fromEntries(['yaw', 'pitch', 'far', 'x', 'y'].map((k) => [k, mix(a[k], b[k], t)]));
    cam.aim = a.aim.map((v, k) => mix(v, b.aim[k], t));
    now.aim ??= { ...cam, aim: [...cam.aim] };
    for (const k of ['yaw', 'pitch', 'far', 'x', 'y']) now.aim[k] = mix(now.aim[k], cam[k], follow(5));
    now.aim.aim = now.aim.aim.map((v, k) => mix(v, cam.aim[k], follow(5)));
    now.sway = now.sway.map((v, k) => mix(v, still ? 0 : mouse[k], follow(3)));
    const drift = still ? 0 : Math.sin(now.time * 0.35) * 0.09;
    const aspect = width / height;
    const shot = { ...now.aim, yaw: now.aim.yaw + drift + now.sway[0] * 0.16, pitch: now.aim.pitch + now.sway[1] * 0.08 };
    const view = lookAt(shot, aspect);
    // The drum scrolls away with the headline under it, so the two never meet.
    const leaving = from.name === 'drum' ? (Math.min(scrollY, height * 1.2) / height) * 2 * (1 - t) : 0;
    const shift = [now.aim.x, now.aim.y + leaving];

    const since = still ? 99 : (ms - begun) / 1000;
    const read = scenes[0].name === 'drum' ? clamp((since - READ_START) / (READ_END - READ_START)) : 1;
    const scan = read < 1 && since > READ_START ? read : -1;
    const open = breach();
    const focusOn = (from.name === 'breach' ? 1 - amount : 0) + (to.name === 'breach' && to !== from ? amount : 0);
    const drumness = focusOn + (from.name === 'drum' ? 1 - amount : 0);
    if (drumness > 0) turnWheels(read, since, focusOn > 0.5 ? open : null, still, dt);
    if (from.name === 'drum') report(read);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // The opening gathers the drum out of loose characters.
    const opening = still ? 1 : ease(clamp(since / 1.6));
    if (drumness > 0.01) {
      gl.useProgram(lines.p);
      pointer(lines.at('spot'), net, 4, 4, 0);
      gl.uniformMatrix4fv(lines.uniforms.view, false, view);
      gl.uniform2fv(lines.uniforms.shift, shift);
      gl.uniform3fv(lines.uniforms.fg, now.fg);
      gl.uniform1f(lines.uniforms.strength, drumness ** 3 * opening * mix(1, 0.4, focusOn));
      gl.uniform1fv(lines.uniforms.spin, now.turns);
      gl.drawArrays(gl.LINES, 0, spots.length / 4);
      gl.disableVertexAttribArray(lines.at('spot'));
    }

    gl.useProgram(points.p);
    const u = points.uniforms;
    for (const [letter, scene] of [['a', from], ['b', to]]) {
      pointer(points.at(`${letter}P`), buffers[scene.name], 4, 9, 0);
      pointer(points.at(`${letter}Q`), buffers[scene.name], 4, 9, 4);
      pointer(points.at(`${letter}Tone`), buffers[scene.name], 1, 9, 8);
    }
    pointer(points.at('glyph'), glyphs, 2, 2, 0);
    gl.uniformMatrix4fv(u.view, false, view);
    gl.uniform2fv(u.shift, shift);
    gl.uniform3fv(u.fg, now.fg);
    gl.uniform3fv(u.accent, now.accent);
    gl.uniform3fv(u.sev, Object.values(SEVERITY_COLOURS).flatMap(rgb));
    const same = buffers[from.name] === buffers[to.name];
    gl.uniform1f(u.amount, amount);
    gl.uniform1f(u.swirl, same ? 0 : 0.7);
    gl.uniform1f(u.time, now.time);
    gl.uniform1f(u.scan, scan);
    gl.uniform1f(u.lit, read);
    gl.uniform1f(u.radius, shop.radius);
    gl.uniform1fv(u.spin, now.turns);
    gl.uniform1f(u.size, height * ratio * 0.1 * (width <= 940 ? mix(0.82, 1, drumness) : 1));
    const hot = Number(document.querySelector(`[data-scene=${main.name}]`)?.dataset.hot ?? -1);
    gl.uniform1f(u.hotA, hot);
    gl.uniform1f(u.hotB, hot);
    now.focus = mix(now.focus ?? 0, open.aim?.[0] ?? 0, follow(5));
    gl.uniform1f(u.focus, now.focus);
    gl.uniform1f(u.focusOn, focusOn);
    const first = open.line?.at ?? 0;
    gl.uniform2f(u.open, (first - 0.5) / shop.total, (first + (open.line?.pieces.length ?? 0) - 0.5) / shop.total);
    gl.uniform1f(u.fade, opening);
    gl.drawArrays(gl.POINTS, 0, form.n);

    // ---------- Labels that follow a place in the picture ----------
    const pin = (el, p, on) => {
      el.style.opacity = on;
      if (!on) return;
      const [x, y, , w] = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
      el.style.transform = `translate(${((x / w + shift[0] + 1) / 2) * width}px, ${((1 - (y / w + shift[1])) / 2) * height}px)`;
    };
    const settled = Math.abs(now.s - i - (amount > 0.5 ? 1 : 0)) < 0.12;
    for (const el of labels) {
      const p = form.NODES[el.dataset.node];
      pin(el, [p[0], p[1] - Number(el.dataset.drop), 0], main.name === 'system' && settled ? 1 : 0);
    }
    if (aimBox && open.line) {
      // The tag sits on top of the wheel, where it covers no code. On a phone the card below already names the file.
      pin(aimBox, [open.aim[0] - ACROSS * 0.3 * UNIT, shop.radius * 1.04, 0], main.name === 'breach' && settled && width > 940 ? 1 : 0);
      aimBox.style.setProperty('--tag', SEVERITY_COLOURS[open.line.finding?.severity] ?? '#ff4a22');
      aimBox.querySelector('span').textContent = `${open.line.file}:${open.line.line}`;
    }
    if (!still && !document.hidden) redraw();
  }

  /** Which file is being read, and how many findings have been passed. */
  function report(read) {
    const at = read * shop.total;
    const text = read === 1 ? verdict : (shop.lines.findLast((l) => l.at <= at) ?? shop.lines[0]).file;
    if (hudFile && hudFile.textContent !== text) {
      hudFile.textContent = text;
      hudLabel.textContent = read === 1 ? 'Verdict' : 'Reading';
    }
    for (const { b, level } of counts) {
      b.dataset.all ??= b.textContent;
      const n = read === 1 ? b.dataset.all : String(shop.lines.filter((l) => l.at < at).reduce((s, l) => s + (l.finding?.levels[level] ?? 0), 0));
      if (b.textContent !== n) b.textContent = n;
    }
  }

  const settle = () => { size(); redraw(); };
  // The page sets this class before it draws, so nothing moves when the picture arrives. The canvas has no size without it.
  root.classList.add('live');
  settle();
  addEventListener('resize', settle);
  addEventListener('scroll', redraw, { passive: true });
  addEventListener('pointermove', (e) => (mouse = [(e.clientX / width) * 2 - 1, (e.clientY / height) * 2 - 1]), { passive: true });
  // A paused picture still follows the finding that is chosen.
  for (const event of ['visibilitychange', 'click', 'keyup']) document.addEventListener(event, redraw);
  reduced.addEventListener('change', redraw);
  canvas.addEventListener('webglcontextlost', () => root.classList.remove('live'));
  const pause = document.querySelector('.pause');
  if (pause && !reduced.matches) {
    pause.hidden = false;
    pause.addEventListener('click', () => {
      paused = !paused;
      pause.setAttribute('aria-pressed', String(paused));
      root.classList.toggle('paused', paused);
      redraw();
    });
  }
}

const gl = canvas?.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
if (!gl) root.classList.remove('live');
else start(gl).catch((error) => {
  // The page reads well without the picture, so a graphics problem must not take it down.
  root.classList.remove('live');
  console.warn('NotCooked: the background picture could not start.', error);
});
