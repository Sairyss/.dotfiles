"""Paste text into a terminal like a person pasting it, without pressing Enter.
Usage: paste.py [--submit] TERMINAL TEXTFILE [HC]
(TEXTFILE is read and then deleted; HC defaults to $HC_BIN, else hc)
--submit presses Enter after the paste (a send); without it the text waits in the prompt as a draft.

`hc send` always presses Enter and `hc keys` types key names (and both wait for ~3 s of quiet in the terminal, which
an agent that keeps redrawing never gives: a send then hangs), so a draft for an agent's prompt goes in through a
short `hc attach` under a pty: the program sees a bracketed paste (ESC[200~ text ESC[201~), which agents take as
one block (newlines included) and leave in the prompt for you to read, edit and submit.
The attach handshake is the one bin/herdr-app-run uses to type commands (it asks for colours, the cell size and
device attributes first, so those are answered at once). Needs python 3, hc. A terminal of a connected machine
("machine/t7") works the same through its attach, only with longer waits for the round trips.
Exit: 0 pasted (and submitted with --submit); 2 the text file is unreadable or empty; 1 failed before anything was
typed (safe to try another way); 4 failed while typing (part of the text may be in the prompt); 5 pasted but Enter
could not be pressed (the text waits as a draft)."""
import fcntl, json, os, pty, select, struct, subprocess, sys, termios, time

submit = "--submit" in sys.argv[1:]
args = [a for a in sys.argv[1:] if a != "--submit"]
term, path = args[0], args[1]
hc = args[2] if len(args) > 2 else os.environ.get("HC_BIN", "hc")
remote = "/" in term
slow = 3 if remote else 1  # a machine answers over ssh: every wait below is longer

try:
    with open(path, encoding="utf-8") as f:
        text = f.read()
except OSError:
    sys.exit(2)
finally:
    try:
        os.unlink(path)
    except OSError:
        pass
# ESC in the text would end the paste early; control characters other than newline and tab are not pasted.
text = "".join(c for c in text.replace("\r\n", "\n").replace("\r", "\n") if c in "\n\t" or ord(c) >= 32)
if not text.strip():
    sys.exit(2)

g = json.loads(subprocess.run([hc, "get", term, "--json"], capture_output=True, text=True, timeout=5 * slow).stdout)
pid, fd = pty.fork()
if pid == 0:
    # the terminal's own size, so attaching resizes nothing
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", g.get("rows", 24), g.get("cols", 80), 0, 0))
    os.execvp(hc, [hc, "attach", term])

DA1 = b"\x1b[c"
REPLY = (b"\x1b]10;rgb:cccc/cccc/cccc\x1b\\\x1b]11;rgb:0000/0000/0000\x1b\\\x1b]12;rgb:cccc/cccc/cccc\x1b\\"
         b"\x1b[6;16;8t\x1b[?62;c")
buf = b""


def wait(sec, until_da1=False):
    """Read the attach for up to sec seconds and answer its queries. Returns "da1" once they are answered, "data"
    for other output (unless until_da1), "end" when the attach is gone, "" after silence."""
    global buf
    end = time.time() + sec
    while time.time() < end:
        if not select.select([fd], [], [], 0.005)[0]:
            continue
        try:
            d = os.read(fd, 65536)
        except OSError:
            return "end"
        if not d:
            return "end"
        buf += d
        if DA1 in buf:
            os.write(fd, REPLY)
            buf = b""
            return "da1"
        buf = buf[-8:]  # a query may be split between two reads
        if not until_da1:
            return "data"
    return ""


code = 1
try:
    r = wait(1.0 * slow, True)  # the queries; a version that asks none just costs this second
    if r == "end":
        sys.exit(1)
    # the first paint: the attach is up (also when it asked no queries, else the paste could go out too early)
    if r == "da1" and wait(2 * slow) != "data":
        sys.exit(1)
    if r == "" and wait(2 * slow) not in ("data", "da1"):
        sys.exit(1)
    data = b"\x1b[200~" + text.encode() + b"\x1b[201~"
    view = memoryview(data)
    code = 4  # from the first write on, a failure may have left part of the text in the prompt
    while view:  # the pty takes a few KB at a time
        select.select([], [fd], [], 2)
        view = view[os.write(fd, view):]
    code = 0
    try:  # pasted: from here on any error still exits 0 (5: Enter failed)
        # let the program take and draw it: until the attach is quiet for 0.25 s (at most 3 s), then detach
        def settle():
            deadline = time.time() + 3 * slow
            while time.time() < deadline and wait(0.25 * slow) == "data":
                pass
        settle()
        if submit:  # Enter, once the program has the paste (it would read it as part of the paste otherwise)
            code = 5
            os.write(fd, b"\r")
            code = 0
            settle()
        os.write(fd, b"\x1c")  # ctrl+\ detaches
        wait(0.3 * slow)
    except Exception:
        pass
except Exception:
    pass  # exits with the code as it stands
finally:
    # bounded: ask it to end, then insist; never wait for ever
    gone = False
    for sig in (15, 9):
        if gone:
            break
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            break
        end = time.time() + 0.5
        while time.time() < end and not gone:
            try:
                gone = os.waitpid(pid, os.WNOHANG)[0] != 0
            except ChildProcessError:
                gone = True
            if not gone:
                time.sleep(0.01)
sys.exit(code)
