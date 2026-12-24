// Cloudflare Pages function -> /api/subs
// SubDL key is XOR-obfuscated server-side (never sent to browser)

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

async function extractSubtitleFromZip(arrayBuffer) {
    const buf = arrayBuffer;
    const view = new DataView(buf);

    // Find End of Central Directory (EOCD)
    let eocd = -1;
    const minPos = Math.max(0, buf.byteLength - 65557);
    for (let i = buf.byteLength - 22; i >= minPos; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error("Invalid zip: EOCD not found");

    const totalEntries = view.getUint16(eocd + 10, true);
    const cdOffset = view.getUint32(eocd + 16, true);

    let pos = cdOffset;
    let chosen = null;

    for (let n = 0; n < totalEntries; n++) {
        if (view.getUint32(pos, true) !== 0x02014b50) break;
        const method = view.getUint16(pos + 10, true);
        const compSize = view.getUint32(pos + 20, true);
        const uncompSize = view.getUint32(pos + 24, true);
        const nameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const localOffset = view.getUint32(pos + 42, true);

        const nameBytes = new Uint8Array(buf, pos + 46, nameLen);
        const name = new TextDecoder().decode(nameBytes);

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
                throw new Error("Unsupported zip compression: " + lMethod);
            }

            chosen = { name, rawBytes };
            if (/\.vtt$/i.test(name)) break;
        }

        pos += 46 + nameLen + extraLen + commentLen;
    }

    if (!chosen) throw new Error("No .srt or .vtt inside zip");

    let text = new TextDecoder("utf-8").decode(chosen.rawBytes);
    const badChars = (text.match(/\uFFFD/g) || []).length;
    if (badChars > 5) {
        try {
            text = new TextDecoder("windows-1256").decode(chosen.rawBytes);
        } catch {}
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

    if (!text.trimStart().startsWith("WEBVTT")) {
        text = "WEBVTT\n\n" + text
        .replace(/\r\n/g, "\n")
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
    }

    return text;
}

export async function onRequest(context) {
    if (context.request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(context.request.url);
    const mode = url.searchParams.get("mode") || "json";

    // ---- Mode: unzip + return WebVTT ----
    if (mode === "vtt") {
        const target = url.searchParams.get("url") || "";
        if (!isAllowedSubdlUrl(target)) {
            return json({ error: "Blocked subtitle URL" }, 400);
        }
        try {
            const res = await fetch(target, {
                headers: { "User-Agent": "Mozilla/5.0 LumaPlay/1.0" },
                cf: { cacheTtl: 3600, cacheEverything: true },
            });
            if (!res.ok) return json({ error: "SubDL download failed: " + res.status }, 502);
            const ab = await res.arrayBuffer();
            const vtt = await extractSubtitleFromZip(ab);
            return new Response(vtt, {
                status: 200,
                headers: {
                    "Content-Type": "text/vtt; charset=utf-8",
                    "Cache-Control": "public, max-age=3600",
                    ...CORS,
                },
            });
        } catch (e) {
            return json({ error: e.message || "Unzip failed" }, 500);
        }
    }

    // ---- Mode: search JSON ----
    const tmdbId = url.searchParams.get("tmdb_id") || url.searchParams.get("id") || "";
    const type = (url.searchParams.get("type") || "movie").toLowerCase() === "tv" ? "tv" : "movie";
    const lang = (url.searchParams.get("lang") || "ar").toUpperCase();
    const season = url.searchParams.get("season") || "";
    const episode = url.searchParams.get("episode") || "";

    if (!tmdbId) return json({ ok: false, error: "Missing tmdb_id", subs: [] }, 400);

    const apiKey = getSubdlKey();
    const apiUrl = new URL("https://api.subdl.com/api/v1/subtitles");
    apiUrl.searchParams.set("api_key", apiKey);
    apiUrl.searchParams.set("tmdb_id", tmdbId);
    apiUrl.searchParams.set("type", type);
    apiUrl.searchParams.set("languages", lang);
    apiUrl.searchParams.set("subs_per_page", "30");
    if (type === "tv") {
        if (season) apiUrl.searchParams.set("season_number", season);
        if (episode) apiUrl.searchParams.set("episode_number", episode);
    }

    try {
        const res = await fetch(apiUrl.toString(), {
            headers: { "User-Agent": "Mozilla/5.0 LumaPlay/1.0" },
        });
        const data = await res.json();
        if (!data || data.status === false) {
            return json({ ok: false, error: data?.error || "SubDL error", subs: [] }, 200);
        }

        const subs = (data.subtitles || []).map((s) => {
            let dl = s.url || "";
            if (dl && !dl.startsWith("http")) {
                dl = "https://dl.subdl.com" + (dl.startsWith("/") ? dl : "/" + dl);
            }
            return {
                lang: s.lang || lang,
                name: s.release_name || s.name || "Subtitle",
                download_url: dl,
                proxy_url: "/api/subs?mode=vtt&url=" + encodeURIComponent(dl),
            };
        }).filter((s) => s.download_url);

        return json({ ok: true, count: subs.length, subs }, 200);
    } catch (e) {
        return json({ ok: false, error: e.message, subs: [] }, 502);
    }
}
