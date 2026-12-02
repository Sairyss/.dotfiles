// Running programs from a mod. Source in lib/; a mod imports its copy `./shared-run.js` (see mods/README.md,
// "Shared code"). Only defines functions.

import { exec, notify } from "herdr";

// A failure as a toast.
export function toastError(title, err, timeout = 4000) {
  notify({ title, body: String(err?.message ?? err).slice(0, 200), level: "error", timeout });
}

// bin/herdr-app-run through a shell, as the keys and channels do: $HERDR_APP_RUN, else the app folder's bin.
// A key binding or popup may not have the shell's PATH. `args` are herdr-app-run's (["--from", terminal, "--",
// "nvim", "."]); `env`: extra variables for it ({ HERDR_MACHINE: "host" }); `failTitle`: the toast when it
// fails to start. Resolves to true when it has started; a failure is shown (and resolves to false), not thrown.
const RUN_SH = 'exec "${HERDR_APP_RUN:-${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/bin/herdr-app-run}" "$@"';
export function appRun(args, { env = {}, failTitle = "Could not start the program" } = {}) {
  const vars = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const [cmd, rest] = vars.length ? ["env", [...vars, "sh", "-c", RUN_SH, "sh", ...args]] : ["sh", ["-c", RUN_SH, "sh", ...args]];
  return exec(cmd, rest, { timeout: 20000 })
    .then((r) => { if (r.code) toastError(failTitle, r.stderr); return !r.code; })
    .catch((e) => { toastError(failTitle, e); return false; });
}
