-- Modifiuations to existing LazyVim plugin options
return {
  {
    "nvim-treesitter/nvim-treesitter",
    opts = function(_, opts)
      -- add tsx and treesitter
      vim.list_extend(opts.ensure_installed, {
        "bash",
        "c",
        "diff",
        "html",
        "tsx",
        "typescript",
        "regex",
        "query",
        "rust",
        "sql",
        "prisma",
        "javascript",
        "jsdoc",
        "json",
        "query",
        "jsonc",
        "yaml",
        "http",
        "graphql",

        -- Golang
        "go",
        "gomod",
        "gowork",
        "gosum",
      })
    end,
  },
  {
    "neovim/nvim-lspconfig",
    opts = function(_, opts)
      opts.inlay_hints = { enabled = false }
      opts.diagnostics = {
        virtual_text = false, -- disabled in favor of tiny-inline-diagnostic.nvim
      }

      -- fix crashing lsp on *.js files
      opts.servers.vtsls = vim.tbl_deep_extend("force", opts.servers.vtsls or {}, {
        settings = {
          typescript = {
            disableAutomaticTypeAcquisition = true,
            tsserver = { maxTsServerMemory = 8192 },
          },
        },
      })

      opts.setup = {
        eslint = function()
          -- automatically fix linting errors on save
          vim.api.nvim_create_autocmd("BufWritePre", {
            pattern = { "*.tsx", "*.ts", "*.jsx", "*.js" },
            callback = function()
              vim.cmd("LspEslintFixAll")
            end,
          })
        end,
      }
      vim.list_extend(opts.servers["*"].keys, {
        { "<C-.>", vim.lsp.buf.code_action, desc = "Code Action" },
        { "<C-,>", LazyVim.lsp.action.source, desc = "Source Action" },
      })
    end,
  },
  {
    "nvim-neo-tree/neo-tree.nvim",
    opts = {
      filesystem = {
        filtered_items = {
          visible = true,
        },
        -- `nvim .` normally opens the tree; inside the herdr app it starts hidden
        hijack_netrw_behavior = (vim.env.HC_TERMINAL_ID or "") ~= "" and "disabled" or "open_default",
      },
      window = {
        width = 35,
        mappings = {
          -- only inside herdr, like the rest of plugins/herdr
          ["<leader>ai"] = (vim.env.HERDR_PANE_ID or "") ~= "" and {
            function(state)
              require("plugins.herdr.neotree_ref").send(state)
            end,
            desc = "Send file path to agent (herdr)",
          } or nil,
          ["<C-y>"] = {
            function(state)
              local node = state.tree:get_node()
              local path = node:get_id()
              local rel = vim.fn.fnamemodify(path, ":.")
              vim.fn.setreg("+", rel)
              vim.fn.setreg('"', rel)
              Snacks.notify(rel, { title = "Path copied" })
            end,
            desc = "Copy relative path to clipboard",
          },
          ["<C-p>"] = {
            function(state)
              local node = state.tree:get_node()
              local path = node:get_id()
              local rel = vim.fn.fnamemodify(path, ":.")
              vim.cmd("wincmd p")
              vim.schedule(function()
                vim.api.nvim_put({ "@" .. rel }, "c", true, true)
              end)
            end,
            desc = "Insert @path into buffer",
          },
        },
      },
    },
  },
  {
    "gbprod/yanky.nvim",
    desc = "Better Yank/Paste",
    opts = {
      highlight = { timer = 250 },
    },
    keys = {
      -- swap p and P in visual mode (won't copy selected text by default)
      { "P", "<Plug>(YankyPutAfter)", mode = { "x" }, desc = "Put Text After Cursor" },
      { "p", "<Plug>(YankyPutBefore)", mode = { "x" }, desc = "Put Text Before Cursor" },
    },
  },
  {
    "folke/flash.nvim",
    event = "VeryLazy",
    ---@type Flash.Config
    opts = {
      modes = {
        char = {
          -- remap ";" and "," to free those keys for other purposes
          keys = { "f", "F", "t", "T", [";"] = "<M-;>", [","] = "<M-,>" },
        },
      },
    },
  },
  {
    "MagicDuck/grug-far.nvim",
    opts = { headerMaxWidth = 80 },
    cmd = "GrugFar",
    keys = {
      {
        "<C-M-f>",
        function()
          if not vim.g.vscode then
            local ext = vim.bo.buftype == "" and vim.fn.expand("%:e")
            require("grug-far").toggle_instance({
              instanceName = "far",
              staticTitle = "Find and Replace",
              prefills = {
                filesFilter = ext and ext ~= "" and "*." .. ext or nil,
              },
            })
          end
        end,
        mode = { "n" },
        silent = true,
        desc = "Search and Replace",
      },
      {
        "<leader>sR",
        function()
          local ext = vim.bo.buftype == "" and vim.fn.expand("%:e")
          require("grug-far").toggle_instance({
            instanceName = "far",
            staticTitle = "Search and Replace",
            prefills = {
              filesFilter = ext and ext ~= "" and "*." .. ext or nil,
            },
          })
        end,
        mode = { "n", "v" },
        desc = "Search and Replace (grug-far)",
      },
    },
  },
  {
    "folke/snacks.nvim",
    ---@type snacks.Config
    opts = {
      lazygit = {
        config = {
          os = {
            editPreset = "nvim-remote",
            edit = 'nvim --server "$NVIM" --remote-expr "luaeval(\'require([[lazygit-edit]]).open([[{{filename}}]])\')" >/dev/null',
            editAtLine = 'nvim --server "$NVIM" --remote-expr "luaeval(\'require([[lazygit-edit]]).open([[{{filename}}]], {{line}})\')" >/dev/null',

            editInTerminal = false,
          },
        },
        auto_close = false,
        win = {
          on_buf = function(self)
            vim.api.nvim_create_autocmd("TermClose", {
              buffer = self.buf,
              once = true,
              callback = function()
                vim.schedule(function()
                  self:close({ buf = true })
                  vim.cmd.checktime()
                end)
              end,
            })
          end,
        },
      },
      zen = {
        toggles = {
          dim = false,
        },
      },
      picker = {
        sources = {
          -- include dotfiles by default (gitignored files stay excluded; toggle with <A-h>/<A-i>)
          files = { hidden = true },
          grep = { hidden = true },
          grep_word = { hidden = true },
        },
        layouts = {
          telescope = {
            reverse = false,
            layout = {
              box = "horizontal",
              backdrop = false,
              width = 0.8,
              height = 0.9,
              border = "none",
              {
                box = "vertical",
                { win = "input", height = 1, border = true, title = "{title} {live} {flags}", title_pos = "center" },
                { win = "list", title = " Results ", title_pos = "center", border = true },
              },
              {
                win = "preview",
                title = "{preview:Preview}",
                width = 0.45,
                border = true,
                title_pos = "center",
              },
            },
          },
        },
        actions = {
          -- lazy wrapper: avoids loading trouble+telescope at startup
          trouble_open = {
            action = function(picker, item)
              require("trouble.sources.snacks").actions.trouble_open.action(picker, item)
            end,
            desc = "smart-open-with-trouble",
          },
          copy_file_path = {
            action = function(_, item)
              local path = item and (item.file or item.text)
              if path then
                local rel = vim.fn.fnamemodify(path, ":.")
                vim.fn.setreg("+", rel)
                vim.fn.setreg('"', rel)
                Snacks.notify(rel, { title = "Path copied" })
              end
            end,
            desc = "Copy file path to clipboard",
          },
          insert_file_path = {
            action = function(picker, item)
              local path = item and (item.file or item.text)
              if not path then
                return
              end
              local rel = vim.fn.fnamemodify(path, ":.")
              picker:close()
              vim.schedule(function()
                vim.api.nvim_put({ "@" .. rel }, "c", true, true)
              end)
            end,
            desc = "Insert @path into buffer",
          },
        },
        win = {
          input = {
            keys = {
              ["<c-t>"] = {
                "trouble_open",
                mode = { "n", "i" },
              },
              ["<c-y>"] = {
                "copy_file_path",
                mode = { "n", "i" },
              },
              ["<c-p>"] = {
                "insert_file_path",
                mode = { "n", "i" },
              },
            },
          },
        },
      },
    },
    keys = {
      { "<leader>gd", false }, -- Free <leader>gd for CodeDiff (LazyVim binds it to the snacks git diff picker)
      -- LazyVim's file history picker moved from <leader>gf (now CodeDiff history) to <leader>gF
      {
        "<leader>gF",
        function()
          Snacks.picker.git_log_file()
        end,
        desc = "Git Current File History (picker)",
      },
      -- LSP
      {
        "gd",
        function()
          Snacks.picker.lsp_definitions()
        end,
        desc = "Goto Definition",
      },
      {
        "gD",
        function()
          Snacks.picker.lsp_declarations()
        end,
        desc = "Goto Declaration",
      },
      {
        "gr",
        function()
          Snacks.picker.lsp_references()
        end,
        nowait = true,
        desc = "References",
      },
      {
        "gI",
        function()
          Snacks.picker.lsp_implementations()
        end,
        desc = "Goto Implementation",
      },
      {
        "gy",
        function()
          Snacks.picker.lsp_type_definitions()
        end,
        desc = "Goto T[y]pe Definition",
      },
      {
        "gai",
        function()
          Snacks.picker.lsp_incoming_calls()
        end,
        desc = "C[a]lls Incoming",
      },
      {
        "gao",
        function()
          Snacks.picker.lsp_outgoing_calls()
        end,
        desc = "C[a]lls Outgoing",
      },
      {
        "<leader>ss",
        function()
          Snacks.picker.lsp_symbols()
        end,
        desc = "LSP Symbols",
      },
      {
        "<leader>sS",
        function()
          Snacks.picker.lsp_workspace_symbols()
        end,
        desc = "LSP Workspace Symbols",
      },

      { "<leader>fF", LazyVim.pick("files"), desc = "Find Files (Root Dir)" },
      { "<leader>ff", LazyVim.pick("files", { root = false }), desc = "Find Files (cwd)" },
      { "<leader>/", LazyVim.pick("live_grep", { root = false }), desc = "Grep (cwd)" },
      { "<leader>sG", LazyVim.pick("live_grep"), desc = "Grep (Root Dir)" },
      { "<leader>sg", LazyVim.pick("live_grep", { root = false }), desc = "Grep (cwd)" },
      { "<leader>sW", LazyVim.pick("grep_word"), desc = "Visual selection or word (Root Dir)", mode = { "n", "x" } },
      {
        "<leader>sn",
        function()
          -- Yank the visual selection into "z register
          vim.cmd('normal! "zy')

          -- Get the contents of the z register
          local text = vim.fn.getreg("z")

          if not text or text == "" then
            return
          end

          -- Escape special characters for search
          text = vim.fn.escape(text, [[\/.*$^~[]])
          text = text:gsub("\n", [[\\n]])

          -- Feedkeys to open search prompt with the selection
          local keys = "/" .. text .. "\r"
          vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes(keys, true, false, true), "n", false)
        end,
        desc = "Search next from visual selection",
        mode = { "v" },
      },
      {
        "<leader>sw",
        LazyVim.pick("grep_word", { root = false }),
        desc = "Visual selection or word (cwd)",
        mode = { "n", "x" },
      },
      {
        "<leader>sr",
        function()
          Snacks.picker.resume({ source = "grep" })
        end,
        desc = "Resume Grep",
      },
      {
        "<leader>fR",
        function()
          Snacks.picker.recent()
        end,
        desc = "Recent Files (all)",
      },
      {
        "<CR>r",
        function()
          Snacks.picker.recent({ filter = { cwd = true } })
        end,
        desc = "Recent Files (cwd)",
      },
      {
        "<leader>fr",
        function()
          Snacks.picker.recent({ filter = { cwd = true } })
        end,
        desc = "Recent (cwd)",
      },
      {
        "<C-/>",
        mode = { "n" },
        function()
          Snacks.terminal(nil, { cwd = LazyVim.root(), win = { position = "right", width = 0.4 } })
        end,
        desc = "Terminal (Root Dir)",
      },
      {
        "<leader>ft",
        mode = { "n" },
        function()
          Snacks.terminal(nil, { cwd = LazyVim.root(), win = { position = "right", width = 0.4 } })
        end,
        desc = "Terminal (Root Dir)",
      },
      {
        -- Custom: allows to pick all files that differ from master (like git diff but includes uncommited files too).
        "<leader>gc",
        function()
          local git_root = vim.trim(vim.fn.system("git rev-parse --show-toplevel"))
          if vim.v.shell_error ~= 0 then
            vim.notify("Not a git repository", vim.log.levels.ERROR)
            return
          end

          local base_commit = vim.trim(vim.fn.system("git merge-base master HEAD"))

          local status_map = {}
          local handle = io.popen(string.format("git -C %s status --porcelain --untracked-files=all", git_root))
          if handle then
            for line in handle:lines() do
              local stat = line:sub(1, 2)
              local file = line:sub(4):gsub('^"', ""):gsub('"$', "")
              status_map[file] = stat
            end
            handle:close()
          end

          Snacks.picker.pick({
            title = "Branch Changes",
            finder = "proc",
            cmd = "sh",
            args = {
              "-c",
              string.format(
                "{ git diff --name-only %s; git ls-files --others --exclude-standard; } | sort -u",
                base_commit
              ),
            },
            cwd = git_root,
            -- Force the picker to use our sort and not re-rank based on fuzzy matching until the user types
            matcher = { sort_empty = true },
            sort = function(a, b)
              -- Priority 1: Has local status (Active)
              -- Priority 2: Committed branch changes (Historical)
              local a_active = (a.status and a.status ~= "") and 1 or 2
              local b_active = (b.status and b.status ~= "") and 1 or 2

              if a_active ~= b_active then
                return a_active < b_active
              end
              return a.text < b.text
            end,
            transform = function(item)
              item.file = git_root .. "/" .. item.text
              item.status = status_map[item.text]
              return item
            end,
            preview = function(ctx)
              local diff_cmd = { "git", "diff", base_commit, "--", ctx.item.text }
              local stat = status_map[ctx.item.text] or ""
              local is_untracked = stat:find("??", 1, true) ~= nil

              if is_untracked then
                Snacks.picker.preview.file(ctx)
              else
                Snacks.picker.preview.cmd(diff_cmd, ctx, { ft = "diff" })
              end
            end,
          })
        end,
        desc = "Branch changes",
      },
    },
  },
  {
    "nvim-mini/mini.ai",
    event = "VeryLazy",
    opts = function()
      local ai = require("mini.ai")
      return {
        n_lines = 500,
        custom_textobjects = {
          o = ai.gen_spec.treesitter({ -- code block
            a = { "@block.outer", "@conditional.outer", "@loop.outer" },
            i = { "@block.inner", "@conditional.inner", "@loop.inner" },
          }),
          f = ai.gen_spec.treesitter({ a = "@function.outer", i = "@function.inner" }), -- function
          c = ai.gen_spec.treesitter({ a = "@class.outer", i = "@class.inner" }), -- class
          t = { "<([%p%w]-)%f[^<%w][^<>]->.-</%1>", "^<.->().*()</[^/]->$" }, -- tags
          d = { "%f[%d]%d+" }, -- digits
          -- override the default textobjects to work better with UPPER_SNAKE_CASE and so on
          e = {
            -- Lua 5.1 character classes and the undocumented frontier pattern:
            -- https://www.lua.org/manual/5.1/manual.html#5.4.1
            -- http://lua-users.org/wiki/FrontierPattern
            -- note: when I say "letter" I technically mean "letter or digit"
            {
              -- Matches a single uppercase letter followed by 1+ lowercase letters.
              -- This covers:
              -- - PascalCaseWords (or the latter part of camelCaseWords)
              "%u[%l%d]+%f[^%l%d]", -- An uppercase letter, 1+ lowercase letters, to end of lowercase letters

              -- Matches lowercase letters up until not lowercase letter.
              -- This covers:
              -- - start of camelCaseWords (just the `camel`)
              -- - snake_case_words in lowercase
              -- - regular lowercase words
              "%f[^%s%p][%l%d]+%f[^%l%d]", -- after whitespace/punctuation, 1+ lowercase letters, to end of lowercase letters
              "^[%l%d]+%f[^%l%d]", -- after beginning of line, 1+ lowercase letters, to end of lowercase letters

              -- Matches uppercase or lowercase letters up until not letters.
              -- This covers:
              -- - SNAKE_CASE_WORDS in uppercase
              -- - Snake_Case_Words in titlecase
              -- - regular UPPERCASE words
              -- (it must be both uppercase and lowercase otherwise it will
              -- match just the first letter of PascalCaseWords)
              "%f[^%s%p][%a%d]+%f[^%a%d]", -- after whitespace/punctuation, 1+ letters, to end of letters
              "^[%a%d]+%f[^%a%d]", -- after beginning of line, 1+ letters, to end of letters
            },
            "^().*()$",
          }, -- g = LazyVim.mini.ai_buffer, -- buffer
          u = ai.gen_spec.function_call(), -- u for "Usage"
          U = ai.gen_spec.function_call({ name_pattern = "[%w_]" }), -- without dot in function name
        },
      }
    end,
  },
  -- {
  --   "nvim-lualine/lualine.nvim",
  --   opts = {
  --     -- optimize lualine performance https://github.com/LazyVim/LazyVim/discussions/326
  --     refresh = {
  --       statusline = 1500,
  --       tabline = 1500,
  --       winbar = 1500,
  --     },
  --     sections = {
  --       --   lualine_a = { "branch" },
  --       --   lualine_b = {},
  --       lualine_c = {
  --         LazyVim.lualine.root_dir(),
  --         { "diagnostics" },
  --         { "filetype", icon_only = true, separator = "", padding = { left = 1, right = 0 } },
  --         { LazyVim.lualine.pretty_path() },
  --       },
  --       --   lualine_x = {},
  --       --   lualine_y = {
  --       --     { "progress", separator = " ", padding = { left = 1, right = 0 } },
  --       --     { "location", padding = { left = 0, right = 1 } },
  --       --   },
  --       lualine_z = {},
  --     },
  --   },
  -- },
  -- {
  --   "mistweaverco/kulala.nvim",
  --   enabled = false,
  --   ft = "http",
  --   keys = {
  --     { "<C-M-r>", "<cmd>lua require('kulala').run()<cr>", desc = "Send the request", ft = "http" },
  --     { "<leader>Re", "<cmd>lua require('kulala').set_selected_env()<cr>", desc = "Send the request", ft = "http" },
  --   },
  --   opts = {
  --     default_env = "local",
  --   },
  -- },
  -- {
  --   "stevearc/overseer.nvim",
  --   opts = {
  --     task_list = {
  --       min_height = 14,
  --       -- direction = "right",
  --     },
  --   },
  --   keys = {
  --     {
  --       "<leader>or",
  --       function()
  --         local overseer = require("overseer")
  --         local tasks = overseer.list_tasks({ recent_first = true })
  --         if vim.tbl_isempty(tasks) then
  --           vim.notify("No tasks found", vim.log.levels.WARN)
  --         else
  --           overseer.run_action(tasks[1], "restart")
  --         end
  --       end,
  --       mode = { "n" },
  --       silent = true,
  --       desc = "Rerun last task",
  --     },
  --     {
  --       "<leader>os",
  --       function()
  --         local overseer = require("overseer")
  --         local tasks = overseer.list_tasks({ recent_first = true })
  --         if vim.tbl_isempty(tasks) then
  --           vim.notify("No tasks found", vim.log.levels.WARN)
  --         else
  --           overseer.run_action(tasks[1], "stop")
  --         end
  --       end,
  --       mode = { "n" },
  --       silent = true,
  --       desc = "Stop last task",
  --     },
  --   },
  --   config = function(_, opts)
  --     require("overseer").setup(opts)
  --     require("overseer").register_template({
  --       name = "npm run test {name}",
  --       params = {
  --         name = {
  --           type = "string",
  --           -- Optional fields that are available on any type
  --           name = "Test name",
  --           desc = "Test to run",
  --           order = 1, -- determines order of parameters in the UI
  --           optional = false,
  --         },
  --       },
  --       builder = function(params)
  --         return {
  --           cmd = { "npm" },
  --           args = { "run", "test", params.name },
  --         }
  --       end,
  --       condition = {
  --         callback = function(search)
  --           return vim.fn.filereadable(vim.fn.findfile("package.json", search.dir .. ";")) == 1
  --         end,
  --       },
  --     })
  --   end,
  -- },
  {
    "folke/persistence.nvim",
    event = "BufReadPre",
    opts = {},
    enabled = false,
  -- stylua: ignore
  keys = {
    { "<leader>Qs", function() require("persistence").load() end, desc = "Restore Session" },
    { "<leader>QS", function() require("persistence").select() end,desc = "Select Session" },
    { "<leader>Ql", function() require("persistence").load({ last = true }) end, desc = "Restore Last Session" },
    { "<leader>Qd", function() require("persistence").stop() end, desc = "Don't Save Current Session" },
    },
  },
  {
    "nvim-telescope/telescope.nvim",
    dependencies = { "nvim-lua/plenary.nvim" },
    opts = {
      defaults = {
        path_display = {
          "smart",
        },
        layout_config = {
          prompt_position = "top",
        },
        sorting_strategy = "ascending",
      },
    },
  },
}
