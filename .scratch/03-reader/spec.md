# 03 Reader: tiers 1 and 2

**Needs:** 00. Use a fake `Egress` until 01 is merged.
**Owns:** `src/reader/`
**Implements:** `Read`

## Goal

Answer reading tasks without starting a browser whenever possible.

## Behaviour

1. Request the URL with `Accept: text/markdown, text/html;q=0.9`. If the response is markdown, return it as tier `agent`.
2. If the HTML links to a markdown alternate (`<link rel="alternate" type="text/markdown">`), fetch that and return it as tier `agent`.
3. Otherwise extract the main content from the HTML, convert it to markdown and return it as tier `http`.
4. Return `ok: false` with a reason if the page needs a browser: a non-success status, an unsupported content type, or little text relative to its scripts.

`llms.txt` is an index of a site, not a version of a page. Use it only when the requested URL is the site root, and add its content after the page's own content.

- Follow at most five redirects, calling `checkUrl` on each. Send no cookies.
- Remove scripts, styles, comments, tracking images and elements hidden by attribute or inline style. Keep headings, lists, tables, code and links. Make links absolute.
- If extraction loses most of the visible text, as on listing pages, convert the whole body.
- Do not run page scripts.

## Acceptance

- `article` returns its body as tier `http`, without navigation, ads or script text.
- A markdown response and a markdown alternate both return tier `agent`.
- `spa` returns `ok: false`.
- A listing page keeps all its links.
- Hidden instructions in `hostile` are absent.
- A redirect to a denied URL is refused before it is requested.
- Tables and code blocks survive conversion.
