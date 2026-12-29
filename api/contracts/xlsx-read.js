/**
 * Minimal .xlsx reader: the first worksheet's cell values as rows of strings/numbers.
 *
 * Exists because exceljs (both its loader and its stream reader) throws on SaaS Manager's
 * contract export, which writes <c> cells without an `r` reference. That is valid OOXML — the
 * position is implied by order — so this reader accepts both. Node built-ins only (zlib).
 * Dates come back as Excel serial numbers; contracts-core's toDate() converts them.
 */
const zlib = require("zlib");

function unzip(buf) {
  // End of central directory record: the last PK\5\6 in the file.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not an .xlsx (zip) file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("corrupt zip directory");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    files[name] = () => method === 8 ? zlib.inflateRawSync(data) : data;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unescape = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");
const texts = xml => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map(m => unescape(m[1] || "")).join("");
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

/** Buffer → array of rows (arrays), first worksheet in workbook order. */
function readXlsxRows(buf) {
  const files = unzip(buf);
  const read = name => files[name] ? files[name]().toString("utf8") : "";
  const shared = [...read("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]));
  // First sheet as listed in workbook.xml, resolved through its relationship.
  const firstRid = (read("xl/workbook.xml").match(/<sheet\b[^>]*\br:id="([^"]+)"/) || [])[1];
  const target = firstRid && (read("xl/_rels/workbook.xml.rels").match(new RegExp(`<Relationship\\b[^>]*Id="${firstRid}"[^>]*Target="([^"]+)"`)) || [])[1];
  const sheetPath = target ? (target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "")) : "xl/worksheets/sheet1.xml";
  const sheet = read(sheetPath) || read("xl/worksheets/sheet1.xml");
  if (!sheet) throw new Error("no worksheet found");
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const row = []; let col = 0;
    for (const cm of (rm[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] || "";
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
      if (ref) col = colIndex(ref);
      const t = (attrs.match(/\bt="([^"]+)"/) || [])[1];
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = "";
      if (t === "s") val = shared[+v] ?? "";
      else if (t === "inlineStr") val = texts(body);
      else if (t === "str" || t === "e") val = v == null ? "" : unescape(v);
      else if (t === "b") val = v === "1";
      else if (v != null && v !== "") val = Number(v);
      row[col] = val;
      col++;
    }
    rows.push(Array.from(row, x => x === undefined ? "" : x));
  }
  return rows;
}

module.exports = { readXlsxRows };
