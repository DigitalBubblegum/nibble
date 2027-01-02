// Checks for the launch site. Run with `node --test site/*.test.js`. No test reaches the internet.
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { ARMS, TARGETS, build, parseReport, renderHtml, renderMarkdown, root } from "./build.js";

const read = (file) => readFile(join(root, file), "utf8");
const report = async () => parseReport(await read("bench/report.json"));
const dom = async (file) => new JSDOM(await read(file)).window.document;
const BLOCK = /<!-- build:(\w+) -->[\s\S]*?<!-- \/build:\1 -->/g;

test("every figure on the page comes from the report: the committed pages match it", async () => {
  const changed = await build();
  assert.deepEqual(
    changed.map((c) => c.target),
    [],
    "Run node site/build.js to bring the pages up to date.",
  );
});

test("every figure on the page comes from the report: changing the report changes the page", async () => {
  const base = await report();
  const cell = base.cells.find((c) => c.arm === "playwright-mcp" && c.task === "job-form");
  assert.ok(cell?.context);
  const changed = {
    ...base,
    cells: base.cells.map((c) => (c === cell ? { ...c, context: { median: 4321, min: 1, max: 9999 } } : c)),
  };
  assert.match(renderHtml(changed), /4,321 tokens/);
  assert.match(renderMarkdown(changed), /4,321 tokens/);
  assert.doesNotMatch(
    renderHtml(changed),
    new RegExp(`${cell.context.median.toLocaleString("en-US")} tokens`),
  );
});

test("every figure on the page comes from the report: no figure is typed by hand", async () => {
  // Outside the generated blocks there may be no token counts, prices, percentages or run counts.
  const figure =
    /\$\d|\d[\d,.]*\s*(?:k\s*)?tokens|\d+(?:\.\d+)?\s?%|\d+ (?:of \d+ )?(?:runs|correct)|\d+(?:\.\d+)? ?(?:s|ms|seconds)\b|\d+(?:\.\d+)?x\b/i;
  for (const target of TARGETS) {
    // The waitlist's price options are survey answers, not results.
    const text = (await read(target)).replace(BLOCK, "").replace(/<form[\s\S]*?<\/form>/g, "");
    const hit = figure.exec(text);
    assert.equal(hit, null, `${target} has a hand-typed figure: ${hit?.[0] ?? ""}`);
  }
});

test("the build fails without a report", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nibble-site-"));
  try {
    for (const target of TARGETS) await cp(join(root, target), join(dir, target), { recursive: true });
    await assert.rejects(build({ dir }), /No benchmark report at bench\/report\.json/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the build fails on a malformed report", async () => {
  assert.throws(() => parseReport("not json"), /not valid JSON/);
  assert.throws(() => parseReport("{}"), /not a benchmark report/);
  const good = JSON.parse(await read("bench/report.json"));
  const badCell = { ...good, cells: [{ ...good.cells[0], context: "lots" }] };
  assert.throws(() => parseReport(JSON.stringify(badCell)), /result is malformed/);
  const unknownArm = { ...good, cells: [{ ...good.cells[0], arm: "magic" }] };
  assert.throws(() => parseReport(JSON.stringify(unknownArm)), /result is malformed/);
  assert.throws(() => parseReport(JSON.stringify({ ...good, cells: [] })), /no results/);
  const noMet = { ...good, target80: { reason: good.target80.reason } };
  assert.throws(() => parseReport(JSON.stringify(noMet)), /target80 missing/);
});

test("the 80% target: the site refuses to guess wording for an evaluated target", async () => {
  const good = JSON.parse(await read("bench/report.json"));
  const met = { ...good, target80: { ...good.target80, met: false } };
  assert.throws(() => parseReport(JSON.stringify(met)), /evaluates the 80% target/);
  const r = parseReport(JSON.stringify(good));
  assert.match(renderMarkdown(r), /not been evaluated, because Nibble has no results yet/);
  const withNibble = { ...r, cells: [...r.cells, { ...r.cells[0], arm: "nibble" }] };
  assert.ok(renderMarkdown(withNibble).includes(`The report says: ${good.target80.reason}`));
});

test("the results show every arm, and say plainly which are not measured", async () => {
  const html = await dom("site/index.html");
  const heads = [...html.querySelectorAll(".table thead th")].map((th) => th.textContent.trim());
  assert.deepEqual(heads, ["Task", ...ARMS.map((arm) => arm.name)]);
  const r = await report();
  const measured = new Set(r.cells.map((c) => c.arm));
  for (const [index, arm] of ARMS.entries()) {
    const column = [...html.querySelectorAll(".table tbody tr")].map((tr) => tr.children[index + 1]);
    for (const td of column) {
      assert.ok(td, `${arm.name} column is missing a cell`);
      if (measured.has(arm.id)) assert.match(td.textContent, /tokens|none correct/);
      else assert.match(td.textContent, /not run yet|not measured yet/i);
    }
  }
});

const htmlFiles = async () => (await readdir(join(root, "site"))).filter((f) => f.endsWith(".html"));

test("the page works without JavaScript: the content is in the HTML", async () => {
  const html = await dom("site/index.html");
  for (const id of ["demo", "results", "install", "repeat", "limits", "waitlist"]) {
    const section = html.getElementById(id);
    assert.ok(section, `#${id} is missing`);
    assert.ok(!section.closest(".needs-js"), `#${id} is hidden without JavaScript`);
  }
  // Only enhancements wait for JavaScript: the theme switch and the illustration's controls.
  const needsJs = [...html.querySelectorAll(".needs-js")].map((el) => el.className);
  assert.deepEqual(needsJs, ["themes needs-js", "controls needs-js"]);
  // Spec order: what it does, demo, results, installation, repeating the benchmark, limits.
  const order = [...html.querySelectorAll("main > section")].map((s) => s.id || s.className);
  assert.deepEqual(order.slice(0, 6), ["hero", "demo", "results", "install", "repeat", "limits"]);
});

test("the pages have no automated accessibility errors that a static check can find", async () => {
  for (const file of await htmlFiles()) {
    const html = await dom(`site/${file}`);
    assert.ok(html.documentElement.lang, `${file}: no lang`);
    assert.ok(html.title.trim(), `${file}: no title`);
    assert.equal(html.querySelectorAll("h1").length, 1, `${file}: needs one h1`);
    let level = 1;
    for (const h of html.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
      const next = Number(h.tagName[1]);
      assert.ok(next <= level + 1, `${file}: heading "${h.textContent.trim()}" skips a level`);
      level = next;
    }
    for (const img of html.querySelectorAll("img"))
      assert.ok(img.hasAttribute("alt"), `${file}: img without alt`);
    for (const field of html.querySelectorAll("input, textarea, select")) {
      const labelled =
        field.getAttribute("aria-label") ||
        field.closest("label") ||
        (field.id && html.querySelector(`label[for="${field.id}"]`));
      assert.ok(labelled, `${file}: ${field.outerHTML} has no label`);
    }
    for (const el of html.querySelectorAll("a, button")) {
      const name = el.textContent.trim() || el.getAttribute("aria-label");
      assert.ok(name, `${file}: ${el.outerHTML} has no accessible name`);
    }
    for (const el of html.querySelectorAll("[tabindex]")) {
      assert.ok(Number(el.getAttribute("tabindex")) <= 0, `${file}: positive tabindex`);
    }
    const ids = [...html.querySelectorAll("[id]")].map((el) => el.id);
    assert.equal(new Set(ids).size, ids.length, `${file}: duplicate id`);
    for (const th of html.querySelectorAll("table th")) {
      assert.ok(th.getAttribute("scope"), `${file}: table header without scope`);
    }
    for (const table of html.querySelectorAll("table")) assert.ok(table.querySelector("caption"));
    // A scrolling region must be reachable by keyboard and named.
    for (const region of html.querySelectorAll(".table, .install pre, .repeat pre, .doc pre")) {
      assert.equal(region.getAttribute("tabindex"), "0");
      assert.ok(region.getAttribute("aria-labelledby") || region.getAttribute("aria-label"));
    }
  }
});

test("the page has no trackers: it loads nothing from other sites, and only asks GitHub for build status", async () => {
  for (const file of await htmlFiles()) {
    const html = await dom(`site/${file}`);
    for (const el of html.querySelectorAll("script[src], link[href], img[src], source[srcset]")) {
      const url = el.getAttribute("src") ?? el.getAttribute("href") ?? el.getAttribute("srcset") ?? "";
      const external = /^(?:https?:)?\/\//.test(url);
      const allowed = el.tagName === "LINK" && ["canonical"].includes(el.getAttribute("rel") ?? "");
      assert.ok(!external || allowed, `${file}: loads ${url}`);
    }
    for (const form of html.querySelectorAll("form")) {
      // The waitlist posts to the owner's Google Form, as built in the waitlist change.
      assert.match(
        form.getAttribute("action") ?? "",
        /^https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/formResponse$/,
      );
    }
  }
  for (const file of ["site/page.js", "site/live.js"]) {
    const hosts = [...(await read(file)).matchAll(/https?:\/\/([^/"'`\s]+)/g)].map((m) => m[1]);
    for (const host of hosts) assert.equal(host, "api.github.com", `${file} contacts ${host}`);
  }
});

// Links: every local link must point at a file or an id that exists, and every link to this
// repository's files must name a path that exists on this branch. Other sites are listed here.
const REPO = "https://github.com/DigitalBubblegum/nibble";
const SITE = "https://digitalbubblegum.github.io/nibble/";
const OTHER = [/^https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/formResponse$/];

/** The ids in one site page, so a link's #fragment can be checked against the page it points at. */
const idsOf = async (file) => new Set([...(await dom(file)).querySelectorAll("[id]")].map((el) => el.id));

async function checkLink(url, from, ids) {
  if (url.startsWith("#")) {
    assert.ok(ids.has(url.slice(1)), `${from}: no element with id ${url}`);
    return;
  }
  if (url.startsWith(SITE)) {
    return checkLink(
      url.slice(SITE.length) || "index.html",
      "site/index.html",
      await idsOf("site/index.html"),
    );
  }
  if (url === `${REPO}.git` || url === REPO || url.startsWith(`${REPO}/pulls`)) return;
  const file = /^https:\/\/github\.com\/DigitalBubblegum\/nibble\/(blob|tree)\/main\/([^#?]+)$/.exec(url);
  if (file) {
    const [, kind, path] = file;
    const full = join(root, decodeURIComponent(path ?? ""));
    assert.ok(existsSync(full), `${from}: ${url} names a missing path`);
    assert.equal(
      statSync(full).isDirectory(),
      kind === "tree",
      `${from}: ${url} uses the wrong kind of link`,
    );
    return;
  }
  if (/^https?:/.test(url)) {
    assert.ok(
      OTHER.some((pattern) => pattern.test(url)),
      `${from}: unchecked link to another site: ${url}`,
    );
    return;
  }
  const [path, hash] = url.split("#");
  // A folder link such as "./" means its index.html, as GitHub Pages serves it.
  const named = resolve(dirname(join(root, from)), path ?? "");
  const target = path === "" || path?.endsWith("/") ? join(named, "index.html") : named;
  assert.ok(existsSync(target), `${from}: ${url} points at a missing file`);
  if (hash && target.endsWith(".html")) {
    const page = target.slice(root.length).replace(/^[/\\]/, "");
    assert.ok((await idsOf(page)).has(hash), `${from}: ${url} names no id in ${page}`);
  }
}

test("links on the site and in the README resolve", async () => {
  const ids = await idsOf("site/index.html");
  for (const file of await htmlFiles()) {
    const html = await dom(`site/${file}`);
    // The 404 page sets <base href="/nibble/">, so its links start from the site root.
    const from = file === "404.html" ? "site/index.html" : `site/${file}`;
    const own = file === "404.html" ? ids : await idsOf(`site/${file}`);
    for (const el of html.querySelectorAll("a[href], link[href], script[src], img[src], form[action]")) {
      const url = el.getAttribute("href") ?? el.getAttribute("src") ?? el.getAttribute("action") ?? "";
      await checkLink(url, from, own);
    }
  }
  for (const file of ["README.md", "site/index.md"]) {
    const text = await read(file);
    const links = [
      ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? ""),
      ...[...text.matchAll(/(?:src|srcset|href)="([^"]+)"/g)].map((m) => m[1] ?? ""),
      ...[...text.matchAll(/https?:\/\/[^\s)>"'`]+/g)].map((m) => m[0].replace(/[.,]$/, "")),
    ];
    for (const url of new Set(links)) await checkLink(url, file, ids);
  }
});

// The docs page must keep up with the code: every command in `nibble --help`, every option it
// lists, and every MCP tool the server offers has to appear on it.
test("the docs page names every command, option and MCP tool that main has", async () => {
  const { execFileSync } = await import("node:child_process");
  const help = execFileSync(process.execPath, [join(root, "src/cli/index.ts"), "--help"], {
    encoding: "utf8",
  });
  const commands = [...help.matchAll(/^  ([a-z]+)\b/gm)].map((m) => m[1]);
  const options = [...new Set([...help.matchAll(/--[a-z]+/g)].map((m) => m[0]))];
  const { Tools } = await import("../src/mcp/tools.ts");
  const text = (await dom("site/docs.html")).body.textContent;
  assert.ok(commands.length >= 15, "could not read the commands from --help");
  for (const command of [...commands, "mcp"]) {
    assert.ok(text.includes(`nibble ${command}`), `docs.html does not document nibble ${command}`);
  }
  // Each command's options must appear in that command's own synopsis on the page.
  const synopses = [...(await dom("site/docs.html")).querySelectorAll("dl.commands dt")].map((dt) =>
    dt.textContent.replace(/\s+/g, " ").trim(),
  );
  for (const [, command, rest] of help.matchAll(/^  ([a-z]+) ([^\n]*)$/gm)) {
    const own = synopses.find(
      (line) => line.startsWith(`nibble ${command} `) || line === `nibble ${command}`,
    );
    assert.ok(own, `docs.html has no synopsis for nibble ${command}`);
    for (const [option] of rest.split(/ {2,}/)[0].matchAll(/--[a-z]+/g)) {
      assert.ok(own.includes(option), `docs.html does not list ${option} for nibble ${command}`);
    }
  }
  for (const option of ["--json", "--help"]) assert.ok(text.includes(option), `docs.html omits ${option}`);
  assert.ok(options.length > 0);
  const tools = (await dom("site/docs.html")).querySelectorAll("#mcp table tbody th code");
  assert.deepEqual(
    [...tools].map((el) => el.textContent),
    [...Tools.agent],
    "the MCP tools table must list exactly the tools the server offers",
  );
  assert.match(help, /Exit codes: 0 ready or finished, 1 failed, 2 wrong usage, 3 waiting for the owner\./);
});
