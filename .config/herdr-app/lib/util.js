// Small pure helpers shared by the mods. Source in lib/; a mod imports its copy `./shared-util.js` (see
// mods/README.md, "Shared code"). Only defines functions.

// A connected machine's labels omit the machine: its terminal is "machine/t1" but its space is labelled "sp1",
// while the app's id for it is "machine/sp1". Gives the app's id for `id`, a label of the terminal `address`.
export const qualify = (address, id) => (id && address.includes("/") && !id.includes("/") ? `${address.split("/")[0]}/${id}` : id);

// Last part of a path ("/a/b/" -> "b"), else the path itself ("/" stays "/").
export const baseName = (path) => path.replace(/\/+$/, "").split("/").pop() || path;
// Folder part of a relative path ("a/b/c" -> "a/b", "c" -> "").
export const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

// Where a space is now: its first terminal's live folder, else where it was made. `s` is one of spaces(), `ps`
// panes() read once by the caller (each read copies every pane).
export function spaceFolder(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// Now in seconds.
export const nowSec = () => Date.now() / 1000;
// A duration in seconds: "5s", "3m 05s", "1h 02m".
export function dur(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : m ? `${m}m ${String(r).padStart(2, "0")}s` : `${r}s`;
}
// How long ago an ISO date was: "just now", "5m ago", "3h ago", "2d ago".
export function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
}

// The date and time of the status bar and the footer: "Mon 1 Dec  09:05".
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function clockLabel(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
