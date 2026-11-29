const assert = require("assert");
const C = require("../web/core.js");
// parseSpec
const t = "Готово.\n```\n<<<SPEC\nmodule: `irr`\ntask: IRR\nrequirements:\n1. irr(cf)\nSPEC>>>\n```\nконец";
assert.deepStrictEqual(C.parseSpec(t), { module: "irr", task: "IRR", requirements: "1. irr(cf)" });
assert.strictEqual(C.stripSpec(t), "Готово.\n\nконец");
assert.strictEqual(C.parseSpec("нет блока"), null);
assert.strictEqual(C.verdictOf("**ВЕРДИКТ:** OK"), "OK");
assert.strictEqual(C.verdictOf("ВЕРДИКТ: ДОРАБОТАТЬ"), "ДОРАБОТАТЬ");
assert.strictEqual(C.extractCode("x\n```python\na=1\n```"), "a=1\n");
// fetch mock
const calls = [];
let reviewN = 0;
global.fetch = async (url, opt) => {
  const body = JSON.parse(opt.body);
  const isG = url.includes("generativelanguage");
  const sys = isG ? body.systemInstruction.parts[0].text : body.system;
  calls.push({ provider: isG ? "gemini" : "claude", sys: sys.slice(0, 12), hdr: opt.headers });
  let text = "ok";
  if (sys.includes("ревьюер")) text = ++reviewN === 1 ? "ВЕРДИКТ: ДОРАБОТАТЬ\n1. ошибка" : "ВЕРДИКТ: OK";
  else if (sys.includes("Python-разработчик")) text = "```python\ndef f(): return 1\n```";
  else if (sys.includes("QA")) text = "```python\ndef test_f(): pass\n```";
  const data = isG ? { candidates: [{ content: { parts: [{ text }] } }] } : { content: [{ type: "text", text }] };
  return { ok: true, status: 200, json: async () => data };
};
(async () => {
  const s = { geminiKey: "g", claudeKey: "c", geminiModel: "gm", claudeModel: "cm",
    roles: { captain: "claude", developer: "claude", reviewer: "gemini", tester: "gemini" }, maxFixRounds: 2 };
  const ev = [];
  let runs = 0;
  const fakeRun = async () => (++runs === 1 ? { ok: false, output: "F\n1 failed in 0.1s" } : { ok: true, output: ".\n1 passed in 0.1s" });
  const r = await C.runTeam(s, { module: "m", task: "t", requirements: "1. r" }, (a, b) => ev.push(a), fakeRun);
  assert.strictEqual(r.verdict, "ДОРАБОТАТЬ"); assert.strictEqual(r.testsRan, true); assert.strictEqual(r.ok, true);
  assert.strictEqual(r.fixRounds, 1); assert.strictEqual(runs, 2);
  // без запуска тестов
  const r2 = await C.runTeam(s, { module: "m", task: "t", requirements: "1. r" });
  assert.strictEqual(r2.testsRan, false); assert.strictEqual(r2.ok, null);
  // тесты не загрузились — команда всё равно завершается
  const r3 = await C.runTeam(s, { module: "m", task: "t", requirements: "1. r" }, null, async () => { throw new Error("нет сети"); });
  assert.strictEqual(r3.testsRan, false); assert.ok(/нет сети/.test(r3.pytest));
  assert.strictEqual(r.code, "def f(): return 1\n"); assert.strictEqual(r.testFile, "test_m.py");
  console.log("events:", ev.join(" → "));
  console.log("providers:", calls.map(c => c.provider[0]).join(""));
  assert.ok(calls[0].hdr["anthropic-dangerous-direct-browser-access"]);
  assert.ok(calls.find(c => c.provider === "gemini").hdr["x-goog-api-key"] === "g");
  // fallback: claude role without claude key -> gemini
  assert.strictEqual(C.providerFor({ geminiKey: "g", roles: { captain: "claude" } }, "captain"), "gemini");
  assert.throws(() => C.providerFor({ roles: {} }, "captain"));
  // error path
  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "API key not valid" } }) });
  await assert.rejects(C.captainReply(s, [{ role: "user", content: "hi" }]), /Claude 400: API key not valid/);
  console.log("ALL CORE TESTS PASSED");
})();
