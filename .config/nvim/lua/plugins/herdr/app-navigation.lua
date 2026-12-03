-- Inside the herdr desktop app: <C-h> / <C-l> move to the window on the left / right, and at that edge of neovim give
-- the keyboard to the app's file tree (mods/file-tree, the same as prefix e) / review panel (mods/review, as prefix p).
-- Esc there goes back to this terminal, and so does the key that points back (tree: ctrl-l, alt-l; panel: ctrl-h, alt-h).
-- Loaded by config/options.lua inside the app only. Works on this computer only (HC_TERMINAL_ID). Needs herdr-app
-- ($HERDR_APP_BIN, else PATH, else ~/.local/bin).
local M = {}

-- $HERDR_APP_BIN, else PATH, else where the app installs it
local function app_bin()
  if (vim.env.HERDR_APP_BIN or "") ~= "" then
    return vim.env.HERDR_APP_BIN
  end
  local installed = vim.env.HOME .. "/.local/bin/herdr-app"
  return (vim.fn.executable("herdr-app") ~= 1 and vim.fn.executable(installed) == 1) and installed or "herdr-app"
end

-- Not in the app (no HC_TERMINAL_ID), in an nvim nested in another one (NVIM), or without herdr-app: no mapping at all,
-- so <C-h> stays what it was.
if (vim.env.HC_TERMINAL_ID or "") == "" or (vim.env.NVIM or "") ~= "" or vim.fn.executable(app_bin()) ~= 1 then
  return M
end

-- done(ok): ok is false when the app refused the command (a mod that isn't loaded) or could not be run.
local function app_do(args, done)
  local ok = pcall(vim.system, vim.list_extend({ app_bin(), "do" }, args), { text = true, timeout = 5000 }, function(obj)
    if done then
      vim.schedule(function()
        done(obj.code == 0)
      end)
    end
  end)
  if not ok and done then
    done(false)
  end
end

-- The file tree is always on screen (the layout never hides the sidebar): one command, nothing to wait for.
function M.focus_tree()
  app_do({ "file-tree.focus" })
end

-- The review panel is always on screen too.
function M.focus_review()
  app_do({ "review.focus" })
end

-- Moves to the window in `dir` (h or l); at the edge of neovim, `edge()` takes over.
local function move(dir, edge)
  return function()
    local prev = vim.api.nvim_get_current_win()
    vim.cmd("wincmd " .. dir)
    if vim.api.nvim_get_current_win() == prev then
      edge()
    end
  end
end

-- After LazyVim's keymaps (VeryLazy), which also map <C-h/l> (and config/keymaps.lua's terminal ones).
vim.api.nvim_create_autocmd("User", {
  pattern = "VeryLazy",
  once = true,
  callback = function()
    vim.schedule(function()
      for _, mode in ipairs({ "n", "t" }) do
        vim.keymap.set(mode, "<C-h>", move("h", M.focus_tree), { silent = true, desc = "Window left (file tree at the edge)" })
        vim.keymap.set(mode, "<C-l>", move("l", M.focus_review), { silent = true, desc = "Window right (review panel at the edge)" })
      end
    end)
  end,
})

return M
