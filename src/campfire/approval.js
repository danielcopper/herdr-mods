import { div } from "gpui-kit";
import { Scrollbar, v_flex } from "gpui-base";
import { APPROVAL_CHOICES, NO_CAPABILITIES, VERBS } from "./conversation.js";
import { button } from "../../lib/button.js";

export const APPROVAL_TEXT = {
  question: "Möchtest du fortfahren?",
  [APPROVAL_CHOICES.once]: () => "Ja",
  [APPROVAL_CHOICES.always]: (rule) => `Ja, und ${rule}`,
  [APPROVAL_CHOICES.reject]: () => "Nein",
  from: (agent) => `vom Agenten ${agent}`,
  place: (at, of) => `${at} von ${of}`,
  notReplied: (reason) => `Nicht beantwortet: ${reason}`,
};
// A key meant for the field, or for the request before, must not answer the one that just came.
export const APPROVAL_ARM_MS = 500;
export const APPROVAL_INPUT_HEIGHT = 240;
const MOVES = { up: -1, down: 1, k: -1, j: 1 };
const CONTROL_MOVES = { p: -1, n: 1, k: -1, j: 1 };

export class Approvals {
  constructor(chat, cx) {
    this.chat = chat;
    this.focus = cx.focus_handle();
    this.served = [];
    this.replied = new Set();
    this.capabilities = NO_CAPABILITIES;
    this.offered = false;
    this.shownId = null;
    this.shownAt = 0;
    this.selected = 0;
    this.problem = "";
    this.problemId = null;
  }

  update(live, capabilities = this.capabilities) {
    this.capabilities = capabilities;
    this.offered = capabilities.verbs.includes(VERBS.reply);
    this.served = live.approvals;
    const ids = new Set(this.served.map((a) => a.id));
    for (const id of this.replied) if (!ids.has(id)) this.replied.delete(id);
    if (this.problemId !== null && !ids.has(this.problemId)) {
      this.problem = "";
      this.problemId = null;
    }
    return this.shift();
  }

  shift() {
    const id = this.current()?.id ?? null;
    if (id === this.shownId) return false;
    this.shownId = id;
    this.shownAt = Date.now();
    this.selected = 0;
    return true;
  }

  open() {
    return this.offered ? this.served.filter((a) => !this.replied.has(a.id)) : [];
  }

  current() {
    return this.open()[0] ?? null;
  }

  choose(choice, cx) {
    const approval = this.current();
    if (!approval?.choices.includes(choice)) return;
    this.replied.add(approval.id);
    this.problem = "";
    this.problemId = null;
    this.shift();
    this.chat.keyboardTo();
    cx.notify();
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(VERBS.reply, { id: approval.id, choice });
      if (!told.ok) {
        this.replied.delete(approval.id);
        this.problem = APPROVAL_TEXT.notReplied(told.reason);
        this.problemId = approval.id;
        if (this.shift()) this.chat.keyboardTo();
      }
      this.chat.told(cx);
    });
  }

  key(e, cx) {
    const approval = this.current();
    const { control, alt, platform, shift } = e.modifiers ?? {};
    const bare = !control && !alt && !platform && !shift;
    const controlAlone = control && !alt && !platform && !shift;
    if (!approval || (!bare && !controlAlone)) return;
    const { choices } = approval;
    const chosen = bare ? this.chosenBy(e.key, choices) : undefined;
    const moved = (bare ? MOVES : CONTROL_MOVES)[e.key];
    if (!chosen && moved === undefined) return;
    cx.stop_propagation();
    if (e.is_held || Date.now() - this.shownAt < APPROVAL_ARM_MS) return;
    if (chosen) return this.choose(chosen, cx);
    this.selected = Math.max(0, Math.min(choices.length - 1, this.selected + moved));
    cx.notify();
  }

  chosenBy(key, choices) {
    if (key === "enter") return choices[this.selected];
    if (key === "escape") return APPROVAL_CHOICES.reject;
    return /^[1-9]$/.test(key) ? choices[Number(key) - 1] : undefined;
  }

  draw(t) {
    const problem = this.problem ? [div().id("campfire-approval-problem").text_size(12).text_color(t.muted).child(this.problem)] : [];
    const approval = this.current();
    if (!approval) return problem;
    const count = this.open().length;
    const head = [approval.tool, approval.agent && APPROVAL_TEXT.from(approval.agent), count > 1 && APPROVAL_TEXT.place(1, count)].filter(Boolean).join(" · ");
    const inputId = `campfire-approval-input-${approval.id}`;
    // Not overflow_y_scrollbar: herdr wraps that area in a frame that takes max_h, and the area inside grows with its text.
    const input = v_flex().id(inputId).w_full().gap(6).max_h(APPROVAL_INPUT_HEIGHT).overflow_y_scroll()
      .child(div().id("campfire-approval-command").flex_none().text_size(13).text_color(t.foreground).child(approval.command))
      .when(Boolean(approval.description), (el) => el.child(div().id("campfire-approval-description").flex_none().text_size(12.5).text_color(t.muted).child(approval.description)))
      .children((approval.fields ?? []).map(({ name, text }, i) => v_flex().id(`campfire-approval-field-${i}`).flex_none().gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child(name))
        .child(div().text_size(12.5).text_color(t.foreground).child(text))));
    const box = v_flex().id("campfire-approval").w_full().gap(6).px(12).py(10).rounded(10).border(1).border_color(t.accent).bg(t.raised)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(div().id("campfire-approval-head").text_size(12).text_color(t.muted).child(head))
      .child(div().relative().w_full().child(input).child(Scrollbar.vertical(inputId).absolute().inset_0()))
      .child(div().id("campfire-approval-question").text_size(12.5).text_color(t.foreground).child(APPROVAL_TEXT.question))
      .child(v_flex().gap(4).items_start().children(approval.choices.map((choice, i) =>
        button(t, `campfire-approval-${choice}`, `${i + 1}. ${APPROVAL_TEXT[choice](approval.rule)}`, i === this.selected, (cx) => this.choose(choice, cx)))));
    return [...problem, box];
  }
}
