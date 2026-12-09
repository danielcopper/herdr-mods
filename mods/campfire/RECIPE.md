# campfire

The conversation of a Claude Code session in a herdr terminal, as a chat in the terminal's place: the messages you typed
as bubbles, the answers' text formatted as Markdown, lists and tables included. Chat and terminal are a pair that swaps
in place, and the session in the terminal runs on untouched.

campfire shows the conversation as it is written: an answer's text and the thinking before it piece by piece, and a
small fire while the session works. A text field below it sends your messages into the running answer or holds them
until the session is idle, sends now, and stops the answer; the session's permission requests stand above it, to be
answered from the chat. Tool steps and images come later.

campfire is in beta: what it shows and how it behaves may still change between releases.

![campfire](preview.png)

## What you see

- A new interactive Claude Code session in a herdr terminal opens its chat by itself, in the terminal's place: chat and
  terminal are a pair, one of the two shown where the terminal was, at its size, and the other hidden. A new pair shows
  the chat, or the terminal as the settings file says, with the keyboard in the one shown; a swap shows the other one
  and gives it the keyboard, and a pair shows after a restart of herdr what it showed before. The panes beside the pair
  keep their sizes.
- A column up to 680 px wide in the middle of the pane: your messages as bubbles at the left (or the right, as the
  settings file says), on the theme's raised color with a stripe in their tone at the outer edge, or tinted whole in it;
  a slash command you ran as `/<command> <arguments>` and a shell command you ran with `!` as `! <command>`, in herdr's
  terminal font; each answer's text, what a built-in command such as `/context` wrote, and what a shell command wrote as
  a code block, across the column at 14.5 px, selectable. A message of yours that follows anything but another of yours
  starts the next exchange, 36 px below it.
- What is said (your messages and the answers) stands in the UI typeface; what is done (a thinking's line, the working
  line, a queued message's "Wartet") in herdr's terminal font, smaller. Colour means state, in herdr's colors: working
  for what runs, blocked for a request, the accent for the selected answer; a finished thinking is grey. Only the text
  field and a request have a border; only the dot of a running thinking and the square that stops an answer pulse,
  beside the fire.
- A thinking as a line: a pulsing dot and "Denkt …" with its text below while it lasts, then "▸ Gedacht" with its
  duration at the right ("9 s"): by default it stays open ("▾") for three seconds after it ends, then folds to that line
  (one that had ended before the chat loaded shows folded), or it stays open as the settings file says, or never shows
  with "hidden"; a click opens a folded one and folds an open one, one in its three seconds too, and it stays as the
  click left it. Claude Code sends a thinking's text only where its settings set `showThinkingSummaries` to `true`; a
  thinking without text shows "Denkt …" alone while it lasts, then "Gedacht" with a grey dot in place of the arrow,
  which a click does not open.
- While the session is busy, the working line below the newest row: campfire's fire (`fire.gif`, drawn by
  `scripts/campfire-fire.mjs`) and "Arbeitet", in the theme's working color.
- An answer's text grows as it is written and ends as the row the saved conversation holds, at the same height. The list
  stays at its end while it grows; scrolled up, it stays where it is until scrolled back to its end.
- Without campfire-claude's reports (an older campfire-claude, or none reached the helper process), a line at the bottom
  says that live updates are missing; the chat then shows the saved conversation as it changes.
- Below the conversation the text field, framed, its frame stronger while it has the keyboard, "Nachricht an Claude
  Code" while it is empty, one line high with its control at its right inside the frame: an arrow that sends, dimmed and
  taking no click while the field holds no text, or a square in the working color that pulses and stops while an answer
  runs, also while the session waits on you (a permission prompt, a question), and while herdr reports the terminal
  working or waiting on you with no answer running (a question from a Code Mode script that outlived its turn). It grows
  with its text up to 8 lines, its control at the bottom right, then scrolls. A message sent shows as your bubble at
  once. One queued stands above the field as a line, "Wartet" with its first line, until the session takes it, then as
  your bubble; one that could not be sent stands there as "Nicht gesendet:" with the reason. Each offers "Jetzt senden",
  "Zurück ins Feld" (its text back into the field, before what the field holds) and "Verwerfen". Without
  campfire-claude's reports the field sends nothing and says so above it. The chat offers only what the helper process
  names in its capabilities: a helper that names none gets no field and no square that stops.
- While an approval (a permission request of the session) is open, it stands above the text field as a card with a
  stripe in the blocked color, "Anfrage", the tool, all the call would do (its command, and each other field under its
  name, on the theme's canvas, its description as plain text) and its answers numbered, the oldest of several, and it
  has the keyboard; the field is locked meanwhile: it offers no arrow, and a held message no "Jetzt senden".
- The list opens at its newest row. It stays hidden until the rows near its end are measured, so it does not jump; after
  a change of width or zoom it stays shown, its rows at their last heights until they are measured anew.
- Without a conversation a line in the middle says why, a ring before it, or a dot in the blocked color for a failure:
  no terminal, no helper process of campfire-claude for the terminal, loading, not reachable (with the helper's or
  fetch's reason, or after 15 s without an answer), or no messages yet. Rows of the conversation it could not read it
  counts, in a line below the list, or in its place where it could read none. A problem with the settings file it names
  in a line below the list, and the setting at fault then takes its default. Where herdr's layout document cannot be
  read or written, a line below the list says so, and chat and terminal stay side by side until a later try makes them a
  pair; a line says so too where chat and terminal do not lie side by side in one row, or where the terminal's labels
  `campfire.chat` and `campfire.paired` cannot be written, and a line with a ring where herdr has kept a change of its
  own unsaved through three rounds of reads. Where the helper process stops answering once the conversation shows, a
  line below the list says why, the rows of the turn under way and the working line go, and the chat asks again every
  second.

## Settings

`~/.config/herdr-app/campfire/settings.json`, read every second; without it the defaults hold:

```json
{
  "thinking": "folds",
  "thinkingFoldSeconds": 3,
  "start": "chat",
  "bubbleSide": "left",
  "bubbleLook": "stripe",
  "bubbleTone": "blue"
}
```

`thinking`: `"shown"` (stays open), `"folds"` (folds to one line with its duration `thinkingFoldSeconds` after it ends)
or `"hidden"` (never shown). Thinking shows only from the moment the helper process started: none from before, after
`/clear` or `/resume`. Its text needs Claude Code's setting `showThinkingSummaries`.

`thinkingFoldSeconds`: a number from 0 to 60, how many seconds a thinking stays open after it ends before it folds,
where `thinking` is `"folds"`; 0 folds it at once. A click in that time folds it at once.

`start`: `"chat"` or `"terminal"`, which of the two a new session's pair shows first. A pair made already keeps what it
shows; a chat the swap opens shows the chat.

`bubbleSide`: `"left"` or `"right"`, where your messages stand in the column.

`bubbleLook`: `"stripe"` (on the theme's raised color with a stripe in their tone at the outer edge) or `"fill"` (tinted
whole in their tone).

`bubbleTone`: `"blue"`, `"violet"`, `"teal"`, `"green"` or `"yellow"`, copper's color of that name on a copper theme and
the theme's own on another. Orange and red are left out: they mean running and needing you.

## How it behaves

- The chat belongs to the terminal its props name (`{ "terminal": "t7" }`), which herdr saves with the pane, so it holds
  across reloads and restarts; without one it belongs to none and says so. A chat never takes the terminal that has the
  keyboard; the overlay copy below does.
- campfire-claude opens the chat when an interactive session starts in a herdr terminal: it finds the terminal's pane
  with `herdr-app ls`, splits it with `herdr-app do pane.split` (`direction: "right"`, `mod: "campfire"`,
  `props: { terminal }`) and writes the chat's pane into the terminal's label `campfire.chat`. Where that label names a
  pane, a session started again in the terminal (a restart inside the process, a reload of campfire-claude) opens no
  second chat. A terminal herdr does not show, a run with nobody at the prompt, or a terminal without Claude Code gets
  no chat; where herdr is not running it opens none and says nothing, where herdr refuses the split the session's
  terminal shows one line saying why.
- The chat makes the pair at its first watch: in herdr's layout document (`herdr-app`, read and written with `doc.get`
  and `doc.set` over `hc connect`) it puts terminal and chat into a row of their own that takes the share the two had,
  takes herdr's own row of the two where the split made one, and sets `hidden: true` on the one not shown: the terminal,
  or the chat where the props say `"start": "terminal"` or the settings file does. Its props' `start` wins over the
  settings file. herdr's split gives the new chat the keyboard: where the chat is the one hidden, the chat gives it to
  the terminal (`pane.focus`). A pair already made, one of the two hidden, it leaves as it is. It then writes its pane
  into the terminal's label `campfire.chat`, and `campfire.paired=1` beside it, where the two are not there yet; nothing
  removes `campfire.paired`.
- Each chat reads the document again whenever herdr's panes change. A pair whose row a split of its shown pane crowded
  (herdr puts the new pane into the pair's row) it moves into a row of its own with the shown pane's share. A chat left
  hidden outside a pair, its terminal gone while no chat copy saw it, it shows again, and so a terminal left hidden
  outside a pair that carries the label `campfire.paired` or is its own; a terminal without that label, which another
  tool may have hidden, stays hidden. A chat so shown whose terminal is in no tab it closes (`pane.close`) once herdr
  has that write: herdr starts no copy for a chat that never showed, so that chat could not close itself. The swap and a
  closing chat do the same in their writes.
- A chat shown whose terminal has had no helper process for 10 seconds (Claude Code ended by a signal in a shell, or it
  never ran there) shows its terminal again, and gives it the keyboard where the chat had it. A restart inside the
  process, `/clear` or `/resume` names a new helper process sooner.
- A swap flips which of the two is hidden and gives the shown one the keyboard (`pane.focus`); every other node of the
  document stays as it was. The pane header's switch (a later change) starts it: it opens campfire as an overlay with
  `openOverlay({ mod: "campfire", props: { terminal } })`; that copy, drawn as nothing, swaps the pair of the terminal
  its props name, else of the focused terminal or the focused chat's, and closes. Where that terminal has no chat yet
  but its label `campfire` names a helper process, it opens one beside it with `props: { terminal, start: "chat" }`;
  where it has no helper process, a toast says it gets no chat. A toast also says why where it has no terminal to name,
  where the terminal's chat is not its pair yet, and where herdr shows the terminal in no pane. Until the switch comes,
  `mod.open {name: "campfire"}` opens the same copy as a popup of one pixel (`overlay` in `mod.json`); `mod.open` takes
  no props, so that copy swaps the pair of the focused pane, and the command in "Done when" gives the terminal the
  keyboard first.
- A write to the layout document waits while herdr's panes and tabs and the document disagree (herdr has a change of its
  own it has not written yet, which the write would undo): it reads again every 100 ms, up to 20 times. The chat then
  tries again after 1, 2, 4 and up to 30 watches, as it does after a read or write that failed; the swap says herdr has
  not saved yet. Ids of another machine are left out of the comparison, and a chat of another machine's terminal makes
  no pair.
- Closing the chat shows its terminal again: herdr gives the pair's place to the terminal, still hidden, and the closing
  copy's `close()` frees the label `campfire.chat`, then reads the document every 10 ms until herdr has written that and
  takes `hidden` off it. Where the label cannot be cleared, or a read or the write fails, a notification says so. Where
  herdr has not written it 150 ms after `close()` began, `close()` stops reading and a notification says so, inside the
  250 ms herdr gives `close()` where the read under way takes less than the 100 ms left (not yet measured on a device);
  the terminal then stays hidden until a chat or the swap next writes the document, as it carries `campfire.paired`.
  herdr calls no `close()` for a chat in a tab not shown: its terminal stays hidden until then too, and its label
  `campfire.chat` stays, so the terminal's next session opens no chat; the swap opens one. On herdr's quit the chat's
  pane is still there, and the pair stays as it is. When the session ends (`/exit`, a logout, or campfire-claude turned
  off), campfire-claude closes the chat with `herdr-app do pane.close` and frees the label, also where herdr no longer
  has that pane. `/clear`, `/resume` and the reason `other` keep the chat; `other` is a restart inside the process, and
  also a SIGINT, SIGTERM or SIGHUP: after a SIGHUP the terminal's pane goes and the chat follows it, after the others
  the chat shows its terminal once the helper process has been gone 10 seconds. Where herdr cannot close the chat, the
  label stays, and the chat that comes back with herdr serves the terminal's next session. A chat whose terminal's pane
  is gone (its program ended, or it was killed) closes itself, so no hidden pane stays behind.
- In the text field, Enter sends the text as it is to the steer lane and empties the field: into the running answer,
  after the tool calls under way, or as a turn of its own while the session is idle. Ctrl+X, then Enter, or Alt+Enter
  (pi's key) sends it to the queue lane: campfire-claude holds it until the session is idle. After Ctrl+X (where the
  helper names the queue lane) a line above the field says that Enter now queues and Esc cancels, until Enter, Esc or
  another key, which then does what it does; there is no time limit. Ctrl+X with text selected cuts it, as the field's
  own Ctrl+X does; with several cursors it cuts the selection of the last one only. Ctrl+Enter sends now, as Claude
  Code's `chat:sendNow`: the queued messages leave campfire-claude's queue, the running answer stops, and their texts
  and the field's go to the session as one message once it has stopped (offered only where the helper names `stop`,
  `send` and the queue lane; Claude Code's move of backgroundable work to the background has no counterpart).
  Shift+Enter adds a line. The up arrow in an empty field brings back your last message, again the one before, and the
  down arrow the later ones and the empty field; slash commands and shell commands (`!`) are left out, and once the text
  brought back is changed the arrows move the cursor again. Esc gives the keyboard to the conversation (after Ctrl+X it
  only cancels that), where the up and down arrows, Page Up and Down, Home and End scroll it; scrolled up, it stays
  where it is as text arrives. When the chat's pane gets the keyboard (the swap, a click on its tab, its opening once
  the conversation is there, or herdr's `pane.go`, with `"focusable": true` in `mod.json`), an open approval takes it,
  else the field; while the pane keeps it, the field does not take it back from the conversation.
- The chat speaks to the helper process in the verbs of one protocol for every agent
  (`docs/adr/0001-one-protocol-between-a-chat-and-its-helper.md`), the token in `x-campfire-token`: `POST /send` with an
  id the chat makes, the text and the lane (`steer` or `queue`), `POST /stop`, and `POST /take-back` and `POST /discard`
  with a held message's id; the helper names the verbs and lanes it carries out as `capabilities` in each conversation
  answer. The helper hands each to campfire-claude as a line on its standard output; `POST /reply` with an approval's id
  and its choice answers an approval (below). campfire-claude submits a message with
  `$.prompt.submit({ text, asUser: true })` once: to the steer lane with `wait: false` while the session works, else as
  a turn of its own; to the queue lane at once while the session is idle and no message it submitted waits to start,
  else it holds the message, reports it queued, and submits it once the session is idle, one turn each. "Jetzt senden"
  sends a queued message to the steer lane, which takes it out of the queue; "Zurück ins Feld" and "Verwerfen" take it
  out too, once campfire-claude reports it took the message out of its queue; one the session took meanwhile is neither
  put back nor sent twice: the chat says it went, in a line with a ring, and shows it as sent, and Ctrl+Enter leaves it
  out. Where campfire-claude does not report within 5 seconds, the message stays, with the reason, and a take-back or
  discard it reports later, also one whose report failed first, still brings the text back into the field; "Jetzt
  senden" is refused while a take-out is under way. After a stop the held messages go to the session next. A message the
  session refuses comes back with its reason, and so does a queued one campfire-claude no longer holds. When the
  terminal's conversation changes (`/clear`, `/resume`, a branch), campfire-claude sends the messages it holds to
  neither conversation: the new helper process serves them as returned, and the chat puts them back into the field and
  takes them back; a restart inside the process keeps them queued. When the terminal's helper process changes, a message
  the old one had not taken or could not send goes back into the field too, not to the new one. The square that stops
  presses Escape in the terminal (`hc keys <terminal> esc`), the person's own Stop: it ends the running answer, also
  while the session waits on a question or a permission prompt, whose tool call then does not run, and a Code Mode
  script with the dialog it raised. It presses only while herdr reports the terminal working or waiting on the person
  (`agents()`; where herdr lists no agent for it, while the helper process says an answer runs), never idle or done, and
  once per press: the next only a second after the last, whatever herdr reports meanwhile. Where herdr does not report
  the terminal idle within 3 seconds, a line above the field says the answer did not stop. Where `hc` fails, where the
  terminal is on another machine, and where herdr reports it idle or done while the helper process still says an answer
  runs, campfire-claude ends the conversation's running turn with `$.turn.abort` instead, never a sub-agent's; a stop
  that stops nothing shows its reason above the field until the session is idle. Ctrl+Enter stops the same way; it sends
  its message once herdr no longer reports the terminal working or waiting (where herdr lists no agent for it: once the
  helper process no longer says an answer runs), or once campfire-claude has answered the `$.turn.abort`, or after the 3
  seconds with the line, or at once for a press within a second of the last; campfire-claude holds it until the session
  is idle anyway. A message the person types in the terminal while an answer runs shows as their bubble too. A message
  from the field expands no `@` file mentions and no pasted images, and the terminal shows it as a plugin's prompt.
- An approval (a permission request of the session) that campfire-claude holds stands above the text field, where the
  queued messages stand: the tool, and for a sub-agent's "vom Agenten" with the description of the Agent call that
  started it and its type, as the session lists its agents (its type alone where it does not), with "1 von 2" where
  several are open, the oldest shown; then all the call would do, in full, in an area that scrolls where it is long: for
  a tool whose dialog heads with a command, file, address, search or pattern, that field, the description, and every
  other field of the call under its name (an edit's old and new text, a file's content), for any other tool, Agent and
  Skill among them, its whole input as JSON; then "Möchtest du fortfahren?" and the answers "1. Ja", "2. Ja, und …" and
  "3. Nein". The second names what it applies: the suggested rules and folders, a change of mode only where the
  suggestion holds nothing else; with no suggestion there is none, and "Nein" is 2. The number keys answer it, as do
  Enter on the selection, which the arrow keys, j and k, and Ctrl+N, Ctrl+P, Ctrl+J and Ctrl+K move, and a click; Esc
  refuses; any other key held with a modifier goes on to herdr. A key in the first half second after a request shows (as
  it comes, or once the one before was answered), or a key held down, does nothing, and a click answers at once. While
  it is open it has the keyboard, after the answer the keyboard goes back to the field (or to the next approval), and
  the field is locked as a whole, as the terminal takes no message while its dialog is open: its own text goes nowhere,
  it offers no arrow, and a held message offers no "Jetzt senden"; "Zurück ins Feld", "Verwerfen" and the square that
  stops still stand. A refusal of the conversation's own request stops the running answer (`deny` with `interrupt`); a
  refused sub-agent's request lets the agent go on (`deny`). The chat sends `POST /reply` with the choice `once`,
  `always` or `reject`; a reply the helper refuses, as for an approval the terminal answered meanwhile, shows its reason
  above the field until that approval leaves. Only a helper that names `reply` among its capabilities gets approvals
  drawn.
- campfire-claude holds the conversation's own permission requests (`classic.PermissionRequest`) whenever a helper
  process is reachable and its reports get through; with none it passes the request to the terminal at once. The
  terminal's dialog stays open meanwhile, and whichever answers first wins: when the session stops waiting on the
  person, or the terminal's dialog moves on to the next request, campfire-claude lets the request it held go and tells
  the helper process, which takes it out of the chat; a report of it that fails comes again after the next hello, which
  names the requests campfire-claude still holds, and the helper lets the others go. A refusal in the terminal ends
  every open request of the conversation's running answer. A sub-agent's request it holds only while a chat says with
  its reads that it is drawn on screen (`x-campfire-on-screen: 1`, sent while herdr drew the chat within the last 1.5
  seconds and the chat could show and answer a request: the conversation in reach and `reply` among the helper's
  capabilities; the helper counts only a read it answered): 3 seconds after the last such read, or after the request
  came where none said so, it goes to the terminal for good. A person's own `PermissionRequest` hooks decide first; a
  question (`AskUserQuestion`) and a plan approval (`ExitPlanMode`) pass untouched. A held request waits up to 9 minutes
  per ask of the helper and is then asked again.
- Every second it reads that terminal's label `campfire`, the address and token the helper process of its session writes
  there, and asks that address for the conversation with herdr's `fetch`, the token in the request header
  `x-campfire-token`; a new label is read anew. While the session is busy it asks every 50 ms, with the version it
  holds, so the helper sends the saved rows only once they change. A label that is no helper's
  (`http://127.0.0.1:<port>#<token>`), or a terminal of another machine, counts as no helper process.
- The helper process comes from the Claude Code mod `campfire-claude` (`plugins/campfire-claude/` in this repository),
  which starts it with each interactive Claude Code session in a herdr terminal, again after `/clear`, `/resume`, a
  branch (each a new conversation) or a restart inside the process, and ends it with the session; where it cannot start
  one, or one ends with an error, the session's terminal shows a line saying why. campfire-claude reports the text and
  thinking of each turn, and the session's state, to the helper process as they come; where its reports stop reaching
  the helper process, the session's terminal shows one line saying so, and campfire-claude sends the session's state
  again every 5 seconds until one gets through. The chat reads no session files of its own.

## Built from

- `mods/campfire/`: `main.js` (built from the repository's `src/campfire/` by its `build.mjs`), `mod.json`
  (`{ "place": "none", "title": "Chat", "focusable": true, "overlay": { "kind": "popup", "width": 1, "height": 1, "frame": "none" } }`)
  and `fire.gif`.
- The default export is a `View` drawn with gpui-kit and gpui-base elements: a `v_virtual_list` whose row heights are
  measured off screen, `TextView.markdown` for the answers, `image` for the fire, `window.paint_path` with `PathBuilder`
  for the arrow that sends and the ends of a bubble's and an approval's stripe, `Textarea` for the text field with its
  keys bound by `bind_keys`; the overlay copy draws an empty `div`. `herdr` functions: `terminals`, `panes`, `spaces`,
  `focused` (the overlay copy, a chat after it hid a pane, and whether the chat's pane has the keyboard), `agents`
  (whether its terminal works, for the square that stops), `props`, `settings` (the zoom), `theme`, `appHome`, `home`,
  `readTextFile` (the settings file), the clipboard (`cx.write_to_clipboard`, what Ctrl+X cuts in the field), `exec` and
  `hc` (below, and `hc keys <terminal> esc` to stop an answer), `run` (`pane.focus`, `pane.split`, `pane.close`),
  `notify`, `closeOverlay`, `checking` (no layout writes while `herdr-app check` loads it) and `nextCommand` (`focus`).
  `settings` names herdr's terminal font too, which the chat draws what is done in (`lib/fonts.js`, as lasso).
- Programs: `sh -c 'printf … | hc connect'` with `exec`, for `doc.get` and `doc.set` of the layout document
  (`hc connect` takes its requests on stdin, which `exec` does not give), and `hc label` for `campfire.chat` and
  `campfire.paired`. Network: `fetch` to `127.0.0.1` only. Files: the settings file, read only.
- campfire-claude runs `hc get`, `hc label`, `herdr-app ls` and `herdr-app do` (`pane.split`, `pane.close`) with
  `$.process.run`, and sends the chat's messages and stop with `$.prompt.submit` and `$.turn.abort`.

## Watch out

- `on_size_change` reports window pixels: a row's height is the report scaled back by the width it was measured at.
- herdr's SizeObserver reports a size only when it differs from the last one under the element's id, so a row being
  measured asks again under a new id.
- A row's height counts once two reports in a row agree, or at its 8th report; Markdown over 4 KiB parses after its
  first layout, so such a row stays measured and each later report replaces its height.
- Writing herdr's layout document is no documented command. herdr writes its own changes a moment after it makes them; a
  write from outside that lands before shows "Layout changed elsewhere" and drops herdr's change, hence the wait for
  panes and tabs to agree. A `stack` in place of the pair's row raised that notice in the prototype; the row did not.
- herdr's split reuses the terminal's row (each of the two with half its share) or wraps the terminal in a new row of
  the two; its close of a pane gives a row left with one child to that child, at the row's size, `hidden` and all.
- `panes()` lists a hidden pane too, and `PaneInfo` does not say it is hidden.
- `close(cx)` comes after herdr has taken the pane out of its model, and on quit with the pane still there; it has 250
  ms, so it waits only 10 ms between its reads and stops reading 150 ms in. herdr calls no `close()` for a hidden copy
  or one in a tab not shown.
- lasso's jump to a session's pane focuses a pane `panes()` names, and `panes()` lists a pair's hidden pane too: the
  jump can give the keyboard to the hidden terminal, until the pane header (#60) or lasso learns of the pair.
- A terminal that carries `campfire.paired` stays campfire's for good: hidden later by another tool through the layout
  document, outside a pair, a chat shows it again at the next change of herdr's panes.
- If a herdr release stops honouring `hidden`, nothing notices: both panes show side by side, or the shown one is
  missing. Covering the tab's work area through a layout stack instead is issue #97.
- `focused()` in the copy `mod.open` opens is taken to name the pane focused before it opened (not yet seen on a
  device).
- The field's Enter, Ctrl+X, Alt+Enter, Ctrl+Enter, Esc and arrow keys are the chat's bindings; a load of herdr's
  `keys.json` drops them. herdr's own Enter then puts a line break in the field first: the chat takes it back, binds its
  keys again and sends; where it cannot tell the line break from the rest of the text, it asks for Enter once more. A
  line above the field says when herdr bound fewer than all of the field's keys, until it binds them all. herdr's
  textarea reports Ctrl+Enter apart from Enter (`secondary`); with the bindings dropped, Ctrl+X cuts and the Enter after
  it steers.
- The chat binds Ctrl+X alone, not the two-key Ctrl+X Enter: the textarea's own Ctrl+X cut no longer runs, so the chat
  cuts a selection itself (`selected_range`, `cx.write_to_clipboard`, `set_selected_range` and `replace` of herdr's
  textarea; `replace` alone would empty every cursor's selection, `selected_range` names only the last one's). A key the
  field's own bindings take (Backspace, the arrow keys) reaches no handler of the chat as it goes down, so it ends a
  Ctrl+X when it is let go. herdr's own keys (`keys.json`) bind no Ctrl+X and no Alt+Enter by default.
- An unedited message brought back with the up arrow that has several lines takes the arrows as a step through the
  messages, not through its lines; a change to it gives them back to the cursor.
- herdr's list scrolls to an item, not by pixels: each arrow key brings the next item's top to the top of the list.
- herdr tells a mod pane nothing when `pane.focus` or a click on its tab gives it the keyboard; only `pane.go` and a
  popup closing over it send `focus`. The chat reads `focused()` as it draws, which herdr draws again when the focus
  changes, and gives the keyboard to an open approval, else the field, on the next tick, as drawing may not move the
  keyboard. herdr draws no hidden half of a pair and no pane of a tab not shown, so the chat notices it lost the
  keyboard at its next watch, once a second: a chat that comes back within that second leaves the keyboard where herdr
  put it.
- `$.turn.abort` cancels the turn but leaves a Code Mode script that runs on beyond it (its call returns a receipt
  early, `keptByTurnAbort` in Claude Code 2.1.337's mod types), and the question or permission prompt that script raises
  later; Escape ends both, hence a key to stop. `run("terminal.send_key")` needs a view of the terminal, which the
  hidden half of a pair lacks; `hc interrupt` also presses Escape at an idle prompt and calls that stopped.
- At an idle prompt one Escape does nothing visible, but a second within about half a second opens Rewind or clears the
  typed prompt: hence no Escape while herdr reports the terminal idle or done, and never two in a row from the chat. A
  turn that ends on its own between the check and the key leaves that half second open.
- The field has no slash menu; what a slash command sent from it does is not checked yet.
- Claude Code tells a hook nothing when the terminal's dialog answers a request: an allow shows only as the session
  leaving its waiting state (or, with several open, as the dialog drawing the next request), a refusal as the hook's
  abort signal. Both were probed on Claude Code 2.1.337 and 2.1.339; a later version may change them.
- A sub-agent's request held for the chat shows no dialog in the terminal, and the session stays busy: where the chat
  leaves the screen, the terminal asks about 4.5 seconds later at most (the chat's 1.5 seconds on screen, then the
  helper's 3).
- herdr runs a key binding before a mod's key handler: a Ctrl+N, Ctrl+P, Ctrl+J or Ctrl+K bound in the global section of
  `keys.json`, campfire's own (`mod:campfire`) or the shown layout's never reaches an approval. herdr binds none of them
  by default.
- herdr's `overflow_y_scrollbar` puts its area in a frame that takes the area's `max_h`, while the area inside grows
  with its content and never scrolls; the approval's input is a plain `overflow_y_scroll` area with a `Scrollbar` of its
  name.
- A hook's time budget stands still only while a call to `$` is under way, so campfire-claude waits for the chat's
  answer in a long poll to the helper process (`POST /ask`), not on a timer.
- An answer's text sets its line height (23 px) on the element around herdr's Markdown view; whether that view takes it
  is not yet seen on a device, and where it does not, the text keeps herdr's own line height. The pulsing dots are
  `loop` on their opacity, also not yet seen on a device.

## Done when

- A new Claude Code session with campfire-claude in a herdr terminal opens its chat, which shows the session's
  conversation as bubbles and Markdown, opened at its newest row.
- An answer's text streams smoothly into the chat from a real session, with the fire below it while the session works.
- Chat and terminal swap in place in a running herdr, the neighbouring pane keeps its width, and the keyboard is in the
  shown pane, in the chat's text field where the chat shows: from another herdr terminal run
  `herdr-app do pane.focus '{"terminal":"t7"}'; herdr-app do mod.open '{"name":"campfire"}'`, with the session's
  terminal for `t7` (`echo $HC_TERMINAL_ID` in it, or `herdr-app ls`), once with the chat shown and once with the
  terminal shown; the first command gives that terminal the keyboard, hidden or not, and the copy `mod.open` opens swaps
  the pair of the focused pane.
- A real Claude Code session is unharmed after its terminal was hidden and shown again: an answer that runs on while
  hidden is whole in the terminal afterwards.
- A message with several lines, quotes and special characters, sent from the text field, arrives unchanged in a real
  session; one sent with Enter while the session works reaches the running answer; one sent with Ctrl+X, then Enter, or
  Alt+Enter in a running herdr waits until the session is idle, and "Jetzt senden" puts it into the running answer; The
  square that stops ends the answer, also during a real permission prompt, whose tool call then does not run; Ctrl+Enter
  stops the answer and sends the queued messages and the field's text as one.
- herdr's leader key and pane switching work while the text field has the keyboard.
- An approval answered in the chat closes the terminal's dialog in a real session, and one answered in the terminal
  clears the chat.
- A background sub-agent's request shows in the chat and its answer runs the command; with the terminal shown instead,
  the terminal's dialog appears.
- A long input of an approval scrolls in its area with the mouse wheel and the trackpad in a running herdr.
- The chat's look in a running herdr, in copper-dark, copper-light and a theme without copper's colors: the bubble in
  each of its settings, its stripe running into its rounded corners and thinning there at either side, a thinking open
  for three seconds after it ends, an answer's text with its line height, a thinking's line and the working line in the
  terminal font, the dot of a running thinking and the square that stops pulsing, a queued message as a line, the text
  field's frame, one line high with the arrow beside its text (dimmed while the field is empty, at the bottom right with
  several lines), a request as a card whose stripe follows its rounded corners, with its command, and each other field
  under its name, on the theme's canvas, its description as plain text, and "Schon an Claude Code gesendet." with a
  ring.
- `mise run test` passes against `mods/campfire/main.js` and `src/campfire/main.js`.
