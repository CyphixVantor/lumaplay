export async function onRequest(context) {
  const _k = [
    113,119,115,112,113,37,44,34,113,119,112,39,113,39,32,
    113,32,39,44,115,118,36,36,37,44,36,35,35,37,45,37,34
  ];
  const apiKey = String.fromCharCode(..._k.map(n => n ^ 21));

  const url = new URL(context.request.url);
  const path = url.searchParams.get("path") || "";
  if (!path.startsWith("/")) {
    return new Response(JSON.stringify({ error: "Invalid path" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const tmdbUrl = new URL("https://api.themoviedb.org/3" + path);
  tmdbUrl.searchParams.set("api_key", apiKey);
  tmdbUrl.searchParams.set("language", "en-US");

  for (const [key, value] of url.searchParams.entries()) {
    if (key !== "path") tmdbUrl.searchParams.set(key, value);
  }

  try {
    const response = await fetch(tmdbUrl.toString());
    const data = await response.json();
    return new Response(JSON.stringify(data), {
      status: response.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=120",
      },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}
