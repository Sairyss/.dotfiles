// bitbucket-pipelines: your last few Bitbucket pipelines in the sidebar. Read-only: click a row to open that
// pipeline in the browser. Nothing is saved, and nothing but the Bitbucket API is contacted.
//
// Everything comes from the environment (as the app sees it, else the desktop keyring, else your login shell),
// so no account, repository or secret is in this repo. In the keyring, store each value with the attribute
// Title set to the variable's name:
//   BITBUCKET_USER   account name for API calls (Atlassian account email)
//   BITBUCKET_TOKEN  an API token that may read pipelines (scopes read:pipeline:bitbucket and read:user:bitbucket).
//                    Git's SSH keys can't be used: the REST API doesn't accept them.
//   BITBUCKET_PIPELINES_TOKEN  optional, used instead of BITBUCKET_TOKEN, so another tool's token stays as it is.
//   BITBUCKET_REPO   "workspace/repo", as in the repository's Bitbucket URL. No checkout is read, so the code
//                    may live on another machine, container or VM.
//   BITBUCKET_PIPELINE_USERS  optional, comma-separated account ids or uuids whose pipelines to show; default is
//                    the user the token belongs to.
// Props (on the layout block): block, the block's id, so it grows and shrinks with its list.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, exec, run, window as appWindow } from "herdr";

const API = "https://api.bitbucket.org/2.0";
const SHOW = 3;
// Pipelines that are running, failed or successful come first: while one of them is from the last PRIORITY_MS,
// the stopped and paused ones (a manual step nobody ran, a cancelled run) are left out. With none, they are shown.
const PRIORITY_MS = 3 * 3600000;
const REFRESH = 10 * 60000; // between successful refreshes
const RETRY = 60000; // after a failure; doubles with each failure in a row
const RETRY_MAX = 30 * 60000;
const TICK = 30000; // how often to check whether a refresh is due (no network; also keeps "ago" current)
const API_TIMEOUT = 15000;
// Bitbucket ignores a creator filter on this endpoint, so the newest 100 are read and filtered here.
const LOOKBACK = 100;
const ROW = 46, HEAD = 34, IDLE_H = 28;
const NAMES = ["BITBUCKET_USER", "BITBUCKET_TOKEN", "BITBUCKET_PIPELINES_TOKEN", "BITBUCKET_REPO", "BITBUCKET_PIPELINE_USERS"];

const within = (cx, promise, ms) => Promise.race([promise, cx.sleep(ms).then(() => { throw new Error("Bitbucket took too long"); })]);
const reason = (e) => String(e?.message ?? e).slice(0, 120);
// An error that a changed environment may fix (setup or credentials): the next retry reads it again.
const setupError = (msg) => Object.assign(new Error(msg), { setup: true });

// Basic auth header without relying on btoa being there.
function basic(user, token) {
  // UTF-8 bytes via encodeURIComponent: the app's runtime has no TextEncoder.
  const b = [...encodeURIComponent(`${user}:${token}`).matchAll(/%([0-9A-F]{2})|([^%])/g)].map((m) => (m[1] ? parseInt(m[1], 16) : m[2].charCodeAt(0)));
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < b.length ? A[(n >> 6) & 63] : "=") + (i + 2 < b.length ? A[n & 63] : "=");
  }
  return `Basic ${out}`;
}

async function get(cx, auth, url) {
  const res = await within(cx, fetch(url, { headers: { Authorization: auth, Accept: "application/json" } }), API_TIMEOUT);
  if (res.status === 401) throw setupError("Bitbucket rejected the credentials");
  if (res.status === 403) {
    const need = (await res.json().catch(() => null))?.error?.detail?.required;
    throw setupError(need ? `token lacks scope ${need.join(", ")}` : "Bitbucket refused access");
  }
  if (res.status === 404) throw setupError("repository not found");
  if (!res.ok) throw new Error(`Bitbucket answered ${res.status}`);
  return JSON.parse(await within(cx, res.text(), API_TIMEOUT));
}

// SECRET_GET overrides where the script is; then PATH; then the default path (the app may not have the shell's PATH).
const SECRET_GET = '"${SECRET_GET:-$(command -v secret-get || echo "${XDG_CONFIG_HOME:-$HOME/.config}/.zsh/scripts/secret-get")}" -q "$1"';

// Values of the variables above, looked up in this order, each step only for what is still missing:
//   1. the app's own environment,
//   2. `secret-get NAME` (environment, then the desktop keyring; see ~/.config/.zsh/scripts/secret-get), so
//      nothing has to be exported by every shell,
//   3. a login shell (`$SHELL -ic`), for setups that export them in the shell config.
// Names go in the script or arguments, values only come back on stdout (never in a command line).
async function envValues() {
  const script = NAMES.map((n, i) => `printf '<${i}>%s</${i}>' "$${n}"`).join(";");
  const parse = (out) => NAMES.map((_, i) => out?.match(new RegExp(`<${i}>([^<]*)</${i}>`))?.[1] ?? "");
  const ask = async (cmd, args) => (await exec(cmd, args, { timeout: 15000 }).catch(() => null))?.stdout ?? null;
  // Whatever the app's environment already has wins: once the set is complete, the keyring is not asked at all.
  const done = (v) => v[0] && (v[1] || v[2]) && v[3];
  let v = parse(await ask("sh", ["-c", script]));
  if (!done(v)) {
    // The repo-specific token wins, so the generic one is only asked for when that one is not stored.
    for (const i of [0, 2, 1, 3]) {
      if (v[i] || (i === 1 && v[2])) continue;
      v[i] = (await ask("sh", ["-c", SECRET_GET, "sh", NAMES[i]])) ?? "";
    }
  }
  if (!done(v)) {
    const shell = ((await ask("sh", ["-c", 'printf %s "$SHELL"'])) ?? "").trim();
    if (shell) {
      const w = parse(await ask(shell, ["-ic", script]));
      v = v.map((x, i) => x || w[i]);
    }
  }
  return Object.fromEntries(NAMES.map((n, i) => [n, v[i].trim()]));
}

const repoOf = (e) => (/^[\w.-]+\/[\w.-]+$/.test(e.BITBUCKET_REPO) ? e.BITBUCKET_REPO : null);

// An item of the detail line: an optional icon (an svg of the app's workspace-chrome mod) and a text, both in
// colour `c`, cut with "…" when long. No pill around it: that was too much clutter in a narrow sidebar.
const pill = (c, text, icon, max = 110) =>
  h_flex().flex_none().max_w(max).gap(3).items_center().text_size(11).text_color(c)
    .when(!!icon, (d) => d.child(svg(`mods/workspace-chrome/${icon}.svg`).size(10).flex_none().text_color(c)))
    .child(div().min_w(0).truncate().child(text));

const ago = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

export default class BitbucketPipelines extends View {
  init(p, cx) {
    this.opts = props() ?? p ?? {};
    this.gen = 0;
    this.items = [];
    this.error = null;
    this.loading = true;
    this.px = null;
    this.cfg = null;
    this.due = 0;
    this.fails = 0;
    this.busy = false;
    cx.spawn((cx) => this.loop(cx));
  }

  close(_cx) { this.gen++; }

  // Every TICK it decides whether a refresh is due. While the window is hidden (minimized, covered, another
  // workspace, sleeping display) nothing is requested; the first tick after it is visible again refreshes.
  async loop(cx) {
    const gen = ++this.gen;
    while (gen === this.gen) {
      if (appWindow()?.visible !== false && Date.now() >= this.due) await this.refresh(cx, gen);
      this.touch(cx);
      await cx.sleep(TICK);
    }
  }

  // One refresh, from the loop or the refresh button. Skipped while another one runs.
  async refresh(cx, gen = this.gen) {
    if (this.busy) return;
    this.busy = true;
    this.touch(cx);
    try {
      // Re-read the environment after a setup or credentials failure, so a fix needs no restart. Network
      // errors keep it: reading it may start a login shell. Retries back off, so a bad token isn't sent
      // every minute.
      this.cfg ??= await this.config();
      const items = await this.fetch(cx, this.cfg);
      if (gen !== this.gen) return;
      this.items = items;
      this.error = null;
      this.fails = 0;
      this.due = Date.now() + REFRESH;
    } catch (e) {
      if (gen !== this.gen) return;
      this.error = reason(e);
      if (e?.setup) this.cfg = null;
      this.due = Date.now() + Math.min(RETRY * 2 ** this.fails++, RETRY_MAX);
    } finally {
      this.busy = false;
    }
    this.loading = false;
    this.touch(cx);
  }

  async config() {
    const e = await envValues();
    const token = e.BITBUCKET_PIPELINES_TOKEN || e.BITBUCKET_TOKEN;
    if (!e.BITBUCKET_USER || !token) throw setupError("set BITBUCKET_USER and BITBUCKET_TOKEN");
    const repo = repoOf(e);
    if (!repo) throw setupError("set BITBUCKET_REPO (workspace/repo)");
    return { auth: basic(e.BITBUCKET_USER, token), repo, who: e.BITBUCKET_PIPELINE_USERS.split(",").map((s) => s.trim()).filter(Boolean) };
  }

  async fetch(cx, cfg) {
    if (!cfg.who.length) {
      // asked once per configuration, not on every refresh
      const me = await get(cx, cfg.auth, `${API}/user`);
      cfg.who = [me.account_id, me.uuid].filter(Boolean);
    }
    const who = cfg.who;
    let out = [];
    const j = await get(cx, cfg.auth, `${API}/repositories/${cfg.repo}/pipelines/?sort=-created_on&pagelen=${LOOKBACK}`);
    for (const p of j.values ?? []) {
      const c = p.creator ?? {};
      if (who.includes(c.account_id) || who.includes(c.uuid)) out.push(p);
    }
    // newest first, as the API sorts them
    const quiet = (p) => (p.state?.name === "COMPLETED" && p.state?.result?.name === "STOPPED") || (p.state?.name !== "COMPLETED" && p.state?.stage?.name === "PAUSED");
    const recent = (p) => Date.now() - Date.parse(p.created_on) < PRIORITY_MS;
    if (out.some((p) => !quiet(p) && recent(p))) out = out.filter((p) => !quiet(p));
    out = out.slice(0, SHOW);
    // A custom pipeline's name is its selector pattern; the others only have a type (default, pull-requests...).
    const nameOf = (sel) => (sel?.pattern && sel.pattern !== "**" ? sel.pattern : sel?.type ?? "");
    return out.map((p) => ({ n: p.build_number, ref: p.target?.ref_name ?? "", name: nameOf(p.target?.selector), state: p.state?.name, result: p.state?.result?.name, stage: p.state?.stage?.name, at: p.created_on, repo: cfg.repo }));
  }

  wantPx() { return this.items.length ? HEAD + this.items.length * ROW + 8 : IDLE_H; }

  touch(cx) {
    const px = this.wantPx();
    if (this.opts.block && px !== this.px) { this.px = px; run("layout.resize", { id: this.opts.block, px }); }
    cx.notify();
  }

  render(_cx) {
    const t = theme();
    const reload = () => {
      const i = svg("mods/bitbucket-pipelines/refresh.svg").size(13).flex_none().text_color(t.dim);
      return div().id("bp-refresh").p(4).rounded(6).flex_none().cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip("Refresh now").on_click((_e, cx) => { cx.spawn((cx) => this.refresh(cx)); })
        .child(this.busy ? i.spin(900) : i);
    };
    const box = () => h_flex().size_full().px(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim);
    // with a list from before, the error goes in the header and the (older) list stays
    if (this.error && !this.items.length) return box().gap(8).child(div().flex_1().min_w(0).truncate().tooltip(this.error).child(`Pipelines · ${this.error}`)).child(reload());
    if (!this.items.length) return box().gap(8).child(div().flex_1().child(this.loading ? "Pipelines · loading…" : "Pipelines · none of yours in the last 100")).child(reload());

    // The status word and its colour follow the tv channel's `states` (cable/atlassian/bitbucket-pipelines.toml):
    // the result of a finished pipeline, else the stage when it is not RUNNING (a pipeline that waits for someone to
    // run a manual step is IN_PROGRESS with stage PAUSED), else the state. Keep the two in step.
    const word = (it) => (it.state === "COMPLETED" ? (it.result ?? "completed") : (it.stage ?? "RUNNING") !== "RUNNING" ? it.stage : (it.state ?? "")).toLowerCase();
    const colour = (it) => {
      const w = word(it);
      return /^success/.test(w) ? t.ansi2 : /fail|error|expired/.test(w) ? t.ansi1 : /stopped|cancel|halted|paused/.test(w) ? t.ansi7 : t.ansi3;
    };
    const label = (it) => word(it).replace(/_/g, " ");
    const row = (it) => h_flex().id(`bp-${it.n}`).px(8).py(5).gap(8).flex_none().items_start().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip("Open in browser")
      .on_click((_e, cx) => cx.open_url(`https://bitbucket.org/${it.repo}/pipelines/results/${it.n}`))
      .child(div().size(7).mt(6).flex_none().rounded_full().bg(colour(it)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).font_medium().text_color(t.foreground).child(it.ref || "(no branch)"))
        .child(h_flex().gap(8).mt(2).min_w(0).overflow_hidden()
          .child(pill(colour(it), label(it)))
          .when(!!it.name, (d) => d.child(pill(t.ansi4, it.name, "layers")))
          .child(pill(t.ansi7, ago(it.at), "clock"))));

    return v_flex().size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).text_size(13)
      .child(h_flex().px(16).h(HEAD).pt(10).pb(4).flex_none().items_center()
        .child(div().truncate().text_size(11.5).font_medium().text_color(t.dim).tooltip(this.error ?? "")
          .child(this.error ? `Pipelines · ${this.error}` : "Pipelines"))
        .child(div().flex_1())
        .child(reload()))
      .child(v_flex().flex_1().min_h(0).px(8).children(this.items.map(row)));
  }
}
