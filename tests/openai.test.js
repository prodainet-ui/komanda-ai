const assert = require("assert");
const C = require("../web/core.js");
C.RETRY_DELAYS = [0];
const okGPT = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }] }) });
const fail = (status, msg) => ({ ok: false, status, json: async () => ({ error: { message: msg } }) });
(async () => {
  // 1) роль на GPT: правильный запрос
  let req = null;
  global.fetch = async (url, opt) => { req = { url, opt: Object.assign({}, opt, { body: JSON.parse(opt.body) }) }; return okGPT("ответ GPT"); };
  const S = { openaiKey: "sk-test", openaiModel: "gpt-6.2-sol", roles: { reviewer: "openai" } };
  assert.strictEqual(await C.ask(S, "reviewer", "СИСТЕМА", [{ role: "user", content: "привет" }, { role: "assistant", content: "x" }]), "ответ GPT");
  assert.strictEqual(req.url, "https://api.openai.com/v1/chat/completions");
  assert.strictEqual(req.opt.headers.Authorization, "Bearer sk-test");
  assert.strictEqual(req.opt.body.model, "gpt-6.2-sol");
  assert.deepStrictEqual(req.opt.body.messages.map((m) => m.role), ["system", "user", "assistant"]);
  assert.ok(!("temperature" in req.opt.body));
  // 2) только ключ GPT, роль по умолчанию gemini → берётся GPT
  assert.strictEqual(C.providerFor({ openaiKey: "k", roles: { captain: "gemini" } }, "captain"), "openai");
  // 3) модель GPT не найдена (404) → запасная gpt-5.5
  const seen = [];
  global.fetch = async (url, opt) => { const m = JSON.parse(opt.body).model; seen.push(m); return m === "gpt-6.2-sol" ? fail(404, "model not found") : okGPT("запасная"); };
  assert.strictEqual(await C.ask(S, "reviewer", "s", [{ role: "user", content: "x" }]), "запасная");
  assert.deepStrictEqual(seen, ["gpt-6.2-sol", "gpt-5.5"]);
  // 4) Gemini перегружен → GPT (третий провайдер в цепочке)
  const S3 = { geminiKey: "g", geminiModel: "gm", openaiKey: "o", openaiModel: "gpt-6.2-sol", roles: { captain: "gemini" } };
  global.fetch = async (url) => url.includes("openai") ? okGPT("выручил GPT") : fail(503, "high demand");
  assert.strictEqual(await C.ask(S3, "captain", "s", [{ role: "user", content: "x" }]), "выручил GPT");
  // 5) неверный ключ GPT — без повторов, понятная ошибка
  global.fetch = async () => fail(401, "Incorrect API key provided");
  await assert.rejects(C.checkKey(S, "openai"), /GPT 401: Incorrect API key/);
  console.log("ALL OPENAI TESTS PASSED");
})();
