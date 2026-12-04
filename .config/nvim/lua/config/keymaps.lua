-- Keymaps are automatically loaded on the VeryLazy event
-- Default keymaps that are always set: https://github.com/LazyVim/LazyVim/blob/main/lua/lazyvim/config/keymaps.lua
-- Add any additional keymaps here

local keymap = vim.api.nvim_set_keymap
local lazymap = LazyVim.safe_keymap_set

-- do not copy a single letter to the 0 register when using 'x'
keymap("n", "x", '"_x', { desc = "Deleting with X doesn't copy deleted character", noremap = true, silent = true })

-- Swap go to mark
keymap("n", "'", "`", { desc = "Go to mark", noremap = true, silent = true })
keymap("n", "`", "'", { desc = "Go to mark", noremap = true, silent = true })

-- map ] and [ for ; and , (easier to reach on my keyboard)
keymap("n", ";", "]", { desc = "+next", noremap = false, silent = true })
keymap("n", ",", "[", { desc = "+prev", noremap = false, silent = true })

-- Center screen when navigating
keymap("n", "<C-d>", "<C-d>zz", { desc = "Center screen when moving down", noremap = true, silent = true })
keymap("n", "<C-u>", "<C-u>zz", { desc = "Center screen when moving up", noremap = true, silent = true })

-- https://github.com/mhinz/vim-galore#saner-behavior-of-n-and-n
keymap("n", "n", "'Nn'[v:searchforward].'zv'", { expr = true, desc = "Next Search Result" })
keymap("x", "n", "'Nn'[v:searchforward]", { expr = true, desc = "Next Search Result" })
keymap("o", "n", "'Nn'[v:searchforward]", { expr = true, desc = "Next Search Result" })
keymap("n", "N", "'nN'[v:searchforward].'zv'", { expr = true, desc = "Prev Search Result" })
keymap("x", "N", "'nN'[v:searchforward]", { expr = true, desc = "Prev Search Result" })
keymap("o", "N", "'nN'[v:searchforward]", { expr = true, desc = "Prev Search Result" })

-- quick code navigation
keymap("n", "<M-u>", "]e", { desc = "Next Diagnostic Error" })
keymap("n", "<M-i>", "[e", { desc = "Prev Diagnostic Error" })
keymap("n", "<M-,>", "]h", { desc = "Next Hunk" })
keymap("n", "<M-m>", "[h", { desc = "Prev Hunk" })
keymap("n", "<M-o>", "]f", { desc = "Next function" })
keymap("n", "<M-y>", "[f", { desc = "Prev function" })

keymap("n", "<C-q>", ":qa<CR>", { desc = "Prev function", silent = true })

---------- Extensions ----------

if not vim.g.vscode then
  keymap("n", "<F2>", "<cmd>lua vim.lsp.buf.rename()<CR>", { desc = "Rename", noremap = true, silent = true })
  keymap("n", "<C-M-q>", "<cmd>qa<CR>", { desc = "Quit neovim", noremap = true, silent = true })
  keymap("n", "<leader>qw", "<cmd>wqa<CR>", { desc = "Save all and quit", noremap = true, silent = true })

  -- Go to normal mode in neovim terminal using just <C-\> instead of <C-\><C-n>
  keymap("t", "<C-\\>", [[<C-\><C-n>]], { expr = false, desc = "Normal mode in terminal" })

  -- easy switch from terminal to other windows
  keymap("t", "<C-h>", "<C-w>h", { desc = "Move to left window while in terminal" })
  keymap("t", "<C-j>", "<C-w>j", { desc = "Move to bottom window while in terminal" })
  keymap("t", "<C-k>", "<C-w>k", { desc = "Move to top window while in terminal" })
  keymap("t", "<C-l>", "<C-w>l", { desc = "Move to right window while in terminal" })

  keymap("n", "<leader><space>", ":FFFFind<CR>", { desc = "Smart Find Files", silent = true, noremap = true })
  keymap("n", "<leader>v", "<C-^>", { desc = "Switch to previous buffer", silent = true, noremap = true })

  -- Copy an `@path#Lstart-end` reference (the format agents understand). Plain keymaps: they used to live in the
  -- claudecode.nvim spec (plugins/ai.lua, disabled), so they work without that plugin.
  --   <leader>ay  path relative to the cwd      <leader>aY  absolute path
  -- Normal mode uses the cursor's line, visual mode the selected lines.
  local function copy_ref(fmt)
    return function()
      local s, e = vim.fn.line("."), vim.fn.line(".")
      if vim.fn.mode():match("^[vV\22]") then
        s, e = vim.fn.line("v"), vim.fn.line(".")
        vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<Esc>", true, false, true), "nx", false)
      end
      if s > e then
        s, e = e, s
      end
      local ref = "@" .. vim.fn.expand(fmt) .. (s == e and "#L" .. s or "#L" .. s .. "-" .. e)
      vim.fn.setreg("+", ref)
      vim.fn.setreg('"', ref)
      vim.notify("Copied: " .. ref, vim.log.levels.INFO)
    end
  end
  vim.keymap.set({ "n", "x" }, "<leader>ay", copy_ref("%:."), { desc = "Copy @file#lines reference (relative)" })
  vim.keymap.set({ "n", "x" }, "<leader>aY", copy_ref("%:p"), { desc = "Copy @file#lines reference (absolute)" })
end
