# AI Link: how Datum Plan does it, and how to add it to another Datum app

Datum Plan's AI Link lets the user's own AI assistant (Claude Desktop today, through the Model Context Protocol, MCP) read and change the document open in the app. This brief describes every part of it, with the file in Datum Plan that holds each part, so another Datum app can build the same thing in its own chat. Paste the parts you need there.

## 1. What the user sees

- **One button:** Home › AI Link. It turns the link on or off and shows a three-step dialog: (1) switch the link on, (2) add the app to Claude Desktop once, (3) ask. The option is remembered: the link comes back on when the app restarts.
- **The assistant works on what is open,** in the same window: "Add a 3-day pump test after task 24 and link handover to it", "Which tasks are late and why?".
- **Every change shows at once and is one Undo step.** A toast names what the assistant did ("the assistant added 2 tasks. Undo (Ctrl+Z) takes it back.").
- **Nothing is saved** unless the user asks. Nothing listens when the link is off. Only programs on this computer can reach it, with a key that changes each time.
- **A second way without the window:** `datum-cli mcp plan.dplan` (and `Datum Plan.exe --mcp-file`) serve the same tools on files, for assistants such as Claude Code.

## 2. How it fits together

```
Claude Desktop ──stdio (MCP, JSON-RPC, one message per line)──▶  App.exe --mcp   (the bridge: no window)
                                                                     │  reads ai-link.json (port, key, pid)
                                                                     ▼
                                    127.0.0.1:<random port>, one JSON line: {"key","name","arguments"}
                                                                     ▼
                               The open app window ──▶ tool runs on the open document (engine)
                                                       ──▶ {"ok": result} or {"err": message}
                                                       ──▶ event "ai-change" to the UI (redraw, toast)
```

There are three pieces:

1. **The tools**, in the engine crate. These are pure Rust and unit-tested. Each tool has a name, a description, a JSON input schema, annotations and a handler.
2. **The link**, in the Tauri shell. It has a localhost listener in the window and a bridge mode of the same exe for Claude to start.
3. **The UI**: the button, the dialog, and the toasts and redraws when the assistant changes something.

## 3. The parts, one by one

### 3.1 The tool module (engine) — `crates/core/src/assist.rs`

- **`tools() -> Value`:** the list for `tools/list`. Each entry is `{ name, description, inputSchema }`. Small helpers (`obj(props, required)`, `uid()`, `uids()`) keep the schemas short. About 215 tools in Plan, in groups (base, window, setup, sheets, many plans, print).
- **Annotations on every tool, computed and not hand-written:** `readOnlyHint` (does not change the document), `destructiveHint` (`delete_*`, set/clear baseline, save, merge…) and `openWorldHint: false`. Claude Desktop groups tools by these; read-only tools are listed separately.
- **`changes(name) -> bool`:** the one list of tools that change the document. The window uses it to decide when to redraw and announce a change. The annotations come from it.
- **`call(doc, fmt, today, name, args) -> Result<Value, String>`:** the dispatcher. **Every change goes through the engine's named operations** (`Doc::apply(Op…)`), the same ones the UI sends. So each assistant change is checked like the user's own and is one Undo step. Undo names are generated from the operation, so the Undo list says what the assistant did.
- **`INSTRUCTIONS`:** sent at `initialize`. It covers:
  - what the app is;
  - read before you change (`plan_summary`, `get_tasks`, `get_task`);
  - ids are uids;
  - date and duration formats;
  - ask before deleting, setting a baseline or saving;
  - never save unless asked;
  - work only through the tools: never drive the window through the screen, never start a second copy.
- **Prompts:** `prompts()` and `prompt(name, args)` give ready-made requests such as `plan_project(goal, start, team)`, `status_report(period)` and `schedule_review`.
- **Lists of who runs what:**
  - `WINDOW_TOOLS` are tools only the window can run: tabs, views, filters, open/save/close, PDF of a view.
  - `MANY_PLANS` are tools that read or write other files; `MANY_PLANS_CHANGE` is the subset that changes something.
  - The file server leaves both groups out.
- **Results are small and paged.** `get_tasks` takes fields, a filter and an offset/limit. Comparisons stop at 300 lines and report how many more there are. Dates in results are `YYYY-MM-DD`.
- **Error messages tell the assistant what to do next:** "uid is needed (a task uid from get_tasks)", "No such plan; see list_plans", "This plan has no .dplan file yet: ask the user to save it once".

### 3.2 The link in the window — `src-tauri/src/ai.rs`

- **`start(app)`:**
  1. Binds `127.0.0.1:0`, so the system picks a free port.
  2. Makes a 128-bit key (`key()`).
  3. Writes `{port, key, pid}` atomically to `ai-link.json` in the app's settings folder (`settings_dir()`: `%APPDATA%\<identifier>`, `~/Library/Application Support/<identifier>`, or `$XDG_CONFIG_HOME/<identifier>`).
  4. Starts the listener thread.
- **`listen` / `serve`:**
  - Calls are handled one at a time.
  - Each connection is one JSON line in and one out.
  - Requests are capped at 8 MB (`MAX_LINE`), with a 10 s read timeout.
  - The key is compared in constant time.
  - A wrong key gets "switch the AI Link off and on".
- **`keep(...)`:** a small thread that rewrites `ai-link.json` if it disappears. A second copy of the app may write its own file and delete it when it closes; this keeps the first window reachable.
- **`ours(f)`:** checks the pid, so `stop()` removes only this window's file.
- **`stop()`:** forgets the key, wakes the listener so it ends, and removes the file if it is ours.
- **`run(app, name, args)`:**
  - Locks the app state and runs the tool. Window tools are matched first, then the many-files tools, then `assist::call` on the open document.
  - Wraps the call in `guard` (a panic becomes an error instead of a crash).
  - Regroups the view if needed.
  - Emits **`ai-change`** with the new state and the tool name, so the UI redraws and toasts.
  - Window-only actions emit **`ai-ui`**: show a view, a table, a report, select a task, zoom.
- **`_tools`:** an internal call that returns the open window's tool list. The bridge uses it, so a newer app version's tools reach Claude without reinstalling the extension.
- **`view_state`:** the UI reports what it shows (view, table, filter, selection), so the `get_view` tool can answer.
- **`save_view_pdf`:** the window lays out the view with the page setup and writes the PDF to Downloads. The call waits for the window to say it is done (`pdf_done`), and only the file the assistant asked for may be written (`pdf_asked`).

### 3.3 The bridge — the same exe with `--mcp` (`ai::bridge`, `ai::answer`, `ai::forward`)

- `main()` checks the arguments first. With `--mcp` it runs the bridge and returns, so no window opens.
- **`bridge()`** reads MCP messages from stdin, one per line, and writes replies to stdout, one per line, flushing each.
- **`answer(msg, call)`** handles these messages:

  | Message | Reply |
  |---|---|
  | `initialize` | protocolVersion echoed, capabilities `tools` and `prompts`, `serverInfo`, `instructions` |
  | `ping` | empty result |
  | `prompts/list`, `prompts/get` | the ready-made requests |
  | `tools/list` | the window's list (via `_tools`), else the bridge's own |
  | `tools/call` | `{content:[{type:"text", text: pretty JSON}], isError}` |
  | a notification | no reply |
  | an unknown method | error -32601 |
  | a line that is not JSON | error -32700 |

- **`forward(name, args)`:**
  - Reads `ai-link.json` and connects with a 3 s timeout.
  - Allows up to 600 s for the answer (long tools such as risk runs).
  - When the window is closed or the link is off, it returns one clear message: "open the app and click Home › AI Link; do not use the screen or start another copy".

### 3.4 Getting into Claude Desktop

- **The extension `App.mcpb`** (`ai::extension(dir)`) is a zip holding:
  - `manifest.json` (MCPB `manifest_version` "0.3", `server.type: "binary"`, `entry_point: server/<app>.exe`, `mcp_config: { command: "${__dirname}/server/<app>.exe", args: ["--mcp"] }`, the tool names and descriptions, `"tools_generated": true`, `"prompts_generated": true`, `compatibility.platforms`);
  - the icon;
  - a copy of the app's own exe as the server.

  The dialog saves it to Downloads and shows it in Explorer. The user drags it into Claude Desktop (Settings › Extensions) and clicks Install.

  It keeps working after app updates, because the bridge only passes calls on and the tool list comes from the open window.
- **The fallback, `setup_claude()`:** adds `mcpServers.<app> = { command: <exe>, args: ["--mcp"] }` to `claude_desktop_config.json`.
  - It keeps everything else in the file.
  - It writes a `.bak` copy first and writes atomically.
  - It refuses to touch a file that is not valid JSON.
  - On Windows, the packaged Claude Desktop keeps the file under `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude\`, not under `%APPDATA%\Claude\`; `claude_config()` looks there first.
- **`info()`** gives the dialog its facts: link on or off, exe path, config path, whether the config already names this exe, and a JSON snippet to copy by hand.

### 3.5 Without the window — `crates/core/src/mcpfile.rs`

- `datum-cli mcp [FILE]` and `App.exe --mcp-file [FILE]` serve MCP on stdio directly against a document file. There is no window and no bridge.
- File tools replace the window tools: `open_plan`, `new_plan`, `list_templates`, `save_plan`, `save_plan_as` (overwrite only when asked) and `export_plan` (format by extension).
- Every one-document tool of `assist` is served; window and many-files tools are left out (176 tools in Plan).
- The instructions are file-specific: nothing is written until `save_plan`.
- Adding it to Claude Code: `claude mcp add datum-plan -- datum-cli mcp plan.dplan`.

### 3.6 The UI — `ui/src/ai.tsx`

- **`aiOn` signal:** the ribbon button shows its state, and the status bar shows a small "AI Link is on" mark.
- **`initAi()`** listens to two events:
  - `ai-change`: replace the app state, redraw, and toast what the assistant did (a `DID` map of tool name to words: "added tasks", "linked tasks", …);
  - `ai-ui`: change the view, table, filter or selection, or print.
- **The `aiLink()` dialog** has the three numbered steps (switch on; add to Claude Desktop, with a button that saves the `.mcpb` and a fallback that edits the config; ask, with example questions). A second section explains the file mode with the command to copy.
- **Help entry** `ailink`; a guide section in both languages.

### 3.7 Covering the whole app — `docs/AI-TOOLS.md`

A table maps every ribbon group and view to its tools (✅ has a tool, 🔜 planned, — on purpose not). The rule: every command has a tool, so the assistant never needs the screen. The coverage was built in batches, one release each: driving the window, project setup, sheets, many plans, print and reports.

## 4. Rules that keep it safe

1. Listen on 127.0.0.1 only, on a random port, and only while the link is on.
2. Use a new random key every time the link is switched on. Keep it in a file only the user can read, and compare it in constant time.
3. Cap request size and read time, and handle one call at a time on the app's own lock.
4. Make every change through the engine's operations, so it is validated, undoable and announced.
5. Never save, delete or set a baseline unless the user asked. The instructions and the tool descriptions say so, and the tools are annotated destructive.
6. Write files only to the place the user expects (Downloads, or the path given), and never over an existing file unless the assistant passes `overwrite: true` (from the user).
7. A panic in a tool is an error, not a crash (`guard`).
8. There is no telemetry, and no account. The link runs through the user's own assistant app.

## 5. Tool design rules (what worked)

- Names are verbs and nouns in snake_case, grouped by prefix: `get_*`, `list_*`, `set_*`, `add_*`, `delete_*`.
- Read tools come first in the list and in the instructions: summary → list → one item.
- Objects are identified by stable ids (uids), never by row numbers, which change. Where users think in row IDs, as in predecessors, say so in the description.
- Every input is text in the app's own formats: dates `YYYY-MM-DD`; durations `5d`, `3w`, `4h`; links `12FS+2d`. The engine's parsers do the work.
- Changes to many items are all-or-nothing, as one operation.
- Descriptions name the related tools ("uids from get_tasks", "see list_fields").
- Results are JSON, short and paged, and include what the assistant needs next (the new uids after `add_tasks`).
- An escape hatch for the rest: `apply_operation` takes any engine operation (the same JSON as `datum-cli ops`), marked destructive.

## 6. Tests to copy

In `src-tauri/src/ai.rs`:

| Test | What it checks |
|---|---|
| `the_bridge_lists_tools_and_says_when_the_window_is_closed` | initialize, tools/list, a call with the window closed returns `isError`, an unknown method gives -32601, prompts, and the annotations |
| `claude_changes_the_open_plan_through_the_bridge` | a real listener on a document: `add_tasks` through `forward` changes it; a wrong uid is an error; a wrong key is refused |
| `the_extension_holds_a_manifest_the_icon_and_the_bridge` | the zip's manifest fields, the icon, and the exe copy's size |
| `a_window_keeps_its_link_file_and_leaves_another_windows_alone` | the `keep` and `ours` behaviour |
| `keys_differ` | two keys are never the same, and each has 32 characters |

Elsewhere:

- In `assist.rs`, the annotations of a few known tools; and one test per tool group running `call` on a template document.
- In `tests_ui/run.cjs`, the dialog's steps; an `ai-change` event redraws and toasts.

## 7. Steps to add it to another Datum app

1. **Engine:** create `assist.rs`.
   - `tools()` starts with 10–20 tools: summary, list, get one, add, set fields, delete, plus the app's core actions (for Plot: open data, fit, export a chart, for example).
   - Add `changes()`, the annotations, `INSTRUCTIONS`, two or three prompts, and `call()` through the app's existing operations or undo stack.
   - Unit-test each tool on a sample document.
2. **Shell:** copy `ai.rs`.
   - Change `IDENT` to the app's Tauri identifier.
   - Rename `datum-plan` in the manifest and config keys.
   - Point `run()` at the app's state and `assist::call`.
   - Wire `--mcp` (and later `--mcp-file`) at the top of `main()`.
   - Add the Tauri commands `ai_info`, `ai_link(on)`, `ai_setup_claude`, `ai_add_to_claude` (writes the `.mcpb`) and `ai_view_state`.
   - Save `ai_link` in the app's options and start the link at launch when it is on.
3. **UI:** copy `ai.tsx`.
   - Add the ribbon button and the status mark.
   - Listen to `ai-change` and `ai-ui`.
   - Adapt the toast words and example questions to the app.
4. **Files without the window** (optional, later): `mcpfile.rs` and a `mcp` command in the app's CLI, when it has one.
5. **Coverage map:** a `docs/AI-TOOLS.md` like Plan's, then grow the tools in batches until every command has one.
6. **Docs and checks:** a help entry, a guide section in both languages, a CHANGELOG line, the tests above, and `cargo deny check` (the extension needs the `zip` crate).

Later, if three or more apps carry it, the link and bridge (`ai.rs`, apart from `run()`) could become a shared crate, `datum-mcp`. Each app would then give only its tools, its identifier and its run function.

## 8. Lessons from building it in Plan

- **One-click install matters.** Editing Claude Desktop's settings by hand was too hard ("No servers added"), so the `.mcpb` extension became the main way and editing the config became the fallback (0.9.3).
- **Claude Desktop lists read-only tools in their own group.** When it seemed to show only 40 tools, those were just the read-only group (0.9.8). Annotate tools correctly and say so in the dialog.
- **The packaged Windows Claude Desktop keeps its config in its own package folder**; look there first (0.9.4).
- **A second copy of the app took over the link file** (an assistant started one to "see" the plan). The fix was the keeper thread, the pid check, and an instruction never to start another copy or use the screen (0.9.9).
- **New tools need no reinstall:** `tools_generated` plus the window's own `_tools` list (0.9.10).
- **Cover every command.** Without a tool for something, the assistant falls back to screenshots and clicking. The coverage map and the batches fixed that (0.9.10–0.9.14).
- **Terms:** a link to the user's own assistant through MCP is fine. An in-app chat panel driven by the user's Claude login is not built (0.9.7).
- **Public text speaks of the "AI Link", with one line that it connects to Claude Desktop through MCP for now.**
