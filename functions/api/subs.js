function getSubdlKey() {
  const _k = [
    102,96,119,113,121,74,70,127,111,83,118,44,66,79,108,44,33,95,71,39,80,56,65,81,111,102,70,103,102,32,33,66,87,82,119,94,88,37,109,87,35,84,83,121,33,67,87,37,68
  ];
  return String.fromCharCode(..._k.map(n => n ^ 21));
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });
}

function isAllowedSubdlUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (u.hostname === "subdl.com" || u.hostname.endsWith(".subdl.com"));
  } catch { return false; }
}

/* ---------- Windows-1256 manual Arabic fallback ---------- */
const WIN1256 = {
  0xC1:0x0621,0xC2:0x0622,0xC3:0x0623,0xC4:0x0624,0xC5:0x0625,0xC6:0x0626,
  0xC7:0x0627,0xC8:0x0628,0xC9:0x0629,0xCA:0x062A,0xCB:0x062B,0xCC:0x062C,
  0xCD:0x062D,0xCE:0x062E,0xCF:0x062F,0xD0:0x0630,0xD1:0x0631,0xD2:0x0632,
  0xD3:0x0633,0xD4:0x0634,0xD5:0x0635,0xD6:0x0636,0xD7:0x0637,0xD8:0x0638,
  0xD9:0x0639,0xDA:0x063A,0xDB:0x0640,0xDC:0x0641,0xDD:0x0642,0xDE:0x0643,
  0xDF:0x0644,0xE0:0x0645,0xE1:0x0646,0xE2:0x0647,0xE3:0x0648,0xE4:0x0649,
  0xE5:0x064A,0xE6:0x064B,0xE7:0x064C,0xE8:0x064D,0xE9:0x064E,0xEA:0x064F,
  0xEB:0x0650,0xEC:0x0651,0xED:0x0652
};

function decodeWin1256(bytes) {
  let out = "";
  for (const b of bytes) {
    if (WIN1256[b]) out += String.fromCodePoint(WIN1256[b]);
    else if (b === 0xA1) out += "،";
    else if (b === 0xBA) out += "؟";
    else out += String.fromCharCode(b);
  }
  return out;
}

function decodeUtf16(bytes, little) {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = little ? (bytes[i] | (bytes[i+1] << 8)) : ((bytes[i] << 8) | bytes[i+1]);
    out += String.fromCharCode(code);
  }
  return out;
}

function decodeBytes(bytes) {
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder("utf-8").decode(bytes.slice(3));
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return decodeUtf16(bytes.slice(2), true);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return decodeUtf16(bytes.slice(2), false);

  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad <= 3) return utf8;

  try { return new TextDecoder("windows-1256").decode(bytes); }
  catch { return decodeWin1256(bytes); }
}

function textToVtt(text) {
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  if (!text.trimStart().startsWith("WEBVTT")) {
    text = "WEBVTT\n\n" + text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  }
  return text;
}

async function extractSubtitleFromZip(buf) {
  const view = new DataView(buf);
  let eocd = -1;
  const minPos = Math.max(0, buf.byteLength - 65557);
  for (let i = buf.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Invalid zip");

  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  let pos = cdOffset;
  let chosen = null;
  let sawAss = false;

  for (let n = 0; n < totalEntries; n++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, pos + 46, nameLen));

    if (/\.(srt|vtt)$/i.test(name) && !name.includes("__MACOSX")) {
      const lMethod = view.getUint16(localOffset + 8, true);
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compressed = new Uint8Array(buf, dataStart, compSize || uncompSize);
      let rawBytes;
      if (lMethod === 0) rawBytes = compressed;
      else if (lMethod === 8) {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([compressed]).stream().pipeThrough(ds);
        rawBytes = new Uint8Array(await new Response(stream).arrayBuffer());
      } else continue;
      chosen = rawBytes;
      if (/\.vtt$/i.test(name)) break;
    } else if (/\.(ass|ssa)$/i.test(name)) {
      sawAss = true;
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (!chosen) {
    if (sawAss) throw new Error("Only .ass/.ssa inside zip — convert to SRT/VTT first");
    throw new Error("No .srt or .vtt inside zip");
  }
  const bytes = new Uint8Array(chosen);
  return textToVtt(decodeBytes(bytes));
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(context.request.url);
  const mode = url.searchParams.get("mode") || "json";

  if (mode === "vtt") {
    const target = url.searchParams.get("url") || "";
    if (!isAllowedSubdlUrl(target)) return json({ error: "Blocked URL" }, 400);
    try {
      const res = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0 LumaPlay/1.0" }, cf: { cacheTtl: 3600, cacheEverything: true } });
      if (!res.ok) return json({ error: "SubDL download failed " + res.status }, 502);
      const ab = await res.arrayBuffer();
      const first4 = new Uint8Array(ab.slice(0, 4));
      const isZip = first4[0] === 0x50 && first4[1] === 0x4b;
      let vtt;
      if (isZip) vtt = await extractSubtitleFromZip(ab);
      else vtt = textToVtt(decodeBytes(new Uint8Array(ab)));
      return new Response(vtt, { status: 200, headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "public, max-age=3600", ...CORS } });
    } catch (e) { return json({ error: e.message || "Subtitle extract failed" }, 500); }
  }

  const tmdbId = url.searchParams.get("tmdb_id") || "";
  const title = url.searchParams.get("title") || "";
  const type = (url.searchParams.get("type") || "movie").toLowerCase() === "tv" ? "tv" : "movie";
  const lang = (url.searchParams.get("lang") || "ar").toUpperCase();
  const season = url.searchParams.get("season") || "";
  const episode = url.searchParams.get("episode") || "";
  const apiKey = getSubdlKey();

  async function querySubdl(params) {
    const apiUrl = new URL("https://api.subdl.com/api/v1/subtitles");
    apiUrl.searchParams.set("api_key", apiKey);
    apiUrl.searchParams.set("languages", lang);
    apiUrl.searchParams.set("subs_per_page", "30");
    Object.entries(params).forEach(([k, v]) => { if (v) apiUrl.searchParams.set(k, v); });
    const res = await fetch(apiUrl.toString(), { headers: { "User-Agent": "Mozilla/5.0 LumaPlay/1.0" } });
    return res.json();
  }

  try {
    let data = null;
    if (tmdbId) {
      const p = { tmdb_id: tmdbId, type };
      if (type === "tv") { if (season) p.season_number = season; if (episode) p.episode_number = episode; }
      data = await querySubdl(p);
    }
    if ((!data || !data.subtitles || !data.subtitles.length) && title) {
      const p = { film_name: title };
      if (type === "tv") { if (season) p.season_number = season; if (episode) p.episode_number = episode; }
      data = await querySubdl(p);
    }
    if (!data || data.status === false) return json({ ok: false, error: data?.error || "SubDL error", subs: [] }, 200);

    const subs = (data.subtitles || []).map((s) => {
      let dl = s.url || "";
      if (dl && !dl.startsWith("http")) dl = "https://dl.subdl.com" + (dl.startsWith("/") ? dl : "/" + dl);
      return { lang: s.lang || lang, name: s.release_name || s.name || "Subtitle", download_url: dl, proxy_url: "/api/subs?mode=vtt&url=" + encodeURIComponent(dl) };
    }).filter(s => s.download_url);

    return json({ ok: true, count: subs.length, subs }, 200);
  } catch (e) { return json({ ok: false, error: e.message, subs: [] }, 502); }
}
