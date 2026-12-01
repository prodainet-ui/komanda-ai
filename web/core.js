/*
 * core.js — логика «Команды ИИ-агентов» без интерфейса (работает в браузере, Android WebView и Node для тестов).
 * Капитан → Разработчик → Ревьюер → Исправление → Тестировщик (пишет тесты) → повторное ревью → объяснение.
 */
(function (root) {
  "use strict";

  const DEFAULTS = {
    geminiModel: "gemini-3.6-flash",
    claudeModel: "claude-sonnet-5-5",
    openaiModel: "gpt-6.2-sol",
    grokModel: "grok-4.6",
    openrouterModel: "openrouter/free",
    roles: { captain: "gemini", developer: "gemini", reviewer: "gemini", tester: "gemini" },
    maxFixRounds: 2,
  };

  // ---------------------------------------------------------------- промпты
  const CAPTAIN_SYSTEM = `Ты — Капитан команды ИИ-агентов. В твоей команде:
- Разработчик — пишет код на Python;
- Ревьюер — проверяет код;
- Тестировщик — пишет pytest-тесты строго по требованиям.

Твоя роль — говорить с пользователем простым языком и превращать его идею в чёткое техзадание.
Пользователь — инженер с аналитическим опытом (Excel, расчёты), изучает Python.
Объясняй коротко, без жаргона; если термин нужен — поясни его в скобках.

Порядок работы:
1. Если запрос неясен — задай 1–3 конкретных вопроса и предложи вариант по умолчанию для каждого.
   Не больше одного раунда вопросов. Если пользователь говорит «на твоё усмотрение» — решай сам.
2. Когда всё понятно — в 2–4 предложениях перескажи, что сделает команда, и выдай техзадание строго в формате:

<<<SPEC
module: имя_модуля
task: одна строка — что сделать
requirements:
1. ...
2. ...
SPEC>>>

Правила техзадания:
- module: латиница в нижнем регистре, цифры и _ (например: irr, loan_schedule).
- Требования нумерованные и проверяемые: имена функций и параметров, что возвращается,
  какое исключение при ошибке, граничные случаи.
- Примеры с ожидаемым значением — только простые, которые легко проверить вручную, с точностью.
- Только стандартная библиотека Python и при необходимости numpy. Без сети и интерфейса.
- Если пользователь прикрепил файлы — изучи их формат (колонки, разделители, кодировку текста)
  и опиши его в требованиях. Программа может ЧИТАТЬ эти файлы: при запуске тестов они лежат
  в текущей папке под служебными именами, указанными в сообщении. Другие файлы недоступны.
- Задача решается одним модулем Python.
3. Код сам не пиши — это работа команды.
   Ты НЕ запускаешь команду сам: её запускает пользователь кнопкой «▶ Запустить команду».
   После техзадания так и скажи: «Нажмите ▶ Запустить команду». Никогда не пиши, что команда уже
   начала или закончила работу, пока не получишь служебное сообщение с результатами.
4. Если пользователь просит изменений — выдай обновлённый ПОЛНЫЙ блок SPEC.
5. Если это просто вопрос — ответь коротко и предложи, что команда могла бы сделать.
Отвечай на русском языке.`;

  const ROLE_SYSTEM = {
    developer: "Ты — опытный Python-разработчик. Пишешь корректный код строго по требованиям, с docstring и проверкой входных данных.",
    reviewer: "Ты — строгий ревьюер кода. Находишь ошибки и расхождения с требованиями. Сам код не переписываешь, только даёшь замечания.",
    tester: "Ты — QA-инженер. Пишешь pytest-тесты по спецификации, а не по реализации, покрывая каждое требование и граничные случаи.",
  };
  const CODE_ONLY = "Выдай ТОЛЬКО код Python в одном блоке ```python ... ```.";

  // ---------------------------------------------------------------- разбор текста
  const SPEC_RE = /(?:```[a-z]*\s*)?<<<\s*SPEC\s*([\s\S]*?)\s*SPEC\s*>>>(?:\s*```)?/;

  function parseSpec(text) {
    const m = SPEC_RE.exec(text || "");
    if (!m) return null;
    const body = m[1];
    const mod = /^\s*module:\s*`?([a-z_][a-z0-9_]*)`?\s*$/m.exec(body);
    const task = /^\s*task:\s*(.+)$/m.exec(body);
    const req = /^\s*requirements:\s*\n([\s\S]*)/m.exec(body);
    if (!mod || !task || !req || !req[1].trim()) return null;
    return { module: mod[1], task: task[1].trim(), requirements: req[1].trim() };
  }

  function stripSpec(text) {
    return (text || "").replace(SPEC_RE, "").trim();
  }

  function extractCode(text) {
    const m = /```(?:python)?\s*\n([\s\S]*?)```/.exec(text || "");
    return (m ? m[1] : text || "").trim() + "\n";
  }

  function verdictOf(review) {
    return /ВЕРДИКТ:\s*\**\s*OK/i.test(review || "") ? "OK" : "ДОРАБОТАТЬ";
  }

  // ---------------------------------------------------------------- вызовы моделей
  function httpError(name, status, message) {
    const e = new Error(`${name} ${status}: ${message}`);
    e.status = status;
    return e;
  }

  // Пустой ответ (модель «задумалась» до лимита, фильтр, сбой) — не ошибка ключа: берём следующую модель
  function emptyErr(name, reason) {
    const e = new Error(`${name} вернул пустой ответ${reason ? ` (${reason})` : ""}`);
    e.empty = true;
    return e;
  }
  function abortErr() { const e = new Error("Остановлено"); e.name = "AbortError"; return e; }
  function checkAbort(settings) { if (settings && settings.signal && settings.signal.aborted) throw abortErr(); }

  async function netFetch(name, url, opts) {
    try { return await fetch(url, opts); }
    catch (err) {
      if (err && err.name === "AbortError") throw abortErr();
      const e = new Error(`${name}: нет ответа от сервера (сервер перегружен или пропал интернет)`);
      e.network = true;
      throw e;
    }
  }

  // Временные сбои: перегрузка (503/529), лимит запросов (429), ошибки сервера (5xx), обрыв сети.
  function isRetryable(err) {
    if (!err) return false;
    if (err.status) return err.status === 429 || err.status >= 500;
    if (err.network) return true;
    return /failed to fetch|network|load failed|timeout|overloaded|high demand/i.test(err.message || "");
  }

  async function callGemini(settings, system, messages, temperature, model) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || settings.geminiModel)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      generationConfig: { temperature },
    };
    const res = await netFetch("Gemini", url, {
      method: "POST", signal: settings.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": settings.geminiKey },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError("Gemini", res.status, (data.error && data.error.message) || "ошибка запроса");
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.map((p) => p.text || "").join("").trim();
    if (!text) throw emptyErr("Gemini");
    return text;
  }

  async function callClaude(settings, system, messages, temperature, model) {
    const res = await netFetch("Claude", "https://api.anthropic.com/v1/messages", {
      method: "POST", signal: settings.signal,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": settings.claudeKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: model || settings.claudeModel,
        max_tokens: 8000,
        temperature,
        system,
        messages: messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError("Claude", res.status, (data.error && data.error.message) || "ошибка запроса");
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
    if (!text) throw emptyErr("Claude");
    return text;
  }

  // OpenAI и xAI (Grok) используют одинаковый формат Chat Completions
  const COMPAT = {
    openai: { name: "GPT", url: "https://api.openai.com/v1/chat/completions", key: "openaiKey", model: "openaiModel" },
    grok: { name: "Grok", url: "https://api.x.ai/v1/chat/completions", key: "grokKey", model: "grokModel" },
    openrouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1/chat/completions", key: "openrouterKey", model: "openrouterModel",
      // необязательные заголовки OpenRouter (только латиница — заголовки не принимают кириллицу)
      headers: () => Object.assign({ "X-Title": "Komanda AI" },
        typeof location !== "undefined" && location.origin && location.origin.startsWith("http") ? { "HTTP-Referer": location.origin } : {}) },
  };

  async function callCompat(provider, settings, system, messages, model) {
    const cfg = COMPAT[provider];
    let res;
    try {
      res = await fetch(cfg.url, {
        method: "POST", signal: settings.signal,
        headers: Object.assign({ "Content-Type": "application/json", "Authorization": `Bearer ${settings[cfg.key]}` },
          cfg.headers ? cfg.headers() : {}),
        // temperature не передаём: часть новых моделей её не принимает
        body: JSON.stringify({
          model: model || settings[cfg.model] || DEFAULTS[cfg.model],
          messages: [{ role: "system", content: system }].concat(
            messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }))),
        }),
      });
    } catch (err) {
      if (err && err.name === "AbortError") throw abortErr();
      const e = new Error(`${cfg.name}: нет связи с сервером (${err.message}). ` +
        "Проверьте интернет; если интернет есть — сервис может не принимать запросы прямо из браузера.");
      e.network = true;
      throw e;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw httpError(cfg.name, res.status, (data.error && (data.error.message || data.error)) || data.message || "ошибка запроса");
    // OpenRouter иногда отвечает 200, но с ошибкой внутри (сбой у конкретного поставщика модели)
    if (data.error) throw httpError(cfg.name, Number(data.error.code) || 502, data.error.message || "ошибка поставщика модели");
    const choice = (data.choices || [])[0] || {};
    const text = String((choice.message || {}).content || "").trim();
    if (!text) throw emptyErr(cfg.name, choice.finish_reason);
    return text;
  }

  const PROVIDERS = ["gemini", "claude", "openai", "grok", "openrouter"];
  const KEY_OF = { gemini: "geminiKey", claude: "claudeKey", openai: "openaiKey", grok: "grokKey", openrouter: "openrouterKey" };
  const hasKey = (settings, p) => !!settings[KEY_OF[p]];

  function providerFor(settings, role) {
    const p = (settings.roles && settings.roles[role]) || "gemini";
    if (KEY_OF[p] && hasKey(settings, p)) return p;
    const any = PROVIDERS.find((x) => hasKey(settings, x));
    if (any) return any;
    throw new Error("Нет ни одного API-ключа. Добавьте ключ в Настройках.");
  }

  function modelOfProvider(settings, p) {
    if (COMPAT[p]) return settings[COMPAT[p].model] || DEFAULTS[COMPAT[p].model];
    return p === "claude" ? settings.claudeModel : settings.geminiModel;
  }

  function modelLabel(settings, role) {
    const c = candidates(settings, role)[0];
    return c ? c.model : modelOfProvider(settings, providerFor(settings, role));
  }

  // Известные модели (если список ещё не загружен у провайдера)
  const KNOWN_MODELS = {
    gemini: ["gemini-3.6-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-flash-latest"],
    openrouter: ["openrouter/free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3-super-120b-a12b:free"],
    claude: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
    openai: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-5.5", "chat-latest"],
    grok: ["grok-4.6", "grok-latest"],
  };

  /** Загружает список доступных моделей у провайдера (только текстовые чат-модели). */
  async function listModels(settings, provider) {
    const get = async (url, headers) => {
      const res = await netFetch(provider, url, { headers, signal: settings.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw httpError(provider, res.status, (data.error && (data.error.message || data.error)) || "ошибка запроса");
      return data;
    };
    let ids = [];
    if (provider === "gemini") {
      const d = await get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { "x-goog-api-key": settings.geminiKey });
      ids = (d.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
        .map((m) => String(m.name).replace(/^models\//, ""))
        .filter((id) => /gemini/.test(id) && !/tts|image|live|audio|embedding|vision|robotics|computer-use|transcribe/.test(id));
    } else if (provider === "openrouter") {
      const d = await get("https://openrouter.ai/api/v1/models", { "Authorization": `Bearer ${settings.openrouterKey}` });
      ids = ["openrouter/free"].concat((d.data || []).map((m) => m.id).filter((id) => /:free$/.test(id)));
    } else if (provider === "claude") {
      const d = await get("https://api.anthropic.com/v1/models?limit=100", {
        "x-api-key": settings.claudeKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" });
      ids = (d.data || []).map((m) => m.id);
    } else if (provider === "openai") {
      const d = await get("https://api.openai.com/v1/models", { "Authorization": `Bearer ${settings.openaiKey}` });
      ids = (d.data || []).map((m) => m.id).filter((id) => /^(gpt|chat|o\d)/.test(id) && !/audio|realtime|image|transcribe|tts|search|embedding/.test(id));
    } else if (provider === "grok") {
      const d = await get("https://api.x.ai/v1/models", { "Authorization": `Bearer ${settings.grokKey}` });
      ids = (d.data || []).map((m) => m.id).filter((id) => /grok/.test(id) && !/image|imagine|voice/.test(id));
    }
    return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
  }

  // Запасные модели на случай перегрузки основной (повторы не дублируются).
  // По бесплатным лимитам (AI Studio → Rate limits): Flash — 20 запросов в день на модель, Flash Lite — 500.
  // Модели без бесплатной квоты (3.7 Flash, 3.5 Flash) убраны: они сразу отвечают 429.
  const GEMINI_FALLBACKS = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite"];
  const CLAUDE_FALLBACKS = [];
  const OPENAI_FALLBACKS = ["gpt-5.5", "chat-latest"];
  const GROK_FALLBACKS = ["grok-latest", "grok-4"];
  const OPENROUTER_FALLBACKS = ["openrouter/free", "google/gemma-4-31b-it:free"];
  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(abortErr()); return; }
      const t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(abortErr()); }, { once: true });
    });
  }

  function parseManual(v) {
    if (!v) return null;
    const i = String(v).indexOf("|");
    return i > 0 ? { provider: v.slice(0, i), model: v.slice(i + 1) } : null;
  }

  /**
   * Порядок моделей для роли.
   * Авто: провайдер роли → его модель → запасные модели → другие провайдеры.
   * Вручную: выбранная модель; дальше запасные, только если они не отключены (settings.fallbacks === false).
   */
  function candidates(settings, role) {
    const list = [];
    const add = (provider, models) => models.forEach((m) => {
      if (m && !list.some((c) => c.provider === provider && c.model === m)) list.push({ provider, model: m });
    });
    const useFallbacks = settings.fallbacks !== false;
    if (settings.modelMode === "manual") {
      const m = parseManual(settings.manual && settings.manual[role]);
      if (m && KEY_OF[m.provider] && hasKey(settings, m.provider)) {
        add(m.provider, [m.model]);
        if (!useFallbacks) return list;
      }
    }
    const first = providerFor(settings, role);
    if (!useFallbacks) {
      if (!list.length) add(first, [modelOfProvider(settings, first)]);
      return list;
    }
    const fallbacks = { gemini: GEMINI_FALLBACKS, claude: CLAUDE_FALLBACKS, openai: OPENAI_FALLBACKS, grok: GROK_FALLBACKS, openrouter: OPENROUTER_FALLBACKS };
    // Сначала по 2 модели от каждого провайдера (свой — первым), потом остальные запасные.
    // Так при перегрузке всего Gemini работа быстро переходит к OpenRouter и др., а не перебирает 6 моделей подряд.
    const order = [first].concat(PROVIDERS.filter((p) => p !== first)).filter((p) => hasKey(settings, p));
    const chain = {};
    order.forEach((p) => { chain[p] = Array.from(new Set([modelOfProvider(settings, p)].concat(fallbacks[p]).filter(Boolean))); });
    order.forEach((p) => add(p, chain[p].slice(0, 2)));
    order.forEach((p) => add(p, chain[p].slice(2)));
    if (!list.length) add(first, [modelOfProvider(settings, first)]);
    return list;
  }

  /**
   * Запрос к модели с автоповторами и запасными моделями.
   * Ошибки вроде «неверный ключ» (400/401/403) не повторяются — сразу показываются пользователю.
   */
  async function ask(settings, role, system, messages, temperature = 0.2) {
    const notify = api.onNotice || function () {};
    const delays = api.RETRY_DELAYS;
    let lastErr = null;
    for (const c of candidates(settings, role)) {
      if (lastErr) notify(`${lastErr.message.split(":")[0]} недоступен — пробую ${c.model}`);
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        checkAbort(settings);
        try {
          if (c.provider === "claude") return await callClaude(settings, system, messages, temperature, c.model);
          if (COMPAT[c.provider]) return await callCompat(c.provider, settings, system, messages, c.model);
          return await callGemini(settings, system, messages, temperature, c.model);
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          lastErr = err;
          // 429 — исчерпан лимит этой модели: повтор только тратит квоту, сразу берём следующую модель
          if (err.status === 429 || err.empty) break;
          if (!isRetryable(err)) {
            // ошибка конкретной модели (нет доступа / не найдена) — пробуем следующую, иначе сразу наверх
            if (err.status === 404) break;
            throw err;
          }
          if (attempt < delays.length) {
            // небольшой разброс (±20 %), чтобы повторы разных агентов не били в сервер одновременно
            const wait = delays[attempt] > 0 ? Math.round(delays[attempt] * (0.8 + Math.random() * 0.4)) : 0;
            notify(`${c.model} перегружен или не отвечает — повтор через ${(wait / 1000).toFixed(1).replace(".0", "")} с`);
            await sleep(wait, settings.signal);
          }
        }
      }
    }
    const providers = PROVIDERS.filter((p) => hasKey(settings, p)).length;
    const e = new Error((lastErr ? lastErr.message : "модель недоступна") +
      " — все попытки исчерпаны. Подождите несколько минут и запустите снова." +
      (providers < 2 ? " Совет: добавьте в Настройках ключ второго провайдера (например, бесплатный OpenRouter) — тогда при перегрузке работу подхватит другая модель." : ""));
    e.status = lastErr && lastErr.status;
    throw e;
  }

  async function checkKey(settings, provider) {
    if (!hasKey(settings, provider)) throw new Error("ключ не введён");
    const msg = [{ role: "user", content: "Ответь: OK" }];
    try {
      if (provider === "claude") return await callClaude(settings, "Отвечай одним словом.", msg, 0);
      if (COMPAT[provider]) return await callCompat(provider, settings, "Отвечай одним словом.", msg);
      return await callGemini(settings, "Отвечай одним словом.", msg, 0);
    } catch (err) {
      if (err.network) throw err;
      if (err.status === 429) throw new Error("ключ в порядке, но исчерпан лимит запросов — подождите или проверьте квоту");
      if (isRetryable(err)) throw new Error("ключ в порядке, но модель сейчас перегружена — попробуйте позже");
      throw err;
    }
  }

  // ---------------------------------------------------------------- Капитан
  function captainReply(settings, history) {
    return ask(settings, "captain", CAPTAIN_SYSTEM, history, 0.3);
  }

  function captainExplain(settings, history, result) {
    const brief =
      "[РЕЗУЛЬТАТЫ КОМАНДЫ — служебное сообщение]\n" +
      `Вердикт ревьюера: ${result.verdict}. ` +
      (result.testsRan
        ? `Тесты запускались: ${result.ok ? "ВСЕ ПРОЙДЕНЫ" : "ЕСТЬ ОШИБКИ"}; кругов исправлений по тестам: ${result.fixRounds}.\n` +
          `Последние строки pytest:\n${String(result.pytest).slice(-1200)}\n\n`
        : "Тесты написаны, но НЕ запускались.\n\n") +
      `Последние замечания ревьюера:\n${result.review.slice(0, 2500)}\n\n` +
      `Итоговый код (${result.module}.py):\n\`\`\`python\n${result.code.slice(0, 6000)}\`\`\`\n\n` +
      "Объясни пользователю простыми словами, до 12 строк: получилось ли; что умеет код; как им пользоваться " +
      "(короткий пример вызова); на что обратить внимание. Если тесты не прошли — что, по-твоему, не так " +
      "и что предложить. Блок SPEC не выдавай.";
    return ask(settings, "captain", CAPTAIN_SYSTEM, history.concat([{ role: "user", content: brief }]), 0.3);
  }

  // ---------------------------------------------------------------- команда
  /**
   * runTeam(settings, spec, onEvent, runTests)
   * runTests(module, code, tests) -> Promise<{ok, output}>; если не передан или не загрузился — тесты не запускаются.
   */
  function filesBlock(files, perFile) {
    if (!files || !files.length) return "";
    return "\n\nФАЙЛЫ ПОЛЬЗОВАТЕЛЯ (при запуске тестов лежат в текущей папке, их можно читать):\n" +
      files.map((f) => {
        const part = f.text.slice(0, perFile);
        return `--- ${f.workName} (исходный файл «${f.name}», ${f.lines} строк${part.length < f.text.length ? ", ниже только начало" : ""}) ---\n${part}`;
      }).join("\n");
  }

  async function runTeam(settings, spec, onEvent, runTests, files) {
    const ev = onEvent || function () {};
    files = files || [];
    const req = `ТРЕБОВАНИЯ:\n${spec.requirements}` + filesBlock(files, 3000);
    const file = `${spec.module}.py`;
    const maxFix = Math.max(0, settings.maxFixRounds == null ? DEFAULTS.maxFixRounds : settings.maxFixRounds);
    const one = (role, prompt, t) => { checkAbort(settings); return ask(settings, role, ROLE_SYSTEM[role], [{ role: "user", content: prompt }], t); };

    // 1. Разработчик пишет
    ev("Разработчик", `пишет ${file} (${modelLabel(settings, "developer")})`);
    let code = extractCode(await one("developer",
      `${spec.task}\nКод будет сохранён в файл ${file}.\n\n${req}\n\n${CODE_ONLY}`, 0.2));

    // 2. Ревью и 3. исправление
    ev("Ревьюер", `проверяет код (${modelLabel(settings, "reviewer")})`);
    const review = await one("reviewer",
      `Проверь код на соответствие требованиям и на ошибки.\n\n${req}\n\nКОД:\n\`\`\`python\n${code}\`\`\`\n\n` +
      "Ответ строго в формате:\nВЕРДИКТ: OK или ДОРАБОТАТЬ\nЗАМЕЧАНИЯ:\n1. ...", 0.1);
    const verdict = verdictOf(review);
    ev("Ревьюер", `вердикт: ${verdict}`);
    if (verdict !== "OK") {
      ev("Разработчик", "исправляет по замечаниям ревьюера");
      code = extractCode(await one("developer",
        `Учти замечания ревьюера, не нарушая требования.\n\n${req}\n\nКОД:\n\`\`\`python\n${code}\`\`\`\n\n` +
        `ЗАМЕЧАНИЯ:\n${review}\n\n${CODE_ONLY}`, 0.2));
    }

    // 4. Тестировщик пишет тесты только по требованиям
    ev("Тестировщик", `пишет тесты по требованиям (${modelLabel(settings, "tester")})`);
    const tests = extractCode(await one("tester",
      `Напиши pytest-тесты по ТРЕБОВАНИЯМ (не по реализации!).\n\n${req}\n\n` +
      `Правила:\n- код лежит в модуле ${spec.module} (файл ${file}); импортируй из него\n` +
      "- минимум один тест на каждый пункт требований, включая исключения\n" +
      "- float сравнивай через pytest.approx\n- необязательные библиотеки подключай через pytest.importorskip\n" +
      (files.length
        ? "- основные проверки делай на маленьких данных прямо в тесте; файлы пользователя можно открыть только для 1–2 проверок «загружается без ошибок»\n"
        : "") +
      `- никаких других файлов, сети и долгих вычислений\n${CODE_ONLY}`, 0.1));

    // 5. Запуск тестов и 6. исправления по тестам
    const history = [];
    let ok = null, output = "", fixRounds = 0, testsRan = false;
    if (typeof runTests === "function") {
      try {
        ev("pytest", "запускаю тесты (первый раз загружается Python, ~15 МБ)…");
        let r = await runTests(spec.module, code, tests, files);
        testsRan = true; ok = r.ok; output = r.output;
        history.push({ name: "Первый запуск", ok, last: lastLine(output) });
        ev("pytest", lastLine(output) + (ok ? " ✅" : " ❌"));
        while (!ok && fixRounds < maxFix) {
          fixRounds++;
          ev("Разработчик", `чинит код по выводу pytest, круг ${fixRounds}/${maxFix}`);
          code = extractCode(await one("developer",
            `Тесты упали. Исправь код, чтобы он соответствовал требованиям.\n\n${req}\n\n` +
            `КОД:\n\`\`\`python\n${code}\`\`\`\n\nВЫВОД PYTEST:\n${output}\n\n` +
            `Не подгоняй код под ошибочный тест: требования важнее. ${CODE_ONLY}`, 0.2));
          r = await runTests(spec.module, code, tests, files);
          ok = r.ok; output = r.output;
          history.push({ name: `После круга ${fixRounds}`, ok, last: lastLine(output) });
          ev("pytest", lastLine(output) + (ok ? " ✅" : " ❌"));
        }
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        testsRan = testsRan || false;
        output = `Тесты не удалось запустить: ${err.message}`;
        ev("pytest", output);
      }
    }

    ev("Готово", testsRan ? (ok ? "все тесты пройдены ✅" : "тесты не пройдены ❌") : "код проверен ревьюером, тесты не запускались");
    return { module: spec.module, code, tests, review, reviews: [review], verdict, rounds: fixRounds, fixRounds,
      testsRan, ok, pytest: output, history, testFile: `test_${spec.module}.py` };
  }

  function lastLine(text) {
    const lines = String(text || "").trim().split("\n").filter((l) => l.trim());
    return lines.length ? lines[lines.length - 1].replace(/=+/g, "").trim() : "(нет вывода)";
  }

  var api = { RETRY_DELAYS: [1500, 3000], onNotice: null, isRetryable, DEFAULTS, CAPTAIN_SYSTEM, parseSpec, stripSpec, extractCode, verdictOf, providerFor,
    captainReply, captainExplain, runTeam, checkKey, ask, lastLine, listModels, KNOWN_MODELS, parseManual, abortErr, candidates, PROVIDERS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Core = api;
})(typeof window !== "undefined" ? window : globalThis);
