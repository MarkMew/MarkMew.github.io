/*
 * WebMCP tools for browser agents.
 *
 * Registers read-only tools with document.modelContext.registerTool()
 * (navigator.modelContext is kept only as a trailing fallback).
 * Every tool reads same-origin, public content: the search index,
 * the Markdown version of a post, and the site's machine-readable guides.
 */
(function () {
  'use strict';

  var modelContext =
    (typeof document !== 'undefined' && document.modelContext) ||
    (typeof navigator !== 'undefined' && navigator.modelContext);

  if (!modelContext || typeof modelContext.registerTool !== 'function') {
    return;
  }

  var SEARCH_INDEX = '/assets/js/data/search.json';
  var searchIndexPromise = null;

  function loadSearchIndex() {
    if (!searchIndexPromise) {
      searchIndexPromise = fetch(SEARCH_INDEX, { credentials: 'omit' }).then(function (res) {
        if (!res.ok) throw new Error('Search index unavailable (HTTP ' + res.status + ')');
        return res.json();
      });
      searchIndexPromise.catch(function () {
        searchIndexPromise = null;
      });
    }
    return searchIndexPromise;
  }

  function textResult(text) {
    return { content: [{ type: 'text', text: text }] };
  }

  function jsonResult(value) {
    return textResult(JSON.stringify(value, null, 2));
  }

  function toSitePath(input) {
    var url = new URL(String(input || ''), location.origin);
    if (url.origin !== location.origin) {
      throw new Error('Only URLs on ' + location.origin + ' are supported.');
    }
    return url.pathname;
  }

  var tools = [
    {
      name: 'search_posts',
      description:
        'Search the articles on this blog (AWS, Kubernetes, DevOps, CI/CD, Observability, Linux, security) ' +
        'by keyword. Matches titles, categories, tags and article text. Returns title, URL, categories, tags, date and a short snippet.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            minLength: 1,
            description: 'Keywords to search for, e.g. "EKS IRSA" or "RDS Blue/Green".'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            default: 10,
            description: 'Maximum number of results to return.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        var query = String((input && input.query) || '').trim().toLowerCase();
        var limit = Math.min(Math.max(parseInt(input && input.limit, 10) || 10, 1), 50);
        if (!query) return Promise.resolve(textResult('Please provide a non-empty query.'));
        var terms = query.split(/\s+/);

        return loadSearchIndex().then(function (posts) {
          var scored = [];
          posts.forEach(function (post) {
            var title = String(post.title || '').toLowerCase();
            var meta = (String(post.categories || '') + ' ' + String(post.tags || '')).toLowerCase();
            var body = String(post.content || '').toLowerCase();
            var score = 0;
            for (var i = 0; i < terms.length; i++) {
              var t = terms[i];
              var hit = false;
              if (title.indexOf(t) !== -1) { score += 5; hit = true; }
              if (meta.indexOf(t) !== -1) { score += 3; hit = true; }
              if (body.indexOf(t) !== -1) { score += 1; hit = true; }
              if (!hit) return; // every term must match somewhere
            }
            scored.push({ score: score, post: post });
          });

          scored.sort(function (a, b) {
            return b.score - a.score || String(b.post.date).localeCompare(String(a.post.date));
          });

          return jsonResult({
            query: query,
            total: scored.length,
            results: scored.slice(0, limit).map(function (s) {
              return {
                title: s.post.title,
                url: new URL(s.post.url, location.origin).href,
                markdown: new URL(s.post.url + 'index.md', location.origin).href,
                categories: s.post.categories,
                tags: s.post.tags,
                date: s.post.date,
                snippet: String(s.post.content || '').slice(0, 200)
              };
            })
          });
        });
      }
    },
    {
      name: 'get_post_markdown',
      description:
        'Get the full Markdown source of an article on this blog. ' +
        'Pass the article URL or path (e.g. "/posts/aws-cost-optimization/"); defaults to the current page.',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'Article URL or path on this site. Omit to use the current page.'
          }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        var path;
        try {
          path = toSitePath((input && input.url) || location.pathname);
        } catch (e) {
          return Promise.resolve(textResult(e.message));
        }
        if (path.slice(-1) !== '/') path += '/';
        var mdUrl = new URL(path + 'index.md', location.origin).href;
        return fetch(mdUrl, { credentials: 'omit' }).then(function (res) {
          if (!res.ok) return textResult('No Markdown version found at ' + mdUrl + ' (HTTP ' + res.status + ').');
          return res.text().then(textResult);
        });
      }
    },
    {
      name: 'get_site_guide',
      description:
        'Get the machine-readable guide to this blog (llms.txt): what the site covers, its languages, ' +
        'main topic entry points and key articles.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: function () {
        return fetch('/llms.txt', { credentials: 'omit' }).then(function (res) {
          if (!res.ok) return textResult('llms.txt unavailable (HTTP ' + res.status + ').');
          return res.text().then(textResult);
        });
      }
    }
  ];

  tools.forEach(function (tool) {
    try {
      modelContext.registerTool(tool);
    } catch (e) {
      if (window.console) console.warn('[webmcp] could not register ' + tool.name, e);
    }
  });
})();
