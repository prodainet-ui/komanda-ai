/*
 * pyrunner.js — управляет фоновым Python: запуск тестов с ограничением по времени.
 * Если код завис (бесконечный цикл), поток останавливается и создаётся заново.
 */
(function (root) {
  "use strict";
  let LOAD_TIMEOUT = 180000;  // первая загрузка Python (медленный интернет)
  let RUN_TIMEOUT = 60000;    // один запуск тестов

  let worker = null, warm = false, seq = 0, lastError = "";
  const pending = new Map();

  function spawn() {
    let base = "";
    try { base = localStorage.getItem("komanda-ai-pyodide-url") || ""; } catch (e) { /* нет хранилища */ }
    worker = new Worker("pyworker.js" + (base ? "?base=" + encodeURIComponent(base) : ""), { type: "module" });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      clearTimeout(p.timer);
      if (e.data.error) p.reject(new Error(e.data.error));
      else { warm = true; p.resolve(e.data); }
    };
    worker.onerror = (e) => {
      // Python не загрузился (нет интернета и т.п.) — убираем сломанный поток, при следующем запуске создастся новый
      const msg = (e && e.message) || "не удалось загрузить Python";
      pending.forEach((p) => { clearTimeout(p.timer); p.reject(new Error(msg)); });
      pending.clear();
      if (worker) { worker.terminate(); worker = null; warm = false; }
      lastError = msg;
    };
  }

  function call(msg, timeout) {
    if (!worker) spawn();
    const id = ++seq;
    const w = worker;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        if (worker) worker.terminate();
        worker = null; warm = false;
        reject(new Error(`превышено время ожидания (${Math.round(timeout / 1000)} с) — возможно, код зациклился`));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      w.postMessage(Object.assign({ id }, msg));
    });
  }

  async function runTests(module, code, tests, files) {
    const data = (files || []).map((f) => ({ name: f.workName, text: f.text }));
    const r = await call({ type: "run", module, code, tests, files: data }, warm ? RUN_TIMEOUT : LOAD_TIMEOUT + RUN_TIMEOUT);
    return { ok: r.ok, output: r.output || "" };
  }

  function warmup() {
    return call({ type: "warmup" }, LOAD_TIMEOUT).then(() => true);
  }

  /** Немедленно прерывает запуск тестов (кнопка «Стоп»): поток Python уничтожается. */
  function cancel() {
    const e = new Error("Остановлено"); e.name = "AbortError";
    pending.forEach((p) => { clearTimeout(p.timer); p.reject(e); });
    pending.clear();
    if (worker) { worker.terminate(); worker = null; warm = false; }
  }

  function configure(opts) {
    if (opts && opts.runTimeout) RUN_TIMEOUT = opts.runTimeout;
    if (opts && opts.loadTimeout) LOAD_TIMEOUT = opts.loadTimeout;
  }

  root.PyRunner = { runTests, warmup, configure, cancel, isWarm: () => warm };
})(window);
