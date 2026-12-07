import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { APPROVAL_CHOICES, VERBS } from "./conversation.js";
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

// The session's open approvals as the helper process serves them; the oldest stands above the text field and has the
// keyboard while it shows.
export class Approvals {
  constructor(chat, cx) {
    this.chat = chat;
    this.focus = cx.focus_handle();
    this.served = [];
    this.replied = new Set();
    this.offered = false;
    this.shownId = null;
    this.selected = 0;
    this.problem = "";
  }

  update(live, capabilities) {
    this.offered = capabilities.verbs.includes(VERBS.reply);
    this.served = live.approvals;
    const ids = new Set(this.served.map((a) => a.id));
    for (const id of this.replied) if (!ids.has(id)) this.replied.delete(id);
    return this.shift();
  }

  shift() {
    const id = this.current()?.id ?? null;
    if (id === this.shownId) return false;
    this.shownId = id;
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
    this.shift();
    this.chat.keyboardTo();
    cx.notify();
    cx.spawn(async (cx) => {
      const told = await this.chat.tell(VERBS.reply, { id: approval.id, choice });
      if (!told.ok) {
        this.replied.delete(approval.id);
        this.problem = APPROVAL_TEXT.notReplied(told.reason);
        if (this.shift()) this.chat.keyboardTo();
      }
      this.chat.told(cx);
    });
  }

  key(e, cx) {
    const approval = this.current();
    const mod = e.modifiers ?? {};
    if (!approval || mod.control || mod.alt || mod.platform || mod.shift) return;
    const { choices } = approval;
    const numbered = /^[1-9]$/.test(e.key) ? choices[Number(e.key) - 1] : undefined;
    if (numbered) this.choose(numbered, cx);
    else if (e.key === "enter") this.choose(choices[this.selected], cx);
    else if (e.key === "escape") this.choose(APPROVAL_CHOICES.reject, cx);
    else if (e.key === "up" || e.key === "down") {
      this.selected = Math.max(0, Math.min(choices.length - 1, this.selected + (e.key === "up" ? -1 : 1)));
      cx.notify();
    } else return;
    cx.stop_propagation();
  }

  draw(t) {
    const problem = this.problem ? [div().id("campfire-approval-problem").text_size(12).text_color(t.muted).child(this.problem)] : [];
    const approval = this.current();
    if (!approval) return problem;
    const count = this.open().length;
    const head = [approval.tool, approval.agent && APPROVAL_TEXT.from(approval.agent), count > 1 && APPROVAL_TEXT.place(1, count)].filter(Boolean).join(" · ");
    const box = v_flex().id("campfire-approval").w_full().gap(6).px(12).py(10).rounded(10).border(1).border_color(t.accent).bg(t.raised)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(div().id("campfire-approval-head").text_size(12).text_color(t.muted).child(head))
      .child(div().id("campfire-approval-command").text_size(13).text_color(t.foreground).child(approval.command))
      .when(Boolean(approval.description), (el) => el.child(div().id("campfire-approval-description").text_size(12.5).text_color(t.muted).child(approval.description)))
      .child(div().id("campfire-approval-question").text_size(12.5).text_color(t.foreground).child(APPROVAL_TEXT.question))
      .child(v_flex().gap(4).items_start().children(approval.choices.map((choice, i) =>
        button(t, `campfire-approval-${choice}`, `${i + 1}. ${APPROVAL_TEXT[choice](approval.rule)}`, i === this.selected, (cx) => this.choose(choice, cx)))));
    return [...problem, box];
  }
}
