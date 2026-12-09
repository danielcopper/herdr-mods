# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| Latest  | Yes       |
| Older   | No        |

Only the latest release of each mod receives security fixes.

## Reporting a Vulnerability

If you discover a security vulnerability in one of these mods, please report it responsibly:

1. **Do NOT open a public GitHub issue.**
2. Use [GitHub Security Advisories](https://github.com/danielcopper/herdr-mods/security/advisories/new) to report
   privately.
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

You should receive a response within 7 days.

## Scope

### lasso

lasso runs inside the herdr app as a mod, with the rights herdr gives a mod, and holds no credentials of its own.

- **GitHub and Azure DevOps** are reached only through `gh` and `az`, with their own logins; the board passes them no
  token and keeps none. What it reads and writes there is what those logins may: your projects' items, issues, pull
  requests, notifications and work items, and the changes you make on the board (a status, a column, an assignee, a new
  work item).
- **Programs** run through herdr's `exec`: `gh`, `az`, and `sh` scripts that find gh and az by your shell's path, list
  the git repositories in your repo folders (with `git`, on this machine or the one chosen in the start dialog), and
  read Claude Code's sessions (`ps` and the files below). A started session runs the agent and first message the start
  dialog shows, in a new herdr tab or space.
- **Files read**: the settings file, `~/.config/herdr-app/lasso/settings.json`; Claude Code's session files
  (`~/.claude/sessions/<pid>.json`, or under `CLAUDE_CONFIG_DIR`; never the `.key` files beside them) and their task
  lists, of sessions whose process runs.
- **Files written**: the settings file, by the settings page and the board's own changes (hidden columns, repos turned
  off); a request file under `~/.cache/herdr-app/lasso/` for a move on Azure's taskboard, which `az` reads. Each view's
  last read is kept in herdr's localStorage, with the items' titles, keys, people and labels as they were read.
- **Descriptions**: an item's description is drawn by herdr's TextView without its images, which are never loaded; its
  links open in the browser, http and https only.
- **Logs**: herdr's log gets a line per gh, az and sh run (the program, how long it took, its outcome and the view's id,
  without its arguments); a view's id where its saved state is not saved, with the reason (its size, or the first line
  of the store's error), and where it is dropped, with the first line of the error that dropped it; the start dialog's
  repo keys and folder paths, with the name of the machine chosen there, where a key is in more than one folder, a
  repo's remotes are not read (with git's exit status) or a path holds a line break; and the stack of an unexpected
  error.

### campfire and campfire-claude

campfire runs inside the herdr app as a mod; campfire-claude runs inside Claude Code as a plugin. Neither holds
credentials.

- **campfire** reads herdr's terminal labels and asks, with herdr's `fetch`, the helper process the label `campfire` on
  its terminal names: it takes the label only in the form `http://127.0.0.1:<port>#<token>`, asks only
  `http://127.0.0.1:<port>/conversation` (with `?version=<n>`, and the header `x-campfire-on-screen: 1` while herdr
  draws it and it could show a permission request), sends the messages typed into its text field, a stop, the taking
  back or discarding of a held message, and the answer to a permission request (`once`, `always` or `reject`) with
  `POST` to `/send`, `/stop`, `/take-back`, `/discard` and `/reply` there, and sends the token in the request header
  `x-campfire-token`; a terminal of another machine it leaves alone. It reads only its own settings file
  (`campfire/settings.json` in herdr's configuration folder), writes no files and keeps nothing; it writes the clipboard
  only with the text Ctrl+X cuts in its text field. It runs `sh`, which pipes two lines into `hc connect`, to read
  herdr's layout document (`doc.get`) and to write it back (`doc.set`) with only these changes: a terminal and its chat
  put into a row of their own, the `hidden` flag set on one of a pair's two, or taken off a chat left hidden outside a
  pair or a terminal so left that carries the label `campfire.paired` or is its own; and `hc label` to write the labels
  `campfire.chat` and `campfire.paired` on its terminal, or clear `campfire.chat`; and `hc keys <terminal> esc` to press
  Escape in its own terminal to stop an answer, only while herdr reports that terminal working or waiting on the person,
  or, where herdr lists no agent for it, while the helper process says an answer runs; at most one Escape a second. It
  runs herdr's `pane.focus` on the pane a pair shows, `pane.split` from a copy opened as an overlay (a chat beside a
  terminal whose label names a helper process), and `pane.close` on its own pane once its terminal's pane is gone and on
  a chat left hidden whose terminal is in no tab. An answer is drawn by herdr's TextView without its images, which are
  never loaded, as lasso draws a description.
- **campfire-claude** starts, with each interactive Claude Code session in a herdr terminal, its helper process
  (`node`), with the session's environment, and a new one, the old one stopped, after `/clear`, `/resume`, a branch
  (each a new conversation) or a restart inside the process, never after a compaction; the session's end (`/exit` too)
  stops it. With the session's start it also opens the chat beside the terminal, unless the terminal's label
  `campfire.chat` names one: `hc get` reads the label, `herdr-app ls` finds the terminal's pane,
  `herdr-app do pane.split` opens campfire there with the terminal's address in its props, and `hc label` names the
  chat's pane; when the session ends but for `/clear`, `/resume` and the reason `other` (a restart inside the process,
  or a SIGINT, SIGTERM or SIGHUP), `herdr-app do pane.close` closes the pane that label names, whatever it holds, and
  `hc label` clears the label, also where herdr no longer has that pane. Outside a herdr terminal, or in a run with
  nobody at the prompt (`claude -p`), it starts nothing. Once the helper names its address on its standard output,
  campfire-claude reports to it what the session writes as it comes (the text and thinking of the main conversation's
  answers, where a tool call starts and a model response stops, and where a turn begins and ends, and the session's
  state, never a tool's input or output, nor anything of a sub-agent, and which permission request it held was answered
  in the terminal, and after a failed report which ones it still holds), with `POST http://127.0.0.1:<port>/live` and
  the token in `x-campfire-token`: the one network host it declares. While its reports fail, it sends the session's
  state again every 5 seconds, one request at a time, until one gets through. It takes the chat's messages, stops,
  take-backs and discards from its helper's standard output, and only while that helper runs, and holds the session's
  permission requests (also a sub-agent's, while a chat is on screen) for the chat: it sends each to the helper with
  `POST http://127.0.0.1:<port>/ask` and the token, as the tool, the call's whole input (for a tool whose dialog heads
  with a command, file, address, search or pattern, that field, the description and every other field by its name, such
  as an edit's old and new text; for any other tool, Agent and Skill among them, the input as JSON), the rule the
  session suggests as text and the sub-agent's name (the description and type the session lists the agent with), and
  applies the chat's answer: allow, allow with the suggested rules and folders (a change of mode only where the
  suggestion holds nothing else), or refuse; it holds none a person's own `PermissionRequest` hook decided, and no
  question or plan approval, and reports for each take-back or discard whether it took the message out of its queue or
  the session had already taken it: it submits a message to the session as the person's own words
  (`$.prompt.submit({ text, asUser: true })`), which expands no `@` file mention and no image, and a stop ends the
  conversation's running turn (`$.turn.abort`).
- **The helper process** reads the session's transcript (the file Claude Code names for the session, under
  `~/.claude/projects/`, or `CLAUDE_CONFIG_DIR`'s `projects/` where that is set) again once its size or time changes,
  and serves only the text of the messages typed at the prompt (a slash command as its name and arguments, a shell
  command run with `!` as its command line), of the answers and of what a built-in command or a shell command run with
  `!` wrote (its standard output and error), and of the thinking campfire-claude reported, kept in memory while the
  helper runs, never tool calls, their output or images. It refuses to start for a transcript that is no `.jsonl` file
  there, or a terminal id not shaped as herdr's. It listens on `127.0.0.1` at a port the system picks, and answers only
  a request that carries its random 128-bit token in the header `x-campfire-token`; it writes its address and the token
  into the terminal's label with herdr's `hc label`, and removes them when it ends, unless another helper has written
  its own there since. Whoever can read the terminal's labels through herdr can ask it for the conversation; the token
  keeps out other programs and users that only reach the port; a report it takes only with the token too, as JSON of at
  most 4 MiB. With the token it also takes a message (into the running answer or held until the session is idle), a
  stop, the taking back or discarding of a held message, and the answer to a permission request campfire-claude holds,
  and writes each but the last as one line on its standard output for campfire-claude, which takes the answer as the
  reply to its `/ask`; answering a take-back or discard of a held message only once campfire-claude reports it, or after
  5 seconds without a report, so whoever can read the terminal's labels through herdr can also type into the session and
  allow what it asks to run. It keeps an open permission request in memory only while campfire-claude waits for its
  answer, and serves it to the chat with the conversation. It opens no connection of its own. It ends with the session's
  process, which it checks every two seconds. It writes nothing but the label, and logs only to Claude Code's debug log,
  through campfire-claude; where it cannot start or ends with an error, campfire-claude shows one line in the session's
  terminal with the step, or the exit code and the helper's last line on stderr.
