/*
 * pyworker.js — Python (Pyodide) в фоновом потоке браузера.
 * Принимает модуль и тесты, запускает pytest и возвращает результат.
 */
/* Модульный поток (type: "module"): новые версии Pyodide работают только так. */
const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
// адрес можно переопределить (?base=...) — например, для своей копии Python или для проверки
const BASE = new URLSearchParams(self.location.search).get("base") || PYODIDE_URL;

const RUNNER = `
import sys, os, io, importlib, contextlib
import pytest

for _m in list(sys.modules):
    if _m in (MODNAME, "test_" + MODNAME):
        del sys.modules[_m]
importlib.invalidate_caches()
os.chdir(WORKDIR)
sys.path.insert(0, WORKDIR)
_buf = io.StringIO()
try:
    with contextlib.redirect_stdout(_buf), contextlib.redirect_stderr(_buf):
        _rc = pytest.main(["-q", "--tb=short", "-p", "no:cacheprovider", "-p", "no:faulthandler",
                           "test_" + MODNAME + ".py"])
except BaseException as _e:
    _buf.write("\\nОшибка запуска тестов: %r" % (_e,))
    _rc = 1
finally:
    if WORKDIR in sys.path:
        sys.path.remove(WORKDIR)
(int(_rc), _buf.getvalue()[-4000:])
`;

let ready = null;
let counter = 0;

function init() {
  if (!ready) {
    ready = (async () => {
      const { loadPyodide } = await import(BASE + "pyodide.mjs");
      const py = await loadPyodide({ indexURL: BASE });
      await py.loadPackage(["pytest"]);
      return py;
    })();
    ready.catch(() => { ready = null; });
  }
  return ready;
}

self.onmessage = async (e) => {
  const { id, type, module, code, tests, files } = e.data || {};
  try {
    const py = await init();
    if (type === "warmup") { self.postMessage({ id, ok: true, warm: true }); return; }
    try { await py.loadPackagesFromImports(code + "\n" + tests); } catch (_) { /* пакета нет — тесты сами скажут */ }
    const dir = `/work/run${++counter}`;
    py.FS.mkdirTree(dir);
    py.FS.writeFile(`${dir}/${module}.py`, code);
    py.FS.writeFile(`${dir}/test_${module}.py`, tests);
    (files || []).forEach((f) => py.FS.writeFile(`${dir}/${f.name}`, f.text));  // файлы пользователя рядом с кодом
    py.globals.set("WORKDIR", dir);
    py.globals.set("MODNAME", module);
    const res = await py.runPythonAsync(RUNNER);
    const [rc, output] = res.toJs();
    res.destroy();
    self.postMessage({ id, ok: rc === 0, rc, output });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
