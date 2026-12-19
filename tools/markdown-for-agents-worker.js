/**
 * Markdown for Agents (free-tier alternative)
 *
 * Serves pre-generated Markdown variants of posts and language homepages
 * when a client requests `Accept: text/markdown`, and a Markdown 404 body
 * for missing pages. Other requests reach the normal HTML origin.
 *
 * This does not require the paid "Markdown for Agents" zone feature.
 *
 * Direct requests for a post's `index.md` get a `Link: rel="canonical"`
 * header pointing at the HTML post, so search engines treat the Markdown
 * file as a variant instead of duplicate content.
 */
const POST_MARKDOWN_PATH = /^(\/(?:en\/|ja\/)?posts\/[^/]+\/)index\.md$/;

function withCanonical(response, canonicalUrl) {
  const headers = new Headers(response.headers);
  headers.append("Link", `<${canonicalUrl}>; rel="canonical"`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function markdownNotFound(url, method) {
  const body = [
    "# 404 Not Found",
    "",
    `No page exists at \`${url.pathname}\` on ${url.host}.`,
    "",
    "Find what you need from these indexes:",
    "",
    `- [llms.txt](${url.origin}/llms.txt): topic guide and recommended posts for agents`,
    `- [Sitemap](${url.origin}/sitemap.xml): every post and language hub`,
    `- [Schema Feed](${url.origin}/schema-feed.jsonl): one schema.org BlogPosting per line`,
    `- [Home](${url.origin}/): latest posts (also [English](${url.origin}/en/) and [日本語](${url.origin}/ja/))`,
    "",
  ].join("\n");
  return new Response(method === "HEAD" ? null : body, {
    status: 404,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Vary": "Accept",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Fetch from the origin; when a Markdown client hits a missing page,
 * replace the HTML 404 body with a Markdown one (status stays 404).
 */
async function fetchOrMarkdown404(request, url) {
  const response = await fetch(request);
  if (response.status !== 404) return response;
  return markdownNotFound(url, request.method);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    const markdownFile = url.pathname.match(POST_MARKDOWN_PATH);
    if (markdownFile) {
      const response = await fetch(request);
      if (!response.ok) return response;
      return withCanonical(response, new URL(markdownFile[1], url.origin).href);
    }

    const accept = request.headers.get("Accept") || "";
    const wantsMarkdown = accept.split(",").some((entry) => {
      const [type, ...parameters] = entry.split(";");
      if (type.trim().toLowerCase() !== "text/markdown") return false;
      const quality = parameters.find((parameter) => /^\s*q\s*=/i.test(parameter));
      return !quality || Number(quality.split("=")[1]) > 0;
    });
    const isHomepage = /^\/(?:en|ja)?\/?$/.test(url.pathname);
    const isPost = /^\/(?:en\/|ja\/)?posts\/[^/]+\/?$/.test(url.pathname);

    if (!wantsMarkdown || !["GET", "HEAD"].includes(request.method)) {
      return fetch(request);
    }
    if (!(isHomepage || isPost)) {
      return fetchOrMarkdown404(request, url);
    }

    const mdPath = isHomepage
      ? `${url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`}index.md`
      : url.pathname.endsWith("/")
        ? `${url.pathname}index.md`
        : `${url.pathname}/index.md`;
    const mdUrl = new URL(mdPath, url.origin);

    const mdResponse = await fetch(new Request(mdUrl, { method: "GET" }), { cf: { cacheTtl: 300 } });
    if (!mdResponse.ok) {
      return fetchOrMarkdown404(request, url);
    }

    const body = await mdResponse.text();
    const headers = new Headers(mdResponse.headers);
    headers.set("Content-Type", "text/markdown; charset=utf-8");
    const vary = headers.get("Vary");
    if (!vary?.split(",").some((value) => value.trim().toLowerCase() === "accept")) {
      headers.set("Vary", vary ? `${vary}, Accept` : "Accept");
    }
    for (const name of ["Content-Length", "Content-Encoding", "Content-Range", "ETag", "Last-Modified"]) {
      headers.delete(name);
    }
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
  },
};
