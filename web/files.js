/*
 * files.js — чтение прикреплённых файлов прямо в браузере (без отправки на сервер).
 * Текст: txt, csv, tsv, json, md, py, xml, yaml, ini, log…
 * Office: .xlsx (все листы → строки с табуляцией), .docx (абзацы и таблицы).
 */
(function (root) {
  "use strict";
  const MAX_BYTES = 5 * 1024 * 1024;   // 5 МБ на файл
  const MAX_CHARS = 200000;            // столько текста одного файла хранится и кладётся в папку тестов
  const EXCERPT_CHARS = 6000;          // столько уходит Капитану и команде (чтобы понять формат)
  const TEXT_EXT = /\.(txt|csv|tsv|json|md|py|xml|ya?ml|ini|log|html?|js|sql)$/i;

  // ------------------------------------------------------------ мини-распаковщик ZIP (xlsx/docx — это zip)
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("браузер не умеет распаковывать Office-файлы — обновите его");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(buf, wanted) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("файл повреждён или это не документ Office");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const out = {};
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nlen));
      p += 46 + nlen + elen + clen;
      if (!wanted(name)) continue;
      const lnlen = dv.getUint16(off + 26, true), lelen = dv.getUint16(off + 28, true);
      const data = new Uint8Array(buf, off + 30 + lnlen + lelen, csize);
      if (method === 0) out[name] = dec.decode(data);
      else if (method === 8) out[name] = dec.decode(await inflateRaw(data));
    }
    return out;
  }

  const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
  const textOf = (el, tag) => Array.from(el.getElementsByTagName(tag)).map((t) => t.textContent).join("");

  // ------------------------------------------------------------ Excel
  function colIndex(ref) {
    const letters = (/^[A-Z]+/.exec(ref || "") || ["A"])[0];
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }

  async function readXlsx(buf) {
    const parts = await unzip(buf, (n) => n === "xl/sharedStrings.xml" || n === "xl/workbook.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    const shared = parts["xl/sharedStrings.xml"]
      ? Array.from(xml(parts["xl/sharedStrings.xml"]).getElementsByTagName("si")).map((si) => textOf(si, "t"))
      : [];
    const names = parts["xl/workbook.xml"]
      ? Array.from(xml(parts["xl/workbook.xml"]).getElementsByTagName("sheet")).map((s) => s.getAttribute("name"))
      : [];
    const sheets = Object.keys(parts).filter((k) => k.startsWith("xl/worksheets/"))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
    const out = [];
    sheets.forEach((key, i) => {
      const rows = [];
      Array.from(xml(parts[key]).getElementsByTagName("row")).forEach((row) => {
        const cells = [];
        Array.from(row.getElementsByTagName("c")).forEach((c) => {
          const t = c.getAttribute("t");
          let v;
          if (t === "s") v = shared[Number(textOf(c, "v"))] || "";
          else if (t === "inlineStr") v = textOf(c, "t");
          else if (t === "b") v = textOf(c, "v") === "1" ? "TRUE" : "FALSE";
          else v = textOf(c, "v");
          cells[colIndex(c.getAttribute("r"))] = String(v).replace(/[\t\n\r]+/g, " ");
        });
        const line = Array.from(cells, (x) => x || "").join("\t").replace(/\t+$/, "");
        if (line.trim()) rows.push(line);
      });
      if (sheets.length > 1) out.push(`### Лист: ${names[i] || "Лист " + (i + 1)}`);
      out.push(...rows);
    });
    return out.join("\n");
  }

  // ------------------------------------------------------------ Word
  async function readDocx(buf) {
    const parts = await unzip(buf, (n) => n === "word/document.xml");
    if (!parts["word/document.xml"]) throw new Error("в документе нет текста");
    const doc = xml(parts["word/document.xml"]);
    const lines = [];
    const body = doc.getElementsByTagName("w:body")[0] || doc.documentElement;
    Array.from(body.childNodes).forEach((node) => {
      if (node.nodeName === "w:p") lines.push(textOf(node, "w:t"));
      else if (node.nodeName === "w:tbl") {
        Array.from(node.getElementsByTagName("w:tr")).forEach((tr) => {
          lines.push(Array.from(tr.getElementsByTagName("w:tc")).map((tc) => textOf(tc, "w:t").trim()).join("\t"));
        });
      }
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // ------------------------------------------------------------ общий вход
  function safeName(name, ext) {
    const base = name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60) || "file";
    return base + ext;
  }

  /** Читает File → {name, workName, kind, text, chars, lines, truncated} */
  async function readFile(file) {
    if (file.size > MAX_BYTES) throw new Error(`«${file.name}» больше 5 МБ`);
    const lower = file.name.toLowerCase();
    let text, kind, workName;
    if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
      text = await readXlsx(await file.arrayBuffer()); kind = "Excel"; workName = safeName(file.name, ".tsv");
    } else if (lower.endsWith(".docx")) {
      text = await readDocx(await file.arrayBuffer()); kind = "Word"; workName = safeName(file.name, ".txt");
    } else if (lower.endsWith(".xls") || lower.endsWith(".doc")) {
      throw new Error(`«${file.name}»: старый формат Office. Сохраните как .xlsx/.docx или .csv`);
    } else if (TEXT_EXT.test(lower) || (file.type || "").startsWith("text/")) {
      text = await file.text(); kind = "Текст";
      workName = safeName(file.name, (/\.[^.]+$/.exec(file.name) || [".txt"])[0].toLowerCase());
    } else {
      throw new Error(`«${file.name}»: этот тип файла пока не поддерживается (нужны txt, csv, json, xlsx, docx…)`);
    }
    text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    const truncated = text.length > MAX_CHARS;
    if (truncated) text = text.slice(0, MAX_CHARS);
    return { name: file.name, workName, kind, text, chars: text.length,
      lines: text ? text.split("\n").length : 0, truncated };
  }

  const api = { readFile, readXlsx, readDocx, unzip, MAX_CHARS, EXCERPT_CHARS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Files = api;
})(typeof window !== "undefined" ? window : globalThis);
