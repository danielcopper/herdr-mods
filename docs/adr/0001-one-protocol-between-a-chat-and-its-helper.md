---
status: accepted
decided: 2026-12-06
updated: 2026-12-06
---

# One protocol between a chat and its agent's helper process

campfire's chat talks to a helper process that the agent's own mod starts beside each session (campfire-claude for
Claude Code). The way from the chat to the helper is one protocol for every agent, in agent-neutral verbs: `send` with a
lane, `stop`, `take-back` and `discard`. A message goes to the lane `steer` (into the running answer, after the tool
calls under way, or a turn of its own while the session is idle) or to the lane `queue` (held until the session is
idle). Each agent's helper names the verbs and lanes its agent carries out as `capabilities` in every conversation
answer, and the chat offers only those: a control whose verb is missing is not drawn. A helper for another agent
(opencode, pi) therefore needs no change to the chat's controls, only the subset its agent supports. A helper confirms a
`take-back` or `discard` only once its agent's mod has taken the message out of what it holds; a message the session
already took is answered as gone, so the chat neither puts it back into the field nor sends it twice.

The lanes are named as opencode names them (pi calls the queue lane follow-up). The comparison behind it (issue #55,
ruling of 2026-12-06): Claude Code, opencode and pi all send a message typed while an answer runs into that answer on
Enter (Claude Code delivers it after the running tool calls; opencode calls it steer, pi too), and all three have a
second key that holds a message until the session is idle (Claude Code's and opencode's Ctrl+X Enter, pi's Alt+Enter,
"follow-up"); all three show queued messages and let them be taken back, and none loses queued text on a stop. The
alternative was a protocol shaped after Claude Code's mod API alone (`now` for `wait: false`, a route per action), which
a helper for another agent would have had to imitate or the chat to special-case.

The protocol is young and has one implementation; it can be rebuilt once a second agent's helper shows what it lacks.
