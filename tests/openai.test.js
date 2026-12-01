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
  // 6) Grok: адрес xAI, модель по умолчанию, ключ
  let greq = null;
  global.fetch = async (url, opt) => { greq = { url, opt, body: JSON.parse(opt.body) }; return okGPT("ответ Grok"); };
  const G = { grokKey: "xai-1", roles: { tester: "grok" } };
  assert.strictEqual(await C.ask(G, "tester", "s", [{ role: "user", content: "x" }]), "ответ Grok");
  assert.strictEqual(greq.url, "https://api.x.ai/v1/chat/completions");
  assert.strictEqual(greq.opt.headers.Authorization, "Bearer xai-1");
  assert.strictEqual(greq.body.model, "grok-4.6");
  // 7) xAI недоступен из браузера (сеть/CORS) → понятная ошибка при проверке ключа
  global.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(C.checkKey(G, "grok"), /Grok: нет связи с сервером/);
  // 8) Grok недоступен → работу подхватывает Gemini
  const GG = { grokKey: "x", geminiKey: "g", geminiModel: "gm", roles: { captain: "grok" } };
  global.fetch = async (url) => url.includes("x.ai") ? (() => { throw new TypeError("Failed to fetch"); })()
    : { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "Gemini выручил" }] } }] }) };
  assert.strictEqual(await C.ask(GG, "captain", "s", [{ role: "user", content: "x" }]), "Gemini выручил");
  // 9) OpenRouter: адрес, бесплатный роутер по умолчанию, латинский заголовок X-Title
  let oreq = null;
  global.fetch = async (url, opt) => { oreq = { url, opt, body: JSON.parse(opt.body) }; return okGPT("бесплатная модель"); };
  const O = { openrouterKey: "sk-or-1", roles: { captain: "openrouter" } };
  assert.strictEqual(await C.ask(O, "captain", "s", [{ role: "user", content: "x" }]), "бесплатная модель");
  assert.strictEqual(oreq.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.strictEqual(oreq.body.model, "openrouter/free");
  assert.strictEqual(oreq.opt.headers.Authorization, "Bearer sk-or-1");
  assert.ok(/^[\x20-\x7e]+$/.test(oreq.opt.headers["X-Title"]));
  // 10) Gemini перегружен → бесплатный OpenRouter подхватывает
  const GO = { geminiKey: "g", geminiModel: "gm", openrouterKey: "o", roles: { developer: "gemini" } };
  global.fetch = async (url) => url.includes("openrouter") ? okGPT("выручил OpenRouter")
    : { ok: false, status: 503, json: async () => ({ error: { message: "high demand" } }) };
  assert.strictEqual(await C.ask(GO, "developer", "s", [{ role: "user", content: "x" }]), "выручил OpenRouter");
  console.log("ALL OPENAI/GROK/OPENROUTER TESTS PASSED");
})();
