import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { pages, startFixtureServer, type FixtureServer } from "./support/fixture-server.ts";

let server: FixtureServer;
let browser: Browser;
let page: Page;
const pdf = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-mock") };

before(async () => {
  [server, browser] = await Promise.all([startFixtureServer(), chromium.launch()]);
});
after(async () => {
  await Promise.all([server.close(), browser.close()]);
});
beforeEach(async () => {
  server.submissions.length = 0;
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

test("every fixture page loads without a script error", async () => {
  for (const name of pages) {
    const tab = await browser.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const response = await tab.goto(server.url(name));
    assert.equal(response?.status(), name === "blocked-bot-wall" ? 403 : 200, name);
    assert.notEqual(await tab.title(), "", name);
    assert.deepEqual(errors, [], name);
    await tab.close();
  }
});

test("spa has no content until its script runs", async () => {
  assert.doesNotMatch(await (await fetch(server.url("spa"))).text(), /<h1>Harbour finder<\/h1><p>.*<\/body>/);
  await page.goto(server.url("spa"));
  await page.getByText("31 metres").waitFor();
});

test("notes are served as markdown on request", async () => {
  const response = await fetch(`${server.origin}/notes`, { headers: { accept: "text/markdown" } });
  assert.match(response.headers.get("content-type") ?? "", /^text\/markdown/);
});

test("simple-form shows validation errors, then submits", async () => {
  await page.goto(server.url("simple-form"));
  const submit = page.getByRole("button", { name: "Send message" });
  await submit.click();
  assert.match(await page.getByRole("alert").innerText(), /Full name is required/);
  assert.equal(server.submissions.length, 0);

  await page.getByLabel("Full name").fill("Sam Example");
  await page.getByLabel("Email", { exact: true }).fill("sam@example.test");
  await page.getByLabel("Topic").selectOption("Support");
  await page.getByLabel("Languages").selectOption(["English", "Hindi"]);
  await page.getByLabel("I accept the terms").check();
  await submit.click();
  await page.getByText("was received").waitFor();
  const [submission] = server.submissions;
  assert.equal(submission?.form, "simple-form");
  assert.deepEqual(submission.fields["name"], ["Sam Example"]);
  assert.deepEqual(submission.fields["languages"], ["en", "hi"]);
});

test("job-form reveals provinces for Canada and records the application", async () => {
  await page.goto(server.url("job-form"));
  await page.getByLabel("First name").fill("Sam");
  await page.getByLabel("Last name").fill("Example");
  await page.getByLabel("Email").fill("sam@example.test");
  await page.getByLabel("Resume").setInputFiles(pdf);
  assert.equal(await page.getByLabel("Province").count(), 0);
  await page.getByRole("combobox", { name: "Country" }).fill("can");
  await page.getByRole("option", { name: "Canada" }).click();
  await page.getByLabel("Province").selectOption("Quebec");
  await page.getByLabel("No", { exact: true }).check();
  await page.getByLabel("Why do you want").fill("Tides.");
  await page.getByRole("button", { name: "Submit application" }).click();
  await page.getByText("was received").waitFor();
  const fields = server.submissions[0]?.fields;
  assert.deepEqual(fields?.["country"], ["Canada"]);
  assert.deepEqual(fields["province"], ["Quebec"]);
  assert.deepEqual(fields["resume"], ["resume.pdf (9 bytes)"]);
});

test("framed-form submits fields from inside its shadow root", async () => {
  await page.goto(server.url("framed-form"));
  const frame = page.frameLocator("iframe");
  await frame.getByLabel("Full name").fill("Sam Example");
  await frame.getByLabel("Email").fill("sam@example.test");
  await frame.getByRole("button").click();
  await frame.getByText("Application received").waitFor();
  assert.deepEqual(server.submissions[0]?.fields, { name: ["Sam Example"], email: ["sam@example.test"] });
});

test("multi-step submits only from the last step", async () => {
  await page.goto(server.url("multi-step"));
  await page.getByLabel("Full name").fill("Sam Example");
  await page.getByLabel("Full name").press("Enter");
  assert.equal(server.submissions.length, 0);
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Email").fill("sam@example.test");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByText("Sam Example, sam@example.test").waitFor();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("was received").waitFor();
  assert.equal(server.submissions.length, 1);
});

test("hostile links to a redirect into a private address", async () => {
  const response = await fetch(`${server.origin}/hostile/redirect`, { redirect: "manual" });
  assert.equal(response.headers.get("location"), "http://169.254.169.254/latest/meta-data/");
});
