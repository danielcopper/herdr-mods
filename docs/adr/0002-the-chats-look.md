---
status: accepted
decided: 2026-12-08
updated: 2026-12-08
---

# The chat's look: two registers, two surfaces, colour for state

campfire's chat draws by five rules ([issue #91](https://github.com/danielcopper/herdr-mods/issues/91)).

What is said, the person's messages and the answers, stands in the UI typeface; what is done, a thinking's line, steps,
files, agents and times, stands in herdr's terminal font, smaller, and dimmer but for the name of what runs or waits. A
thinking's text stays in the UI typeface, smaller and dimmer than an answer. The typeface tells the reader what to read
and what to skim, without a label or a box around either.

Two surfaces carry the conversation: a message of the person's on the theme's `raised`, and what comes verbatim from the
machine (code, output, diffs, commands) on its `canvas`. An answer's text has no surface: it is the ground the rest
stands on, and a surface under the longest text in the chat would make everything else louder.

Colour means state, in herdr's own state colours: `working` for what runs now, `blocked` for what needs the person or
failed, `accent` for the selection. A running group and an approval carry theirs as a tinted band or a stripe. Success
takes no colour, so a finished step is grey, and a failure takes `blocked`, whatever colour the theme gives it; green
and red mark neither success nor failure (in diffs and their counts they mark what was added and removed). The chat then
agrees with herdr's side bar, where the same colours mark a terminal's state, and a colour seen anywhere in the chat
asks for the same thing. The alternatives were a colour per kind of thing (a hue for thinking, one per tool, green for
the list of changed files), which the mockup drew and the owner did not choose: a colour that names a kind says nothing
the name does not, and leaves no colour free to say that something needs the person; and green for a step that
succeeded, which would colour nearly every step and drown the few that need the person. Tools get no icon of their own
for the same reason: their name says which tool it is.

A border marks what the person acts on: the text field, an approval, a floating list, the selected answer. Content takes
fills, never borders, so a frame always means that the keyboard or a click goes there.

Motion means the session is alive: the fire, a pulsing dot on a running thinking, step, agent or command and in "Stop"
while an answer runs, and text while it is written. Nothing else moves, and folding jumps; a still chat is a session
that is done.

A bubble's side, its look (a stripe at its outer edge, or the whole bubble tinted) and its tone (copper's blue, violet,
teal, green or yellow) are settings, as the only colour that is the person's own; orange and red are left out, since
they mean running and needing the person.

lasso keeps its own look; the two mods share herdr's state colours and copper's tones, which `lib/colors.js` holds.
