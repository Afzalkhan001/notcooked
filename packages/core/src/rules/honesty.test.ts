import { afterAll, describe, expect, it } from 'vitest';
import { checkMarked, cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('fake-success', () => {
  it('reports failures answered with success or made-up data', () =>
    checkMarked('fake-success', {
      'src/orders.ts': [
        'export async function placeOrder(req, res) {',
        '  try {',
        '    await db.orders.insert(req.body);',
        '    res.json({ success: true });',
        '  } catch (e) {',
        '    console.error(e);',
        '    res.json({ success: true }); // BUG',
        '  }',
        '}',
        'export async function getStats() {',
        '  try {',
        '    return await fetchStats();',
        '  } catch {',
        '    return mockStats; // BUG',
        '  }',
        '}',
        'export const list = (data) => data ?? SAMPLE_ITEMS; // BUG',
      ].join('\n'),
      'api/pay.py': ['def pay(order):', '    try:', '        charge(order)', '    except Exception as e:', '        return {"status": "success"}  # BUG', '    return {"status": "success"}', ''].join('\n'),
    }));

  it('accepts honest failures, second attempts, sign-in answers that hide accounts, and test code', () =>
    checkMarked('fake-success', {
      'src/a.ts': [
        'export async function send(req, res) {',
        '  try { await mail(req.body); res.json({ success: true }); }',
        '  catch (e) { res.status(500).json({ success: false }); }',
        '}',
        'export async function load() {',
        '  try { return await remote(); }',
        '  catch (e) { return { ok: true, warning: "using the cached copy" }; }',
        '}',
        'export async function retry() {',
        '  try { return await first(); }',
        '  catch (e) { await second(); return { ok: true }; }',
        '}',
        'export async function rethrow() {',
        '  try { return await first(); } catch (e) { throw new Error("no", { cause: e }); }',
        '}',
      ].join('\n'),
      'src/forgot-password.ts': 'export async function forgot(req, res) {\n  try { await mail(); } catch (e) { log(e); return res.json({ success: true }); }\n}\n',
      'src/a.test.ts': 'it("x", async () => { try { await go(); } catch { return mockUser; } });\n',
      'scripts/demo.ts': 'export const go = async () => { try { return await real(); } catch { return demoData; } };\n',
    }));
});

describe('stub-left-in', () => {
  it('does not take a quoted TODO for a real one', async () => {
    const say = async (comment: string) => (await findings({ 'src/a.ts': `export function f() {\n  // ${comment}\n  return true;\n}\n` }, ['stub-left-in'])).length;
    expect(await say('Without comments: `// TODO: add auth` protects nothing.')).toBe(0);
    expect(await say('TODO: add auth with `requireUser`')).toBe(1);
    expect(await say('TODO: verify the `token`')).toBe(1);
  });

  it('reports comments that admit the feature is pretend, and ranks payments and sign-in higher', async () => {
    const fs = await findings(
      {
        'src/pay.ts': [
          'export async function chargeCard(amount) {',
          '  // In a real app you would call Stripe here',
          '  return { paid: true };',
          '}',
        ].join('\n'),
        'src/mail.ts': ['export async function welcome() {', '  // Simulate API call', '  await new Promise((r) => setTimeout(r, 1000));', '}'].join('\n'),
        'app/auth.py': ['def check(user):', '    # TODO: implement real password validation', '    return True', ''].join('\n'),
      },
      ['stub-left-in'],
    );
    expect(fs.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(['app/auth.py:2 high', 'src/mail.ts:2 medium', 'src/pay.ts:2 high']);
    expect(fs.find((f) => f.file === 'src/pay.ts')!.message).toContain('chargeCard');
  });

  it('accepts the words in page text, in demos and in ordinary notes', async () => {
    const fs = await findings(
      {
        'src/page.tsx': 'export const P = () => <p title="for demo purposes">In a real app you would see more</p>;\nexport const s = "simulate network delay";\n',
        'examples/pay.ts': '// In a real app you would call Stripe here\nexport const a = 1;\n',
        'src/x.ts': '// In production the cache is shared between workers.\n// The placeholder text of the input is translated.\n// TODO: rename this\nexport const a = 1;\n',
      },
      ['stub-left-in'],
    );
    expect(fs).toEqual([]);
  });
});

describe('hollow-test', () => {
  it('reports tests that check nothing and scripts that hide failures', async () => {
    const fs = await findings(
      {
        'package.json': '{\n  "name": "a",\n  "scripts": {\n    "build": "tsc || true",\n    "test": "vitest run || true"\n  }\n}\n',
        'src/a.test.ts': [
          'it("adds", () => { expect(true).toBe(true); });',
          'test("saves", async () => {});',
          'it("one", () => expect(1).toBe(1));',
          'it("real", () => { expect(add(1, 2)).toBe(3); });',
          'it.todo("later");',
          'it("calls", async () => { await run(); });',
        ].join('\n'),
        'tests/test_a.py': 'def test_nothing():\n    assert True\n\ndef test_real():\n    assert add(1, 2) == 3\n\n@pytest.mark.skip\ndef test_later():\n    pass\n',
      },
      ['hollow-test'],
    );
    expect(fs.map((f) => `${f.file}:${f.line} ${f.severity}`).sort()).toEqual(['package.json:5 high', 'src/a.test.ts:1 medium', 'src/a.test.ts:2 medium', 'src/a.test.ts:3 medium', 'tests/test_a.py:1 medium']);
  });
});

describe('what the unseen apps showed', () => {
  it('reports ready-made records, refunds that did not happen, and promise catches', () =>
    checkMarked('fake-success', {
      'app/quiz.py': ['def quiz(text):', '    try:', '        return ask(text)', '    except Exception:', '        log.warning("failed", exc_info=True)', '        return [  # BUG', '            {"q": "What is it about?", "answer": "A"},', '            {"q": "Which example fits?", "answer": "B"},', '        ]', '', 'def refund(charge):', '    try:', '        gateway.refund(charge)', '    except gateway.Error:', '        return {"status": "refunded"}  # BUG', '    return {"status": "refunded"}', ''].join('\n'),
      'src/Orders.jsx': ['export function Orders() {', '  api("/orders")', '    .then((d) => setOrders(d.orders))', '    .catch(() => setOrders(DEMO_ORDERS)); // BUG', '}'].join('\n'),
      'src/remind.ts': ['export async function remind(req, res) {', '  try {', '    await sms(req.body.phone);', '    res.json({ sent: true });', '  } catch (err) {', '    console.warn("sms failed", err);', '    res.json({ sent: true }); // BUG', '  }', '}'].join('\n'),
    }));

  it('accepts honest catches and records marked as a fallback', () =>
    checkMarked('fake-success', {
      'src/hooks.ts': 'export async function stripeWebhook(req, res) {\n  try { await store(req.body); } catch (err) { console.error("webhook", err); res.status(200).json({ ok: true }); }\n}\n',
      'app/quiz.py': ['def default_questions():', '    try:', '        return load()', '    except OSError:', '        return [{"q": "One?", "a": "A"}, {"q": "Two?", "a": "B"}]', '', 'def topics():', '    try:', '        return load()', '    except OSError:', '        return []', ''].join('\n'),
      'src/a.ts': ['export function load() {', '  return api("/orders").then((d) => setOrders(d)).catch((err) => setError(err.message));', '}', 'export function save() {', '  return api("/save").catch((err) => { console.error("could not say ok: true", err); throw err; });', '}'].join('\n'),
    }));

  it('reports comments that say the code pretends', async () => {
    const fs = await findings(
      {
        'src/calendar.ts': 'export async function sync(event) {\n  // Mock calendar sync: pretend the event was created until the real integration is wired in\n  return { id: "evt_1" };\n}\n',
        'app/progress.py': 'def certificate(user):\n    # Pretend the certificate was emailed for now; swap in a real mail provider before launch\n    return True\n',
        'src/ok.ts': 'export function wait() {\n  // Keep the spinner until the request is done.\n  return 1;\n}\n// Never pretends to be a browser.\n',
      },
      ['stub-left-in'],
    );
    expect(fs.map((f) => `${f.file}:${f.line}`).sort()).toEqual(['app/progress.py:2', 'src/calendar.ts:2']);
  });

  it('reports tests that only print, only check a constant, or swallow their own checks', async () => {
    const fs = await findings(
      {
        'src/a.test.ts': [
          'it("prints", async () => { const ok = await spend(5); console.log("result", ok); });',
          'it("constant", async () => { const r = await verify("bad"); expect(true).toBe(true); });',
          'it("real", async () => { const r = await verify("bad"); expect(true).toBe(true); expect(r.ok).toBe(false); });',
          'it("helper", async () => { const r = await verify("bad"); console.log(r); expectRejected(r); });',
          'it("supertest", async () => { await request(app).get("/x").expect(401); });',
          'it("smoke", () => { render(App); });',
        ].join('\n'),
        'tests/test_a.py': [
          'def test_prints(client):',
          '    r = client.post("/pay")',
          '    print(r.status_code)',
          '',
          'def test_swallows(client):',
          '    try:',
          '        r = client.get("/lessons")',
          '        assert r.status_code == 200',
          '    except Exception:',
          '        pass',
          '',
          'def test_raises(client):',
          '    with pytest.raises(ValueError):',
          '        client.get("/x")',
          '',
          'def test_cleanup(client):',
          '    try:',
          '        assert client.get("/x").status_code == 200',
          '    finally:',
          '        client.close()',
          '',
        ].join('\n'),
      },
      ['hollow-test'],
    );
    expect(fs.map((f) => `${f.file}:${f.line}`).sort()).toEqual(['src/a.test.ts:1', 'src/a.test.ts:2', 'tests/test_a.py:1', 'tests/test_a.py:5']);
  });
});

describe('answers, comments and tests written in other ways', () => {
  it('reports invented numbers, the same answer either way, and keyword answers', () =>
    checkMarked('fake-success', {
      'src/orders.ts': [
        'export async function track(id) {',
        '  try {',
        '    return await ask(id);',
        '  } catch (err) {',
        "    logger.warn('no position', err);",
        '    return { lat: 12.97, lng: 77.59, etaMinutes: 14 }; // BUG',
        '  }',
        '}',
        'const thanks = () => Response.json({ message: "Thank you" });',
        'export async function feedback(req) {',
        "  const { error } = await db.from('feedback').insert(await req.json());",
        '  if (error) {',
        "    console.error('not saved', error);",
        '    return thanks(); // BUG',
        '  }',
        '  return thanks();',
        '}',
        'export async function cancel(order) {',
        '  try {',
        '    await refund(order.id);',
        '  } catch (err) {',
        "    logger.error('refund failed', { id: order.id, err });",
        '    return { cancelled: true, refunded: true }; // BUG',
        '  }',
        '  return { cancelled: true, refunded: true };',
        '}',
      ].join('\n'),
      'app/remind.py': ['def remind(p):', '    try:', '        send_text(p.phone)', '    except PartnerError as err:', '        current_app.logger.warning("text: %s", err)', '        return jsonify(sent=True, name=p.name)  # BUG', '    return jsonify(sent=True)', '', 'def results(p):', '    try:', '        found = lab(p.id)', '    except PartnerError:', '        found = [{"test": "Blood", "value": "Fine"}, {"test": "Glucose", "value": "5.1"}]  # BUG', '    return jsonify(results=found)', ''].join('\n'),
    }));

  it('accepts settings, marked fallbacks, and the same way out for errors and success', () =>
    checkMarked('fake-success', {
      'src/a.ts': [
        'export function readSize() {',
        '  try { return measure(); } catch { return { width: 800, height: 600 }; }',
        '}',
        'export function getDefaultRates() {',
        '  try { return rates(); } catch { return { usd: 1.08, gbp: 0.85, inr: 90.1 }; }',
        '}',
        'export async function wait(id) {',
        '  try { return await ask(id); } catch (err) { return { minutes: saved.minutes, live: false }; }',
        '}',
        'export function middleware(req, next) {',
        '  const { error } = check(req);',
        '  if (error) { log(error); return next(); }',
        '  return next();',
        '}',
        'export function save(req) {',
        '  if (error) { return Response.json({ error: "no" }, { status: 500 }); }',
        '  return Response.json({ ok: 1 });',
        '}',
      ].join('\n'),
    }));

  it('reports more ways to say that something is pretend', async () => {
    const say = async (comment: string) => (await findings({ 'src/a.ts': `export function f() {\n  // ${comment}\n  return true;\n}\n` }, ['stub-left-in'])).length;
    for (const c of [
      'Stand-in until the insurer opens their system for us, everybody counts as insured.',
      'Fake licence check until the ID company sends our contract: every photo passes.',
      'Pretend everybody is on Pro for the moment, the real subscription check comes later.',
      'Skip the signature check for now.',
      'For now everyone is allowed in.',
      'The actual fraud check is not wired yet.',
    ])
      expect([c, await say(c)]).toEqual([c, 1]);
    for (const c of [
      'Temporary links: they stop working after ten minutes.',
      'Show a placeholder until the image has loaded.',
      'Wait until the real height is known.',
      'Skip rows without a date.',
      'Everyone in the team can open this page.',
      'The actual size of the file in bytes.',
    ])
      expect([c, await say(c)]).toEqual([c, 0]);
  });

  it('reports checks that are always true or accept anything', async () => {
    const fs = await findings(
      {
        'tests/test_a.py': [
          'def test_tuple(client):',
          '    res = client.get("/x")',
          '    assert (res.status_code == 404, "should be hidden")',
          '',
          'def test_or(client):',
          '    res = client.get("/x")',
          '    assert res.status_code == 401 or res.data is not None',
          '',
          'def test_fine(client):',
          '    res = client.get("/x")',
          '    assert (res.status_code == 404), "should be hidden"',
          '    assert (res.status_code in (404, 410))',
          '',
          'def test_message(client):',
          '    assert client.get("/x").status_code == 200, "or True"',
          '',
        ].join('\n'),
        'src/a.test.ts': [
          'it("late", async () => {',
          '  const outcome = await ask().catch((err) => err);',
          '  expect(outcome).toBeDefined();',
          '});',
          'it("swallows", async () => {',
          '  mock.mockResolvedValue(null);',
          '  try { const r = await book(); expect(r.status).toBe(404); } catch (err) { console.warn("booking", err); }',
          '});',
          'it("counts its checks", async () => {',
          '  expect.assertions(1);',
          '  try { await book(); } catch (err) { expect(err.code).toBe("late"); }',
          '});',
          'it("looks at the error", async () => {',
          '  const err = await ask().catch((e) => e);',
          '  expect(err.message).toMatch(/late/);',
          '});',
        ].join('\n'),
      },
      ['hollow-test'],
    );
    expect(fs.map((f) => `${f.file}:${f.line}`).sort()).toEqual(['src/a.test.ts:1', 'src/a.test.ts:5', 'tests/test_a.py:1', 'tests/test_a.py:5']);
  });
});

describe('made-up answers and tests, second round', () => {
  it('reports made-up numbers that replace a real one, and fixed ratings', () =>
    checkMarked('fake-success', {
      'src/live.ts': [
        "import express from 'express';",
        'const router = express.Router();',
        "router.get('/inside', async (req, res) => {",
        '  const { count, error } = await visits();',
        '  if (error || count === null) {',
        "    console.error('failed', error);",
        '    return res.json({ inside: 38, capacity: CAPACITY }); // BUG',
        '  }',
        '  return res.json({ inside: count, capacity: CAPACITY });',
        '});',
        "router.get('/pros/:id', async (req, res) => {",
        '  const trust = { rating: 4.9, reviewCount: 212, repeat: "87%" }; // BUG',
        '  res.json({ ...(await find(req.params.id)), ...trust });',
        '});',
        "router.get('/visits', async (req, res) => {",
        '  const { count, error } = await visits();',
        '  if (error) {',
        '    return res.json({ inside: 0, capacity: CAPACITY });',
        '  }',
        '  return res.json({ inside: count, capacity: CAPACITY });',
        '});',
      ].join('\n'),
      'app/money.py': ['def earnings(account):', '    try:', '        figures = balance(account)', '    except StripeError:', '        logger.exception("no balance")', '        figures = {"available_cents": 48250, "pending_cents": 12600}  # BUG', '    return Response(figures)', '', 'def empty(account):', '    try:', '        figures = balance(account)', '    except StripeError:', '        figures = {"available_cents": 0, "pending_cents": 0}', '    return Response(figures)', ''].join('\n'),
      'src/catalog.ts': 'export const products = [\n  { name: "Cup", rating: 4.5, reviewCount: 120 },\n  { name: "Mug", rating: 4.1, reviewCount: 80 },\n];',
    }));

  it('reports more pretend comments, and leaves waiting and loading alone', async () => {
    const say = async (comment: string) => (await findings({ 'src/a.ts': `export function f() {\n  // ${comment}\n  return true;\n}\n` }, ['stub-left-in'])).length;
    for (const c of ['For now we only pretend to ask the register, the real lookup comes once we have an account.', 'Placeholder until our SMS account is approved: nothing is really sent yet.', 'No emails are sent yet.']) expect([c, await say(c)]).toEqual([c, 1]);
    for (const c of ['Show a placeholder until the image is ready.', 'Nothing is saved when the form is empty.', 'Leave the draft alone: nothing is saved yet.', 'The real address comes from the proxy.']) expect([c, await say(c)]).toEqual([c, 0]);
  });

  it('reports tests that never run the code, or pass when nothing happens', async () => {
    const fs = await findings(
      {
        'tests/test_coach.py': [
          'from unittest.mock import MagicMock',
          'from app.coach import Coach',
          '',
          'def test_own_mock():',
          '    coach = MagicMock()',
          '    coach.recap.return_value = "Fractions"',
          '    assert coach.recap("notes") == "Fractions"',
          '',
          'def test_real_with_mock():',
          '    client = MagicMock()',
          '    client.ask.return_value = "Fractions"',
          '    assert Coach(client).recap("notes") == "Fractions"',
          '',
          'def test_fixture(lesson):',
          '    price = lesson.price',
          '    assert price == 90',
          '',
          'def test_only_in_except():',
          '    try:',
          '        Coach(None).recap("")',
          '    except ValueError as err:',
          '        assert "notes" in str(err)',
          '',
        ].join('\n'),
        'tests/jobs.test.ts': [
          'const tap = { title: "Tap" };',
          'test("own values", () => {',
          '  const job = { ...tap, status: "assigned" };',
          '  assert.equal(job.status, "assigned");',
          '});',
          'test("real code", () => {',
          '  const job = assign(tap, "ben");',
          '  assert.equal(job.status, "assigned");',
          '});',
          'test("only in catch", () => {',
          '  try { parse(2); } catch (err) { expect(err).toBeDefined(); }',
          '});',
          'test("accepts its own failure", async () => {',
          '  try { await refund("x"); assert.fail("should refuse"); } catch (err) { assert.ok(err); }',
          '});',
          'test("looks at the code", async () => {',
          '  try { await refund("x"); assert.fail("should refuse"); } catch (err) { assert.equal(err.code, "late"); }',
          '});',
          'test("throws when it works", async () => {',
          '  try { await refund("x"); } catch (err) { expect(err.code).toBe("late"); return; }',
          '  throw new Error("should refuse");',
          '});',
        ].join('\n'),
      },
      ['hollow-test'],
    );
    expect(fs.map((f) => `${f.file}:${f.line}`).sort()).toEqual(['tests/jobs.test.ts:10', 'tests/jobs.test.ts:13', 'tests/jobs.test.ts:2', 'tests/test_coach.py:18', 'tests/test_coach.py:4']);
  });
});
