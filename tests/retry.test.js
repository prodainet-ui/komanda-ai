const assert = require("assert");
const C = require("../web/core.js");
C.RETRY_DELAYS = [0, 0, 0];
const notices = []; C.onNotice = (m) => notices.push(m);
const S = { geminiKey: "g", claudeKey: "", geminiModel: "main", claudeModel: "cm", roles: { captain: "gemini" } };
const ok = (text) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const fail = (status, msg) => ({ ok: false, status, json: async () => ({ error: { message: msg } }) });
const modelOf = (url) => decodeURIComponent(url.split("/models/")[1].split(":")[0]);
(async () => {
  // 1) 503 дважды, потом успех на той же модели
  let n = 0, seen = [];
  global.fetch = async (url) => { seen.push(modelOf(url)); return ++n <= 2 ? fail(503, "high demand") : ok("готово"); };
  assert.strictEqual(await C.ask(S, "captain", "sys", [{ role: "user", content: "hi" }]), "готово");
  assert.deepStrictEqual(seen, ["main", "main", "main"]);
  // 2) основная всё время 503 → переход на запасную gemini-flash-latest
  seen = [];
  global.fetch = async (url) => { seen.push(modelOf(url)); return modelOf(url) === "main" ? fail(503, "high demand") : ok("запасная"); };
  assert.strictEqual(await C.ask(S, "captain", "sys", [{ role: "user", content: "hi" }]), "запасная");
  assert.deepStrictEqual(seen, ["main", "main", "main", "main", "gemini-flash-latest"]);
  // 2б) 429 (лимит модели) — без повторов, сразу следующая модель
  seen = [];
  global.fetch = async (url) => { seen.push(modelOf(url)); return modelOf(url) === "main" ? fail(429, "quota") : ok("после 429"); };
  assert.strictEqual(await C.ask(S, "captain", "sys", [{ role: "user", content: "hi" }]), "после 429");
  assert.deepStrictEqual(seen, ["main", "gemini-flash-latest"]);
  // 2в) пустой ответ — сразу следующая модель, команда не останавливается
  seen = [];
  global.fetch = async (url) => { seen.push(modelOf(url)); return modelOf(url) === "main" ? ok("") : ok("после пустого"); };
  assert.strictEqual(await C.ask(S, "captain", "sys", [{ role: "user", content: "hi" }]), "после пустого");
  assert.deepStrictEqual(seen, ["main", "gemini-flash-latest"]);
  // 3) неверный ключ (400) — без повторов
  seen = [];
  global.fetch = async (url) => { seen.push(modelOf(url)); return fail(400, "API key not valid"); };
  await assert.rejects(C.ask(S, "captain", "s", [{ role: "user", content: "x" }]), /Gemini 400: API key not valid/);
  assert.strictEqual(seen.length, 1);
  // 4) все Gemini перегружены, есть ключ Claude → переключение на Claude
  const S2 = Object.assign({}, S, { claudeKey: "c" });
  let claudeCalls = 0;
  global.fetch = async (url) => url.includes("anthropic")
    ? (claudeCalls++, { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "claude" }] }) })
    : fail(503, "high demand");
  assert.strictEqual(await C.ask(S2, "captain", "s", [{ role: "user", content: "x" }]), "claude");
  assert.strictEqual(claudeCalls, 1);
  // 5) всё недоступно — понятная ошибка
  global.fetch = async () => fail(503, "high demand");
  await assert.rejects(C.ask(S, "captain", "s", [{ role: "user", content: "x" }]), /все попытки исчерпаны/);
  // 6) обрыв сети тоже повторяется
  n = 0; global.fetch = async () => { if (++n === 1) throw new TypeError("Failed to fetch"); return ok("сеть вернулась"); };
  assert.strictEqual(await C.ask(S, "captain", "s", [{ role: "user", content: "x" }]), "сеть вернулась");
  // 6b) обрыв связи на всех моделях — понятное сообщение и совет про второй ключ
  seen = []; global.fetch = async (url) => { seen.push(modelOf(url)); throw new TypeError("Failed to fetch"); };
  await assert.rejects(C.ask(S, "captain", "s", [{ role: "user", content: "x" }]), /нет ответа от сервера.*все попытки исчерпаны.*второго провайдера/s);
  assert.deepStrictEqual([...new Set(seen)], ["main", "gemini-flash-latest", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"]);
  // 7) 404 (модель не найдена) → сразу следующая модель
  seen = []; global.fetch = async (url) => { seen.push(modelOf(url)); return modelOf(url) === "main" ? fail(404, "not found") : ok("ok"); };
  assert.strictEqual(await C.ask(S, "captain", "s", [{ role: "user", content: "x" }]), "ok");
  assert.deepStrictEqual(seen, ["main", "gemini-flash-latest"]);
  assert.ok(notices.some((m) => /повтор через/.test(m)) && notices.some((m) => /пробую/.test(m)));
  console.log("ALL RETRY TESTS PASSED");
})();
