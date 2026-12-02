-- Inside the herdr desktop app: a live preview of the Markdown buffer in a pane to the right (the app's
-- mods/md-preview). It shows the buffer as typed, not as saved, and follows the cursor: the cursor's line is drawn at
-- the same height in the preview as in this window, so moving and scrolling here scrolls it too. It follows whichever
-- Markdown buffer is current; other buffers leave it as it is.
-- Loaded by config/options.lua inside the app only. Key: <leader>cP opens / closes it (<leader>cp is LazyVim's
-- browser preview).
--
-- The hand-over is two files in `<app home>/data/md-preview/`, each written whole and renamed into place, and the
-- pane watches that folder (the contract is at the top of the mod's main.js):
--   <session>.md    the buffer's text, written when it changes
--   <session>.json  { file, rev, line, row, height }, written when the cursor or the view moves
-- One session per neovim. They are removed when the preview is closed and when neovim exits.
-- A session left by a neovim that was killed is removed by the next one that opens a preview.
-- Works on this computer only (HC_TERMINAL_ID). Needs herdr-app ($HERDR_APP_BIN, else PATH, else ~/.local/bin).
local M = {}

local TEXT_DELAY = 150 -- ms after the last change before the text is written
local VIEW_DELAY = 20 -- ms for the cursor and the view

local function app_home()
  local env = vim.env
  if (env.HERDR_APP_HOME or "") ~= "" then
    return env.HERDR_APP_HOME
  end
  return ((env.XDG_CONFIG_HOME or "") ~= "" and env.XDG_CONFIG_HOME or (env.HOME .. "/.config")) .. "/herdr-app"
end

-- $HERDR_APP_BIN, else PATH, else where the app installs it
local function app_bin()
  if (vim.env.HERDR_APP_BIN or "") ~= "" then
    return vim.env.HERDR_APP_BIN
  end
  local installed = vim.env.HOME .. "/.local/bin/herdr-app"
  return (vim.fn.executable("herdr-app") ~= 1 and vim.fn.executable(installed) == 1) and installed or "herdr-app"
end

local function warn(msg)
  vim.notify(msg, vim.log.levels.WARN, { title = "Markdown preview" })
end

local function is_markdown(buf)
  return vim.bo[buf].filetype:match("markdown") ~= nil
end

local dir = app_home() .. "/data/md-preview"
local session = ((vim.env.HC_TERMINAL_ID or "nvim"):gsub("[^%w_-]", "_")) .. "-" .. vim.fn.getpid()
local base = dir .. "/" .. session

local pane = nil -- the preview's pane id while it is open
local shown = nil -- the buffer it shows
local rev = 0
local group = vim.api.nvim_create_augroup("HerdrMdPreview", { clear = true })
local text_timer, view_timer = assert(vim.uv.new_timer()), assert(vim.uv.new_timer())

-- Writes `data` to `path` through a temporary file, so the pane never reads half of it.
local function put(path, data)
  local tmp = path .. ".tmp"
  local fh = io.open(tmp, "w")
  if not fh then
    return false
  end
  fh:write(data)
  fh:close()
  return os.rename(tmp, path) ~= nil
end

local function write_view()
  if not pane or not shown or not vim.api.nvim_buf_is_valid(shown) then
    return
  end
  local win = vim.api.nvim_get_current_win()
  if vim.api.nvim_win_get_buf(win) ~= shown then
    -- the cursor is elsewhere (another window, a float): keep the view where it was
    return
  end
  local ok, json = pcall(vim.json.encode, {
    file = vim.api.nvim_buf_get_name(shown),
    rev = rev,
    line = vim.api.nvim_win_get_cursor(win)[1],
    row = vim.fn.winline(),
    height = vim.api.nvim_win_get_height(win),
  })
  if ok then
    put(base .. ".json", json)
  end
end

local function write_text()
  if not pane or not shown or not vim.api.nvim_buf_is_valid(shown) then
    return
  end
  rev = rev + 1
  local lines = vim.api.nvim_buf_get_lines(shown, 0, -1, false)
  if put(base .. ".md", table.concat(lines, "\n")) then
    write_view()
  end
end

local function later(timer, ms, fn)
  timer:stop()
  timer:start(ms, 0, vim.schedule_wrap(fn))
end

-- Runs `herdr-app do <args>`; `done(ok, decoded stdout)`. Never blocks nvim.
local function app_do(args, done)
  local ok = pcall(vim.system, vim.list_extend({ app_bin(), "do" }, args), { text = true, timeout = 5000 }, function(obj)
    vim.schedule(function()
      local decoded, data = false, nil
      if obj.code == 0 then
        decoded, data = pcall(vim.json.decode, obj.stdout)
      end
      done(obj.code == 0, decoded and data or nil)
    end)
  end)
  if not ok then
    done(false, nil)
  end
end

local function forget()
  pane, shown = nil, nil
  text_timer:stop()
  view_timer:stop()
  vim.api.nvim_clear_autocmds({ group = group })
  os.remove(base .. ".md")
  os.remove(base .. ".json")
end

-- Shows `buf` in the preview (a Markdown buffer the cursor went to).
local function show(buf)
  if shown ~= buf then
    shown = buf
    write_text()
  end
end

local function watch()
  vim.api.nvim_create_autocmd({ "TextChanged", "TextChangedI" }, {
    group = group,
    callback = function(ev)
      if ev.buf == shown then
        later(text_timer, TEXT_DELAY, write_text)
      end
    end,
  })
  vim.api.nvim_create_autocmd({ "CursorMoved", "CursorMovedI", "WinScrolled", "WinResized" }, {
    group = group,
    callback = function()
      later(view_timer, VIEW_DELAY, write_view)
    end,
  })
  vim.api.nvim_create_autocmd("BufEnter", {
    group = group,
    callback = function(ev)
      if is_markdown(ev.buf) and vim.bo[ev.buf].buftype == "" then
        show(ev.buf)
      end
    end,
  })
  vim.api.nvim_create_autocmd("VimLeavePre", {
    group = group,
    callback = function()
      if pane and pane ~= "pending" then
        pcall(function()
          vim.system({ app_bin(), "do", "pane.close", "--pane", pane }, { timeout = 1000 }):wait()
        end)
      end
      forget()
    end,
  })
end

-- Removes the sessions of neovims that are gone (killed: VimLeavePre never ran), named <terminal>-<pid>.
local function prune()
  for name, kind in vim.fs.dir(dir) do
    local pid = tonumber(name:match("%-(%d+)%.%w+$") or "")
    if kind == "file" and pid and pid ~= vim.fn.getpid() and not vim.uv.kill(pid, 0) then
      os.remove(dir .. "/" .. name)
    end
  end
end

local function open()
  local buf = vim.api.nvim_get_current_buf()
  if not is_markdown(buf) then
    return warn("Not a Markdown buffer")
  end
  vim.fn.mkdir(dir, "p")
  prune()
  -- the files are there before the pane starts, so it shows the text at once
  pane, shown = "pending", buf
  write_text()
  -- followed from now on, so what changes while the app opens the pane isn't lost
  watch()
  local props = vim.json.encode({ session = session })
  app_do({ "pane.split", "--direction", "right", "--mod", "md-preview", "--props", props }, function(ok, out)
    if not ok or type(out) ~= "table" or type(out.pane) ~= "string" then
      forget()
      return warn("The app did not open the preview")
    end
    pane = out.pane
    -- the new pane takes the keyboard: give it back to this neovim
    app_do({ "pane.focus", "--terminal", vim.env.HC_TERMINAL_ID }, function() end)
  end)
end

-- Opens the preview, or closes it. A preview closed in the app (its pane is gone) counts as closed: the key then
-- opens a new one.
function M.toggle()
  if (vim.env.HC_TERMINAL_ID or "") == "" then
    return warn("The preview needs the herdr app: this neovim is not running in one")
  end
  if pane == "pending" then
    return
  end
  if not pane then
    return open()
  end
  local id = pane
  app_do({ "pane.close", "--pane", id }, function(ok)
    forget()
    if not ok then
      open()
    end
  end)
end

vim.keymap.set("n", "<leader>cP", M.toggle, { desc = "Markdown preview (herdr app)" })

return M
