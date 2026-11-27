const { animate } = window.Motion;
// The DialKit tuning panel is local-only: the deployed build (build.mjs)
// doesn't ship it, and this stand-in supplies the same default values
// with no UI.
const { createDialRoot, createDialKit } = window.DialKit ?? defaultsOnlyDialKit();
const hasTuningPanel = Boolean(window.DialKit);

function defaultsOnlyDialKit() {
  // Resolve a DialKit config to its defaults: [default, min, max, step]
  // tuples → default; select/colour → default; easing/spring objects as-is;
  // actions dropped; anything else is a folder.
  function resolve(config) {
    const values = {};
    for (const [key, value] of Object.entries(config)) {
      if (key.startsWith("_")) continue;
      if (Array.isArray(value)) values[key] = value[0];
      else if (value && typeof value === "object") {
        if (value.type === "action") continue;
        if ("default" in value) values[key] = value.default;
        else if (value.type === "easing" || value.type === "spring") values[key] = value;
        else values[key] = resolve(value);
      } else values[key] = value;
    }
    return values;
  }
  return {
    createDialRoot() {},
    createDialKit(name, config) {
      let values = resolve(config);
      const listeners = new Set();
      const notify = () => listeners.forEach((listener) => listener(values));
      const merge = (target, updates) => {
        for (const [key, value] of Object.entries(updates)) {
          const nested = value && typeof value === "object" && !Array.isArray(value) && !("type" in value);
          target[key] = nested ? merge({ ...target[key] }, value) : value;
        }
        return target;
      };
      return {
        get values() {
          return values;
        },
        subscribe(listener) {
          listeners.add(listener);
          listener(values);
          return () => listeners.delete(listener);
        },
        setValues(updates) {
          values = merge({ ...values }, updates);
          notify();
        },
        setValue(path, value) {
          const keys = path.split(".");
          const updates = {};
          keys.reduce((node, key, i) => (node[key] = i === keys.length - 1 ? value : {}), updates);
          this.setValues(updates);
        },
        resetValues() {
          values = resolve(config);
          notify();
        },
      };
    },
  };
}

const EASE_OUT = [0.23, 1, 0.32, 1];
const HEADER_PADDING = {
  collapsed: { paddingTop: 8, paddingRight: 8, paddingBottom: 8 },
  expanded: { paddingTop: 16, paddingRight: 16, paddingBottom: 0 },
};

const card = document.querySelector(".card");
const header = card.querySelector(".card__header");
const body = card.querySelector(".card__body");
const toggle = card.querySelector(".card__toggle");
const icon = toggle.querySelector("img");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const streamBlock = card.querySelector(".t-stream");
const popover = document.querySelector(".popover");
const refs = [...card.querySelectorAll(".ref[data-detail]")];
// Everything that opens the popover: the highlighted phrases (incl. the receipt).
const triggers = [...card.querySelectorAll("[data-detail]")];
const receiptTemplate = document.getElementById("receipt-template");
const policy = card.querySelector(".policy");
const policyChip = card.querySelector('.chip[aria-controls="policy-details"]');
const chat = card.querySelector(".chat");
const chatChip = card.querySelector('.chip[aria-controls="ask-ai"]');
const chatLog = chat.querySelector(".chat__log");
const chatForm = chat.querySelector(".chat__form");
const chatInput = chat.querySelector(".chat__input");
const chatSend = chat.querySelector(".chat__send");

const chatDock = document.querySelector(".chat-dock");

function isDetached() {
  return dial.values.chatLayout === "detached";
}

// Sections opened from a chip. Only one is open at a time. The chat lives in
// the card (attached) or in its own dock card below it (detached).
const SECTIONS = {
  policy: { el: policy, chip: policyChip, reveal: [...policy.children] },
  chat: {
    chip: chatChip,
    get el() {
      return isDetached() ? chatDock : chat;
    },
    get reveal() {
      return isDetached() ? [chatDock] : [chat];
    },
  },
};
// Each chip's open indicator: the trailing x, data-state "a" (closed) / "b" (open).
for (const section of Object.values(SECTIONS)) {
  section.iconSwap = section.chip.querySelector(".chip__trail");
}

// Popover content per highlighted phrase (the Receipt chip uses #receipt-template). "purpose" is from the Figma frame;
// "submitter" and "amount" are placeholder data in the same format.
const DETAILS = {
  submitter: {
    title: "Alex Morgan",
    rows: [
      ["Role", "Account Manager"],
      ["Team", "Sales"],
      ["Approver", "Jordan Lee"],
      ["Submitted", "Nov 18, 2026"],
    ],
  },
  amount: {
    title: "$148.50",
    rows: [
      ["Subtotal", "$126.00"],
      ["Tax", "$10.08"],
      ["Tip", "$12.42"],
      ["Paid with", "Corporate card ••4821"],
    ],
  },
  purpose: {
    title: "Business dinner",
    rows: [
      ["Restaurant", "The Keg"],
      ["Date", "Nov 18, 2026"],
      ["Time", "10:27 am"],
      ["Category", "Food & Drinks"],
    ],
  },
};

let collapsedSize = null;
let running = []; // in-flight Motion animations, stopped when the state flips
let streamTimers = []; // pending line reveals, cleared when the state flips

/* ---------- Streaming text (transitions.dev) ----------
   Each word is wrapped in a .t-stream-w span (keeping .ref nesting). Words
   are grouped into their visual lines and each line resolves together. */

function splitWords(node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      splitWords(child);
      continue;
    }
    if (child.nodeType !== Node.TEXT_NODE) continue;
    const fragment = document.createDocumentFragment();
    for (const part of child.textContent.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        fragment.append(part);
      } else {
        const word = document.createElement("span");
        word.className = "t-stream-w";
        word.textContent = part;
        fragment.append(word);
      }
    }
    child.replaceWith(fragment);
  }
}

splitWords(streamBlock);
const words = [...streamBlock.querySelectorAll(".t-stream-w")];

// Group words by the line they sit on. Measured at reveal time, so it always
// matches the real wrapping (fonts, viewport width).
function lines() {
  const result = [];
  let lineTop = null;
  for (const word of words) {
    if (!word.offsetParent) continue; // hidden (e.g. icons switched off): not on any line
    const top = word.offsetTop;
    // Half a line of tolerance: inline icons sit a few px off the text baseline.
    if (lineTop === null || Math.abs(top - lineTop) > 8) {
      result.push([]);
      lineTop = top;
    }
    result.at(-1).push(word);
  }
  return result;
}

function clearStreamTimers() {
  streamTimers.forEach(clearTimeout);
  streamTimers = [];
}

// Snap every word back to hidden without animating the wipe itself.
function wipeStream() {
  words.forEach((word) => {
    word.style.transition = "none";
    word.classList.remove("is-in");
  });
  void streamBlock.offsetWidth; // flush the wipe
  words.forEach((word) => (word.style.transition = ""));
}

function streamLines(startSeconds, gapSeconds) {
  lines().forEach((line, i) => {
    const at = (startSeconds + i * gapSeconds) * 1000;
    streamTimers.push(setTimeout(() => line.forEach((word) => word.classList.add("is-in")), at));
  });
}

/* ---------- Tuning panel ---------- */

// Beam palettes, tail → head (panel → Beam → Palette). All warm; only
// Sunset has pink. Picking one fills the four colour pickers.
const BEAM_PALETTES = {
  sunset: ["#ffc83d", "#ff8a1f", "#ff4f2e", "#ff3d8b"],
  amberEmber: ["#ffd24a", "#ffab2e", "#f2702a", "#e0481c"],
  goldenHour: ["#ffe08a", "#ffc46b", "#ff9e6d", "#ff7a59"],
  citrusSun: ["#fff07a", "#ffd23f", "#ffb000", "#ff8c00"],
  honeyTerracotta: ["#ffd666", "#f5b041", "#e07a4f", "#c25a3c"],
  // Beyond yellow/orange: reds, wine, plum and metal — still warm, no pink.
  crimsonFlame: ["#ffb347", "#ff5e3a", "#e0193a", "#9d0b28"],
  plumDusk: ["#ffc857", "#e9724c", "#c5283d", "#6a2c70"],
  burgundyVelvet: ["#f4a259", "#bc4b51", "#8c2f39", "#461220"],
  copperBronze: ["#ffe2a8", "#e8a65d", "#cc6f3d", "#8f3b1f"],
};
const BEAM_SLOTS = ["tail", "warm", "deep", "head"];

createDialRoot({ position: "top-right" });
if (hasTuningPanel) document.body.classList.add("has-tuning-panel");

const dial = createDialKit(
  "Expense card",
  {
    toggleCard: { type: "action", label: "Expand / collapse" },
    reset: { type: "action", label: "Reset to defaults" },
    chatLayout: {
      type: "select",
      options: [
        { value: "attached", label: "Attached" },
        { value: "detached", label: "Detached" },
      ],
      default: "detached",
    },
    textIcons: {
      type: "select",
      options: [
        { value: "icons", label: "With icons" },
        { value: "none", label: "No icons" },
      ],
      default: "none",
    },
    canvas: {
      type: "select",
      options: [
        { value: "warm", label: "Warm grey" },
        { value: "white", label: "White" },
      ],
      default: "white",
    },
    ctaAlignment: {
      type: "select",
      options: [
        { value: "right", label: "Right" },
        { value: "left", label: "Left" },
      ],
      default: "left",
    },
    // Chat border beam: colours, intensity and pace. Open by default.
    // Colours run tail → head along the streak; Head is the deepest.
    beam: {
      palette: {
        type: "select",
        options: [
          { value: "sunset", label: "Sunset" },
          { value: "amberEmber", label: "Amber Ember" },
          { value: "goldenHour", label: "Golden Hour" },
          { value: "citrusSun", label: "Citrus Sun" },
          { value: "honeyTerracotta", label: "Honey & Terracotta" },
          { value: "crimsonFlame", label: "Crimson Flame" },
          { value: "plumDusk", label: "Plum Dusk" },
          { value: "burgundyVelvet", label: "Burgundy Velvet" },
          { value: "copperBronze", label: "Copper & Bronze" },
          { value: "custom", label: "Custom" },
        ],
        default: "custom",
      },
      tail: { type: "color", default: "#ffc83d" },
      warm: { type: "color", default: "#ff8a1f" },
      deep: { type: "color", default: "#ff4f2e" },
      head: { type: "color", default: "#ff8a1f" },
      intensity: [0.95, 0, 3, 0.05],
      glow: [11, 0, 24, 1],
      stroke: [2, 0.5, 4, 0.5],
      glowStroke: [1, 1, 20, 1],
      lap: [2.7, 0.8, 8, 0.1],
      drift: [6.5, 2, 30, 0.5],
    },
    expand: {
      duration: [0.45, 0.1, 1.5, 0.01],
      overshoot: [0.2, 0, 0.8, 0.01],
      contentStart: [0.45, 0, 1, 0.01],
      contentFade: { type: "easing", duration: 0.3, ease: EASE_OUT },
      contentBlur: [3.5, 0, 16, 0.5],
      contentOffset: [5, 0, 24, 1],
    },
    text: {
      lineFade: [0.5, 0.1, 1.5, 0.01],
      lineGap: [0.15, 0, 1, 0.01],
      lineBlur: [1, 0, 8, 0.5],
    },
    policySection: {
      openDuration: [0.3, 0.1, 1, 0.01],
      contentStart: [0.3, 0, 1, 0.01],
      rowFade: [0.3, 0.05, 1, 0.01],
      rowStagger: [0.05, 0, 0.3, 0.01],
      closeDuration: [0.25, 0.1, 1, 0.01],
      iconSwap: [0.25, 0.05, 0.8, 0.01],
      _collapsed: true,
    },
    chat: {
      replayDemo: { type: "action", label: "Replay demo question" },
      typeSpeed: [0.065, 0.01, 0.2, 0.005],
      bubbleIn: [0.35, 0.05, 0.8, 0.01],
      // How long the chat takes to grow for each new message.
      grow: [0.35, 0.1, 1, 0.01],
      // The "Thinking…" line arrives with the question (one growth); its
      // content fades in this far behind the bubble.
      thinkingStagger: [0.06, 0, 0.5, 0.01],
      thinkingIn: [0.385, 0.05, 1, 0.005],
      // How long it thinks, then the swap to the one-line answer.
      thinkingFor: [1.6, 0.3, 5, 0.1],
      answerSwap: [0.3, 0.1, 0.8, 0.01],
      _collapsed: true,
    },
    highlight: {
      sweepIn: [0.26, 0.05, 1, 0.01],
      sweepOut: [0.16, 0.05, 1, 0.01],
      _collapsed: true,
    },
    popover: {
      openDelay: [0.12, 0, 0.6, 0.01],
      openDuration: [0.25, 0.05, 0.8, 0.01],
      closeDuration: [0.15, 0.05, 0.6, 0.01],
      startScale: [0.88, 0.8, 1, 0.01],
      blur: [1.5, 0, 8, 0.5],
      _collapsed: true,
    },
    collapse: {
      movement: { type: "easing", duration: 0.3, ease: [0.2, 0.96, 0.32, 1] },
      contentFade: { type: "easing", duration: 0.3, ease: EASE_OUT },
    },
    debug: {
      slowMotion: [1, 1, 10, 0.5],
      _collapsed: true,
    },
  },
  {
    // New key so earlier saved tuning doesn't override these defaults.
    persist: { key: "expense-card-v2" },
    onAction: (path) => {
      if (path === "toggleCard") setExpanded(!isExpanded());
      if (path === "reset") dial.resetValues();
      if (path.endsWith("replayDemo")) replayChatDemo();
    },
  }
);

// Keep the hidden content's resting state and popover tokens in sync with the dials.
let appliedLayout = null;
let appliedCtaAlignment = null;
let appliedPalette = null;
dial.subscribe((values) => {
  // Palette menu: choosing a palette fills the pickers (that update re-runs
  // this listener); editing a picker by hand flips the menu to Custom.
  document.documentElement.style.setProperty(
    "--color-canvas",
    values.canvas === "white" ? "#ffffff" : "var(--color-bg)"
  );
  const { beam: b } = values;
  const preset = BEAM_PALETTES[b.palette];
  if (b.palette !== appliedPalette) {
    const firstRun = appliedPalette === null;
    appliedPalette = b.palette;
    // On load, keep the saved colours rather than overwriting them.
    if (preset && !firstRun) {
      dial.setValues({ beam: Object.fromEntries(BEAM_SLOTS.map((slot, i) => [slot, preset[i]])) });
      return;
    }
  }
  if (preset && BEAM_SLOTS.some((slot, i) => b[slot].toLowerCase() !== preset[i])) {
    appliedPalette = "custom";
    dial.setValue("beam.palette", "custom");
    return;
  }
  if (streamBlock.dataset.icons !== values.textIcons) {
    // Icons change how the text wraps, so the open card refits its height.
    streamBlock.dataset.icons = values.textIcons;
    if (isExpanded()) {
      // Icons hidden during the last reveal never streamed in; show them now.
      streamBlock.querySelectorAll(".ref__icon").forEach((icon) => icon.classList.add("is-in"));
      const speed = values.debug.slowMotion;
      animate(card, { height: expandedSize().height }, { duration: 0.25 * speed, ease: EASE_OUT });
    }
  }
  if (values.ctaAlignment !== appliedCtaAlignment) {
    alignCtas(values.ctaAlignment, appliedCtaAlignment !== null);
    appliedCtaAlignment = values.ctaAlignment;
  }
  if (values.chatLayout !== appliedLayout) {
    if (appliedLayout !== null) closeChatForLayoutSwitch();
    appliedLayout = values.chatLayout;
    placeChat();
  }
  if (!isExpanded()) hideContent(0);
  const { popover: p, highlight, policySection, debug, beam } = values;
  // Beam colours and pace live on :root so the attached and docked beams share them.
  const root = document.documentElement.style;
  root.setProperty("--beam-1", beam.tail);
  root.setProperty("--beam-2", beam.warm);
  root.setProperty("--beam-3", beam.deep);
  root.setProperty("--beam-4", beam.head);
  root.setProperty("--beam-speed", `${beam.lap * debug.slowMotion}s`);
  root.setProperty("--beam-drift-speed", `${beam.drift * debug.slowMotion}s`);
  root.setProperty("--beam-strength", beam.intensity);
  root.setProperty("--beam-glow", `${beam.glow}px`);
  root.setProperty("--beam-stroke", `${beam.stroke}px`);
  root.setProperty("--beam-glow-width", `${beam.glowStroke}px`);
  const speed = debug.slowMotion;
  for (const section of Object.values(SECTIONS)) {
    section.iconSwap.style.setProperty("--icon-swap-dur", `${policySection.iconSwap * speed * 1000}ms`);
  }
  for (const section of Object.values(SECTIONS)) {
    section.chip.style.setProperty("--chip-x-dur", `${policySection.iconSwap * speed * 1000}ms`);
  }
  for (const ref of refs) {
    ref.style.setProperty("--highlight-in", `${highlight.sweepIn * speed * 1000}ms`);
    ref.style.setProperty("--highlight-out", `${highlight.sweepOut * speed * 1000}ms`);
  }
  popover.style.setProperty("--popover-open-dur", `${p.openDuration * speed * 1000}ms`);
  popover.style.setProperty("--popover-close-dur", `${p.closeDuration * speed * 1000}ms`);
  popover.style.setProperty("--popover-pre-scale", p.startScale);
  popover.style.setProperty("--popover-blur", `${p.blur}px`);
});

/* ---------- CTA alignment (panel → CTA Alignment) ----------
   Moves the chip row to the left or right of the card. When the card is open,
   the chips slide across (FLIP): measure, switch, then animate each chip from
   its old spot. Uses WAAPI on `translate` so nothing is left in inline styles
   to fight the chips' own press `transform`. */

// Called from the panel subscription on creation, so it looks the row up
// itself rather than relying on a const declared below that call.
function alignCtas(alignment, animateIt) {
  const chipRow = card.querySelector(".card__chips");
  const chips = [...chipRow.children];
  const before = chips.map((chip) => chip.getBoundingClientRect().left);
  chipRow.dataset.align = alignment;
  if (!animateIt || !isExpanded() || reducedMotion.matches) return;
  const speed = dial.values.debug.slowMotion;
  chips.forEach((chip, i) => {
    const dx = before[i] - chip.getBoundingClientRect().left;
    if (!dx) return;
    chip.animate([{ translate: `${dx}px 0` }, { translate: "0 0" }], {
      duration: 350 * speed,
      easing: "cubic-bezier(0.77, 0, 0.175, 1)", // on-screen movement: ease-in-out
    });
  });
}

/* ---------- Animation ---------- */

function run(...args) {
  running.push(animate(...args));
}

function stopRunning() {
  running.forEach((animation) => animation.stop());
  running = [];
}

function isExpanded() {
  return card.dataset.state === "expanded";
}

function measureCollapsed() {
  // Only valid while collapsed and at natural (auto) size.
  const { width, height } = card.getBoundingClientRect();
  collapsedSize = { width, height };
}

function expandedSize() {
  const border = card.offsetWidth - card.clientWidth;
  return {
    width: body.offsetWidth + border,
    height: header.offsetHeight + body.offsetHeight + border,
  };
}

function easing({ duration, ease }, speed) {
  return { duration: duration * speed, ease };
}

function hiddenBodyStyle() {
  if (reducedMotion.matches) return { opacity: 0, filter: "blur(0px)", transform: "translateY(0px)" };
  const { contentBlur, contentOffset } = dial.values.expand;
  return { opacity: 0, filter: `blur(${contentBlur}px)`, transform: `translateY(${-contentOffset}px)` };
}

// Snap content back to its hidden starting pose (optionally after a delay,
// so it happens once the collapse fade has finished).
function hideContent(delay) {
  run(body, hiddenBodyStyle(), { duration: 0, delay });
  streamTimers.push(setTimeout(wipeStream, delay * 1000));
}

function setExpanded(expanded) {
  if (!collapsedSize) measureCollapsed();
  stopRunning();
  clearStreamTimers();

  const { expand, text, collapse, debug } = dial.values;
  const speed = debug.slowMotion;
  const reduce = reducedMotion.matches;

  if (!expanded) closePopover();
  stopSections();
  closingSectionEl = null; // collapsing/expanding re-hides sections itself
  if (expanded && !openSection) hideAllSections(); // measure without them
  card.dataset.state = expanded ? "expanded" : "collapsed";
  // Hover gate (styles.css → [data-settling]): content under a resting cursor
  // stays inert to the pointer until the card's spring has visually landed.
  // Collapsing needs no gate — the body is inert then.
  if (expanded && !reduce) {
    card.dataset.settling = "";
    const settled = Math.max(
      expand.duration,
      expand.duration * expand.contentStart + expand.contentFade.duration
    );
    streamTimers.push(setTimeout(() => delete card.dataset.settling, settled * speed * 1000));
  } else {
    delete card.dataset.settling;
  }
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.setAttribute("aria-label", expanded ? "Hide expense details" : "Show expense details");
  body.inert = !expanded;

  // Card size, header padding and the icon share one transition so the title
  // and button ride the card's edges. Expanding springs, so it overshoots.
  const movement = reduce
    ? { duration: 0 }
    : expanded
      ? { type: "spring", visualDuration: expand.duration * speed, bounce: expand.overshoot }
      : easing(collapse.movement, speed);

  const size = expanded ? expandedSize() : collapsedSize;
  run(card, { width: size.width, height: size.height }, movement);
  // Explicit [from, to] keyframes: on the very first run Motion has no cached
  // padding and would hold the start value, then snap at the end.
  const headerFrom = getComputedStyle(header);
  const headerTo = expanded ? HEADER_PADDING.expanded : HEADER_PADDING.collapsed;
  run(
    header,
    Object.fromEntries(
      Object.entries(headerTo).map(([prop, to]) => [prop, [parseFloat(headerFrom[prop]), to]])
    ),
    movement
  );
  run(icon, { rotate: expanded ? 45 : 0 }, movement); // plus -> x

  if (!expanded) {
    const fade = easing(collapse.contentFade, speed);
    run(body, hiddenBodyStyle(), fade);
    hideContent(fade.duration);
    // Closing the card also closes any open section, once it's out of view.
    if (openSection) {
      if (openSection === "chat") settleChat();
      // The detached dock is outside the card, so fade it out with the content.
      if (openSection === "chat" && isDetached()) run(chatDock, hiddenPoseFor(chatDock), fade);
      openSection = null;
      for (const section of Object.values(SECTIONS)) section.chip.setAttribute("aria-expanded", "false");
      streamTimers.push(
        setTimeout(() => {
          hideAllSections();
          for (const section of Object.values(SECTIONS)) section.iconSwap.dataset.state = "a";
        }, movement.duration * 1000 || 0)
      );
    }
    return;
  }

  // Content holds until the card is most of the way open, then the box and
  // chips fade in while the text streams in line by line.
  const contentStart = reduce ? 0 : expand.duration * expand.contentStart * speed;

  run(
    body,
    { opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" },
    { ...easing(expand.contentFade, speed), delay: contentStart }
  );

  streamBlock.style.setProperty("--stream-fade", `${text.lineFade * speed * 1000}ms`);
  streamBlock.style.setProperty("--stream-blur", `${text.lineBlur}px`);
  wipeStream();
  streamLines(contentStart, reduce ? 0 : text.lineGap * speed);
}

toggle.addEventListener("click", () => setExpanded(!isExpanded()));

/* ---------- Expanding sections (Policy, Ask AI) ----------
   A chip grows the card to reveal its section. It's a small change compared
   to the card opening, so it eases in without overshoot; content fades in like
   the summary, and the chip's icon swaps to an x. Opening one section swaps
   out the other. Timings: "Policy Section" folder in the panel. */

let openSection = null;
let sectionAnimations = [];
let sectionHideTimer = null;
let closingSectionEl = null; // a section fading out, hidden when its timer fires

function stopSections() {
  sectionAnimations.forEach((animation) => animation.stop());
  sectionAnimations = [];
  clearTimeout(sectionHideTimer);
}

function hideAllSections() {
  for (const section of Object.values(SECTIONS)) section.el.hidden = true;
}

// The dock slides down from behind the card; everything else uses the
// content's fade (blur + small offset).
function hiddenPoseFor(el) {
  if (el === chatDock && !reducedMotion.matches) {
    return { ...hiddenBodyStyle(), transform: "translateY(-16px)" };
  }
  return hiddenBodyStyle();
}

// Move the chat into the card or the dock to match the panel's Chat Layout.
function placeChat() {
  if (isDetached()) {
    chatDock.append(chat);
    chat.hidden = false;
  } else {
    policy.after(chat);
    chat.hidden = true;
  }
  chatDock.hidden = true;
}

// Switching layout while the chat is open: close it instantly, then re-place.
function closeChatForLayoutSwitch() {
  if (openSection !== "chat") return;
  settleChat();
  stopSections();
  openSection = null;
  chatChip.setAttribute("aria-expanded", "false");
  SECTIONS.chat.iconSwap.dataset.state = "a";
  chat.hidden = true;
  chatDock.hidden = true;
  if (isExpanded()) animate(card, { height: expandedSize().height }, { duration: 0 });
}

// Reveal keyframes. A freshly shown element gets explicit [hidden, visible]
// pairs: its pose was set directly on .style, which Motion's value cache
// doesn't see — animating "to visible" alone can be a silent no-op (the cache
// still says visible) and leave it invisible. Mid-close re-opens continue from
// wherever the fade-out had got to.
function revealFrames(el, fromHidden) {
  const visible = { opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" };
  if (!fromHidden) return visible;
  const hidden = hiddenPoseFor(el);
  return Object.fromEntries(Object.entries(visible).map(([prop, to]) => [prop, [hidden[prop], to]]));
}

function setSection(name) {
  if (!isExpanded()) return;

  // A section still fading out from a previous close: if something else is
  // opening (or nothing), finish its close now — otherwise cancelling its hide
  // timer would leave it in the layout, invisible but taking up space.
  const closing = closingSectionEl;
  closingSectionEl = null;
  stopSections();
  if (closing && (!name || SECTIONS[name].el !== closing)) closing.hidden = true;

  const previous = openSection ? SECTIONS[openSection] : null;
  if (openSection === "chat" && name !== "chat") settleChat();
  openSection = name;

  for (const [key, section] of Object.entries(SECTIONS)) {
    section.chip.setAttribute("aria-expanded", String(key === name));
    section.iconSwap.dataset.state = key === name ? "b" : "a";
  }

  const { policySection: ps, debug } = dial.values;
  const speed = debug.slowMotion;
  const reduce = reducedMotion.matches;

  if (name) {
    const next = SECTIONS[name];
    if (previous && previous !== next) previous.el.hidden = true; // swap out
    const fromHidden = next.el.hidden;
    if (fromHidden) {
      // Start pose set directly so nothing flashes before the reveal begins.
      next.reveal.forEach((el) => Object.assign(el.style, hiddenPoseFor(el)));
      if (next.el === chatDock) chatDock.style.height = "";
      next.el.hidden = false;
    }
    const growth = reduce ? { duration: 0 } : { duration: ps.openDuration * speed, ease: EASE_OUT };
    sectionAnimations.push(animate(card, { height: expandedSize().height }, growth));

    const start = reduce ? 0 : ps.openDuration * ps.contentStart * speed;
    next.reveal.forEach((el, i) => {
      sectionAnimations.push(
        animate(
          el,
          revealFrames(el, fromHidden),
          reduce
            ? { duration: 0 }
            : { duration: ps.rowFade * speed, ease: EASE_OUT, delay: start + i * ps.rowStagger * speed }
        )
      );
    });
    if (name === "chat") onChatOpened(start + ps.rowFade * speed);
    return;
  }

  if (!previous) return;

  // Measure the card without the section (same frame, never painted).
  previous.el.hidden = true;
  const target = expandedSize();
  previous.el.hidden = false;

  const shrink = reduce ? { duration: 0 } : { duration: ps.closeDuration * speed, ease: EASE_OUT };
  // Content fades out faster than the card shrinks so it's gone before clipping.
  sectionAnimations.push(
    ...previous.reveal.map((el) =>
      animate(el, hiddenPoseFor(el), reduce ? { duration: 0 } : { duration: shrink.duration * 0.6, ease: EASE_OUT })
    )
  );
  sectionAnimations.push(animate(card, { height: target.height }, shrink));
  closingSectionEl = previous.el;
  sectionHideTimer = setTimeout(() => {
    previous.el.hidden = true;
    closingSectionEl = null;
  }, shrink.duration * 1000);
}

for (const [key, section] of Object.entries(SECTIONS)) {
  section.chip.addEventListener("click", () => setSection(openSection === key ? null : key));
}

/* ---------- Ask AI chat ----------
   A mini chat about this expense. On first open it types a one-line demo
   question into the field and stops before sending. Sending a question shows
   it as a bubble, then a shimmering "Thinking…" line that resolves into a
   one-line, affirmative answer (canned, from answerFor). Timings: "Chat"
   folder in the panel. */

const DEMO_QUESTION = "Is this within the per-person limit?";

let chatTimers = [];
let demoPlayed = false;
let demoTyping = false;

function chatSettings() {
  const { chat: c, debug } = dial.values;
  return { ...c, speed: debug.slowMotion, reduce: reducedMotion.matches };
}

function later(fn, seconds) {
  chatTimers.push(setTimeout(fn, seconds * 1000));
}

function updateSend() {
  chatSend.disabled = !chatInput.value.trim();
}

/* Growing the chat for a new message. Everything that moves shares one
   duration and curve (panel → Chat → Grow):
   - the container (the card, or the detached dock) grows to its new height,
   - the new row opens from 0 to its height, and the gap above it from 0 too,
   so the input field glides down with the container's edge instead of
   dropping first and being caught up with. Heights are measured at their
   final values (any row still opening is measured fully open). */
const GROW_EASE = [0.22, 1, 0.36, 1];
const openingRows = new Set();

function growTransition() {
  const { grow, speed, reduce } = chatSettings();
  return reduce ? { duration: 0 } : { duration: grow * speed, ease: GROW_EASE };
}

// Run `measure` as if every opening row (and the log's own entrance) had finished.
function measureSettled(measure) {
  const saved = [...openingRows].map((row) => [row, row.style.height, row.style.marginTop]);
  const logMargin = chatLog.style.marginBottom;
  saved.forEach(([row]) => Object.assign(row.style, { height: "", marginTop: "" }));
  chatLog.style.marginBottom = "";
  const result = measure();
  saved.forEach(([row, height, marginTop]) => Object.assign(row.style, { height, marginTop }));
  chatLog.style.marginBottom = logMargin;
  return result;
}

// Apply `mutate` to the chat, then animate the container from its old height
// to its new one. Measuring "before" first is what lets the detached dock
// (height: auto) animate at all.
function resizeToContent(mutate = () => {}, transition = growTransition()) {
  const active = isExpanded() && openSection === "chat";
  const detached = isDetached();
  const from = detached ? chatDock.offsetHeight : null;
  mutate();
  if (!active) return;
  if (detached) {
    const to = measureSettled(() => {
      chatDock.style.height = "";
      return chatDock.offsetHeight;
    });
    chatDock.style.height = `${from}px`;
    if (to !== from) sectionAnimations.push(animate(chatDock, { height: [from, to] }, transition));
    else chatDock.style.height = "";
  } else {
    sectionAnimations.push(animate(card, { height: measureSettled(() => expandedSize().height) }, transition));
  }
}

// Add message rows in one go and open them in step with the container, so
// a batch (question + "Thinking…") grows the chat once.
function appendMessages(rows) {
  const transition = growTransition();
  const wasEmpty = !chatLog.firstElementChild;
  resizeToContent(() => chatLog.append(...rows), transition);
  // The log may already be at its max height: then it scrolls instead.
  const scrollTarget = measureSettled(() => chatLog.scrollHeight - chatLog.clientHeight);
  if (transition.duration && isExpanded() && openSection === "chat") {
    const logGap = parseFloat(getComputedStyle(chatLog).rowGap) || 0;
    const chatGap = parseFloat(getComputedStyle(chat).rowGap) || 0;
    const opening = rows.map((row, i) => {
      const height = row.offsetHeight;
      const gap = wasEmpty && i === 0 ? 0 : -logGap;
      // Start pose applied now: Motion writes its first frame a frame later,
      // which would flash the row at full height.
      Object.assign(row.style, { overflow: "hidden", height: "0px", marginTop: `${gap}px` });
      openingRows.add(row);
      return animate(row, { height: [0, height], marginTop: [gap, 0] }, transition).then(() => {
        openingRows.delete(row);
        Object.assign(row.style, { height: "", marginTop: "", overflow: "" });
      });
    });
    // First message: the log itself appears, bringing the gap above the field.
    if (wasEmpty) {
      chatLog.style.marginBottom = `${-chatGap}px`;
      animate(chatLog, { marginBottom: [-chatGap, 0] }, transition);
      Promise.all(opening).then(() => (chatLog.style.marginBottom = ""));
    }
  }
  if (scrollTarget > chatLog.scrollTop) chatLog.scrollTo({ top: scrollTarget, behavior: transition.duration ? "smooth" : "auto" });
}

// The question bubble; returns its row and a function that fades it in.
function userMessage(text) {
  const { bubbleIn, speed, reduce } = chatSettings();
  const row = document.createElement("div");
  row.className = "msg msg--user";
  const bubble = document.createElement("p");
  bubble.textContent = text;
  row.append(bubble);
  if (reduce) return { row, reveal() {} };
  Object.assign(bubble.style, { opacity: 0, transform: "translateY(6px) scale(0.96)" });
  return {
    row,
    reveal: () =>
      animate(bubble, { opacity: 1, transform: "translateY(0px) scale(1)" }, { duration: bubbleIn * speed, ease: EASE_OUT }),
  };
}

// One-line, affirmative answers about this expense (2 guests: $148.50 →
// $74.25 per person, under the $75.00 Meals & Entertainment limit).
function answerFor(question) {
  const q = question.toLowerCase();
  if (/receipt|attach/.test(q)) return "Yes — the receipt is attached and matches the $148.50 total.";
  if (/per.?person|limit|guest|split/.test(q)) return "Yes — $74.25 per person, just under the $75.00 limit.";
  if (/polic|allowed|rule|categor/.test(q)) return "Yes — it fits Meals & Entertainment and meets policy.";
  if (/approv|ready|ok|good/.test(q)) return "Yes — everything checks out, so it's ready to approve.";
  return "Yes — this expense meets policy and is ready for approval.";
}

// Swap the shimmering "Thinking…" for the answer. The two states share a
// slight blur at the crossover so it reads as one line resolving rather
// than two texts swapping (out fast, in slower).
function resolveThinking(row, instant) {
  if (!row.isConnected || !row.classList.contains("msg--thinking")) return;
  row.classList.remove("msg--thinking");
  const p = row.querySelector("p");
  const { answerSwap, speed, reduce } = chatSettings();
  // Usually the same height as "Thinking…"; if it wraps, the chat grows smoothly.
  const showAnswer = () => resizeToContent(() => (p.textContent = row.dataset.answer));
  if (instant || reduce) {
    showAnswer();
    return;
  }
  const out = answerSwap * 0.4 * speed;
  animate(p, { opacity: [1, 0], filter: ["blur(0px)", "blur(2px)"] }, { duration: out, ease: EASE_OUT }).then(() => {
    if (!p.isConnected) return;
    showAnswer();
    animate(
      p,
      { opacity: [0, 1], filter: ["blur(2px)", "blur(0px)"], transform: ["translateY(2px)", "translateY(0px)"] },
      { duration: answerSwap * 0.6 * speed, ease: EASE_OUT }
    );
  });
}

// The "Thinking…" line; returns its row and a function that fades it in
// (on the inner nodes, so it doesn't fight the row's height animation).
function thinkingMessage(question) {
  const { thinkingIn, speed, reduce } = chatSettings();
  const row = document.createElement("div");
  row.className = "msg msg--ai msg--thinking";
  row.dataset.answer = answerFor(question);
  const avatar = document.createElement("span");
  avatar.className = "msg__avatar";
  avatar.innerHTML = '<img src="assets/sparkle.svg" width="12" height="12" alt="" />';
  const p = document.createElement("p");
  p.innerHTML = '<span class="t-shimmer" data-text="Thinking…">Thinking…</span>';
  row.append(avatar, p);
  if (reduce) return { row, reveal() {} };
  [avatar, p].forEach((el) => Object.assign(el.style, { opacity: 0, transform: "translateY(4px)" }));
  return {
    row,
    reveal: () =>
      animate([avatar, p], { opacity: 1, transform: "translateY(0px)" }, { duration: thinkingIn * speed, ease: EASE_OUT }),
  };
}

// The question and "Thinking…" arrive together: one growth of the chat,
// with the thinking line's content a beat behind the bubble (Chat → Thinking
// Stagger) so it still reads as question, then reply.
function ask(question) {
  const text = question.trim();
  if (!text) return;
  const { thinkingStagger, thinkingFor, speed, reduce } = chatSettings();
  updateSend();
  // A question still thinking gets its answer now (no rows removed, so
  // nothing jumps).
  chatLog.querySelectorAll(".msg--thinking").forEach((row) => resolveThinking(row, true));
  const asked = userMessage(text);
  const thinking = thinkingMessage(text);
  appendMessages([asked.row, thinking.row]);
  asked.reveal();
  later(thinking.reveal, reduce ? 0 : thinkingStagger * speed);
  later(() => resolveThinking(thinking.row), reduce ? 0.6 : thinkingFor * speed);
}

// Type the demo question into the field and stop there — it isn't sent; the
// send button is ready for the user to send it (or edit it first).
function playDemo(delay) {
  demoPlayed = true;
  const { typeSpeed, speed, reduce } = chatSettings();
  if (reduce) {
    later(() => {
      chatInput.value = DEMO_QUESTION;
      updateSend();
    }, delay);
    return;
  }
  demoTyping = true;
  const perChar = typeSpeed * speed;
  [...DEMO_QUESTION].forEach((_, i) => {
    later(() => {
      chatInput.value = DEMO_QUESTION.slice(0, i + 1);
      updateSend();
      if (i === DEMO_QUESTION.length - 1) demoTyping = false;
    }, delay + i * perChar);
  });
}

function onChatOpened(revealSeconds) {
  later(() => chatInput.focus({ preventScroll: true }), revealSeconds);
  if (!demoPlayed) playDemo(revealSeconds + 0.1);
}

// Leaving the chat mid-sequence: stop pending steps so nothing fires while hidden.
function settleChat() {
  chatTimers.forEach(clearTimeout);
  chatTimers = [];
  // Leaving mid-thought: answer now, so reopening never shows a stuck line.
  chatLog.querySelectorAll(".msg--thinking").forEach((row) => resolveThinking(row, true));
  if (demoTyping) {
    demoTyping = false;
    chatInput.value = "";
  }
  updateSend();
}

function replayChatDemo() {
  settleChat();
  demoPlayed = false;
  if (openSection === "chat") {
    openingRows.clear();
    resizeToContent(() => chatLog.replaceChildren());
    playDemo(0.2);
  } else {
    openingRows.clear();
    chatLog.replaceChildren();
    if (isExpanded()) setSection("chat");
  }
}

chatInput.addEventListener("keydown", (event) => {
  // The user takes over mid-demo: stop typing for them.
  if (demoTyping) {
    chatTimers.forEach(clearTimeout);
    chatTimers = [];
    demoTyping = false;
    chatInput.value = "";
  }
  event.stopPropagation();
});
chatInput.addEventListener("input", updateSend);
chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const question = chatInput.value;
  chatInput.value = "";
  ask(question);
});
updateSend();

/* ---------- Detail popover ----------
   Hover (or focus / tap) a highlighted phrase to open its details. It scales
   out of the trigger, has a short open delay so passing the pointer over text
   doesn't flash it, and swaps instantly when moving between phrases. */

const POPOVER_GAP = 8; // px between the text and the popover
const VIEWPORT_MARGIN = 16;
const CLOSE_GRACE = 120; // ms to move the pointer from text into the popover

let activeRef = null;
let openTimer = null;
let closeTimer = null;

function renderPopover(key) {
  const isAttachment = key === "receipt";
  popover.classList.toggle("popover--attachment", isAttachment);
  if (isAttachment) {
    popover.replaceChildren(receiptTemplate.content.cloneNode(true));
    return;
  }

  const { title, rows } = DETAILS[key];
  const titleEl = document.createElement("p");
  titleEl.className = "popover__title";
  titleEl.textContent = title;
  const list = document.createElement("dl");
  list.className = "popover__rows";
  for (const [label, value] of rows) {
    const row = document.createElement("div");
    row.className = "popover__row";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    row.append(dt, dd);
    list.append(row);
  }
  popover.replaceChildren(titleEl, list);
}

// Place below the line of text being hovered (above if there's no room), and
// set transform-origin to that spot so the popover grows out of it.
function positionPopover(ref, pointerY) {
  const rects = [...ref.getClientRects()];
  const rect =
    (pointerY != null && rects.find((r) => pointerY >= r.top - 1 && pointerY <= r.bottom + 1)) || rects[0];
  const width = popover.offsetWidth;
  const height = popover.offsetHeight;

  const left = Math.min(
    Math.max(rect.left, VIEWPORT_MARGIN),
    window.innerWidth - VIEWPORT_MARGIN - width
  );
  let top = rect.bottom + POPOVER_GAP;
  let originY = 0;
  if (top + height > window.innerHeight - VIEWPORT_MARGIN) {
    top = rect.top - POPOVER_GAP - height;
    originY = height;
  }
  const originX = Math.min(Math.max(rect.left + rect.width / 2 - left, 0), width);

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
  popover.style.transformOrigin = `${originX}px ${originY}px`;
}

function setActiveRef(ref) {
  if (activeRef && activeRef !== ref) {
    activeRef.classList.remove("is-active");
    activeRef.removeAttribute("aria-describedby");
  }
  activeRef = ref;
  if (ref) {
    ref.classList.add("is-active");
    ref.setAttribute("aria-describedby", popover.id);
  }
}

function openPopover(ref, pointerY = null) {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  const alreadyOpen = popover.classList.contains("is-open");
  if (alreadyOpen && activeRef === ref) return;

  setActiveRef(ref);
  renderPopover(ref.dataset.detail);
  positionPopover(ref, pointerY);

  if (alreadyOpen) {
    // Switching phrases: move and swap content without replaying the entrance.
    popover.classList.add("is-instant");
    void popover.offsetWidth;
    requestAnimationFrame(() => popover.classList.remove("is-instant"));
  }
  popover.classList.add("is-open");
  popover.setAttribute("aria-hidden", "false");
}

function closePopover() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  popover.classList.remove("is-open");
  popover.setAttribute("aria-hidden", "true");
  setActiveRef(null);
}

function scheduleClose() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  closeTimer = setTimeout(closePopover, CLOSE_GRACE);
}

for (const ref of triggers) {
  ref.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(closeTimer);
    clearTimeout(openTimer);
    if (popover.classList.contains("is-open")) {
      openPopover(ref, event.clientY);
    } else {
      const delay = dial.values.popover.openDelay * 1000;
      openTimer = setTimeout(() => openPopover(ref, event.clientY), delay);
    }
  });
  ref.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") scheduleClose();
  });
  ref.addEventListener("focus", () => openPopover(ref));
  ref.addEventListener("blur", scheduleClose);
  // Touch: tap to open (hover doesn't exist there).
  ref.addEventListener("click", () => openPopover(ref));
}

popover.addEventListener("pointerenter", () => clearTimeout(closeTimer));
popover.addEventListener("pointerleave", scheduleClose);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && activeRef) {
    const ref = activeRef;
    closePopover();
    ref.blur();
  }
});

document.addEventListener("pointerdown", (event) => {
  if (!activeRef) return;
  if (popover.contains(event.target) || triggers.some((ref) => ref.contains(event.target))) return;
  closePopover();
});

window.addEventListener("resize", closePopover);
window.addEventListener("scroll", closePopover, { passive: true });

// Title width depends on Inter, so measure the pill once the font is in.
document.fonts.ready.then(() => {
  if (!isExpanded() && !card.style.width) measureCollapsed();
});
