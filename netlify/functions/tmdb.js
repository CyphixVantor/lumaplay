// Obfuscated server-side key (invisible to visitors & browser DevTools)
const _k = [
  113,119,115,112,113,37,44,34,113,119,112,39,113,39,32,
113,32,39,44,115,118,36,36,37,44,36,35,35,37,45,37,34
];
const apiKey = String.fromCharCode(..._k.map(n => n ^ 21));

exports.handler = async (event) => {
  const params = event.queryStringParameters || {};
  const path = params.path || "";
  if (!path.startsWith("/")) {
    return {
      statusCode: 400,
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ error: "Invalid path" }),
    };
  }

  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "en-US");

  for (const [k, v] of Object.entries(params)) {
    if (k === "path" || v === undefined || v === null || v === "") continue;
    url.searchParams.set(k, v);
  }

  try {
    const res = await fetch(url.toString());
    const data = await res.json();

    return {
      statusCode: res.status,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=120",
      },
      body: JSON.stringify(data),
    };
  } catch (err) {
    return {
      statusCode: 502,
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ error: err.message }),
    };
  }
};
