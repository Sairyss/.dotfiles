-- Inside the herdr desktop app: comment on the lines you are looking at and hand the comment to the review panel
-- of the app (the app's mods/review mod). The comment carries a reference, not the code: the agent gets
-- `@path/to/file.lua#L10-12` and reads the lines itself; the panel shows the code from here, highlighted.
-- Loaded by config/options.lua inside the app only. Keys (not part of claudecode.nvim, they share its <leader>a):
--   <leader>ac  comment on the selected lines (or the cursor's line)      <leader>ao  show / hide the panel
-- The panel also calls `open(path, line)` through nvim's socket (plugins/herdr/server.lua) to go to a comment's file.
--
-- The hand-over is a file: `<app home>/data/review-inbox/<id>.json`, written whole and renamed into place, then
-- the app is told with `herdr-app do review.inbox` (the panel is shown first, so it can take it). The panel
-- reads the folder when it starts too, so nothing is lost while it is hidden.
--   { id, at, ref, path, start, end, text, lang, comment, terminal, cwd, branch, program }
-- Works on this computer only (HC_TERMINAL_ID). Needs herdr-app on PATH ($HERDR_APP overrides).
local M = {}

local function app_home()
  local env = vim.env
  if (env.HERDR_APP_HOME or "") ~= "" then
    return env.HERDR_APP_HOME
  end
  return ((env.XDG_CONFIG_HOME or "") ~= "" and env.XDG_CONFIG_HOME or (env.HOME .. "/.config")) .. "/herdr-app"
end

local function app_bin()
  return (vim.env.HERDR_APP or "") ~= "" and vim.env.HERDR_APP or "herdr-app"
end

local function warn(msg)
  vim.notify(msg, vim.log.levels.WARN, { title = "Review" })
end

-- Runs herdr-app commands one after the other; `done(ok)` at the end. Never blocks nvim.
local function app_do(commands, done)
  local function step(i)
    if i > #commands then
      return done(true)
    end
    local ok = pcall(vim.system, vim.list_extend({ app_bin(), "do" }, commands[i]), { text = true, timeout = 5000 }, function(obj)
      vim.schedule(function()
        if obj.code ~= 0 then
          return done(false)
        end
        step(i + 1)
      end)
    end)
    if not ok then
      done(false)
    end
  end
  step(1)
end

-- The lines the comment is about: the visual selection (the mode is left), else the cursor's line.
local function range()
  local mode = vim.fn.mode()
  if mode == "v" or mode == "V" or mode == "\22" then
    local s, e = vim.fn.line("v"), vim.fn.line(".")
    vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<Esc>", true, false, true), "nx", false)
    return math.min(s, e), math.max(s, e)
  end
  local l = vim.fn.line(".")
  return l, l
end

local function git_branch(cwd)
  local ok, r = pcall(function()
    return vim.system({ "git", "-C", cwd, "branch", "--show-current" }, { text = true, timeout = 1000 }):wait()
  end)
  local b = ok and r.code == 0 and vim.trim(r.stdout) or ""
  return b ~= "" and b or nil
end

-- The panel keeps and shows this much code at most (the agent gets the reference, so nothing is lost).
local MAX_TEXT = 60000
local function clip(text)
  return #text > MAX_TEXT and (text:sub(1, MAX_TEXT) .. "\n…") or text
end

local function deliver(item)
  local dir = app_home() .. "/data/review-inbox"
  vim.fn.mkdir(dir, "p")
  local file = dir .. "/" .. item.id .. ".json"
  local tmp = dir .. "/." .. item.id .. ".tmp"
  local fh, err = io.open(tmp, "w")
  if not fh then
    return warn("Review: cannot write " .. tmp .. ": " .. tostring(err))
  end
  local encoded_ok, encoded = pcall(vim.json.encode, item)
  if not encoded_ok then
    fh:close()
    os.remove(tmp)
    return warn("Review: cannot encode this buffer's text (not valid UTF-8?)")
  end
  fh:write(encoded)
  fh:close()
  if not os.rename(tmp, file) then
    return warn("Review: cannot move the comment into the inbox")
  end
  app_do({ { "layout.show", "--id", "review" }, { "review.inbox" } }, function(ok)
    if ok then
      vim.notify("Added to review: " .. item.ref, vim.log.levels.INFO, { title = "Review" })
    else
      -- The file stays in the inbox: the panel takes it the next time it starts.
      warn("Review: the app did not answer; the comment waits in the inbox")
    end
  end)
end

-- A small floating markdown window for the comment: Enter is a new line, <C-s> adds it, <Esc> in normal mode (or q)
-- cancels. `done(text)` gets the trimmed text, only when there is some.
local function prompt(title, done)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.bo[buf].filetype = "markdown"
  vim.bo[buf].bufhidden = "wipe"
  local width = math.max(30, math.min(80, vim.o.columns - 6))
  local height = 6
  local win = vim.api.nvim_open_win(buf, true, {
    relative = "editor",
    row = math.max(1, math.floor((vim.o.lines - height) / 2) - 2),
    col = math.floor((vim.o.columns - width) / 2),
    width = width,
    height = height,
    style = "minimal",
    border = "rounded",
    title = " " .. title .. " ",
    title_pos = "left",
    footer = " <C-s> add · <Esc> cancel ",
    footer_pos = "right",
  })
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  local finished = false
  local function finish(ok)
    if finished then
      return
    end
    finished = true
    local text = vim.trim(table.concat(vim.api.nvim_buf_get_lines(buf, 0, -1, false), "\n"))
    vim.cmd("stopinsert")
    if vim.api.nvim_win_is_valid(win) then
      vim.api.nvim_win_close(win, true)
    end
    if ok and text == "" then
      warn("Review: nothing written, no comment added")
    elseif ok then
      done(text)
    end
  end
  local function map(modes, lhs, ok)
    vim.keymap.set(modes, lhs, function()
      finish(ok)
    end, { buffer = buf, nowait = true })
  end
  map({ "n", "i" }, "<C-s>", true)
  map("n", "<Esc>", false)
  map("n", "q", false)
  vim.api.nvim_create_autocmd("BufLeave", {
    buffer = buf,
    once = true,
    callback = function()
      -- not from inside the autocmd of the window being closed
      vim.schedule(function()
        finish(false)
      end)
    end,
  })
  vim.cmd("startinsert")
end

-- Asks for a comment on the selected lines (or the cursor's line) and adds it to the review.
function M.comment()
  local terminal = vim.env.HC_TERMINAL_ID
  if not terminal or terminal == "" then
    return warn("Review needs the herdr app: this neovim is not running in one")
  end
  if vim.fn.executable(app_bin()) ~= 1 then
    return warn("Review: herdr-app not found (set $HERDR_APP)")
  end
  local buf = vim.api.nvim_get_current_buf()
  local abs = vim.api.nvim_buf_get_name(buf)
  if vim.bo[buf].buftype ~= "" or abs == "" then
    return warn("Review: this buffer is not a file")
  end
  local first, last = range()
  local lines = vim.api.nvim_buf_get_lines(buf, first - 1, last, false)
  local lang = vim.bo[buf].filetype
  local cwd = vim.fn.getcwd()
  -- relative to the working directory when inside it: that is where the agent runs
  local path = vim.fn.fnamemodify(abs, ":.")
  local ref = "@" .. path .. "#L" .. first .. (last > first and ("-" .. last) or "")

  prompt("Review " .. ref, function(comment)
    deliver({
      id = string.format("%x%x%x", os.time(), vim.uv.hrtime() % 0xffffff, vim.fn.getpid() % 0xfff),
      at = os.time() * 1000,
      ref = ref,
      path = path,
      start = first,
      ["end"] = last,
      text = clip(table.concat(lines, "\n")),
      lang = lang,
      comment = comment,
      terminal = terminal,
      cwd = cwd,
      branch = git_branch(cwd),
      program = "nvim",
    })
  end)
end

-- Opens a file at a line, for the panel's "go to" (called through the nvim socket, see main.js `jump`). Uses a
-- window that shows a file; the terminal's own window (claude's, say) is never replaced.
function M.open(path, line)
  vim.cmd("stopinsert")
  local current, target = vim.api.nvim_get_current_win(), nil
  for _, w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local plain = vim.api.nvim_win_get_config(w).relative == "" and vim.bo[vim.api.nvim_win_get_buf(w)].buftype == ""
    if plain and (not target or w == current) then
      target = w
    end
  end
  if target then
    vim.api.nvim_set_current_win(target)
  elseif vim.bo.buftype ~= "" then
    vim.cmd("topleft vsplit")
  end
  -- a modified buffer in that window can't be left (E37): show the file in a split then
  if not pcall(vim.cmd.edit, vim.fn.fnameescape(path)) then
    vim.cmd.split(vim.fn.fnameescape(path))
  end
  pcall(vim.api.nvim_win_set_cursor, 0, { tonumber(line) or 1, 0 })
  vim.cmd("normal! zz")
  return 1
end

-- Shows or hides the review panel.
function M.toggle()
  app_do({ { "layout.toggle", "--id", "review" } }, function(ok)
    if not ok then
      warn("Review: the app did not answer")
    end
  end)
end

vim.keymap.set({ "n", "x" }, "<leader>ac", M.comment, { desc = "Comment for review (herdr app)" })
vim.keymap.set("n", "<leader>ao", M.toggle, { desc = "Toggle review panel (herdr app)" })

return M
