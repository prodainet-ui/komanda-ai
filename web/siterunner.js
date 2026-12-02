/*
 * SiteRunner — проверки одностраничного сайта прямо в приложении.
 * Сайт открывается в скрытом изолированном iframe (sandbox без allow-same-origin:
 * у сайта нет доступа к ключам и данным приложения). Внутрь подставляются:
 *  - window.USER_FILES — прикреплённые файлы пользователя (текст);
 *  - заглушки localStorage/sessionStorage/alert/confirm/prompt (в песочнице их нет);
 *  - мини-фреймворк проверок (test/expect/click/type/wait…).
 * Результат приходит через postMessage.
 */
(function (root) {
  "use strict";

  const TIMEOUT_MS = 30000;
  const frames = new Set();

  const jsonForScript = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ");

  function filesMap(files) {
    const m = {};
    (files || []).forEach((f) => { if (f && !f.error) { m[f.workName] = f.text; m[f.name] = f.text; } });
    return m;
  }

  // Заглушки для песочницы: без них сайты с localStorage падают при открытии
  const SHIM = `
(function(){
  function mem(){ var d={}; return {
    getItem:function(k){ return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null; },
    setItem:function(k,v){ d[k]=String(v); }, removeItem:function(k){ delete d[k]; },
    clear:function(){ d={}; }, key:function(i){ return Object.keys(d)[i]||null; },
    get length(){ return Object.keys(d).length; } }; }
  ["localStorage","sessionStorage"].forEach(function(n){
    var ok=false; try{ ok=!!window[n]; window[n].getItem("x"); }catch(e){ ok=false; }
    if(!ok){ try{ Object.defineProperty(window,n,{value:mem(),configurable:true}); }catch(e){} }
  });
})();`;

  function injectHead(html, script) {
    const tag = `<script>${script}<\/script>`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
    if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + tag);
    return tag + html;
  }
  function injectEnd(html, script) {
    const tag = `<script>${script}<\/script>`;
    const i = html.toLowerCase().lastIndexOf("</body>");
    return i >= 0 ? html.slice(0, i) + tag + html.slice(i) : html + tag;
  }

  /** Сайт с подставленными файлами — для скачивания (работает и без приложения). */
  function bundle(code, files) {
    const m = filesMap(files);
    if (!Object.keys(m).length) return code;
    return injectHead(code, `window.USER_FILES=${jsonForScript(m)};`);
  }

  /** Сайт для просмотра внутри приложения (песочница). */
  function preview(code, files) {
    return injectHead(code, `window.USER_FILES=${jsonForScript(filesMap(files))};` + SHIM +
      "window.alert=window.alert||function(){};");
  }

  // Мини-фреймворк проверок; выполняется внутри страницы сайта
  function harness(runId) {
    return `
(function(){
  var RUN=${jsonForScript(runId)}, errors=[], tests=[];
  window.addEventListener("error", function(e){ errors.push((e.message||"ошибка")+(e.lineno?" (строка "+e.lineno+")":"")); });
  window.addEventListener("unhandledrejection", function(e){ errors.push("Promise: "+((e.reason&&e.reason.message)||e.reason)); });
  var ce=console.error; console.error=function(){ errors.push([].slice.call(arguments).join(" ")); try{ce.apply(console,arguments);}catch(e){} };
  window.alert=function(m){ (window.__alerts=window.__alerts||[]).push(String(m)); };
  window.confirm=function(){ return true; }; window.prompt=function(){ return ""; };
  var K = window.__komanda = {
    errors: errors,
    test: function(name, fn){ tests.push({name:String(name), fn:fn}); },
    expect: function(cond, msg){ if(!cond) throw new Error(msg||"условие не выполнено"); },
    $: function(s){ return document.querySelector(s); },
    $$: function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); },
    el: function(s){ var e=document.querySelector(s); if(!e) throw new Error("не найден элемент "+s); return e; },
    click: function(s){ var e=typeof s==="string"?K.el(s):s; e.click(); return e; },
    type: function(s, v){ var e=typeof s==="string"?K.el(s):s; e.focus&&e.focus(); e.value=v;
      e.dispatchEvent(new Event("input",{bubbles:true})); e.dispatchEvent(new Event("change",{bubbles:true})); return e; },
    select: function(s, v){ return K.type(s, v); },
    press: function(s, key){ var e=typeof s==="string"?K.el(s):s;
      ["keydown","keypress","keyup"].forEach(function(t){ e.dispatchEvent(new KeyboardEvent(t,{key:key,bubbles:true})); }); return e; },
    text: function(s){ var e=typeof s==="string"?K.$(s):s; return e?(e.textContent||e.value||"").trim():""; },
    visible: function(s){ var e=typeof s==="string"?K.$(s):s; if(!e) return false; var st=getComputedStyle(e);
      return st.display!=="none" && st.visibility!=="hidden" && !e.hidden; },
    wait: function(ms){ return new Promise(function(r){ setTimeout(r, ms||50); }); },
    waitFor: function(fn, ms){ var end=Date.now()+(ms||3000); return new Promise(function(res, rej){
      (function loop(){ var v; try{ v=fn(); }catch(e){ v=false; }
        if(v) return res(v); if(Date.now()>end) return rej(new Error("не дождались условия"));
        setTimeout(loop, 50); })(); }); }
  };
  K.run = async function(){
    var out=[], passed=0, failed=0;
    await K.wait(50);
    var loadErr = errors.slice();
    if(loadErr.length){ failed++; out.push("❌ Страница открывается без ошибок JavaScript — "+loadErr.slice(0,3).join("; ")); }
    else { passed++; out.push("✅ Страница открывается без ошибок JavaScript"); }
    for (var i=0;i<tests.length;i++){
      var t=tests[i], before=errors.length;
      try {
        await Promise.race([Promise.resolve().then(t.fn),
          new Promise(function(_, rej){ setTimeout(function(){ rej(new Error("проверка не закончилась за 5 с")); }, 5000); })]);
        if(errors.length>before) throw new Error("ошибка JavaScript: "+errors.slice(before).join("; "));
        passed++; out.push("✅ "+t.name);
      } catch(e){ failed++; out.push("❌ "+t.name+" — "+((e&&e.message)||e)); }
    }
    out.push("=== "+passed+" passed"+(failed?", "+failed+" failed":"")+" ===");
    parent.postMessage({__komanda: RUN, ok: failed===0, output: out.join("\\n")}, "*");
  };
})();`;
  }

  function wrapTests(tests) {
    // Проверки пишет Тестировщик: test(...) регистрирует, запуск — после загрузки страницы
    return `
(function(){
  var K=window.__komanda, test=K.test, expect=K.expect, $=K.$, $$=K.$$, el=K.el, click=K.click, type=K.type,
      select=K.select, press=K.press, text=K.text, visible=K.visible, wait=K.wait, waitFor=K.waitFor;
  try {
${tests}
  } catch(e) { test("Файл проверок без синтаксических ошибок", function(){ throw e; }); }
  function go(){ setTimeout(K.run, 100); }
  if (document.readyState === "complete") go(); else window.addEventListener("load", go);
})();`;
  }

  /** Совместимо с PyRunner.runTests(module, code, tests, files) → {ok, output}. */
  function runTests(module, code, tests, files) {
    return new Promise((resolve) => {
      const runId = "r" + Date.now() + Math.random().toString(36).slice(2);
      let html = injectHead(code, `window.USER_FILES=${jsonForScript(filesMap(files))};` + SHIM + harness(runId));
      // синтаксическая ошибка в проверках не должна ломать страницу — проверяем заранее
      let testsJs = tests;
      try { new Function(tests); } catch (e) {
        testsJs = `test("Файл проверок без синтаксических ошибок", function(){ throw new Error(${jsonForScript("синтаксис: " + e.message)}); });`;
      }
      html = injectEnd(html, wrapTests(testsJs));
      const f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-scripts allow-forms");
      f.style.cssText = "position:fixed;left:-10000px;top:0;width:1280px;height:900px;border:0;visibility:hidden";
      frames.add(f);
      const done = (r) => { clearTimeout(timer); window.removeEventListener("message", onMsg); f.remove(); frames.delete(f); resolve(r); };
      const onMsg = (e) => { if (e.source === f.contentWindow && e.data && e.data.__komanda === runId) done({ ok: !!e.data.ok, output: String(e.data.output) }); };
      const timer = setTimeout(() => done({ ok: false, output: "❌ Сайт не ответил за 30 с (зависание или бесконечный цикл)\n=== 0 passed, 1 failed ===" }), TIMEOUT_MS);
      window.addEventListener("message", onMsg);
      f.srcdoc = html;
      document.body.appendChild(f);
    });
  }

  function cancel() { frames.forEach((f) => f.remove()); frames.clear(); }

  root.SiteRunner = { runTests, cancel, bundle, preview };
})(typeof window !== "undefined" ? window : globalThis);
