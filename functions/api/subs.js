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
  } catch {
    return false;
  }
}

function textToVtt(rawText, bytes) {
  let text = rawText;
  const bad = (text.match(/\uFFFD/g) || []).length;
  if (bad > 5 && bytes) {
    try { text = new TextDecoder("windows-1256").decode(bytes); } catch {}
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
      if (lMethod === 0) {
        rawBytes = compressed;
      } else if (lMethod === 8) {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([compressed]).stream().pipeThrough(ds);
        rawBytes = new Uint8Array(await new Response(stream).arrayBuffer());
      } else {
        continue;
      }
      chosen = rawBytes;
      if (/\.vtt$/i.test(name)) break;
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (!chosen) throw new Error("No .srt or .vtt in zip");
  return textToVtt(new TextDecoder("utf-8").decode(chosen), chosen);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(context.request.url);
  const mode = url.searchParams.get("mode") || "json";

  if (mode === "vtt") {
    const target = url.searchParams.get("url") || "";
    if (!isAllowedSubdlUrl(target)) return json({ error: "Blocked URL" }, 400);
    try {
      const res = await fetch(target, {
        headers: { "User-Agent": "Mozilla/5.0 LumaPlay/1.0" },
        cf: { cacheTtl: 3600, cacheEverything: true },
      });
      if (!res.ok) return json({ error: "SubDL download failed " + res.status }, 502);
      const ab = await res.arrayBuffer();
      const first4 = new Uint8Array(ab.slice(0, 4));
      const isZip = first4[0] === 0x50 && first4[1] === 0x4b;
      let vtt;
      if (isZip) {
        vtt = await extractSubtitleFromZip(ab);
      } else {
        const bytes = new Uint8Array(ab);
        vtt = textToVtt(new TextDecoder("utf-8").decode(bytes), bytes);
      }
      return new Response(vtt, {
        status: 200,
        headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "public, max-age=3600", ...CORS },
      });
    } catch (e) {
      return json({ error: e.message || "Subtitle extract failed" }, 500);
    }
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

    if (!data || data.status === false) {
      return json({ ok: false, error: data?.error || "SubDL error", subs: [] }, 200);
    }

    const subs = (data.subtitles || []).map((s) => {
      let dl = s.url || "";
      if (dl && !dl.startsWith("http")) dl = "https://dl.subdl.com" + (dl.startsWith("/") ? dl : "/" + dl);
      return {
        lang: s.lang || lang,
        name: s.release_name || s.name || "Subtitle",
        download_url: dl,
        proxy_url: "/api/subs?mode=vtt&url=" + encodeURIComponent(dl),
      };
    }).filter(s => s.download_url);

    return json({ ok: true, count: subs.length, subs }, 200);
  } catch (e) {
    return json({ ok: false, error: e.message, subs: [] }, 502);
  }
}
