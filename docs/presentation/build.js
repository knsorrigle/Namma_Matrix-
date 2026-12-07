// Namma Matrix review deck (14 slides). Run: node build.js
const path = require("path");
const fs = require("fs");
const pptxgen = require("pptxgenjs");
const sharp = require("sharp");
const React = require("react");
const RDS = require("react-dom/server");
const fa = require("react-icons/fa");
const { applyTheme } = require(process.env.SKILL ? process.env.SKILL + "/scripts/apply_theme.js" : "./apply_theme.js");

const SHOTS = process.env.SHOTS || path.join(__dirname, "shots");
const OUT = process.argv[2] || path.join(__dirname, "Namma-Matrix-Review.pptx");

const HEX = {
  ink: "0E1420", cream: "F4F1EA", card: "FFFDF8", line: "DCD6C8", amber: "F2A541",
  amberDk: "9A5A00", gray: "4A5565", muted: "6B7280", navy2: "1B2333", green: "2F7D4F", red: "B23A3A",
};
const THEME = {
  name: "Namma Matrix",
  headFontFace: "Arial",
  bodyFontFace: "Calibri",
  colors: {
    dk1: HEX.ink, lt1: "FFFFFF", dk2: HEX.gray, lt2: HEX.cream,
    accent1: HEX.amber, accent2: HEX.amberDk, accent3: HEX.navy2, accent4: HEX.green,
    accent5: HEX.red, accent6: HEX.line, hlink: HEX.amberDk, folHlink: HEX.gray,
  },
};

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.333 x 7.5
pres.title = "Namma Matrix";
pres.author = "Namma Matrix team";
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;
const W = 13.333, H = 7.5, MX = 0.6;

// ---------- layouts ----------
const kicker = (color) => ({ placeholder: { options: { name: "kicker", type: "body", x: MX, y: 0.45, w: 9, h: 0.3,
  fontSize: 11, bold: true, color, charSpacing: 2, margin: 0 }, text: "" } });
const titlePh = (color) => ({ placeholder: { options: { name: "title", type: "title", x: MX, y: 0.75, w: W - 2 * MX, h: 0.8,
  fontSize: 30, bold: true, color, fontFace: "Arial", margin: 0, valign: "top", align: "left" }, text: "" } });
pres.defineSlideMaster({
  title: "CONTENT_LIGHT", background: { color: C.background2 },
  objects: [kicker(C.accent2), titlePh(C.text1),
    { text: { text: "Namma Matrix", options: { x: MX, y: H - 0.45, w: 3, h: 0.25, fontSize: 10, color: C.text2, margin: 0 } } }],
  slideNumber: { x: W - MX - 0.6, y: H - 0.45, w: 0.6, h: 0.25, fontSize: 10, color: C.text2, align: "right" },
});
pres.defineSlideMaster({
  title: "CONTENT_DARK", background: { color: C.text1 },
  objects: [kicker(C.accent1), titlePh(C.background1),
    { text: { text: "Namma Matrix", options: { x: MX, y: H - 0.45, w: 3, h: 0.25, fontSize: 10, color: "A9B4C2", margin: 0 } } }],
  slideNumber: { x: W - MX - 0.6, y: H - 0.45, w: 0.6, h: 0.25, fontSize: 10, color: "A9B4C2", align: "right" },
});
pres.defineSlideMaster({ title: "COVER_DARK", background: { color: C.text1 }, objects: [] });

// ---------- helpers ----------
async function icon(Comp, color, size = 256) {
  const svg = RDS.renderToStaticMarkup(React.createElement(Comp, { color: "#" + color, size: String(size) }));
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return "image/png;base64," + buf.toString("base64");
}
function shot(name, fallback) {
  for (const n of [name, fallback]) if (n && fs.existsSync(path.join(SHOTS, n))) return path.join(SHOTS, n);
  return null;
}
async function addShot(slide, file, x, y, w, h, opts = {}) {
  if (!file) {
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: C.background1 }, line: { color: HEX.line }, rectRadius: 0.08 });
    slide.addText("Screenshot", { x, y, w, h, align: "center", valign: "middle", color: C.text2, isTextBox: true });
    return;
  }
  const m = await sharp(file).metadata();
  const r = m.width / m.height;
  let iw = w, ih = w / r;
  if (ih > h) { ih = h; iw = h * r; }
  const ix = opts.alignLeft ? x : x + (w - iw) / 2, iy = opts.alignTop ? y : y + (h - ih) / 2;
  slide.addShape(pres.shapes.RECTANGLE, { x: ix - 0.04, y: iy - 0.04, w: iw + 0.08, h: ih + 0.08, fill: { color: HEX.line },
    line: { color: HEX.line }, shadow: { type: "outer", color: "000000", opacity: 0.25, blur: 8, offset: 3, angle: 90 } });
  slide.addImage({ path: file, x: ix, y: iy, w: iw, h: ih, altText: opts.alt || path.basename(file) });
  return { x: ix, y: iy, w: iw, h: ih };
}
function card(slide, x, y, w, h, fill = C.background1, line = HEX.line) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: line, width: 0.75 }, rectRadius: 0.1 });
}
function text(slide, t, o) { slide.addText(t, { isTextBox: true, margin: 0, fontSize: 14, color: C.text1, valign: "top", ...o }); }
function head(slide, master, k, t) {
  const s = pres.addSlide({ masterName: master, sectionTitle: slide });
  s.addText(k, { placeholder: "kicker" });
  s.addText(t, { placeholder: "title" });
  return s;
}
async function iconCircle(slide, Comp, x, y, d, bg, fg) {
  slide.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: bg }, line: { color: bg } });
  slide.addImage({ data: await icon(Comp, fg), x: x + d * 0.25, y: y + d * 0.25, w: d * 0.5, h: d * 0.5, altText: "" });
}

(async () => {
  // ===== 1. Cover =====
  pres.addSection({ title: "Intro" });
  let s = pres.addSlide({ masterName: "COVER_DARK", sectionTitle: "Intro" });
  text(s, "MINI PROJECT · DEPARTMENT OF CSE · PROJECT REVIEW", { x: MX, y: 0.7, w: 6, h: 0.3, fontSize: 11, bold: true, color: C.accent1, charSpacing: 2 });
  text(s, "Namma Matrix", { x: MX, y: 1.9, w: 5.6, h: 1.0, fontSize: 48, bold: true, color: C.background1, fontFace: "Arial" });
  text(s, "A living, AI-simulated Bengaluru with God Mode", { x: MX, y: 3.0, w: 5.4, h: 0.9, fontSize: 20, color: "D7DCE3" });
  text(s, "Type one sentence. Watch the city and its people react.", { x: MX, y: 3.95, w: 5.4, h: 0.5, fontSize: 15, italic: true, color: C.accent1 });
  text(s, "Navkis College of Engineering, Bangalore", { x: MX, y: 5.9, w: 5.6, h: 0.3, fontSize: 13, color: "D7DCE3" });
  text(s, "Team: [Team members] · Guide: [Project guide]", { x: MX, y: 6.25, w: 5.6, h: 0.3, fontSize: 13, color: "A9B4C2" });
  await addShot(s, shot("01-dashboard-map.png", "speech-bubbles.png"), 6.6, 0.9, 6.15, 5.7, { alt: "Namma Matrix dashboard: Bengaluru wards with citizens' speech bubbles" });
  s.addNotes("Open with the hook: every person on this map thinks they are living their life in Bengaluru. None of them are real. This review shows the working system: the world, the AI citizens, God Mode and live results.");

  // ===== 2. Problem and idea =====
  s = head("Intro", "CONTENT_LIGHT", "THE PROBLEM", "Cities make big decisions with no way to rehearse them");
  const probs = [
    [fa.FaBuilding, "New MNCs", "Rents spike nearby. Who moves out, who gets hired?"],
    [fa.FaPercent, "A tax change", "Which companies stay, and what happens to jobs?"],
    [fa.FaSubway, "A metro line", "Who switches, whose commute improves, which areas grow?"],
  ];
  for (let i = 0; i < 3; i++) {
    const y = 1.9 + i * 1.32;
    card(s, MX, y, 6.0, 1.12);
    await iconCircle(s, probs[i][0], MX + 0.25, y + 0.26, 0.6, C.accent1, HEX.ink);
    text(s, probs[i][1], { x: MX + 1.1, y: y + 0.18, w: 4.7, h: 0.35, fontSize: 17, bold: true });
    text(s, probs[i][2], { x: MX + 1.1, y: y + 0.55, w: 4.7, h: 0.45, fontSize: 14, color: C.text2 });
  }
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 7.1, y: 1.9, w: 5.63, h: 3.76, fill: { color: C.text1 }, line: { color: C.text1 }, rectRadius: 0.12 });
  text(s, "OUR IDEA", { x: 7.5, y: 2.2, w: 4.8, h: 0.3, fontSize: 11, bold: true, color: C.accent1, charSpacing: 2 });
  text(s, "Spreadsheets model numbers. They can't show how people react.", { x: 7.5, y: 2.6, w: 4.9, h: 0.9, fontSize: 18, bold: true, color: C.background1 });
  text(s, "Namma Matrix puts both together: simple rules for the city's numbers, and AI citizens who notice, think, talk and act.", { x: 7.5, y: 3.6, w: 4.9, h: 1.0, fontSize: 15, color: "D7DCE3" });
  text(s, "“Three MNCs open in Whitefield but govt taxes them heavily”", { x: 7.5, y: 4.75, w: 4.9, h: 0.7, fontSize: 14, italic: true, color: C.accent1 });
  text(s, "Every policy ripples through jobs, rent, migration and mood, and it hits different people differently.", { x: MX, y: 6.0, w: 12, h: 0.4, fontSize: 14, color: C.text2 });
  s.addNotes("Every policy ripples through jobs, rent, migration and public mood. A techie, a delivery rider and a darshini owner feel the same change in different ways. There is no cheap way to rehearse that before rolling a decision out.");

  // ===== 2b. Literature survey =====
  s = head("Intro", "CONTENT_LIGHT", "LITERATURE SURVEY", "What exists, and where Namma Matrix fits");
  const lit = [
    ["Work", "What it did", "How Namma Matrix differs"],
    ["Generative Agents, Stanford (Park et al., 2023)", "25 LLM agents with memory, reflection and planning in a fictional town (“Smallville”)", "Real Bengaluru wards with economic rules; policy-style changes typed in plain English"],
    ["AgentSociety, Tsinghua (2025)", "Thousands of LLM agents simulating society: polarisation, policies, disasters", "Small and cheap: runs on a laptop or a free API tier; preview before any change"],
    ["OASIS, CAMEL-AI (2024)", "Up to a million agents simulating social media like X and Reddit", "Models a city's jobs, rent and migration, not only a social feed"],
    ["Project Sid, Altera (2024)", "1,000+ agents in Minecraft forming economies and culture", "Real geography and demographics instead of a game world"],
    ["Bounded confidence, Deffuant et al. (2000)", "Opinion model: people only move towards views that are close to their own", "Used for how citizens' opinions spread between friends"],
    ["WorldBox and city builders", "Scripted god-mode sandboxes", "Citizens reason and remember; commands are free-form"],
  ];
  s.addTable(lit.map((r, i) => r.map((c, j) => i === 0 ? { text: c, options: { bold: true, color: "FFFFFF", fill: { color: HEX.ink } } }
      : { text: c, options: { bold: j === 0, color: j === 2 ? HEX.amberDk : HEX.ink, fill: { color: i % 2 ? "FFFFFF" : "F8F6F0" } } })),
    { x: MX, y: 1.75, w: W - 2 * MX, colW: [3.3, 4.4, 4.43], rowH: [0.45, 0.68, 0.68, 0.6, 0.6, 0.68, 0.6], fontSize: 13, fontFace: "Calibri", valign: "middle",
      border: { type: "solid", color: HEX.line, pt: 0.75 }, margin: 0.08 });
  text(s, "LLM agent societies exist. Our edge: a real city, free-form God Mode with a safety preview, and a budget a student team can run.", { x: MX, y: 6.4, w: 12, h: 0.4, fontSize: 13, italic: true, color: C.text2 });
  s.addNotes("Expect the panel to ask whether this is just Smallville. Answer: Smallville had 25 agents in a fictional town with no economy. AgentSociety and OASIS are large research systems. Namma Matrix is a small, explainable simulation of real Bengaluru wards where anyone can type a change and see a checked preview before it applies.");

  // ===== 3. What we built =====
  s = head("Intro", "CONTENT_LIGHT", "WHAT WE BUILT", "A working simulation, running end to end");
  const stats = [["3", "Bengaluru wards", "Whitefield, Jayanagar, Yelahanka"], ["20", "AI citizens", "Each with a persona, memory and mood"],
    ["1", "sentence", "is all God Mode needs to change the city"], ["~$0.001", "per tick", "on Groq; quiet ticks cost nothing"]];
  for (let i = 0; i < 4; i++) {
    const x = MX + i * 3.08;
    card(s, x, 1.9, 2.86, 2.3);
    text(s, stats[i][0], { x: x + 0.3, y: 2.1, w: 2.4, h: 0.9, fontSize: i === 3 ? 36 : 48, bold: true, color: C.accent2, fontFace: "Arial", valign: "bottom" });
    text(s, stats[i][1], { x: x + 0.3, y: 3.05, w: 2.4, h: 0.35, fontSize: 16, bold: true });
    text(s, stats[i][2], { x: x + 0.3, y: 3.42, w: 2.4, h: 0.65, fontSize: 13, color: C.text2 });
  }
  text(s, "Working today", { x: MX, y: 4.55, w: 6, h: 0.35, fontSize: 17, bold: true });
  const done = ["World engine with deterministic tick rules", "Event-driven AI citizens with memories and opinions", "God Mode: plain English → preview → apply",
    "Live React dashboard: map, speech bubbles, feed, inspector", "REST API + WebSocket, snapshots save and load", "Runs on Groq (cloud), Ollama (laptop) or offline"];
  const col = (arr) => arr.map((t, i) => ({ text: t, options: { bullet: { code: "2713" }, breakLine: i < arr.length - 1, paraSpaceAfter: 6 } }));
  text(s, col(done.slice(0, 3)), { x: MX, y: 5.0, w: 6.0, h: 1.4, fontSize: 14 });
  text(s, col(done.slice(3)), { x: MX + 6.3, y: 5.0, w: 6.0, h: 1.4, fontSize: 14 });
  s.addNotes("Status for the review: everything on this slide is built and was run live on our Mac today. Numbers on later slides come from those runs.");

  // ===== 4. Architecture =====
  pres.addSection({ title: "How it works" });
  s = head("How it works", "CONTENT_DARK", "SYSTEM ARCHITECTURE", "One sentence in, a whole city reacts");
  const box = (x, y, w, h, t1, t2, hi) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: hi ? "3A2A10" : HEX.navy2 }, line: { color: hi ? HEX.amber : "3A4558", width: 1 }, rectRadius: 0.1 });
    text(s, t1, { x: x + 0.2, y: y + 0.15, w: w - 0.4, h: 0.35, fontSize: 16, bold: true, color: hi ? C.accent1 : C.background1 });
    text(s, t2, { x: x + 0.2, y: y + 0.52, w: w - 0.4, h: h - 0.6, fontSize: 12.5, color: "C9D1DC" });
  };
  const arrow = (x1, y1, x2, y2, label, lx, ly) => {
    s.addShape(pres.shapes.LINE, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.001, h: Math.abs(y2 - y1) || 0.001,
      flipH: x2 < x1, flipV: y2 < y1, line: { color: HEX.amber, width: 1.5, endArrowType: "triangle" } });
    if (label) text(s, label, { x: lx, y: ly, w: 1.6, h: 0.25, fontSize: 11, color: C.accent1, align: "center" });
  };
  box(MX, 2.0, 2.7, 1.3, "God Mode", "You type a change in plain English");
  box(4.0, 2.0, 2.9, 1.3, "Parser + checks", "gpt-oss-120b → validated list of changes");
  box(7.6, 2.0, 2.3, 1.3, "Preview", "Before → after for each change");
  box(10.5, 2.0, 2.23, 1.3, "World engine", "Ward numbers + tick rules (no AI)", true);
  box(10.5, 4.3, 2.23, 1.6, "Citizens", "gpt-oss-20b, think only when something changes", true);
  box(5.6, 4.3, 3.6, 1.6, "FastAPI server", "REST endpoints, snapshots, WebSocket stream of every tick");
  box(MX, 4.3, 3.7, 1.6, "React dashboard", "Map + mood layers, speech bubbles, feed, citizen inspector");
  arrow(3.3, 2.65, 4.0, 2.65); arrow(6.9, 2.65, 7.6, 2.65); arrow(9.9, 2.65, 10.5, 2.65, "apply", 9.4, 2.3);
  arrow(11.3, 3.3, 11.3, 4.3); arrow(12.0, 4.3, 12.0, 3.3);
  text(s, "news, changes", { x: 9.55, y: 3.68, w: 1.65, h: 0.25, fontSize: 11, color: C.accent1, align: "right" });
  text(s, "actions", { x: 12.1, y: 3.68, w: 0.7, h: 0.25, fontSize: 11, color: C.accent1 });
  arrow(10.5, 5.1, 9.2, 5.1); arrow(5.6, 5.1, 4.3, 5.1, "live ticks", 4.2, 4.75);
  text(s, "Citizens' actions feed back into the world: moving ward changes population, complaints and posts reach the feed.", { x: MX, y: 6.3, w: 12, h: 0.4, fontSize: 13, color: "A9B4C2" });
  s.addNotes("A God Mode command is parsed by the bigger model into structured changes, checked, previewed and only then applied. The world engine updates ward numbers with fixed rules. Citizens whose ward changed think with the smaller model and act, and their actions change the world again. Every tick streams live to the dashboard.");

  // ===== 4b. Architecture explained =====
  s = head("How it works", "CONTENT_LIGHT", "ARCHITECTURE, STEP BY STEP", "Following one command through the system");
  const flow = [
    ["God Mode", "You type a change in plain English, e.g. “Namma Metro opens a new line to Yelahanka”."],
    ["Parser + checks", "The big model (gpt-oss-120b) turns it into exact changes, e.g. Yelahanka traffic ×0.8. Unknown wards or fields and extreme values are rejected."],
    ["Preview", "You see before → after for every number. Nothing changes until you press apply."],
    ["World engine", "Applies the changes. Every tick its fixed rules update rent, prices, migration, traffic and pollution. No AI here."],
    ["News, changes → citizens", "Only citizens whose ward changed noticeably, or who heard the news, are woken up to think."],
    ["Citizens", "The small model (gpt-oss-20b) gives each one a thought, a mood change and an action, based on their persona and memories."],
    ["Actions → world", "Their choices feed back: moving ward shifts population, complaints and posts reach the feed. That loop drives the next tick."],
    ["FastAPI server → dashboard", "The server sends each tick live over a WebSocket; the React dashboard shows the map, speech bubbles, feed and citizen details."],
  ];
  for (let i = 0; i < flow.length; i++) {
    const colx = i < 4 ? MX : 6.78, y = 1.8 + (i % 4) * 1.18;
    card(s, colx, y, 5.95, 1.02);
    s.addShape(pres.shapes.OVAL, { x: colx + 0.22, y: y + 0.24, w: 0.52, h: 0.52, fill: { color: C.accent1 }, line: { color: HEX.amber } });
    text(s, String(i + 1), { x: colx + 0.22, y: y + 0.24, w: 0.52, h: 0.52, align: "center", valign: "middle", bold: true, fontSize: 15 });
    text(s, flow[i][0], { x: colx + 0.95, y: y + 0.1, w: 4.8, h: 0.3, fontSize: 14.5, bold: true });
    text(s, flow[i][1], { x: colx + 0.95, y: y + 0.4, w: 4.85, h: 0.58, fontSize: 11.5, color: C.text2 });
  }
  text(s, "Two models by design: one careful parse per command, many quick citizen replies per tick.", { x: MX, y: 6.55, w: 12, h: 0.35, fontSize: 13, italic: true, color: C.text2 });
  s.addNotes("Walk the diagram in order. Steps 1 to 3 happen once per God Mode command. Steps 4 to 8 happen every tick. The key loop is 5-6-7: the world changes, affected citizens think, and their actions change the world again.");

  // ===== 5. The world =====
  s = head("How it works", "CONTENT_LIGHT", "THE WORLD", "Simple, explainable rules move the city every tick");
  const wards = [["Whitefield", "IT hub", "135", "1,20,000", "2.8 lakh"], ["Jayanagar", "Old residential core", "120", "15,000", "1.8 lakh"], ["Yelahanka", "Growing outskirts", "82", "20,000", "3.0 lakh"]];
  for (let i = 0; i < 3; i++) {
    const y = 1.85 + i * 1.45;
    card(s, MX, y, 4.9, 1.28);
    text(s, wards[i][0], { x: MX + 0.25, y: y + 0.15, w: 2.5, h: 0.35, fontSize: 17, bold: true });
    text(s, wards[i][1], { x: MX + 0.25, y: y + 0.5, w: 2.4, h: 0.3, fontSize: 12.5, color: C.text2 });
    text(s, [{ text: "Rent index ", options: { color: C.text2 } }, { text: wards[i][2], options: { bold: true, breakLine: true } },
      { text: "IT jobs ", options: { color: C.text2 } }, { text: wards[i][3], options: { bold: true, breakLine: true } },
      { text: "People ", options: { color: C.text2 } }, { text: wards[i][4], options: { bold: true } }], { x: MX + 2.7, y: y + 0.15, w: 2.1, h: 1.0, fontSize: 12.5 });
  }
  text(s, "Each ward also tracks prices, other jobs, traffic, pollution and mood. Seed values are placeholders until survey data arrives.", { x: MX, y: 6.25, w: 4.9, h: 0.6, fontSize: 11, color: C.text2 });
  const chain = [["More jobs per person", fa.FaBriefcase], ["Rent rises", fa.FaHome], ["Prices rise", fa.FaShoppingBasket], ["Affordability falls", fa.FaWallet], ["People move to cheaper wards", fa.FaPeopleArrows]];
  const cx = 6.0;
  for (let i = 0; i < chain.length; i++) {
    const y = 1.85 + i * 0.86;
    await iconCircle(s, chain[i][1], cx, y, 0.6, C.accent1, HEX.ink);
    text(s, chain[i][0], { x: cx + 0.8, y: y + 0.12, w: 3.2, h: 0.4, fontSize: 15, bold: true });
    if (i < chain.length - 1) s.addShape(pres.shapes.LINE, { x: cx + 0.3, y: y + 0.6, w: 0.001, h: 0.26, line: { color: HEX.amberDk, width: 1.5, endArrowType: "triangle" } });
  }
  card(s, 10.2, 1.85, 2.53, 2.1, C.text1, C.text1);
  text(s, "AFFORDABILITY", { x: 10.4, y: 2.05, w: 2.2, h: 0.3, fontSize: 10, bold: true, color: C.accent1, charSpacing: 2 });
  text(s, "10000 ÷ (rent × prices)", { x: 10.4, y: 2.45, w: 2.2, h: 0.7, fontSize: 16, bold: true, color: C.background1 });
  text(s, "1.0 = city average", { x: 10.4, y: 3.3, w: 2.2, h: 0.3, fontSize: 12, color: "A9B4C2" });
  card(s, 10.2, 4.15, 2.53, 1.75);
  text(s, "Also each tick", { x: 10.4, y: 4.3, w: 2.2, h: 0.3, fontSize: 13, bold: true });
  text(s, "Jobs → traffic\nTraffic → pollution\nRent moves 40% of the way to its new level", { x: 10.4, y: 4.65, w: 2.2, h: 1.2, fontSize: 12, color: C.text2 });
  s.addNotes("No AI here on purpose: the world rules are deterministic, so results are explainable and repeatable. Rent responds to jobs per person compared with where the ward started, so a fresh world is stable and only moves when something changes.");

  // ===== 6. Citizens =====
  s = head("How it works", "CONTENT_LIGHT", "INSIDE THE CITIZENS", "Each citizen thinks only when something touches their life");
  const steps = [["Notice", "Their ward moved ≥ 1.5% or news reached them", fa.FaEye], ["Recall", "Persona + last 8 of 15 memories + ward numbers", fa.FaBrain],
    ["Think", "The AI answers in a fixed JSON format", fa.FaCommentDots], ["Check", "Bad answer → one retry, then safely 'stay'", fa.FaShieldAlt],
    ["Act", "Stay, move ward, change job, complain, celebrate, post", fa.FaWalking]];
  for (let i = 0; i < 5; i++) {
    const x = MX + i * 2.48;
    card(s, x, 1.85, 2.28, 2.2);
    await iconCircle(s, steps[i][2], x + 0.25, 2.05, 0.6, C.accent1, HEX.ink);
    text(s, `${i + 1}. ${steps[i][0]}`, { x: x + 0.25, y: 2.8, w: 1.9, h: 0.35, fontSize: 16, bold: true });
    text(s, steps[i][1], { x: x + 0.25, y: 3.17, w: 1.9, h: 0.8, fontSize: 12.5, color: C.text2 });
  }
  card(s, MX, 4.35, 6.4, 2.25, C.text1, C.text1);
  text(s, "WHAT THE AI MUST RETURN", { x: MX + 0.3, y: 4.5, w: 5, h: 0.3, fontSize: 10, bold: true, color: C.accent1, charSpacing: 2 });
  text(s, '{ "thought": "New MNCs mean more gigs, but rent\'s\n    climbing faster than my salary.",\n  "mood_delta": 0.1,  "action": "stay",\n  "target_ward": null,  "post": null }',
    { x: MX + 0.3, y: 4.88, w: 5.9, h: 1.6, fontSize: 13, color: "E6E9EE", fontFace: "Courier New" });
  text(s, "Why event-driven?", { x: 7.35, y: 4.4, w: 5.3, h: 0.35, fontSize: 17, bold: true });
  text(s, [{ text: "Only 7 of 20 citizens needed to think per tick in our runs, so calls and cost drop by about two thirds.", options: { bullet: true, breakLine: true, paraSpaceAfter: 6 } },
    { text: "A quiet tick costs nothing at all.", options: { bullet: true, breakLine: true, paraSpaceAfter: 6 } },
    { text: "Prompts forbid stereotyping by caste, religion or community.", options: { bullet: true } }], { x: 7.35, y: 4.85, w: 5.4, h: 1.75, fontSize: 14 });
  s.addNotes("Each citizen has a persona: name, age, job, income, ward, language, family and values. They keep the last 15 memories, opinions, a mood from -1 to +1 and a current thought. Their decision is validated before it touches the world; moving ward really moves population.");

  // ===== 7. God Mode =====
  s = head("How it works", "CONTENT_LIGHT", "GOD MODE", "Plain English in, checked changes out");
  await addShot(s, shot("02-godmode-preview.png", "speech-bubbles.png"), MX, 1.8, 6.7, 4.95, { alt: "God Mode tab showing a command and its preview", alignLeft: true });
  const gm = [["1", "Type a command", "“Namma Metro opens a new line to Yelahanka”"], ["2", "The big model proposes changes", "Yelahanka traffic ×0.8, IT jobs ×1.05"],
    ["3", "Safety checks", "Known wards and fields only, ×0.3 to ×3, max 20 changes"], ["4", "Preview, then apply", "Before → after for every number"],
    ["5", "Citizens hear the news", "They react on the next tick"]];
  for (let i = 0; i < 5; i++) {
    const y = 1.85 + i * 0.98;
    s.addShape(pres.shapes.OVAL, { x: 7.65, y, w: 0.5, h: 0.5, fill: { color: C.accent1 }, line: { color: HEX.amber } });
    text(s, gm[i][0], { x: 7.65, y, w: 0.5, h: 0.5, align: "center", valign: "middle", bold: true, fontSize: 15 });
    text(s, gm[i][1], { x: 8.35, y: y - 0.02, w: 4.4, h: 0.33, fontSize: 15, bold: true });
    text(s, gm[i][2], { x: 8.35, y: y + 0.32, w: 4.4, h: 0.5, fontSize: 12.5, color: C.text2 });
  }
  s.addNotes("The parser uses the larger model because accuracy matters and there are few calls. A direct change such as a metro line also moves the ward's baseline, so the tick rules don't pull it straight back.");

  // ===== 8. Dashboard =====
  pres.addSection({ title: "Results" });
  s = head("Results", "CONTENT_DARK", "THE DASHBOARD", "Watch the city live, then open any citizen's mind");
  const d1 = shot("03-after-apply-feed.png", "speech-bubbles.png");
  const d2 = shot("04-citizen-inspector.png", "dashboard-citizen-inspector.png");
  await addShot(s, d1, MX, 1.75, 5.95, 4.45, { alt: "Dashboard after a God Mode command" });
  await addShot(s, d2, 6.78, 1.75, 5.95, 4.45, { alt: "Citizen inspector showing thoughts and memories" });
  text(s, "Ward map with mood, rent, population and traffic layers; speech bubbles; live feed", { x: MX, y: 6.35, w: 5.95, h: 0.5, fontSize: 12.5, color: "C9D1DC", align: "center" });
  text(s, "Citizen inspector: persona, current thought, memory stream, opinions", { x: 6.78, y: 6.35, w: 5.95, h: 0.5, fontSize: 12.5, color: "C9D1DC", align: "center" });
  s.addNotes("Live demo order: open the dashboard, press Play, type a God Mode command, Preview, Apply, then open one citizen's thoughts and memories.");

  // ===== 9. Result: MNC scenario =====
  s = head("Results", "CONTENT_LIGHT", "SCENARIO RESULT", "“3 MNCs in Whitefield”: jobs up, rent climbs, mood falls");
  s.addChart(pres.charts.BAR, [{ name: "Whitefield rent index", labels: ["Start", "Tick 1", "Tick 2", "Tick 3"], values: [135, 146.1, 152.8, 157.0] }], {
    x: MX, y: 1.8, w: 7.2, h: 4.8, barDir: "col", chartColors: [HEX.amber], showValue: true, dataLabelPosition: "outEnd", dataLabelFormatCode: "0",
    dataLabelColor: HEX.ink, dataLabelFontSize: 13, dataLabelFontFace: "+mn-lt", showTitle: true, title: "Whitefield rent index (city average = 100)",
    titleFontSize: 14, titleColor: HEX.ink, titleFontFace: "+mn-lt", catAxisLabelColor: HEX.gray, valAxisLabelColor: HEX.gray,
    catAxisLabelFontFace: "+mn-lt", valAxisLabelFontFace: "+mn-lt", catAxisLabelFontSize: 12, valAxisLabelFontSize: 11,
    valAxisMinVal: 0, valAxisMaxVal: 180, valGridLine: { color: HEX.line, size: 0.5 }, catGridLine: { style: "none" }, showLegend: false, barGapWidthPct: 60,
  });
  const res = [["+50%", "Whitefield IT jobs", "1,20,000 → 1,80,000"], ["+16%", "Rent in 3 ticks", "135 → 157, rising more slowly each tick"],
    ["−0.06", "Whitefield mood", "−0.11 → −0.17; other wards unchanged"]];
  for (let i = 0; i < 3; i++) {
    const y = 1.85 + i * 1.6;
    card(s, 8.2, y, 4.53, 1.4);
    text(s, res[i][0], { x: 8.45, y: y + 0.15, w: 1.9, h: 0.75, fontSize: 32, bold: true, color: C.accent2, fontFace: "Arial" });
    text(s, res[i][1], { x: 10.3, y: y + 0.2, w: 2.3, h: 0.35, fontSize: 14, bold: true });
    text(s, res[i][2], { x: 10.3, y: y + 0.58, w: 2.3, h: 0.7, fontSize: 12, color: C.text2 });
  }
  s.addNotes("Real run on Groq, today. God Mode turned the sentence into Whitefield IT jobs x1.5. The rules then raised rent 8.2%, 4.6% and 2.7% over three ticks, traffic and prices rose, and only Whitefield's citizens reacted. Note: the heavy tax part had no separate change; that is a known limitation.");

  // ===== 10. Different people =====
  s = head("Results", "CONTENT_LIGHT", "SAME EVENT, DIFFERENT PEOPLE", "One change, many reactions, each in their own words");
  const quotes = [["Manjunath N.", "Software engineer", "+0.26", "New MNCs mean more gigs, but rent's climbing faster than my salary."],
    ["Rahul M.", "Delivery rider", "−0.34", "Rent's up, traffic worse, but still got gigs. Need to complain again to get support."],
    ["Girish E.", "Darshini owner", "+0.19", "Rent and traffic up again, but customers keep coming. I'll keep the darshini running smoothly."],
    ["Priya H.", "IT project manager", "−0.13", "The rent hike is squeezing my budget, but the new jobs keep the future looking good for my kid's education."]];
  for (let i = 0; i < 4; i++) {
    const x = MX + (i % 2) * 6.17, y = 1.85 + Math.floor(i / 2) * 2.4;
    card(s, x, y, 5.95, 2.15);
    const pos = quotes[i][2].startsWith("+");
    text(s, "“" + quotes[i][3] + "”", { x: x + 0.3, y: y + 0.25, w: 5.35, h: 1.15, fontSize: 16, italic: true });
    text(s, [{ text: quotes[i][0], options: { bold: true } }, { text: "  ·  " + quotes[i][1], options: { color: C.text2 } }], { x: x + 0.3, y: y + 1.55, w: 3.9, h: 0.35, fontSize: 13 });
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: x + 4.35, y: y + 1.5, w: 1.3, h: 0.42, fill: { color: pos ? "E3F1E8" : "F7E1E1" }, line: { color: pos ? "E3F1E8" : "F7E1E1" }, rectRadius: 0.2 });
    text(s, "mood " + quotes[i][2], { x: x + 4.35, y: y + 1.5, w: 1.3, h: 0.42, fontSize: 12, bold: true, align: "center", valign: "middle", color: pos ? C.accent4 : C.accent5 });
  }
  s.addNotes("These are unedited thoughts from today's Groq runs after the same God Mode command. The techie sees opportunity, the delivery rider complains, the darshini owner sees customers. Nobody told them how to feel; it comes from their persona and memories.");

  // ===== 11. Model comparison =====
  s = head("Results", "CONTENT_LIGHT", "CLOUD VS LAPTOP", "Bigger model: faster ticks, smarter God Mode");
  const rows = [["", "Groq cloud (gpt-oss)", "Laptop: Ollama llama3.1 8B"], ["Time per tick", "2–21 s (free tier)", "45–50 s"], ["God Mode reply", "1.0 s", "8.5 s"],
    ["Cost", "~$0.001 per tick", "Free"], ["God Mode accuracy", "Right: IT jobs ×1.5", "Wrong way: IT jobs ×0.8"], ["Failed citizen calls", "0 of 22 (after rate-limit fix)", "0 of 22"]];
  const hdr = (t) => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: HEX.ink } } });
  s.addTable(rows.map((r, i) => i === 0 ? r.map(hdr) : r.map((c, j) => ({ text: c, options: { bold: j === 0, color: (i === 4 && j === 2) ? HEX.red : (i === 4 && j === 1) ? HEX.green : HEX.ink, fill: { color: i % 2 ? "FFFFFF" : "F8F6F0" } } }))),
    { x: MX, y: 1.85, w: 8.0, colW: [2.4, 2.9, 2.7], rowH: 0.62, fontSize: 14, fontFace: "Calibri", valign: "middle", border: { type: "solid", color: HEX.line, pt: 0.75 }, margin: 0.1 });
  card(s, 9.0, 1.85, 3.73, 3.72, C.text1, C.text1);
  await iconCircle(s, fa.FaLightbulb, 9.3, 2.1, 0.6, C.accent1, HEX.ink);
  text(s, "Takeaway", { x: 9.3, y: 2.85, w: 3.2, h: 0.35, fontSize: 17, bold: true, color: C.background1 });
  text(s, "Citizens need many quick replies, so a small model is fine. God Mode needs careful reasoning, so it gets the big one.", { x: 9.3, y: 3.3, w: 3.2, h: 2.0, fontSize: 14, color: "D7DCE3" });
  text(s, "Measured on a MacBook Air M4 and Groq's free tier, 7 December 2026. One setting switches between them.", { x: MX, y: 5.75, w: 8, h: 0.5, fontSize: 12, color: C.text2 });
  s.addNotes("Both runs used the same demo script. The local 8B model is free but slow, and it turned 'three MNCs open' into a 20% job cut. Groq's larger parser got the direction right. Free-tier rate limits caused 2 failed calls until we lowered parallel calls to 2 and added retries.");

  // ===== 12. Tech + safety =====
  pres.addSection({ title: "Wrap-up" });
  s = head("Wrap-up", "CONTENT_LIGHT", "TECH STACK AND SAFETY", "Built small, checked at every step");
  const stack = [[fa.FaPython, "Python, FastAPI, Pydantic", "Simulation, REST API, strict JSON validation"], [fa.FaPlug, "WebSocket", "Streams every tick to the dashboard"],
    [fa.FaReact, "React, Vite, MapLibre", "Map, layers, feed, inspector"], [fa.FaRobot, "Groq or Ollama", "gpt-oss-20b / 120b, or llama3.1 8B locally"]];
  for (let i = 0; i < 4; i++) {
    const y = 1.85 + i * 1.05;
    await iconCircle(s, stack[i][0], MX, y, 0.6, C.text1, HEX.amber);
    text(s, stack[i][1], { x: MX + 0.8, y: y + 0.02, w: 4.4, h: 0.33, fontSize: 15, bold: true });
    text(s, stack[i][2], { x: MX + 0.8, y: y + 0.35, w: 4.4, h: 0.35, fontSize: 12.5, color: C.text2 });
  }
  card(s, 6.1, 1.85, 6.63, 3.9);
  text(s, "Safety and reliability", { x: 6.4, y: 2.05, w: 6, h: 0.35, fontSize: 17, bold: true });
  const safe = ["Prompts forbid stereotypes by caste, religion or community", "Every AI reply is validated against a fixed format", "God Mode only touches known wards and fields, within limits",
    "Preview before anything changes in the world", "Bad replies fall back to 'stay' instead of crashing", "Rate limits retried with backoff; snapshots to replay a run"];
  text(s, safe.map((t, i) => ({ text: t, options: { bullet: { code: "2713" }, breakLine: i < safe.length - 1, paraSpaceAfter: 8 } })), { x: 6.4, y: 2.5, w: 6.1, h: 3.3, fontSize: 14 });
  text(s, "36 automated tests pass, including the API, God Mode checks and rate-limit retries.", { x: MX, y: 6.2, w: 12, h: 0.4, fontSize: 13, color: C.text2 });
  s.addNotes("Two models by design: a cheap fast one for many citizen replies, a stronger one for the few God Mode parses. Everything the AI says is validated before it can change the world.");

  // ===== 13. Limits and next =====
  if (process.env.WITH_LIMITS) {
  s = head("Wrap-up", "CONTENT_LIGHT", "HONEST LIMITS AND NEXT STEPS", "What's still placeholder, and where we go next");
  card(s, MX, 1.85, 5.95, 3.6);
  card(s, 6.78, 1.85, 5.95, 3.6, "FFF6E6", "F2D4A0");
  text(s, "Limits today", { x: MX + 0.3, y: 2.05, w: 5, h: 0.35, fontSize: 17, bold: true });
  const lim = ["Ward numbers and personas are placeholders", "Only 3 wards and 20 citizens", "God Mode can skip part of a command (the tax had no change of its own)",
    "Groq's free tier is rate-limited", "Dashboard still uses the older backend"];
  text(s, lim.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < lim.length - 1, paraSpaceAfter: 9 } })), { x: MX + 0.3, y: 2.5, w: 5.4, h: 3.6, fontSize: 14 });
  text(s, "Next steps", { x: 7.08, y: 2.05, w: 5, h: 0.35, fontSize: 17, bold: true });
  const nxt = ["Build citizens from our Bengaluru survey results", "Connect the dashboard to the new backend", "More wards with sourced data (GBA wards, Census)",
    "Charts of mood over time; compare policy A vs B", "Check a simulated reaction against a real past event"];
  text(s, nxt.map((t, i) => ({ text: t, options: { bullet: { type: "number" }, breakLine: i < nxt.length - 1, paraSpaceAfter: 9 } })), { x: 7.08, y: 2.5, w: 5.4, h: 3.6, fontSize: 14 });
  text(s, "It is a “what-if” simulator for exploring reactions, not a forecast.", { x: MX, y: 5.75, w: 12, h: 0.4, fontSize: 14, italic: true, color: C.text2 });
  s.addNotes("Say the limits before the panel does. The rules are simple and the data is placeholder; the value is in showing how different people react to the same change, and that the pipeline works end to end.");

  }

  // ===== 14. Close =====
  s = pres.addSlide({ masterName: "COVER_DARK", sectionTitle: "Wrap-up" });
  text(s, "WHY IT MATTERS", { x: MX, y: 0.7, w: 6, h: 0.3, fontSize: 11, bold: true, color: C.accent1, charSpacing: 2 });
  text(s, [{ text: "Before a city makes a decision, it can rehearse it on a " }, { text: "simulated society", options: { color: C.accent1 } }, { text: "." }],
    { x: MX, y: 2.2, w: 8.5, h: 2.0, fontSize: 36, bold: true, color: C.background1, fontFace: "Arial" });
  text(s, "Thank you · Questions?", { x: MX, y: 5.3, w: 6, h: 0.5, fontSize: 22, bold: true, color: C.background1 });
  text(s, "Team: [Team members] · Guide: [Project guide]", { x: MX, y: 5.9, w: 7, h: 0.35, fontSize: 13, color: "A9B4C2" });
  s.addNotes("Likely questions: Why not let every citizen think every tick? Cost and speed. How do you stop the AI breaking the world? Validation, limits, preview, fallback. Is it accurate? It's a what-if simulator, not a forecast. Why two models? Many cheap replies vs few careful parses.");

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})().catch((e) => { console.error(e); process.exit(1); });
