// remote-run: starts the host's listener for requests from connected machines (bin/herdr-app-remote), which the app
// can't receive itself: a program on a machine (a lazygit popup, a tv channel) runs herdr-app-run there, which has no
// app to talk to and sets a label on its terminal instead; hc pushes that to this computer as an event, and the
// listener runs herdr-app-run here for it. Nothing is shown (a block of 0 px in the layout, like over9k-usage) and
// nothing is polled for requests: the listener waits on `hc events`. `start` is idempotent; it is repeated every
// minute so a listener that was killed comes back, and one still running an older version of the script (it keeps the
// code it started with) is replaced.
import { View, div } from "gpui-kit";
import { exec, appHome, checking } from "herdr";

const START = 'exec "${HERDR_APP_REMOTE:-$0}" start';

export default class RemoteRun extends View {
  init(_p, cx) {
    if (checking()) return; // `herdr-app check` runs init for real
    this.start();
    cx.timer.every(60000, () => this.start());
  }

  start() {
    exec("sh", ["-c", START, `${appHome()}/bin/herdr-app-remote`], { timeout: 10000 }).catch(() => {});
  }

  render() {
    return div().size_full();
  }
}
