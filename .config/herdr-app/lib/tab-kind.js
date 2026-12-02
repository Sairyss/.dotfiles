// What a tab holds, the icon that says so, and each agent's colour: shared by the tab bar (mods/tab-groups), the tab
// history panel, the pane header and the agents list. Source in lib/; a mod imports its copy `./shared-tab-kind.js` (see lib/README.md).
//
// A tab is one of:
//   agent     a terminal whose program reports a status; its own program icon
//   app       a program with a key of its own (APPS below, a pane of a mod); its icon from APPS
//   terminal  anything else: a shell (terminal glyph), or a job started by herdr-run (bolt, purple)
// The own glyphs (terminal, bolt, sparkle, monitor, folder, app) are the svg files of mods/tab-groups/, drawn from
// the home folder like every other icon of the app; the program icons are `icons/<name>.svg` of the app.
//
//   const ctx = tabContext();                       // once per render: terminals and jobs
//   const it = classifyTab(tab, panes(), ctx);      // { tab, lead, job, app, kind }
//   tabIcon(it, t, { size: 14, color: t.muted });   // an element, or null
import { svg, image } from "gpui-kit";
import { terminals, spaces, panes, shared, setShared } from "herdr";
import { tone } from "./shared-theme.js";
import { listJobs } from "./shared-jobs.js";

export const OWN = "mods/tab-groups/";
const HOME = "icons/";

// Programs that get one tab per space and a key of their own. Key: the program's name (what the terminal's `app`
// label says); value: [icon, tinted]. A tinted icon is a one-colour glyph drawn in the text colour, the others are
// pictures. Add yours here, and to KEYED in bin/herdr-app-run (`prefix k` skips them).
export const APPS = {
  nvim: [`${HOME}nvim.svg`, true], vim: [`${HOME}vim.svg`, true], vi: [`${HOME}vim.svg`, true],
  emacs: [`${HOME}emacs.svg`, true], nano: [`${HOME}nano.svg`, true], helix: [`${HOME}hx.svg`, true], hx: [`${HOME}hx.svg`, true],
  btop: [`${OWN}monitor.svg`, true], htop: [`${HOME}htop.svg`, true], top: [`${OWN}monitor.svg`, true],
  bottom: [`${OWN}monitor.svg`, true], btm: [`${OWN}monitor.svg`, true],
  yazi: [`${OWN}folder.svg`, true], ranger: [`${OWN}folder.svg`, true], nnn: [`${OWN}folder.svg`, true],
  lf: [`${OWN}folder.svg`, true], broot: [`${OWN}folder.svg`, true],
  lazygit: [`${HOME}lazygit.svg`, true], lazydocker: [`${OWN}app.svg`, true], tig: [`${OWN}app.svg`, true],
  k9s: [`${OWN}app.svg`, true], gitui: [`${OWN}app.svg`, true],
  less: [`${HOME}less.svg`, true], man: [`${OWN}app.svg`, true], lnav: [`${OWN}app.svg`, true],
};

// Agents that herdr-app-run starts (its `app` label, see appOf). A new agent tab is only a wrapper shell until the
// agent reports its first status, which takes a moment: the label is there from the first instant, so the tab is an
// agent tab at once and is not moved from the terminals when the report arrives. The icon is `icons/<name>.svg`.
// Also in KEYED of bin/herdr-app-run.
export const AGENTS = new Set(["claude", "codex", "gemini", "amp", "copilot", "crush", "opencode", "pi", "cursor", "goose"]);

// The app a pane runs (a key of APPS, or "mod" for a pane of a mod), or null. herdr-app-run starts a program inside
// a wrapper shell, so the terminal's own program is only "bash": the wrapper labels the terminal `app=<name>`
// (bin/herdr-app-run). The nvim config labels its terminal `nvim` itself, which also covers an nvim started by hand.
export function appOf(p, byAddress) {
  if (p.mod) return "mod";
  const labels = byAddress.get(p.terminal)?.labels ?? {};
  if (labels.app && Object.hasOwn(APPS, labels.app)) return labels.app;
  if (labels.nvim) return "nvim";
  const key = p.program?.key, name = (p.program?.name ?? "").toLowerCase();
  return Object.hasOwn(APPS, key) ? key : Object.hasOwn(APPS, name) ? name : null;
}

// What classifyTab needs, read once: the terminals by address, and the jobs by tab (a running one wins).
export function tabContext() {
  const jobs = new Map();
  for (const j of listJobs()) if (j.tab && !jobs.has(j.tab)) jobs.set(j.tab, j); // listJobs() is sorted working first
  return { byAddress: new Map(terminals().map((x) => [x.address, x])), jobs };
}

// A tab with an agent in it is an agent tab; else one with an app in it is an app tab; the rest are terminals.
// `ps`: the panes of the app (all of them are fine, the tab's are picked here).
export function classifyTab(tab, ps, { byAddress, jobs }) {
  const mine = ps.filter((p) => p.tab === tab.id);
  const agent = mine.find((p) => p.program?.agent) ?? mine.find((p) => AGENTS.has(byAddress.get(p.terminal)?.labels?.app));
  const appPane = agent ? null : mine.find((p) => appOf(p, byAddress));
  const lead = agent ?? appPane ?? mine.find((p) => p.terminal) ?? mine[0];
  return {
    tab, lead, job: jobs.get(tab.id) ?? null, app: appPane ? appOf(appPane, byAddress) : null,
    kind: agent ? "agent" : appPane ? "app" : "terminal",
    // the agent's name while its program is still the wrapper shell
    agentName: agent && !agent.program?.agent ? byAddress.get(agent.terminal).labels.app : null,
  };
}

// A short text that changes when a tab's group or icon does. The labels classifyTab reads are not reactive (the app
// redraws a mod when panes or spaces change, not when a terminal's labels do), so a mod that shows the result polls
// this now and then and redraws when it changed. A tab made by herdr-app-run is first a plain shell for a moment.
export const kindSig = (it) => `${it.tab.id}:${it.kind}:${it.app ?? ""}:${it.agentName ?? ""}:${it.job?.src === "run" ? "j" : ""}`;

// An agent's or program's own icon from the app's table: a glyph in `color` or a picture. Null when it has none.
export function programIcon(p, size, color) {
  const prog = p?.program;
  if (!prog?.icon) return null;
  return prog.tint ? svg(prog.icon).size(size).flex_none().text_color(color) : image(prog.icon).size(size).flex_none();
}

// The icon of a classified tab. `color`: the glyph colour of a shell, an app and an agent glyph.
export function tabIcon(it, t, { size = 14, color = t.muted } = {}) {
  if (it.kind === "agent") {
    return it.agentName ? image(`${HOME}${it.agentName}.svg`).size(size).flex_none() : programIcon(it.lead, size, color);
  }
  if (it.kind === "app") {
    const [file, tinted] = APPS[it.app] ?? [`${OWN}app.svg`, true];
    return tinted ? svg(file).size(size).flex_none().text_color(color) : image(file).size(size).flex_none();
  }
  if (it.job?.src === "run") return svg(`${OWN}job.svg`).size(size).flex_none().text_color(tone(t, "purple", color));
  return svg(`${OWN}terminal.svg`).size(size).flex_none().text_color(color);
}

// ---- A colour per agent, to tell the chats apart at a glance, in every space.
// Theme tokens, as distinct as the theme allows (tokyo-night has six hues; its bright ansi colours repeat them).
// Red is last: it is also the colour of a blocked agent.
const AGENT_HUES = ["ansi4", "ansi3", "ansi5", "ansi2", "ansi6", "ansi1"];
// The one place that decides who gets which colour: syncAgentColors(), called by the tab bar (mods/tab-groups) only, so
// two mods never assign against each other. Every mod that shows an agent reads it with agentColorOfTab().
const AGENT_COLORS_KEY = "tab-groups.agent-colors";
const agentColor = (t, slot) => (slot === undefined || slot === null ? null : t[AGENT_HUES[slot % AGENT_HUES.length]]);

// The ids of the agent tabs of every space.
export function agentTabIds() {
  const ps = panes(), ctx = tabContext(), ids = [];
  for (const sp of spaces()) for (const tab of sp.tabs ?? []) if (classifyTab(tab, ps, ctx).kind === "agent") ids.push(tab.id);
  return ids;
}

// { tab id: colour slot } for these agent tabs: one that had a slot keeps it for as long as it lives (the closing of
// another agent moves nothing), a new one takes the least used slot, the lowest on a tie, so colours stay apart until
// there are more agents than hues. `prev`: the map so far.
export function assignAgentSlots(ids, prev = {}) {
  const out = {}, use = new Array(AGENT_HUES.length).fill(0);
  for (const id of ids) if (Number.isInteger(prev[id])) { out[id] = prev[id]; use[prev[id] % use.length]++; }
  for (const id of ids) {
    if (id in out) continue;
    const slot = use.indexOf(Math.min(...use));
    out[id] = slot; use[slot]++;
  }
  return out;
}

// The colour (a theme colour) of the agent in this tab, or null when the tab has none (not an agent, or not assigned
// yet).
export const agentColorOfTab = (t, tabId) => agentColor(t, (shared(AGENT_COLORS_KEY) ?? {})[tabId]);

// Gives every agent tab of every space its colour and keeps it in shared state. Written only when it changes: the app
// saves shared state to disk. Call it now and then (a timer) from the one mod that owns the assignment.
export function syncAgentColors() {
  const live = new Set(spaces().flatMap((sp) => (sp.tabs ?? []).map((tab) => tab.id)));
  if (!live.size) return; // at start nothing is listed yet: that is not "no agents", the saved colours stay
  const prev = shared(AGENT_COLORS_KEY) ?? {};
  // A tab keeps its slot while it exists, even at a moment when its panes are not listed yet or it is not an agent;
  // the slots of closed tabs go.
  const kept = Object.keys(prev).filter((id) => live.has(id));
  const next = assignAgentSlots([...kept, ...agentTabIds().filter((id) => !kept.includes(id))], prev);
  const same = Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([id, n]) => prev[id] === n);
  if (!same) setShared(AGENT_COLORS_KEY, next);
}
