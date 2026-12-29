// Theme control and hero animation. The page is complete without this file.
const root = document.documentElement;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/* Themes: follow the system until the visitor picks one. */

const themes = document.querySelector(".themes");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const barColour = document.querySelectorAll('meta[name="theme-color"]');

const paint = () => {
  const theme = root.dataset.theme ?? (systemDark.matches ? "dark" : "light");
  themes.querySelector(`[value="${theme}"]`).checked = true;
  const ground = getComputedStyle(document.body).backgroundColor;
  for (const meta of barColour) meta.content = ground;
};

themes.addEventListener("change", (event) => {
  const apply = () => {
    root.dataset.theme = event.target.value;
    paint();
  };
  try {
    localStorage.setItem("nibble-theme", event.target.value);
  } catch {
    // Storage is blocked: the choice lasts until the page closes.
  }
  if (document.startViewTransition && !calm.matches) document.startViewTransition(apply);
  else apply();
});
systemDark.addEventListener("change", paint);
paint();

/* Hero: one number from 0 (untouched page) to 1 (eaten) sets every position. */

const stage = document.querySelector(".stage");
const clutter = stage.querySelector(".clutter");
const teeth = stage.querySelector(".teeth");
const mouse = stage.querySelector(".mouse");
const crumbs = [...stage.querySelectorAll(".crumb")];
const slider = document.querySelector("#bite");
const replay = document.querySelector("#replay");

const bites = 9;
const duration = 4500;
const ease = (t) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
let width = 0;
let head = 0; // snout to neck
let neck = 0; // overlap that hides the join while the head lunges
let scale = 1;
let progress = root.classList.contains("play") ? 0 : 1;

function render() {
  const step = (width + head + neck) / bites;
  const bite = Math.floor(progress * bites);
  const beat = progress * bites - bite;
  // The head lunges first, then the edge of the page catches up.
  const lunge = ease(beat / 0.4);
  const swallow = ease((beat - 0.4) / 0.6);
  const edge = width + head - (bite + swallow) * step;
  const reach = edge - (lunge - swallow) * step * 0.4;

  clutter.style.clipPath = `inset(0 ${Math.min(width, Math.max(0, width - edge))}px 0 0)`;
  teeth.style.transform = `translate3d(${edge}px, 0, 0)`;
  mouse.style.transform = `translate3d(${reach}px, 0, 0) rotate(${Math.sin(beat * Math.PI) * 5}deg)`;

  const fall = Math.max(0, (beat - 0.25) / 0.75);
  crumbs.forEach((crumb, i) => {
    const x = reach - 96 * scale - fall * (14 + i * 13);
    const y = -fall * (70 - i * 9) + fall * fall * (110 + i * 12);
    crumb.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${fall * (90 + i * 60)}deg) scale(${1 - fall})`;
    crumb.style.opacity = fall > 0 && progress < 1 ? 1 : 0;
  });

  slider.value = progress * 100;
  slider.setAttribute("aria-valuetext", `${Math.round(progress * 100)}% eaten`);
}

let frame = 0;
function play() {
  cancelAnimationFrame(frame);
  progress = 0;
  render();
  let last = performance.now() + 500; // a moment to take in the mess
  const tick = (now) => {
    // A dropped frame slows the mouse down instead of making it jump.
    progress = Math.min(1, progress + Math.min(50, Math.max(0, now - last)) / duration);
    last = Math.max(last, now);
    render();
    if (progress < 1) frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

new ResizeObserver(() => {
  width = stage.clientWidth;
  scale = mouse.clientHeight / 82;
  head = 104 * scale + 18;
  neck = 24 * scale;
  render();
}).observe(stage);

slider.addEventListener("input", () => {
  cancelAnimationFrame(frame);
  progress = slider.value / 100;
  render();
});
replay.addEventListener("click", play);

if (root.classList.contains("play")) {
  new IntersectionObserver(
    (entries, observer) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      play();
    },
    { threshold: 0.4 },
  ).observe(stage);
}

/* Waitlist: without this, the form posts normally and Google shows its own confirmation. */

const form = document.querySelector("#waitlist form");
const status = document.querySelector("#waitlist-status");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  if (button.disabled) return;
  const answers = new FormData(form);
  button.disabled = true;
  status.textContent = "Sending…";
  try {
    if (answers.get("leave_empty")) throw new Error("trap field filled in");
    answers.delete("leave_empty");
    // Google does not let other sites read its reply, so this only fails if the request itself does.
    await fetch(form.action, {
      method: "POST",
      mode: "no-cors",
      body: new URLSearchParams(answers),
      signal: AbortSignal.timeout(15_000),
    });
    form.hidden = true;
    status.textContent = "Thanks, we've sent that through.";
    status.focus();
  } catch {
    status.textContent = "That didn't send. Check your connection and try again.";
  }
  button.disabled = false;
});
