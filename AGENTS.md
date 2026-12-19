# AGENTS.md

Instructions for AI coding agents working in this repository: the source of [markmew.com](https://www.markmew.com/) (雲端魔法師), Mark_Mew's technical blog on AWS, Kubernetes, DevOps and observability.

If you only want to read or cite the blog's content, you do not need this repository. Start from [llms.txt](https://www.markmew.com/llms.txt) instead.

## Stack

- Jekyll with the `jekyll-theme-chirpy` gem, deployed by GitHub Pages through `.github/workflows/pages-deploy.yml`.
- `jekyll-polyglot` for three languages: `zh-TW` (default), `en`, `ja`.
- Cloudflare sits in front of GitHub Pages. `tools/markdown-for-agents-worker.js` (deployed by hand with `npx wrangler deploy --config tools/wrangler.toml`) serves Markdown variants and Markdown 404s.
- GitHub Pages ignores `_headers`. Apply its rules through Cloudflare.

## Layout

| Path | Purpose |
|---|---|
| `_posts/zh/`, `_posts/en/`, `_posts/jp/` | Posts. The `jp` folder maps to the `ja` language code. |
| `_includes/head.html` | SEO tags, hreflang, Open Graph and homepage JSON-LD (Person, Blog). |
| `_data/locales/*.yml` | Per-language site title, description and UI strings. |
| `_plugins/` | Build hooks: Markdown variants (`index.md` next to each post), sitemap, translations, lastmod. |
| `llms.txt` | Navigation index for agents. Update it when you add an important post or section. |
| `schemamap.xml`, `schema-feed.jsonl` | Schema Feeds: the JSONL file holds one schema.org object per line. |
| `.well-known/` | Agent discovery files (`ai-catalog.json`, `agent-skills/`, `did.json`). The workflow copies them into the build output. |
| `skills/`, `plugin.json` | The same agent skills as `.well-known/agent-skills/`, packaged for skills.sh and as an Agent Plugin. |
| `tools/` | Sitemap generator and checks, IndexNow, the Cloudflare Worker, `run.sh` and `test.sh`. |

## Writing and editing posts

- Use the front matter of an existing post as the template: `title`, `description`, `author: Mark_Mew`, `categories`, `tags`, `keywords`, `lang`, `date` and, when you change a post, `last_modified_at`.
- A translated post uses the same file name (date and slug) in each language folder, so all versions share one URL slug.
- Open each post with a bold paragraph that answers the title's question directly, then give the details. A post that opens with a deliberate story or meme leading into an early answer section can keep that intro.
- The author name is always written `Mark_Mew`.
- Keep the zh, en and ja versions in step when you change facts, commands or structure.

## Agent skills

- `.well-known/agent-skills/<name>/SKILL.md` and `skills/<name>/SKILL.md` must stay identical.
- After you edit a `.well-known` SKILL.md, update its `digest` (`sha256:` of the file bytes) in `.well-known/agent-skills/index.json`.

## Build and check

```bash
bundle install
bash tools/run.sh            # local preview at http://127.0.0.1:4000
bash tools/test.sh           # production build, sitemap check, html-proofer
```

The build must keep exactly one self-referencing canonical per indexable page. `tools/generate_sitemap.rb` fails the build otherwise.

## Commits

Use Conventional Commits with a scope, for example `docs(posts): ...`, `chore(seo): ...`. Commit to `master`. Pushing deploys the site.
