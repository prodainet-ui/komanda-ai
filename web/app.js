/* app.js — интерфейс мобильной версии «Команды ИИ-агентов». */
(function () {
  "use strict";
  const C = window.Core;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const STORE = "komanda-ai-v1";

  const WELCOME =
    "Здравствуйте! Я **Капитан** команды ИИ-агентов 🧭\n\n" +
    "Опишите своими словами, какую функцию или программу на Python нужно сделать. " +
    "Я уточню детали и составлю техзадание, команда напишет код, проверит его и прогонит тесты, " +
    "а я объясню результат.\n\n" +
    "Например: *«Функция, которая считает IRR проекта по денежным потокам»*.";

  // ---------------------------------------------------------------- состояние
  const state = load();
  function load() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (e) { s = {}; }
    return Object.assign({
      geminiKey: "", claudeKey: "", openaiKey: "", grokKey: "", openrouterKey: "",
      geminiModel: C.DEFAULTS.geminiModel, claudeModel: C.DEFAULTS.claudeModel, openaiModel: C.DEFAULTS.openaiModel,
      grokModel: C.DEFAULTS.grokModel, openrouterModel: C.DEFAULTS.openrouterModel,
      roles: Object.assign({}, C.DEFAULTS.roles), maxFixRounds: C.DEFAULTS.maxFixRounds, runTests: true,
      chat: [], spec: null, result: null, files: [], theme: "auto", glass: true, motion: true,
      modelMode: "auto", manual: {}, fallbacks: true, modelLists: {},
    }, s);
  }
  // ---------------------------------------------------------------- несколько чатов
  // state.chat / spec / result / files — открытый сейчас чат; все чаты лежат в state.chats.
  const CHAT_FIELDS = { chat: () => [], spec: () => null, result: () => null, files: () => [] };
  function newChatObj() {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: "", updated: Date.now(),
      chat: [], spec: null, result: null, files: [] };
  }
  function titleOf(chat) {
    const u = (chat || []).find((m) => m.role === "user");
    if (!u) return "";
    const t = u.display || (u.files && u.files[0] && "📎 " + u.files[0].name) || u.content;
    return shorten(String(t).replace(/\s+/g, " ").trim(), 60);
  }
  // обрезка по целому слову с многоточием
  function shorten(text, max) {
    if (text.length <= max) return text;
    const cut = text.slice(0, max);
    const sp = cut.lastIndexOf(" ");
    return (sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,.;:—-]+$/, "") + "…";
  }
  function fullTitleOf(chat) {
    const u = (chat || []).find((m) => m.role === "user");
    return u ? String(u.display || u.content).replace(/\s+/g, " ").trim() : "";
  }
  function current() { return state.chats.find((c) => c.id === state.currentId); }
  function syncActive() {
    const c = current();
    if (!c) return;
    if ((c.chat || []).length !== state.chat.length || c.result !== state.result) c.updated = Date.now();
    Object.keys(CHAT_FIELDS).forEach((k) => { c[k] = state[k]; });
    if (!c.customTitle) c.title = titleOf(state.chat);
  }
  function openChat(id) {
    state.currentId = id;
    const c = current();
    Object.keys(CHAT_FIELDS).forEach((k) => { state[k] = c[k] != null ? c[k] : CHAT_FIELDS[k](); });
  }
  (function migrate() {
    if (!Array.isArray(state.chats) || !state.chats.length) {
      const c = newChatObj();
      Object.keys(CHAT_FIELDS).forEach((k) => { if (state[k] != null) c[k] = state[k]; });
      c.title = titleOf(c.chat);
      state.chats = [c];
      state.currentId = c.id;
    }
    if (!current()) state.currentId = state.chats[0].id;
    state.chats.forEach((c) => { if (!c.customTitle && c.chat && c.chat.length) c.title = titleOf(c.chat); });
    openChat(state.currentId);
  })();

  let saveWarned = false;
  function save() {
    syncActive();
    const data = Object.assign({}, state);
    Object.keys(CHAT_FIELDS).forEach((k) => delete data[k]);   // активный чат уже внутри chats
    try { localStorage.setItem(STORE, JSON.stringify(data)); }
    catch (e) {
      if (!saveWarned) { saveWarned = true; alert("Память приложения переполнена: начните новый разговор или прикрепляйте файлы поменьше."); }
    }
  }

  // ---------------------------------------------------------------- мини-markdown
  function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  // Звёздочки в обычном тексте (узоры «* ** ***», умножение) не должны превращаться в курсив:
  // курсив только для *слова* — открывающая * перед буквой/цифрой, закрывающая — после неё.
  function inline(t) {
    return t.split(/(`[^`]+`)/).map((seg, i) => i % 2 ? `<code>${seg.slice(1, -1)}</code>` : seg
      .replace(/\*\*([\p{L}\p{N}«(][^*]*?[\p{L}\p{N}.!?»)]|[\p{L}\p{N}])\*\*/gu, "<b>$1</b>")
      .replace(/(^|[\s(«"—-])\*([\p{L}\p{N}«(][^*\n]*?[\p{L}\p{N}.!?»)]|[\p{L}\p{N}])\*(?=$|[\s.,;:!?)»"—-])/gu, "$1<i>$2</i>")).join("");
  }
  function md(src) {
    const out = [];
    const parts = String(src || "").split(/```[a-zA-Z]*\n?/);
    parts.forEach((part, i) => {
      if (i % 2 === 1) { out.push(`<pre><code>${esc(part.replace(/\n$/, ""))}</code></pre>`); return; }
      let list = null;
      esc(part).split("\n").forEach((line) => {
        const ul = /^\s*[-•*]\s+(\S.*)/.exec(line), ol = /^\s*(\d+)[.)]\s+(.*)/.exec(line);
        const h = /^#{1,4}\s+(.*)/.exec(line);
        if (ul || ol) {
          const tag = ul ? "ul" : "ol";
          if (list !== tag) {
            if (list) out.push(`</${list}>`);
            // номер сохраняется, даже если список прерван обычным текстом («1.», текст, «2.»)
            out.push(ol ? `<ol start="${ol[1]}">` : "<ul>");
            list = tag;
          }
          out.push(`<li>${inline(ul ? ul[1] : ol[2])}</li>`);
          return;
        }
        if (list) { out.push(`</${list}>`); list = null; }
        if (h) out.push(`<p><b>${inline(h[1])}</b></p>`);
        else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
      });
      if (list) out.push(`</${list}>`);
    });
    return out.join("");
  }

  // ---------------------------------------------------------------- навигация
  const VIEW_ORDER = ["chat", "result", "settings"];
  let currentView = "chat";
  function show(view) {
    // направление анимации: вправо по порядку вкладок — экран въезжает справа
    const dir = VIEW_ORDER.indexOf(view) >= VIEW_ORDER.indexOf(currentView) ? "enter-right" : "enter-left";
    $$(".view").forEach((v) => {
      const on = v.id === "view-" + view;
      v.classList.remove("enter-right", "enter-left");
      v.classList.toggle("active", on);
      if (on && view !== currentView) { void v.offsetWidth; v.classList.add(dir); }
    });
    currentView = view;
    $$(".nav").forEach((n) => n.classList.toggle("active", n.dataset.view === view));
    if (view === "result") $('.nav[data-view="result"] span').textContent = "Результат";
  }
  $$(".nav").forEach((n) => n.addEventListener("click", () => show(n.dataset.view)));

  // ---------------------------------------------------------------- чат
  function bubble(role, html, extraClass, fresh = true) {
    const d = document.createElement("div");
    d.className = `msg ${role} ${extraClass || ""}${fresh ? " fresh" : ""}`;
    d.innerHTML = html;
    $("#chat").appendChild(d);
    $("#chat").scrollTop = $("#chat").scrollHeight;
    return d;
  }
  function specHtml(spec) {
    return `<div class="spec"><b>📋 Техзадание</b> · ${spec.kind === "site" ? "🌐 сайт" : "🐍 Python"} · <code>${esc(spec.module)}${C.extOf(spec)}</code><br>` +
      `<b>Задача:</b> ${esc(spec.task)}<pre>${esc(spec.requirements)}</pre></div>`;
  }
  // анимируем только новые сообщения, а не всю переписку при каждой перерисовке
  let shown = { id: null, n: 0 };
  function renderChat() {
    const firstNew = shown.id === state.currentId ? shown.n : Infinity;
    $("#chat").innerHTML = "";
    bubble("assistant", md(WELCOME), "", false);
    state.chat.forEach((m, i) => {
      const fresh = i >= firstNew;
      // ошибки подряд показываем одной карточкой: последняя + счётчик
      if (m.error) {
        const next = state.chat[i + 1];
        if (next && next.error) return;
        let n = 1;
        while (i - n >= 0 && state.chat[i - n].error) n++;
        const d = bubble("assistant", md(m.content) +
          `<div class="err-actions">${n > 1 ? `<span class="hint">повторялось ${n} ${n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "раза" : "раз"}</span>` : ""}` +
          `<button class="btn small" data-dismiss="${i}" data-count="${n}">✕ Убрать</button></div>`, "error", fresh);
        d.querySelector("[data-dismiss]").addEventListener("click", (e) => {
          if (busy) return;
          const last = Number(e.currentTarget.dataset.dismiss), count = Number(e.currentTarget.dataset.count);
          state.chat.splice(last - count + 1, count);
          shown = { id: state.currentId, n: state.chat.length };   // без повторной анимации
          save(); renderChat(); renderChatList();
        });
        return;
      }
      if (m.role === "user") {
        const text = m.display != null ? m.display : m.content;
        bubble("user", (text ? md(text) : "") + chipsHtml(m.files || []), "", fresh);
        return;
      }
      const spec = C.parseSpec(m.content);
      bubble("assistant", md(C.stripSpec(m.content) || "_Техзадание готово:_") + (spec ? specHtml(spec) : ""), m.error ? "error" : "", fresh);
    });
    shown = { id: state.currentId, n: state.chat.length };
    $("#spec-bar").classList.toggle("hidden", !state.spec);
    if (state.spec) $("#run-btn").textContent = `▶ Запустить команду (${state.spec.module}${C.extOf(state.spec)})`;
  }

  let busy = false;
  let controller = null;   // AbortController текущей работы (кнопка «Стоп»)
  let busyKind = null;     // "chat" | "team"
  function setBusy(b, kind) {
    busy = b; busyKind = b ? kind : null;
    const run = $("#run-btn"), send = $("#chat-form button[type=submit]");
    run.disabled = b && kind !== "team";
    run.classList.toggle("stop", b && kind === "team");
    if (b && kind === "team") run.textContent = "⏹ Остановить команду";
    else if (state.spec) run.textContent = `▶ Запустить команду (${state.spec.module}${C.extOf(state.spec)})`;
    send.disabled = b && kind !== "chat";
    send.classList.toggle("stop", b && kind === "chat");
    send.textContent = b && kind === "chat" ? "⏹" : "➤";
    send.setAttribute("aria-label", b && kind === "chat" ? "Остановить" : "Отправить");
    $("#chat-form").classList.toggle("busy", b);
  }
  function stopWork() {
    if (controller) controller.abort();
    if (busyKind === "team" && window.PyRunner && window.PyRunner.cancel) window.PyRunner.cancel();
    if (busyKind === "team" && window.SiteRunner) window.SiteRunner.cancel();
  }
  const STOP_MSG = "⏹ Остановлено вами. Техзадание сохранено — можно запустить снова.";
  const isAbort = (err) => err && err.name === "AbortError";
  function needKey() {
    if (state.geminiKey || state.claudeKey || state.openaiKey || state.grokKey || state.openrouterKey) return false;
    bubble("assistant", md("Сначала добавьте API-ключ в разделе **⚙️ Настройки** (ключ Gemini бесплатный)."), "error");
    return true;
  }

  // ---------------------------------------------------------------- вложения
  let pending = [];
  function fileLabel(f) {
    return `${f.kind} · ${f.lines} стр.${f.truncated ? " · только начало" : ""}`;
  }
  function chipsHtml(files) {
    if (!files.length) return "";
    return '<div class="chips">' + files.map((f) =>
      `<span class="chip">📎 <span class="nm">${esc(f.name)}</span> <small>${esc(fileLabel(f))}</small></span>`).join("") + "</div>";
  }
  function renderPending() {
    const bar = $("#attach-bar");
    bar.classList.toggle("hidden", !pending.length);
    bar.innerHTML = pending.map((f, i) => f.error
      ? `<span class="chip err">⚠️ ${esc(f.error)} <button class="x" data-rm="${i}" aria-label="Убрать">✕</button></span>`
      : f.loading
        ? `<span class="chip">⏳ <span class="nm">${esc(f.name)}</span></span>`
        : `<span class="chip">📎 <span class="nm">${esc(f.name)}</span> <small>${esc(fileLabel(f))}</small> <button class="x" data-rm="${i}" aria-label="Убрать">✕</button></span>`).join("");
    bar.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => {
      pending.splice(Number(b.dataset.rm), 1); renderPending();
    }));
  }
  $("#attach-btn").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", async (e) => {
    const list = Array.from(e.target.files || []);
    e.target.value = "";
    for (const file of list) {
      if (pending.filter((f) => !f.error).length >= 5) { pending.push({ error: "не больше 5 файлов за раз" }); break; }
      const slot = { name: file.name, loading: true };
      pending.push(slot); renderPending();
      try { Object.assign(slot, await window.Files.readFile(file), { loading: false }); }
      catch (err) { Object.assign(slot, { loading: false, error: err.message }); }
      renderPending();
    }
  });
  const EXCERPT = (window.Files && window.Files.EXCERPT_CHARS) || 6000;
  function excerptOf(text) {
    if (text.length <= EXCERPT) return text;
    const cut = text.slice(0, EXCERPT);
    return cut.slice(0, Math.max(cut.lastIndexOf("\n"), 1)) + "\n… (дальше — продолжение файла)";
  }
  function fileMessage(f) {
    const part = excerptOf(f.text);
    const note = part.length < f.text.length
      ? `показано начало (${part.split("\n").length} из ${f.lines} строк) — полный файл программа получит при запуске тестов`
      : "показан полностью";
    return `📎 Прикреплён файл «${f.name}» (${f.kind}, ${f.lines} строк; ${note}). ` +
      `При запуске тестов он лежит в текущей папке под именем «${f.workName}».\n\`\`\`\n${part}\n\`\`\``;
  }
  // История для модели: длинные вставки файлов (в т.ч. в старых сообщениях) сокращаются до отрывка
  function historyForModel() {
    return state.chat.filter((m) => !m.error).map(({ role, content }) => ({
      role,
      content: role === "user"
        ? content.replace(/(📎 Прикреплён файл[^\n]*\n```\n)([\s\S]*?)(\n```)/g, (all, head, body, tail) =>
            body.length > EXCERPT + 200 ? head + excerptOf(body) + tail : all)
        : content,
    }));
  }

  $("#chat-input").addEventListener("input", (e) => {
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 140) + "px";
  });

  $("#chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#chat-input").value.trim();
    if (pending.some((f) => f.loading)) return;
    if (busy) { if (busyKind === "chat") stopWork(); return; }
    const files = pending.filter((f) => !f.error);
    if ((!text && !files.length) || needKey()) return;
    $("#chat-input").value = ""; $("#chat-input").style.height = "auto";
    pending = []; renderPending();
    const content = [text || "Посмотри прикреплённые файлы."].concat(files.map(fileMessage)).join("\n\n");
    state.chat.push({ role: "user", content, display: text,
      files: files.map(({ name, kind, lines, truncated }) => ({ name, kind, lines, truncated })) });
    files.forEach((f) => {
      const { name, workName, kind, text: body, lines, chars, truncated } = f;
      state.files = (state.files || []).filter((x) => x.workName !== workName).concat([{ name, workName, kind, text: body, lines, chars, truncated }]);
    });
    save(); renderChat();
    const thinking = bubble("assistant", "Капитан думает…", "thinking");
    controller = new AbortController();
    setBusy(true, "chat");
    C.onNotice = (m) => { thinking.textContent = `Капитан думает… (${m})`; };
    try {
      const settings = Object.assign({}, state, { signal: controller.signal });
      let answer = await C.captainReply(settings, historyForModel());
      let spec = C.parseSpec(answer);
      // Модель сказала «нажмите ▶ Запустить команду», но забыла сам блок техзадания — просим его один раз
      if (!spec && /запустить команду/i.test(answer)) {
        thinking.textContent = "Капитан оформляет техзадание…";
        const fix = await C.captainReply(settings, historyForModel().concat([
          { role: "assistant", content: answer },
          { role: "user", content: "[служебное] Ты не выдал блок <<<SPEC … SPEC>>>, поэтому кнопка запуска не появилась. " +
            "Выдай техзадание полностью в требуемом формате (type, module, task, requirements). Если чего-то не хватает — реши сам по умолчанию." }]));
        if (C.parseSpec(fix)) { answer = fix; spec = C.parseSpec(fix); }
      }
      state.chat.push({ role: "assistant", content: answer });
      if (spec) state.spec = spec;
    } catch (err) {
      state.chat.push(isAbort(err)
        ? { role: "assistant", content: "⏹ Остановлено вами. Можно написать Капитану снова.", error: true }
        : { role: "assistant", content: `⚠️ ${err.message}\n\nПроверьте ключ в Настройках.`, error: true });
    }
    C.onNotice = null; controller = null;
    thinking.remove(); setBusy(false); save(); renderChat(); renderChatList();
  });

  function log0(text) {
    const d = document.createElement("div"); d.textContent = text;
    const prog = $("#progress"); prog.appendChild(d); prog.scrollTop = prog.scrollHeight;
  }
  $("#run-btn").addEventListener("click", async () => {
    if (busy) { if (busyKind === "team") { stopWork(); log0("⏹ Останавливаю…"); } return; }
    if (!state.spec || needKey()) return;
    controller = new AbortController();
    const signal = controller.signal;
    const settings = Object.assign({}, state, { signal });
    setBusy(true, "team");
    const prog = $("#progress");
    prog.innerHTML = ""; prog.classList.remove("hidden");
    const icons = { "Сеть": "⏳", "Файлы": "📎", "Разработчик": "👨‍💻", "Ревьюер": "🔍", "Тестировщик": "🧪", "pytest": "⚙️", "Проверка": "🌐", "Готово": "🏁", "Капитан": "🧭", "Стоп": "⏹" };
    const log = (s, m) => {
      const d = document.createElement("div");
      d.innerHTML = `${icons[s] || "•"} <b>${esc(s)}</b> — ${esc(m)}`;
      prog.appendChild(d); prog.scrollTop = prog.scrollHeight;
    };
    try {
      const site = state.spec.kind === "site";
      const py = !state.runTests ? null
        : site ? (window.SiteRunner ? window.SiteRunner.runTests : null)
        : (window.PyRunner && typeof Worker !== "undefined" ? window.PyRunner.runTests : null);
      // запуск тестов тоже прерывается кнопкой «Стоп»
      const runner = py && ((...a) => new Promise((resolve, reject) => {
        if (signal.aborted) { reject(C.abortErr()); return; }
        signal.addEventListener("abort", () => reject(C.abortErr()), { once: true });
        py(...a).then(resolve, reject);
      }));
      C.onNotice = (m) => log("Сеть", m);
      if ((state.files || []).length) log("Файлы", state.files.map((f) => f.workName).join(", ") + " — переданы команде");
      const res = await C.runTeam(settings, state.spec, log, runner, state.files || []);
      state.result = res;
      renderResult();
      log("Капитан", "разбирает результат…");
      const history = historyForModel();
      const text = await C.captainExplain(settings, history, res);
      state.chat.push({ role: "assistant", content: text + (site
        ? "\n\n👉 Сайт — во вкладке **📦 Результат → 🌐 Просмотр**, там же кнопка «⬇ Скачать .html»."
        : "\n\n👉 Код и тесты — во вкладке **📦 Результат**.") });
      $('.nav[data-view="result"] span').innerHTML = 'Результат <i class="dot"></i>';
    } catch (err) {
      if (isAbort(err)) { log("Стоп", "остановлено"); state.chat.push({ role: "assistant", content: STOP_MSG, error: true }); }
      else state.chat.push({ role: "assistant", content: `⚠️ Команда остановилась: ${err.message}\n\nТехзадание сохранено — нажмите «▶ Запустить команду» ещё раз, когда модель освободится.`, error: true });
    }
    C.onNotice = null; controller = null;
    setBusy(false); save(); renderChat(); renderChatList();
    setTimeout(() => prog.classList.add("hidden"), 4000);
  });

  // ---------------------------------------------------------------- результат
  $("#empty-go").addEventListener("click", () => show("chat"));
  function renderResult() {
    const r = state.result;
    $("#empty-hint").textContent = state.spec
      ? `Техзадание готово (${state.spec.module}${C.extOf(state.spec)}) — нажмите «▶ Запустить команду» в чате Капитана. Если запуск прервался, просто запустите ещё раз.`
      : "Опишите задачу Капитану, дождитесь техзадания и нажмите «▶ Запустить команду». Код, тесты и ревью появятся здесь.";
    $("#result-empty").classList.toggle("hidden", !!r);
    $("#result").classList.toggle("hidden", !r);
    if (!r) return;
    $("#m-verdict").textContent = r.verdict === "OK" ? "OK ✅" : "Доработать ⚠️";
    $("#m-tests").textContent = !r.testsRan ? "не запускались" : r.ok ? "Пройдены ✅" : "Ошибки ❌";
    $("#m-rounds").textContent = r.fixRounds != null ? r.fixRounds : r.rounds;
    const site = r.kind === "site";
    $("#pytest-text").textContent = r.pytest || "Тесты не запускались.";
    $("#run-out-title").textContent = site ? "Результат проверок" : "Вывод pytest";
    $("#code-name").textContent = r.module + (site ? ".html" : ".py");
    $("#tab-btn-preview").classList.toggle("hidden", !site);
    $("#site-name").textContent = `🌐 ${r.module}.html`;
    const frame = $("#site-frame");
    const src = site ? window.SiteRunner.preview(r.code, state.files || []) : "";
    if (frame.dataset.src !== src) { frame.dataset.src = src; frame.srcdoc = src; }
    const active = $(".tab.active");
    if (site && (!active || active.dataset.tab === "code") && renderResult.lastKind !== "site") selectTab("preview");
    if (!site && active && active.dataset.tab === "preview") selectTab("code");
    renderResult.lastKind = r.kind || "python";
    $("#tests-name").textContent = r.testFile;
    $("#code-text").textContent = r.code;
    $("#tests-text").textContent = r.tests;
    $("#tab-review").innerHTML = (r.reviews || [r.review]).map((rv, i) => `<div class="card"><b>Круг ${i + 1}</b>${md(rv)}</div>`).join("");
  }
  function selectTab(name) {
    $$(".tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
    ["preview", "code", "tests", "review"].forEach((k) => $("#tab-" + k).classList.toggle("hidden", k !== name));
  }
  $$(".tab").forEach((t) => t.addEventListener("click", () => selectTab(t.dataset.tab)));
  function fileOf(kind) {
    const r = state.result;
    return kind === "code" ? { name: r.module + (r.kind === "site" ? ".html" : ".py"), text: r.code } : { name: r.testFile, text: r.tests };
  }
  // ----- просмотр сайта
  $("#site-reload").addEventListener("click", () => { const f = $("#site-frame"); f.srcdoc = f.dataset.src || ""; });
  $("#site-full").addEventListener("click", () => {
    const w = $("#site-wrap");
    if (w.requestFullscreen && !document.fullscreenElement) w.requestFullscreen().catch(() => w.classList.toggle("full"));
    else if (document.fullscreenElement) document.exitFullscreen();
    else w.classList.toggle("full");
  });
  $("#site-download").addEventListener("click", () => {
    const r = state.result; if (!r || r.kind !== "site") return;
    const html = window.SiteRunner.bundle(r.code, state.files || []);
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = document.createElement("a"); a.href = url; a.download = `${r.module}.html`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    const b = $("#site-download"), old = b.textContent; b.textContent = "✅ Сохранено в «Загрузки»"; setTimeout(() => (b.textContent = old), 2000);
  });
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
      const ok = document.execCommand("copy"); ta.remove(); return ok;
    }
  }
  $$("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    const ok = await copy(fileOf(b.dataset.copy).text);
    const old = b.textContent; b.textContent = ok ? "✅ Скопировано" : "Не удалось"; setTimeout(() => (b.textContent = old), 1500);
  }));
  $$("[data-share]").forEach((b) => b.addEventListener("click", async () => {
    const f = fileOf(b.dataset.share);
    if (navigator.share) { try { await navigator.share({ title: f.name, text: f.text }); } catch (e) { /* отмена */ } }
    else { await copy(f.text); b.textContent = "✅ Скопировано"; }
  }));

  // ---------------------------------------------------------------- настройки
  const PNAMES = { gemini: "Gemini", claude: "Claude", openai: "GPT", grok: "Grok", openrouter: "OpenRouter" };
  const PORDER = ["gemini", "openrouter", "claude", "openai", "grok"];
  const keyed = () => PORDER.filter((p) => state[p + "Key"]);
  const ROLE_NAMES = { captain: "Капитан", developer: "Разработчик", reviewer: "Ревьюер", tester: "Тестировщик" };
  function fillRoleSelects() {
    const manual = state.modelMode === "manual";
    $$("#mode-seg .seg").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.modelMode));
    $("#manual-tools").hidden = !manual;
    $("#fallback-toggle").checked = state.fallbacks !== false;
    $("#mode-hint").textContent = manual
      ? "Вы сами выбираете модель для каждого агента. Списки можно обновить у провайдеров кнопкой ниже."
      : "Приложение само берёт модель провайдера и при перегрузке переключается на запасные.";
    if (!manual) {
      const opts = keyed().map((p) => [p, PNAMES[p]]);
      if (!opts.length) opts.push(["gemini", "Gemini (нет ключа)"]);
      $$("select[data-role]").forEach((s) => {
        s.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
        const want = state.roles[s.dataset.role];
        s.value = opts.some(([v]) => v === want) ? want : opts[0][0];
      });
      return;
    }
    const provs = keyed();
    $$("select[data-role]").forEach((s) => {
      const role = s.dataset.role;
      if (!provs.length) { s.innerHTML = '<option value="">Сначала добавьте ключ</option>'; return; }
      let cur = state.manual[role];
      const m = C.parseManual(cur);
      if (!m || !provs.includes(m.provider)) {
        const c = C.candidates(Object.assign({}, state, { modelMode: "auto" }), role)[0];
        cur = state.manual[role] = c ? `${c.provider}|${c.model}` : `${provs[0]}|${C.KNOWN_MODELS[provs[0]][0]}`;
      }
      s.innerHTML = provs.map((p) => {
        const list = (state.modelLists[p] && state.modelLists[p].length ? state.modelLists[p] : C.KNOWN_MODELS[p]).slice();
        const cm = C.parseManual(cur);
        if (cm && cm.provider === p && !list.includes(cm.model)) list.unshift(cm.model);
        return `<optgroup label="${PNAMES[p]}">` +
          list.map((id) => `<option value="${esc(p + "|" + id)}">${esc(id)}</option>`).join("") +
          `<option value="__custom__|${p}">✏️ Другая модель ${PNAMES[p]}…</option></optgroup>`;
      }).join("");
      s.value = cur;
    });
    save();
  }
  function renderSettings() {
    $("#gemini-key").value = ""; $("#claude-key").value = ""; $("#openai-key").value = "";
    $("#openai-key").placeholder = state.openaiKey ? "✅ сохранён (введите новый, чтобы заменить)" : "необязательно";
    $("#openai-model").value = state.openaiModel || C.DEFAULTS.openaiModel;
    $("#grok-key").value = "";
    $("#grok-key").placeholder = state.grokKey ? "✅ сохранён (введите новый, чтобы заменить)" : "необязательно";
    $("#grok-model").value = state.grokModel || C.DEFAULTS.grokModel;
    $("#openrouter-key").value = "";
    $("#openrouter-key").placeholder = state.openrouterKey ? "✅ сохранён (введите новый, чтобы заменить)" : "необязательно";
    $("#openrouter-model").value = state.openrouterModel || C.DEFAULTS.openrouterModel;
    $("#gemini-key").placeholder = state.geminiKey ? "✅ сохранён (введите новый, чтобы заменить)" : "вставьте ключ";
    $("#claude-key").placeholder = state.claudeKey ? "✅ сохранён (введите новый, чтобы заменить)" : "необязательно";
    $("#gemini-model").value = state.geminiModel; $("#claude-model").value = state.claudeModel;
    $("#max-rounds").value = String(state.maxFixRounds);
    $("#run-tests").checked = !!state.runTests;
    fillRoleSelects();
    if (state.claudeKey || state.openaiKey || state.grokKey) $("#paid-keys").open = true;
    const mark = (k) => (state[k] ? "✅" : "—");
    $("#key-status").innerHTML = `🆓 Gemini ${mark("geminiKey")} · OpenRouter ${mark("openrouterKey")}<br>` +
      `💳 Claude ${mark("claudeKey")} · GPT ${mark("openaiKey")} · Grok ${mark("grokKey")}`;
  }
  $("#save-keys").addEventListener("click", () => {
    const g = $("#gemini-key").value.trim().replace(/^["']|["']$/g, "");
    const c = $("#claude-key").value.trim().replace(/^["']|["']$/g, "");
    const o = $("#openai-key").value.trim().replace(/^["']|["']$/g, "");
    const x = $("#grok-key").value.trim().replace(/^["']|["']$/g, "");
    if (x) state.grokKey = x;
    const r = $("#openrouter-key").value.trim().replace(/^["']|["']$/g, "");
    if (r) state.openrouterKey = r;
    if (g) state.geminiKey = g;
    if (c) state.claudeKey = c;
    if (o) state.openaiKey = o;
    // если Gemini нет, роли по умолчанию переходят на доступного провайдера
    if (!state.geminiKey) {
      const p = state.claudeKey ? "claude" : state.openaiKey ? "openai" : state.grokKey ? "grok" : state.openrouterKey ? "openrouter" : null;
      if (p) Object.keys(state.roles).forEach((k) => { if (state.roles[k] === "gemini") state.roles[k] = p; });
    }
    save(); renderSettings();
    $("#key-status").innerHTML += g || c || o || x || r ? '<br><span class="ok">Сохранено</span>' : '<br><span class="err">Поля пустые</span>';
  });
  $("#check-keys").addEventListener("click", async () => {
    const st = $("#key-status");
    const lines = [];
    const names = { gemini: "Gemini", claude: "Claude", openai: "GPT", grok: "Grok", openrouter: "OpenRouter" };
    for (const p of ["gemini", "claude", "openai", "grok", "openrouter"]) {
      if (!state[p + "Key"]) continue;
      st.innerHTML = lines.join("<br>") + `<br>Проверяю ${names[p]}…`;
      try { await C.checkKey(state, p); lines.push(`<span class="ok">${names[p]}: работает ✅</span>`); }
      catch (e) { lines.push(`<span class="err">${names[p]}: ${esc(e.message)}</span>`); }
    }
    st.innerHTML = lines.join("<br>") || '<span class="err">Сначала сохраните ключ</span>';
  });
  $$("select[data-role]").forEach((s) => s.addEventListener("change", () => {
    const role = s.dataset.role;
    if (state.modelMode !== "manual") { state.roles[role] = s.value; save(); return; }
    if (s.value.startsWith("__custom__|")) {
      const p = s.value.split("|")[1];
      const id = (prompt(`ID модели ${PNAMES[p]} для роли «${ROLE_NAMES[role]}»:`, "") || "").trim();
      if (id) state.manual[role] = `${p}|${id}`;
    } else state.manual[role] = s.value;
    save(); fillRoleSelects();
  }));
  $$("#mode-seg .seg").forEach((b) => b.addEventListener("click", () => {
    state.modelMode = b.dataset.mode; save(); fillRoleSelects();
  }));
  $("#fallback-toggle").addEventListener("change", (e) => { state.fallbacks = e.target.checked; save(); });
  $("#refresh-models").addEventListener("click", async () => {
    const st = $("#models-status"), btn = $("#refresh-models");
    const provs = keyed();
    if (!provs.length) { st.innerHTML = '<span class="err">Сначала сохраните ключ</span>'; return; }
    btn.disabled = true;
    const lines = [];
    for (const p of provs) {
      st.innerHTML = lines.join("<br>") + (lines.length ? "<br>" : "") + `Загружаю ${PNAMES[p]}…`;
      try {
        const ids = await C.listModels(state, p);
        if (ids.length) state.modelLists[p] = ids;
        const n = ids.length, w = n % 10 === 1 && n % 100 !== 11 ? "модель" : [2,3,4].includes(n % 10) && ![12,13,14].includes(n % 100) ? "модели" : "моделей";
        lines.push(`<span class="ok">${PNAMES[p]}: ${n} ${w}</span>`);
      } catch (e) { lines.push(`<span class="err">${PNAMES[p]}: ${esc(e.message)}</span>`); }
    }
    st.innerHTML = lines.join("<br>");
    btn.disabled = false; save(); fillRoleSelects();
  });
  $("#max-rounds").addEventListener("change", (e) => { state.maxFixRounds = Number(e.target.value); save(); });
  $("#run-tests").addEventListener("change", (e) => { state.runTests = e.target.checked; save(); });
  $("#warmup").addEventListener("click", async () => {
    const st = $("#py-status"), b = $("#warmup");
    b.disabled = true; st.innerHTML = "Загружаю Python… (до минуты)";
    try { await window.PyRunner.warmup(); st.innerHTML = '<span class="ok">✅ Python готов, тесты будут запускаться быстро</span>'; }
    catch (e) { st.innerHTML = `<span class="err">Не удалось: ${esc(e.message)}</span>`; }
    b.disabled = false;
  });

  // ---------------------------------------------------------------- оформление: тема и стекло
  const darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function applyTheme() {
    const root = document.documentElement;
    root.dataset.theme = state.theme || "auto";
    root.dataset.glass = state.glass === false ? "off" : "on";
    root.dataset.motion = state.motion === false ? "off" : "on";
    const dark = state.theme === "dark" || (state.theme !== "light" && darkQuery && darkQuery.matches);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#111830" : "#2b4a9c");
    $$("[data-theme-choice]").forEach((b) => {
      const on = b.dataset.themeChoice === (state.theme || "auto");
      b.classList.toggle("active", on); b.setAttribute("aria-checked", on ? "true" : "false");
    });
    $("#glass-toggle").checked = state.glass !== false;
    $("#motion-toggle").checked = state.motion !== false;
  }
  $$("[data-theme-choice]").forEach((b) => b.addEventListener("click", () => { state.theme = b.dataset.themeChoice; save(); applyTheme(); }));
  $("#glass-toggle").addEventListener("change", (e) => { state.glass = e.target.checked; save(); applyTheme(); });
  $("#motion-toggle").addEventListener("change", (e) => { state.motion = e.target.checked; save(); applyTheme(); });
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener("change", applyTheme);
  applyTheme();

  // ---------------------------------------------------------------- установка (PWA)
  let installEvent = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); installEvent = e;
    $("#install-btn").classList.remove("hidden");
  });
  $("#install-btn").addEventListener("click", async () => {
    if (!installEvent) return;
    installEvent.prompt();
    const choice = await installEvent.userChoice.catch(() => null);
    if (choice && choice.outcome === "accepted") $("#install-btn").classList.add("hidden");
    installEvent = null;
  });
  window.addEventListener("appinstalled", () => {
    $("#install-btn").classList.add("hidden"); $("#install-done").classList.remove("hidden");
  });
  if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) {
    $("#install-done").classList.remove("hidden");
  }
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* офлайн-кэш недоступен — не критично */ });
  }
  $("#gemini-model").addEventListener("change", (e) => { state.geminiModel = e.target.value.trim() || C.DEFAULTS.geminiModel; save(); });
  $("#claude-model").addEventListener("change", (e) => { state.claudeModel = e.target.value.trim() || C.DEFAULTS.claudeModel; save(); });
  $("#openai-model").addEventListener("change", (e) => { state.openaiModel = e.target.value.trim() || C.DEFAULTS.openaiModel; save(); });
  $("#grok-model").addEventListener("change", (e) => { state.grokModel = e.target.value.trim() || C.DEFAULTS.grokModel; save(); });
  $("#openrouter-model").addEventListener("change", (e) => { state.openrouterModel = e.target.value.trim() || C.DEFAULTS.openrouterModel; save(); });
  function notBusy() {
    if (busy) { closeDrawer(); alert("Подождите: Капитан или команда ещё работают в текущем чате."); return false; }
    return true;
  }
  function refreshAll() {
    pending = []; renderPending();
    $("#progress").classList.add("hidden");
    renderChat(); renderResult(); renderChatList(); show("chat");
  }
  function newChat() {
    if (!notBusy()) return;
    syncActive();
    const empty = state.chats.find((c) => !c.chat.length && !c.result);
    const c = empty || newChatObj();
    if (!empty) state.chats.unshift(c);
    openChat(c.id); save(); refreshAll(); closeDrawer();
  }
  function switchChat(id) {
    if (id === state.currentId) { closeDrawer(); return; }
    if (!notBusy()) return;
    syncActive(); openChat(id); save(); refreshAll(); closeDrawer();
  }
  function deleteChat(id) {
    if (!notBusy()) return;
    const c = state.chats.find((x) => x.id === id);
    if (!c) return;
    if ((c.chat.length || c.result) && !window.confirm(`Удалить чат «${c.title || "Новый чат"}»? Переписка, файлы и результат будут удалены.`)) return;
    syncActive();
    state.chats = state.chats.filter((x) => x.id !== id);
    if (!state.chats.length) state.chats.push(newChatObj());
    if (id === state.currentId) openChat(state.chats[0].id);
    save(); refreshAll(); openDrawer();
  }
  function renderChatList() {
    syncActive();
    const cur = current();
    const t = $("#chat-title");
    if (!t.classList.contains("editing")) t.textContent = (cur && cur.title) || "Новый чат";
    t.title = cur && cur.chat.length
      ? (cur.customTitle ? cur.title : fullTitleOf(cur.chat)) + "\n\nНажмите, чтобы переименовать"
      : "Нажмите, чтобы переименовать";
    const fmt = (t) => new Date(t).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const list = state.chats.slice().sort((a, b) => b.updated - a.updated);
    $("#chat-list").innerHTML = list.map((c) => {
      const n = c.chat.filter((m) => m.role === "user").length;
      const res = c.result ? (c.result.testsRan ? (c.result.ok ? " · ✅ тесты" : " · ❌ тесты") : " · 📦 есть код") : "";
      return `<div class="chat-item ${c.id === state.currentId ? "active" : ""}" data-id="${c.id}">
        <div class="ci-main"><div class="ci-title" title="${esc(c.customTitle ? c.title : fullTitleOf(c.chat) || c.title || "")}">${esc(c.title || "Новый чат")}</div>
        <div class="ci-meta">${fmt(c.updated)} · ${n} сообщ.${res}</div></div>
        <button class="x" data-del="${c.id}" aria-label="Удалить чат">🗑</button></div>`;
    }).join("");
    $("#chat-list").querySelectorAll(".chat-item").forEach((el) => el.addEventListener("click", (e) => {
      if (e.target.closest("[data-del]")) { e.stopPropagation(); deleteChat(e.target.closest("[data-del]").dataset.del); return; }
      switchChat(el.dataset.id);
    }));
  }
  let drawerTimer = null;
  // ---------------------------------------------------------------- переименование чата
  $("#chat-title").addEventListener("click", () => {
    const t = $("#chat-title");
    if (t.classList.contains("editing")) return;
    const cur = current();
    const input = document.createElement("input");
    input.className = "title-input";
    input.value = (cur && cur.title) || "";
    input.placeholder = "Название чата";
    input.maxLength = 80;
    t.classList.add("editing"); t.textContent = ""; t.appendChild(input);
    input.focus(); input.select();
    let done = false;
    const finish = (saveIt) => {
      if (done) return; done = true;
      t.classList.remove("editing");
      const v = input.value.replace(/\s+/g, " ").trim();
      if (saveIt && cur) {
        if (v) { cur.title = v; cur.customTitle = true; }
        else { cur.customTitle = false; cur.title = titleOf(cur.chat); }   // пусто — вернуть автоназвание
        save();
      }
      renderChatList();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
  });

  function openDrawer() {
    renderChatList();
    clearTimeout(drawerTimer);
    const d = $("#drawer");
    d.classList.remove("hidden");
    requestAnimationFrame(() => requestAnimationFrame(() => d.classList.add("open")));
  }
  function closeDrawer() {
    const d = $("#drawer");
    if (d.classList.contains("hidden")) return;
    d.classList.remove("open");
    const motion = document.documentElement.dataset.motion !== "off";
    drawerTimer = setTimeout(() => d.classList.add("hidden"), motion ? 280 : 0);
  }
  $("#chats-btn").addEventListener("click", openDrawer);
  $("#drawer-close").addEventListener("click", closeDrawer);
  $("#drawer").addEventListener("click", (e) => { if (e.target.id === "drawer") closeDrawer(); });
  $("#drawer-new").addEventListener("click", newChat);
  $("#new-chat-top").addEventListener("click", newChat);
  $("#new-chat").addEventListener("click", newChat);

  // ---------------------------------------------------------------- перенос чатов (экспорт / импорт файла)
  const EXPORT_FORMAT = "komanda-ai-chats";
  function exportData(withKeys) {
    syncActive();
    const data = { format: EXPORT_FORMAT, version: 1, exported: new Date().toISOString(),
      chats: state.chats.filter((c) => c.chat.length || c.result) };
    if (withKeys) data.keys = { geminiKey: state.geminiKey, claudeKey: state.claudeKey, openaiKey: state.openaiKey, grokKey: state.grokKey, openrouterKey: state.openrouterKey };
    return data;
  }
  $("#export-chats").addEventListener("click", async () => {
    const st = $("#transfer-status");
    const data = exportData($("#export-keys").checked);
    if (!data.chats.length) { st.innerHTML = '<span class="err">Нет чатов для экспорта</span>'; return; }
    const name = `komanda-ai-chats-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const file = typeof File !== "undefined" ? new File([blob], name, { type: "application/json" }) : null;
    const done = (how) => {
      st.innerHTML = `<span class="ok">✅ ${data.chats.length} чат(ов) ${how}: ${esc(name)}</span>` +
        (data.keys ? '<br><span class="err">⚠️ В файле есть ваши ключи — не пересылайте его другим людям</span>' : "");
    };
    const mobile = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    if (mobile && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: "Чаты «Команды ИИ»" }); done("отправлены"); return; }
      catch (e) { if (e && e.name === "AbortError") { st.textContent = "Отменено"; return; } }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    done("сохранены в «Загрузки»");
  });

  function importData(data) {
    if (!data || data.format !== EXPORT_FORMAT || !Array.isArray(data.chats)) {
      throw new Error("это не файл чатов «Команды ИИ-агентов»");
    }
    syncActive();
    let added = 0, updated = 0, skipped = 0;
    data.chats.forEach((c) => {
      if (!c || !c.id || !Array.isArray(c.chat)) { skipped++; return; }
      const chat = { id: String(c.id), title: String(c.title || ""), customTitle: !!c.customTitle, updated: Number(c.updated) || Date.now(),
        chat: c.chat, spec: c.spec || null, result: c.result || null, files: Array.isArray(c.files) ? c.files : [] };
      const i = state.chats.findIndex((x) => x.id === chat.id);
      if (i < 0) { state.chats.push(chat); added++; }
      else if (chat.updated > state.chats[i].updated) { state.chats[i] = chat; updated++; }
      else skipped++;
    });
    let keys = 0;
    if (data.keys) {
      if (data.keys.geminiKey && !state.geminiKey) { state.geminiKey = data.keys.geminiKey; keys++; }
      if (data.keys.claudeKey && !state.claudeKey) { state.claudeKey = data.keys.claudeKey; keys++; }
      if (data.keys.openaiKey && !state.openaiKey) { state.openaiKey = data.keys.openaiKey; keys++; }
      if (data.keys.grokKey && !state.grokKey) { state.grokKey = data.keys.grokKey; keys++; }
      if (data.keys.openrouterKey && !state.openrouterKey) { state.openrouterKey = data.keys.openrouterKey; keys++; }
    }
    // пустой текущий чат больше не нужен, если пришли новые
    const cur = current();
    if (added && cur && !cur.chat.length && !cur.result) state.chats = state.chats.filter((x) => x !== cur);
    if (!current()) openChat(state.chats.slice().sort((a, b) => b.updated - a.updated)[0].id);
    else openChat(state.currentId);
    return { added, updated, skipped, keys };
  }
  $("#import-chats").addEventListener("click", () => { if (notBusy()) $("#import-input").click(); });
  $("#drawer-transfer").addEventListener("click", () => {
    closeDrawer(); show("settings");
    $("#export-chats").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  $("#import-input").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const st = $("#transfer-status");
    try {
      const r = importData(JSON.parse(await f.text()));
      save(); renderChat(); renderResult(); renderSettings(); renderChatList();
      st.innerHTML = `<span class="ok">✅ Добавлено чатов: ${r.added}, обновлено: ${r.updated}, без изменений: ${r.skipped}` +
        (r.keys ? `, ключей: ${r.keys}` : "") + "</span>";
    } catch (err) {
      st.innerHTML = `<span class="err">Не удалось импортировать: ${esc(err.message)}</span>`;
    }
  });

  // ---------------------------------------------------------------- старт
  renderChat(); renderResult(); renderSettings(); renderChatList();
  if (!state.geminiKey && !state.claudeKey && !state.openaiKey && !state.grokKey && !state.openrouterKey) show("settings");
})();
