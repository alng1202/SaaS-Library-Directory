/**
 * Minimal PDF text reader: every page's text as positioned runs { page, x, y, str }.
 *
 * Exists for contract reports such as the finance team's "Executed Contract Portfolio" (ReportLab, standard
 * Type 1 fonts, WinAnsi text, ASCII85 + Flate streams). It follows the graphics state far enough
 * to place each run on the page (q/Q, cm, BT/ET, Tm, Td, TD, T*, TL, Tj, TJ, ' and "), which is
 * all a table needs. Node built-ins only (zlib), like xlsx-read.js. Scanned PDFs, embedded
 * subset fonts and encrypted files are not supported: they come back with no text, and the
 * caller says the file couldn't be read.
 */
const zlib = require("zlib");

function ascii85(str) {
  str = str.replace(/\s/g, "").replace(/^<~/, "").replace(/~>$/, "");
  const out = [];
  for (let i = 0; i < str.length;) {
    if (str[i] === "z") { out.push(0, 0, 0, 0); i++; continue; }
    const chunk = str.slice(i, i + 5); i += 5;
    const pad = 5 - chunk.length;
    let n = 0;
    for (const c of chunk.padEnd(5, "u")) n = n * 85 + (c.charCodeAt(0) - 33);
    out.push(...[n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255].slice(0, 4 - pad));
  }
  return Buffer.from(out);
}

/** Every object's dictionary and decoded stream, keyed by object number. */
function objects(buf) {
  const s = buf.toString("latin1");
  const objs = {};
  const re = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  let m;
  while ((m = re.exec(s))) {
    const body = m[2];
    const at = body.search(/stream\r?\n/);
    const dict = at < 0 ? body : body.slice(0, at);
    let data = null;
    if (at >= 0) {
      const start = body.indexOf("\n", at) + 1;
      const end = body.lastIndexOf("endstream");
      let raw = Buffer.from(body.slice(start, end).replace(/\r?\n$/, ""), "latin1");
      const filters = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/) || [])[1] || "";
      for (const f of filters.match(/\/\w+/g) || []) {
        if (f === "/ASCII85Decode") raw = ascii85(raw.toString("latin1"));
        else if (f === "/FlateDecode") raw = zlib.inflateSync(raw);
        else { raw = null; break; }
      }
      data = raw;
    }
    objs[m[1]] = { dict, data };
  }
  return objs;
}

// PDF string literal → text. WinAnsi is close enough to Latin-1 for names, dates and amounts.
function literal(s, i) {
  let out = "", depth = 0;
  for (i++; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      const n = s[++i];
      if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out += String.fromCharCode(parseInt(o, 8)); }
      else out += { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[n] ?? (n === "\r" || n === "\n" ? "" : n);
    } else if (c === "(") { depth++; out += c; }
    else if (c === ")") { if (!depth) return [out, i + 1]; depth--; out += c; }
    else out += c;
  }
  return [out, i];
}

// <48656C6C6F> → "Hello" (single-byte fonts, as standard-font generators such as pdfkit write them).
const hex = h => { h = h.replace(/\s/g, ""); if (h.length % 2) h += "0"; return Buffer.from(h, "hex").toString("latin1"); };

const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

/** One page's content stream → positioned text runs. */
function runs(content, page) {
  const out = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0], tm = [1, 0, 0, 1, 0, 0], lm = tm, leading = 0;
  const ops = [];
  const show = str => {
    const [x, y] = [mul(tm, ctm)[4], mul(tm, ctm)[5]];
    const last = out[out.length - 1];
    // Several Tj on one line (a bold "USD" then the amount) read as one run.
    if (last && Math.abs(last.y - y) < 0.5 && last.lineId === lm) last.str += str;
    else out.push({ page, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, str, lineId: lm });
  };
  const nextLine = (tx, ty) => { lm = mul([1, 0, 0, 1, tx, ty], lm); tm = lm; };
  for (let i = 0; i < content.length;) {
    const c = content[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "(") { const [str, j] = literal(content, i); ops.push({ str }); i = j; continue; }
    if (c === "[") { // TJ array: strings joined, kerning numbers dropped
      let j = i + 1, str = "";
      while (j < content.length && content[j] !== "]") {
        if (content[j] === "(") { const [t, k] = literal(content, j); str += t; j = k; }
        else if (content[j] === "<") { const k = content.indexOf(">", j); str += hex(content.slice(j + 1, k)); j = k + 1; }
        else j++;
      }
      ops.push({ str }); i = j + 1; continue;
    }
    if (c === "<" && content[i + 1] !== "<") { const j = content.indexOf(">", i); ops.push({ str: hex(content.slice(i + 1, j)) }); i = j + 1; continue; }
    const tok = content.slice(i).match(/^(<<|>>|\/[^\s/\[\]()<>]+|[-+]?\d*\.?\d+|[A-Za-z'"*]+)/);
    if (!tok) { i++; continue; }
    i += tok[0].length;
    const t = tok[0];
    if (/^[-+]?\d*\.?\d+$/.test(t)) { ops.push(Number(t)); continue; }
    if (t[0] === "/" || t === "<<" || t === ">>") { ops.push(t); continue; }
    const nums = n => ops.slice(-n).map(Number);
    switch (t) {
      case "q": stack.push(ctm); break;
      case "Q": ctm = stack.pop() || [1, 0, 0, 1, 0, 0]; break;
      case "cm": ctm = mul(nums(6), ctm); break;
      case "BT": tm = lm = [1, 0, 0, 1, 0, 0]; break;
      case "Tm": tm = lm = nums(6); break;
      case "TL": leading = nums(1)[0]; break;
      case "Td": nextLine(...nums(2)); break;
      case "TD": { const [tx, ty] = nums(2); leading = -ty; nextLine(tx, ty); break; }
      case "T*": nextLine(0, -leading); break;
      case "Tj": show(String(ops[ops.length - 1].str ?? "")); break;
      case "TJ": show(String(ops[ops.length - 1].str ?? "")); break;
      case "'": nextLine(0, -leading); show(String(ops[ops.length - 1].str ?? "")); break;
      case "\"": nextLine(0, -leading); show(String(ops[ops.length - 1].str ?? "")); break;
    }
    ops.length = 0;
  }
  return out.map(({ lineId, ...r }) => r);
}

/** Buffer → [{ page, x, y, str }], pages in document order, y measured up from the page bottom. */
function readPdfText(buf) {
  if (buf.toString("latin1", 0, 5) !== "%PDF-") throw new Error("not a PDF file");
  const objs = objects(buf);
  if (Object.values(objs).some(o => /\/Encrypt\b/.test(o.dict))) throw new Error("the PDF is encrypted");
  // Pages in order: walk the page tree from the catalog's /Pages.
  const ref = (dict, k) => (dict.match(new RegExp(`/${k}\\s+(\\d+)\\s+0\\s+R`)) || [])[1];
  const root = Object.values(objs).find(o => /\/Type\s*\/Catalog/.test(o.dict));
  const pages = [];
  const walk = id => {
    const o = objs[id]; if (!o) return;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      for (const k of (o.dict.match(/\/Kids\s*\[([^\]]*)\]/) || [])[1].match(/\d+\s+0\s+R/g) || []) walk(k.split(/\s+/)[0]);
    } else pages.push(o);
  };
  if (root && ref(root.dict, "Pages")) walk(ref(root.dict, "Pages"));
  const out = [];
  pages.forEach((p, n) => {
    const ids = (p.dict.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/) || [])[1] || "";
    const content = (ids.match(/\d+\s+0\s+R/g) || []).map(r => objs[r.split(/\s+/)[0]]?.data?.toString("latin1") || "").join("\n");
    out.push(...runs(content, n + 1));
  });
  return out;
}

module.exports = { readPdfText };
