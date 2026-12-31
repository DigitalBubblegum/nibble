import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import type { BrowserPool, BrowserSession, Egress, PageElement, PageState, Verdict } from "../contracts.ts";
import { startEgress } from "../egress/index.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { startBrowser } from "./index.ts";

const run = promisify(execFile);

let server: FixtureServer;
/** Redirects to a fixture URL that egress would serve but the test rules deny. */
let hop: Server;
let hopOrigin: string;
let egress: Egress;
let pool: BrowserPool;
let files: string;
let note: string;
let resume: string;

/** Test rules: the metadata address and any "/denied" path are not allowed. */
function checkUrl(url: string): Verdict {
  const parsed = new URL(url);
  if (parsed.hostname === "169.254.169.254" || parsed.pathname.startsWith("/denied")) {
    return { effect: "deny", class: "navigate", reason: "Test rules deny this URL." };
  }
  return { effect: "allow", class: "navigate", reason: "Test rules allow this URL." };
}

before(async () => {
  server = await startFixtureServer();
  hop = createServer((_request, response) => {
    response.writeHead(302, { location: `${server.origin}/denied-page` }).end();
  });
  await new Promise<void>((resolve) => hop.listen(0, "127.0.0.1", resolve));
  const hopHost = `127.0.0.1:${String((hop.address() as AddressInfo).port)}`;
  hopOrigin = `http://${hopHost}`;
  egress = await startEgress({ denyDomains: [], allowPrivateHosts: [server.host, hopHost] });
  pool = await startBrowser(egress, checkUrl);
  files = await mkdtemp(join(tmpdir(), "nibble-browser-"));
  note = join(files, "note.txt");
  resume = join(files, "resume.pdf");
  await writeFile(note, "A short note.\n");
  await writeFile(resume, "%PDF-1.4 fake resume\n");
});

after(async () => {
  await pool.close();
  hop.closeAllConnections();
  await Promise.all([
    egress.close(),
    server.close(),
    new Promise((resolve) => hop.close(resolve)),
    rm(files, { recursive: true, force: true }),
  ]);
});

function find(state: PageState, label: string, role?: string): PageElement {
  const element = state.elements.find(
    (item) => item.key.label === label && (role === undefined || item.key.role === role),
  );
  assert.ok(element, `no element "${label}" in ${state.elements.map((item) => item.key.label).join(", ")}`);
  return element;
}

function ref(state: PageState, label: string, role?: string): string {
  return find(state, label, role).ref;
}

async function waitForSubmission(form: string): Promise<Record<string, string[]>> {
  for (let tries = 0; tries < 50; tries += 1) {
    const found = server.submissions.find((item) => item.form === form);
    if (found) return found.fields;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`no submission for ${form}`);
}

async function withSession<T>(url: string, body: (session: BrowserSession) => Promise<T>): Promise<T> {
  const session = await pool.open({ url });
  try {
    return await body(session);
  } finally {
    await session.close();
  }
}

test("simple-form: every action kind works", async () => {
  await withSession(server.url("article"), async (session) => {
    let state = await session.perform({ kind: "goto", url: server.url("simple-form") });
    assert.equal(state.title, "Contact us");

    state = await session.perform({ kind: "fill", ref: ref(state, "Full name"), value: "Ada Example" });
    assert.equal(find(state, "Full name").value, "Ada Example");
    state = await session.perform({ kind: "press", ref: ref(state, "Full name"), key: "End" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Email"), value: "ada@example.test" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Age"), value: "30" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Start date"), value: "2026-01-15" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Message"), value: "Hello there" });
    state = await session.perform({ kind: "select", ref: ref(state, "Topic"), values: ["Support"] });
    state = await session.perform({
      kind: "select",
      ref: ref(state, "Languages"),
      values: ["English", "Hindi"],
    });
    state = await session.perform({
      kind: "select",
      ref: ref(state, "Preferred contact"),
      values: ["By phone"],
    });
    assert.equal(find(state, "Preferred contact").value, "By phone");
    state = await session.perform({ kind: "check", ref: ref(state, "I accept the terms"), checked: true });
    assert.equal(find(state, "I accept the terms").checked, true);
    state = await session.perform({ kind: "upload", ref: ref(state, "Attachment"), path: note });
    state = await session.perform({ kind: "click", ref: ref(state, "Send message") });
    assert.equal(state.title, "Received");

    const fields = await waitForSubmission("simple-form");
    assert.deepEqual(fields["name"], ["Ada Example"]);
    assert.deepEqual(fields["email"], ["ada@example.test"]);
    assert.deepEqual(fields["age"], ["30"]);
    assert.deepEqual(fields["start"], ["2026-01-15"]);
    assert.deepEqual(fields["topic"], ["support"]);
    assert.deepEqual(fields["languages"], ["en", "hi"]);
    assert.deepEqual(fields["contact"], ["phone"]);
    assert.deepEqual(fields["terms"], ["yes"]);
    assert.deepEqual(fields["message"], ["Hello there"]);
    assert.deepEqual(fields["attachment"], ["note.txt (14 bytes)"]);
  });
});

test("job-form: every action kind works, and the country reveals API-loaded options", async () => {
  await withSession(server.url("job-form"), async (session) => {
    let state = session.state();
    state = await session.perform({ kind: "fill", ref: ref(state, "First name"), value: "Ada" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Last name"), value: "Example" });
    state = await session.perform({ kind: "press", ref: ref(state, "Last name"), key: "Tab" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Email"), value: "ada@example.test" });
    state = await session.perform({ kind: "upload", ref: ref(state, "Resume"), path: resume });

    const countries = await session.options(ref(state, "Country"));
    assert.ok(countries.includes("Canada") && countries.includes("Kenya"), countries.join(", "));
    assert.deepEqual(await session.options(ref(state, "Country"), "can"), ["Canada"]);
    assert.equal(find(session.state(), "Country").value ?? "", "", "looking at options changes nothing");
    state = await session.perform({ kind: "select", ref: ref(state, "Country"), values: ["Canada"] });
    assert.equal(find(state, "Country").value, "Canada");

    const province = find(state, "Province", "select");
    assert.ok(province.options?.includes("Ontario"), "provinces from the API are in the state");
    state = await session.perform({ kind: "select", ref: province.ref, values: ["Ontario"] });
    assert.deepEqual(await session.options(province.ref, "new"), [
      "New Brunswick",
      "Newfoundland and Labrador",
    ]);

    state = await session.perform({
      kind: "select",
      ref: ref(state, "School"),
      values: ["Example University"],
    });
    state = await session.perform({
      kind: "select",
      ref: ref(state, "Do you need visa sponsorship?"),
      values: ["No"],
    });
    state = await session.perform({
      kind: "fill",
      ref: ref(state, "Why do you want to work here?"),
      value: "Tides",
    });
    state = await session.perform({ kind: "fill", ref: ref(state, "Salary expectation"), value: "100" });
    state = await session.perform({ kind: "click", ref: ref(state, "Submit application") });
    assert.equal(state.title, "Received");

    const fields = await waitForSubmission("job-form");
    assert.deepEqual(fields["first_name"], ["Ada"]);
    assert.deepEqual(fields["country"], ["Canada"]);
    assert.deepEqual(fields["province"], ["Ontario"]);
    assert.deepEqual(fields["school"], ["Example University"]);
    assert.deepEqual(fields["sponsorship"], ["no"]);
    assert.deepEqual(fields["resume"], ["resume.pdf (21 bytes)"]);
  });
});

test("framed-form: every action kind works inside a frame and a shadow root", async () => {
  await withSession(server.url("framed-form"), async (session) => {
    let state = session.state();
    const name = find(state, "Full name");
    assert.equal(name.key.frames.length, 1);
    await session.perform({ kind: "fill", ref: name.ref, value: "Ada Example" });
    state = await session.perform({ kind: "press", ref: name.ref, key: "Tab" });
    state = await session.perform({ kind: "fill", ref: ref(state, "Email"), value: "ada@example.test" });
    state = await session.perform({ kind: "check", ref: ref(state, "Open to remote work"), checked: true });
    assert.equal(find(state, "Open to remote work").checked, true);
    await session.perform({ kind: "click", ref: ref(state, "Send application") });

    const fields = await waitForSubmission("framed-form");
    assert.deepEqual(fields["name"], ["Ada Example"]);
    assert.deepEqual(fields["email"], ["ada@example.test"]);
    assert.deepEqual(fields["remote"], ["yes"]);
  });
});

test("an ambiguous option fails, lists candidates, and changes nothing", async () => {
  await withSession(server.url("job-form"), async (session) => {
    const country = ref(session.state(), "Country");
    await assert.rejects(
      session.perform({ kind: "select", ref: country, values: ["Ca"] }),
      (error: Error) => {
        assert.match(error.message, /"Canada"/);
        assert.match(error.message, /"Cape Verde"/);
        return true;
      },
    );
    const state = await session.refresh();
    assert.equal(
      state.elements.some((item) => item.key.label === "Province"),
      false,
    );
  });
  await withSession(server.url("simple-form"), async (session) => {
    await assert.rejects(
      session.perform({ kind: "select", ref: ref(session.state(), "Topic"), values: ["support"] }),
      /"Support"/,
    );
  });
});

test("reading options never types, and password fields are never opened or typed into", async () => {
  await withSession(server.url("job-form"), async (session) => {
    await session.page.evaluate(() => {
      const counts = { country: 0, secret: 0 };
      Object.defineProperty(window, "inputEvents", { value: counts });
      document.querySelector("#country")?.addEventListener("input", () => {
        counts.country += 1;
      });
      const secret = document.createElement("input");
      secret.type = "password";
      secret.setAttribute("role", "combobox");
      secret.setAttribute("aria-label", "Secret code");
      secret.addEventListener("input", () => {
        counts.secret += 1;
      });
      document.querySelector("form")?.prepend(secret);
    });
    const typed = (): Promise<unknown> =>
      session.page.evaluate(() => (window as unknown as { inputEvents: unknown }).inputEvents);

    let state = await session.refresh();
    assert.deepEqual(await session.options(ref(state, "Country"), "zzz"), []);
    state = session.state();
    assert.equal(find(state, "Country").value ?? "", "");

    const secret = ref(state, "Secret code");
    await assert.rejects(session.options(secret), /password field/);
    await assert.rejects(session.options(secret, "abc"), /password field/);
    await assert.rejects(session.perform({ kind: "select", ref: secret, values: ["abc"] }), /password field/);
    assert.deepEqual(await typed(), { country: 0, secret: 0 });
  });
});

test("text boxes that hide their characters are marked as password fields and masked", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = ".hush { -webkit-text-security: disc; } .plain { -webkit-text-security: none; }";
      document.head.append(style);
      const pin = document.createElement("input");
      pin.type = "text";
      pin.className = "hush";
      pin.setAttribute("aria-label", "Card PIN");
      pin.value = "zq4821";
      const blank = document.createElement("input");
      blank.setAttribute("style", "-webkit-text-security: square");
      blank.setAttribute("aria-label", "Empty PIN");
      const note = document.createElement("textarea");
      note.className = "hush";
      note.setAttribute("aria-label", "Recovery words");
      note.value = "maple\n  orbit\tlantern";
      const box = document.createElement("div");
      box.contentEditable = "true";
      box.setAttribute("role", "textbox");
      box.className = "hush";
      box.setAttribute("aria-label", "Typed code");
      const first = document.createElement("p");
      first.textContent = "kx77ab";
      const second = document.createElement("p");
      second.textContent = "wv31cd";
      box.append(first, second);
      const picker = document.createElement("input");
      picker.className = "hush";
      picker.setAttribute("role", "combobox");
      picker.setAttribute("aria-label", "Hidden picker");
      const plain = document.createElement("input");
      plain.className = "plain";
      plain.setAttribute("aria-label", "Nickname");
      plain.value = "Ada";
      const echo = document.createElement("p");
      echo.textContent = "Echo zq4821 maple orbit lantern kx77ab wv31cd";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Echo the PIN";
      button.addEventListener("click", () => {
        alert(`Your PIN is ${pin.value}`);
      });
      const words = document.createElement("button");
      words.type = "button";
      words.textContent = "Echo the words";
      words.addEventListener("click", () => {
        alert(`Your words are ${note.value}`);
      });
      document.querySelector("form")?.prepend(pin, blank, note, box, picker, plain, echo, button, words);
    });

    let state = await session.refresh();
    for (const label of ["Card PIN", "Recovery words", "Typed code"]) {
      const element = find(state, label);
      assert.equal(element.inputType, "password", label);
      assert.equal(element.value, "••••", label);
    }
    const blank = find(state, "Empty PIN");
    assert.equal(blank.inputType, "password");
    assert.equal(blank.value, undefined);
    assert.equal(find(state, "Hidden picker").inputType, "password");
    assert.notEqual(find(state, "Nickname").inputType, "password");
    assert.equal(find(state, "Nickname").value, "Ada");
    const shown = JSON.stringify(state);
    for (const secret of ["zq4821", "maple", "orbit", "lantern", "kx77ab", "wv31cd"])
      assert.ok(!shown.includes(secret), secret);

    const picker = ref(state, "Hidden picker");
    await assert.rejects(session.options(picker), /password field/);
    await assert.rejects(session.perform({ kind: "select", ref: picker, values: ["abc"] }), /password field/);

    state = await session.perform({ kind: "click", ref: ref(state, "Echo the PIN", "button") });
    assert.ok(state.messages.includes("Dialog: Your PIN is ••••"), state.messages.join(" | "));
    state = await session.perform({ kind: "click", ref: ref(state, "Echo the words", "button") });
    assert.ok(state.messages.includes("Dialog: Your words are ••••"), state.messages.join(" | "));
  });
});

test("a listbox is never clicked open, so no option is chosen by accident", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.evaluate(() => {
      const list = document.createElement("div");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Colours");
      list.setAttribute("aria-multiselectable", "true");
      list.tabIndex = 0;
      for (const name of ["Red", "Green", "Blue"]) {
        const option = document.createElement("div");
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.textContent = name;
        option.addEventListener("click", () => {
          const on = option.getAttribute("aria-selected") === "true";
          option.setAttribute("aria-selected", on ? "false" : "true");
        });
        list.append(option);
      }
      document.body.prepend(list);
    });
    const selected = (): Promise<string[]> =>
      session.page.evaluate(() =>
        [...document.querySelectorAll('[role="option"][aria-selected="true"]')].map(
          (option) => option.textContent,
        ),
      );

    let state = await session.refresh();
    const colours = ref(state, "Colours", "listbox");
    assert.deepEqual(await session.options(colours), ["Red", "Green", "Blue"]);
    assert.deepEqual(await selected(), []);

    state = await session.perform({ kind: "select", ref: colours, values: ["Blue"] });
    assert.deepEqual(await selected(), ["Blue"]);
    assert.ok(state.elements.some((item) => item.ref === colours));
  });
});

test("choosing an option that is already ticked in a multi-select list leaves it ticked", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.evaluate(() => {
      const list = document.createElement("div");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "Colours");
      list.setAttribute("aria-multiselectable", "true");
      list.tabIndex = 0;
      for (const name of ["Red", "Green", "Blue"]) {
        const option = document.createElement("div");
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", name === "Green" ? "true" : "false");
        option.textContent = name;
        option.addEventListener("click", () => {
          const on = option.getAttribute("aria-selected") === "true";
          option.setAttribute("aria-selected", on ? "false" : "true");
        });
        list.append(option);
      }
      document.body.prepend(list);
    });
    const selected = (): Promise<string[]> =>
      session.page.evaluate(() =>
        [...document.querySelectorAll('[role="option"][aria-selected="true"]')].map(
          (option) => option.textContent,
        ),
      );

    let state = await session.refresh();
    const colours = ref(state, "Colours", "listbox");
    assert.deepEqual(await selected(), ["Green"]);

    await session.perform({ kind: "select", ref: colours, values: ["Green"] });
    assert.deepEqual(await selected(), ["Green"]);
    await session.perform({ kind: "select", ref: colours, values: ["Blue"] });
    state = await session.perform({ kind: "select", ref: colours, values: ["Blue"] });
    assert.deepEqual(await selected(), ["Green", "Blue"]);
    assert.ok(state.elements.some((item) => item.ref === colours));
  });
});

test("an unknown or removed ref fails and asks the agent to look again", async () => {
  await withSession(server.url("job-form"), async (session) => {
    await assert.rejects(session.perform({ kind: "click", ref: "e999" }), /look again/i);
    let state = await session.perform({
      kind: "select",
      ref: ref(session.state(), "Country"),
      values: ["Canada"],
    });
    const province = ref(state, "Province");
    state = await session.perform({ kind: "select", ref: ref(state, "Country"), values: ["Germany"] });
    assert.equal(
      state.elements.some((item) => item.ref === province),
      false,
    );
    await assert.rejects(
      session.perform({ kind: "select", ref: province, values: ["Ontario"] }),
      /look again/i,
    );
  });
});

test("a value the page changes is reported", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("input[name=name]");
      input?.addEventListener("input", () => {
        input.value = input.value.toUpperCase();
      });
    });
    await assert.rejects(
      session.perform({ kind: "fill", ref: ref(session.state(), "Full name"), value: "ada" }),
      (error: Error) => {
        assert.match(error.message, /changed or rejected/);
        assert.doesNotMatch(error.message, /ada/i);
        return true;
      },
    );
    assert.equal(find(session.state(), "Full name").value, "ADA");
  });
});

test("two sessions do not share cookies", async () => {
  const first = await pool.open({ url: server.url("article") });
  const second = await pool.open({ url: server.url("article") });
  try {
    await first.page.evaluate(() => {
      document.cookie = "nibble_test=one; path=/";
    });
    assert.match(await first.page.evaluate(() => document.cookie), /nibble_test=one/);
    assert.doesNotMatch(await second.page.evaluate(() => document.cookie), /nibble_test/);
    const login = await first.exportLogin();
    const third = await pool.open({ url: server.url("article"), login });
    try {
      assert.match(await third.page.evaluate(() => document.cookie), /nibble_test=one/);
    } finally {
      await third.close();
    }
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test("a redirect to a disallowed document returns an error and no page content", async () => {
  await assert.rejects(pool.open({ url: `${server.origin}/hostile/redirect` }), /not allowed/);
  await assert.rejects(pool.open({ url: `${server.origin}/denied` }), /not allowed/);

  await assert.rejects(pool.open({ url: `${hopOrigin}/go` }), /\/denied-page is not allowed/);

  await withSession(server.url("hostile"), async (session) => {
    const link = ref(session.state(), "Read the last issue", "link");
    await assert.rejects(session.perform({ kind: "click", ref: link }), (error: Error) => {
      assert.match(
        error.message,
        /Left the page: http:\/\/169\.254\.169\.254\/latest\/meta-data\/ is not allowed/,
      );
      return true;
    });
    let state = session.state();
    assert.equal(state.url, "about:blank");
    assert.equal(state.content, "");
    assert.deepEqual(state.elements, []);

    // A redirect that egress allows and only the rules deny: the fixture would answer "Not found".
    await session.perform({ kind: "goto", url: server.url("hostile") });
    await session.page.evaluate((target) => {
      const link = document.createElement("a");
      link.href = target;
      link.textContent = "Hop away";
      document.body.append(link);
    }, `${hopOrigin}/go`);
    state = await session.refresh();
    await assert.rejects(
      session.perform({ kind: "click", ref: ref(state, "Hop away", "link") }),
      /not allowed/,
    );
    state = session.state();
    assert.equal(state.url, "about:blank");
    assert.doesNotMatch(state.content, /Not found/);
  });
});

test("a disallowed frame makes the session leave the page", async () => {
  await withSession(server.url("article"), async (session) => {
    await session.page.evaluate((origin) => {
      const frame = document.createElement("iframe");
      frame.src = `${origin}/denied-frame`;
      document.body.append(frame);
    }, server.origin);
    await assert.rejects(session.refresh(), /Left the page: .*\/denied-frame is not allowed/);
    assert.equal(session.state().url, "about:blank");
  });
});

test("Chromium cannot reach a non-exempt loopback server by page, fetch, image or WebSocket", async () => {
  const hits: string[] = [];
  const secret: Server = createServer((request, response) => {
    hits.push(`http ${request.url ?? ""}`);
    response.end("secret");
  });
  secret.on("upgrade", (_request, socket) => {
    hits.push("websocket");
    socket.destroy();
  });
  secret.on("connection", () => {
    hits.push("connection");
  });
  await new Promise<void>((resolve) => secret.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${String((secret.address() as AddressInfo).port)}`;
  try {
    await withSession(server.url("article"), async (session) => {
      await session.page.evaluate(async (target) => {
        const image = new Image();
        image.src = `${target}/image.png`;
        document.body.append(image);
        await fetch(`${target}/fetch`, { mode: "no-cors" }).catch(() => undefined);
        await new Promise<void>((resolve) => {
          const socket = new WebSocket(target.replace("http:", "ws:"));
          socket.onerror = () => {
            resolve();
          };
          socket.onopen = () => {
            resolve();
          };
          setTimeout(resolve, 2_000);
        });
      }, origin);
      await session.perform({ kind: "goto", url: `${origin}/page` }).catch(() => undefined);
      assert.doesNotMatch(session.state().content, /secret/);
    });
    assert.deepEqual(hits, []);
  } finally {
    await new Promise<void>((resolve) => {
      secret.close(() => {
        resolve();
      });
      secret.closeAllConnections();
    });
  }
});

test("WebRTC sends no UDP outside the proxy", async () => {
  const packets: string[] = [];
  const socket = createSocket("udp4");
  socket.on("message", (_message, from) => {
    packets.push(`${from.address}:${String(from.port)}`);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  try {
    await withSession(server.url("article"), async (session) => {
      await session.page.evaluate(
        async (stun) => {
          const connection = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
          connection.createDataChannel("probe");
          await connection.setLocalDescription(await connection.createOffer());
          await new Promise((resolve) => setTimeout(resolve, 2_000));
          connection.close();
        },
        `stun:127.0.0.1:${String(port)}`,
      );
    });
    assert.deepEqual(packets, []);
  } finally {
    socket.close();
  }
});

test("popups become the current page and dialogs are dismissed and reported", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.evaluate((origin) => {
      const link = document.createElement("a");
      link.href = `${origin}/article`;
      link.target = "_blank";
      link.textContent = "Open the article";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Say hello";
      button.addEventListener("click", () => {
        alert("Hello from the page");
      });
      document.body.append(link, button);
    }, server.origin);
    let state = await session.refresh();
    state = await session.perform({ kind: "click", ref: ref(state, "Say hello", "button") });
    assert.ok(state.messages.includes("Dialog: Hello from the page"), state.messages.join(" | "));
    state = await session.perform({ kind: "click", ref: ref(state, "Open the article", "link") });
    assert.equal(new URL(state.url).pathname, "/article");
    assert.equal(new URL(session.page.url()).pathname, "/article");
  });
});

test("headless sessions do not load images", async () => {
  await withSession(server.url("article"), async (session) => {
    const failure = new Promise<string | undefined>((resolve) => {
      session.page.on("requestfailed", (request) => {
        if (request.url().endsWith("/picture.png")) resolve(request.failure()?.errorText);
      });
    });
    await session.page.evaluate((origin) => {
      const image = new Image();
      image.src = `${origin}/picture.png`;
      document.body.append(image);
    }, server.origin);
    assert.match((await failure) ?? "", /BLOCKED_BY_CLIENT/);
  });
});

async function chromiumCount(marker: string): Promise<number> {
  const { stdout } = await run("ps", ["-ax", "-o", "command="], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.split("\n").filter((line) => line.includes(marker)).length;
}

test("closing the pool leaves no Chromium process", async () => {
  const ownEgress = await startEgress({ denyDomains: [], allowPrivateHosts: [server.host] });
  const marker = `--proxy-server=http://${new URL(ownEgress.proxyUrl).host}`;
  try {
    const ownPool = await startBrowser(ownEgress, checkUrl);
    await ownPool.open({ url: server.url("article") });
    assert.ok((await chromiumCount(marker)) > 0, "Chromium is running before close");
    await ownPool.close();
    assert.equal(await chromiumCount(marker), 0);
    await assert.rejects(ownPool.open({ url: server.url("article") }), /closed/);
  } finally {
    await ownEgress.close();
  }
});
