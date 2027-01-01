// Fills in each feature's status from GitHub. Without this script the list still links to the specs.
// ponytail: reads the newest 100 pull requests; page through them if the project outgrows that.
const api = "https://api.github.com/repos/DigitalBubblegum/nibble";
const items = [...document.querySelectorAll("[data-feature]")];
const summary = document.querySelector("#live-summary");

const get = async (path) => {
  const response = await fetch(api + path);
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
};

async function update() {
  try {
    const [pulls, refs] = await Promise.all([
      get("/pulls?state=all&per_page=100"),
      get("/git/matching-refs/heads/feat/"),
    ]);
    const claimed = new Set(refs.map((ref) => ref.ref.replace("refs/heads/feat/", "")));
    let done = 0;
    for (const item of items) {
      // A feature's work can land from its own branch or a follow-up branch, such as feat/13-site-launch.
      const mine = (name) => name === item.dataset.feature || name.startsWith(`${item.dataset.feature}-`);
      const own = pulls.filter((pull) => pull.head.ref.startsWith("feat/") && mine(pull.head.ref.slice(5)));
      const merged = own.find((pull) => pull.merged_at);
      const open = own.find((pull) => pull.state === "open");
      const [state, label] = merged
        ? ["done", "Built"]
        : open
          ? ["review", "In review"]
          : [...claimed].some(mine)
            ? ["building", "Being built now"]
            : ["next", "Up next"];
      if (merged) done += 1;
      item.dataset.state = state;
      item.querySelector(".state").textContent = label;
      const pull = merged ?? open;
      if (pull) item.querySelector("a").href = pull.html_url;
    }
    const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    summary.textContent = `${done} of ${items.length} pieces built. Checked GitHub at ${time}.`;
  } catch {
    summary.textContent = "GitHub isn't answering right now. The links below still work.";
  }
}

update();
// GitHub allows 60 anonymous requests an hour, and each update makes two.
setInterval(() => {
  if (!document.hidden) update();
}, 5 * 60_000);
