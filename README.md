# Chirpy Starter

[![Gem Version](https://img.shields.io/gem/v/jekyll-theme-chirpy)][gem]&nbsp;
[![GitHub license](https://img.shields.io/github/license/cotes2020/chirpy-starter.svg?color=blue)][mit]

When installing the [**Chirpy**][chirpy] theme through [RubyGems.org][gem], Jekyll can only read files in the folders
`_data`, `_layouts`, `_includes`, `_sass` and `assets`, as well as a small part of options of the `_config.yml` file
from the theme's gem. If you have ever installed this theme gem, you can use the command
`bundle info --path jekyll-theme-chirpy` to locate these files.

The Jekyll team claims that this is to leave the ball in the user’s court, but this also results in users not being
able to enjoy the out-of-the-box experience when using feature-rich themes.

To fully use all the features of **Chirpy**, you need to copy the other critical files from the theme's gem to your
Jekyll site. The following is a list of targets:

```shell
.
├── _config.yml
├── _plugins
├── _tabs
└── index.html
```

To save you time, and also in case you lose some files while copying, we extract those files/configurations of the
latest version of the **Chirpy** theme and the [CD][CD] workflow to here, so that you can start writing in minutes.

## Usage

Check out the [theme's docs](https://github.com/cotes2020/jekyll-theme-chirpy/wiki).

## Agent discovery headers

The `_headers` file declares RFC 8288 `Link` response headers for the homepage:

- `describedby` points agents to [`llms.txt`](https://www.markmew.com/llms.txt), the site's machine-readable content guide.
- `index` points agents to [`sitemap.xml`](https://www.markmew.com/sitemap.xml), the site's machine-readable URL index.

This repository deploys through GitHub Pages, which does not process `_headers`. To make these headers available on the live custom domain, apply the same rules in Cloudflare using a Transform Rule or Worker on the proxied domain. The generated HTML `<link>` metadata cannot substitute for HTTP response headers.

## Markdown for Agents

For Markdown responses on every HTML page, enable **Markdown for Agents** in the Cloudflare dashboard under **AI Crawl Control** for `markmew.com`. This requires an eligible Cloudflare plan and a proxied hostname. Browsers continue to receive HTML; clients requesting `Accept: text/markdown` receive `Content-Type: text/markdown` with `Vary: Accept`.

As an alternative for the homepage and posts, deploy the existing Worker with `npx wrangler deploy --config tools/wrangler.toml`. The Jekyll build creates adjacent `index.md` files and the Worker serves them for Markdown requests on `/`, `/en/`, `/ja/`, and their post URLs, plus a Markdown 404 body (status 404) for any missing path. Do not enable both approaches on the same routes. Direct requests for a post's `index.md` also receive a `Link: <post URL>; rel="canonical"` header so search engines do not index the Markdown file as duplicate content.

After enabling either approach, verify a post in each language with `curl -i -H "Accept: text/markdown" https://www.markmew.com/en/posts/string-reversed/` and verify the same URL with `Accept: text/html` still returns HTML. The `x-markdown-tokens` header is optional; the Worker does not estimate a token count.

## Multilingual posts (minimal setup)

This site is configured with `jekyll-polyglot` and supports `zh-TW`, `en`, `ja`.

For posts, place files under language folders:

- `_posts/zh/` → `zh-TW`
- `_posts/en/` → `en`
- `_posts/jp/` → `ja`

Example:

- `_posts/en/2026-03-08-example.md`
- `_posts/jp/2026-03-08-example.md`

Notes:

- `jp` is folder naming; language code remains `ja`.
- Keep translated posts with the same date + slug naming style for easier maintenance.

## Contributing

This repository is automatically updated with new releases from the theme repository. If you encounter any issues or want to contribute to its improvement, please visit the [theme repository][chirpy] to provide feedback.

## License

This work is published under [MIT][mit] License.

[gem]: https://rubygems.org/gems/jekyll-theme-chirpy
[chirpy]: https://github.com/cotes2020/jekyll-theme-chirpy/
[CD]: https://en.wikipedia.org/wiki/Continuous_deployment
[mit]: https://github.com/cotes2020/chirpy-starter/blob/master/LICENSE
