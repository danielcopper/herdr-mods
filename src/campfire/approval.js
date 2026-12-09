import { div } from "gpui-kit";
import { Scrollbar, h_flex, v_flex } from "gpui-base";
import { APPROVAL_CHOICES, NO_CAPABILITIES, VERBS } from "./conversation.js";
import { STRIPE, blockedText, cardGround, edgeStripe, pickedLine, statusLine } from "./look.js";

export const APPROVAL_TEXT = {
  label: "Anfrage",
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
export const CARD_RADIUS = 10;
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

  answer({ t, mono }, ground, approval, choice, i) {
    const picked = i === this.selected;
    return h_flex().id(`campfire-approval-${choice}`).w_full().gap(10).items_start().px(8).py(5).rounded(6).border(1).cursor_pointer()
      .border_color(picked ? pickedLine(t) : ground).when(picked, (el) => el.bg(t.selected))
      .on_click((_e, cx) => this.choose(choice, cx))
      .child(h_flex().flex_none().min_w(18).h(18).mt(1).px(4).items_center().justify_center().rounded(4).border(1)
        .border_color(picked ? t.accent : t.border).bg(t.surface).font_family(mono).text_size(11).text_color(picked ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().flex_1().min_w(0).text_size(13).line_height("20px").text_color(t.foreground).child(APPROVAL_TEXT[choice](approval.rule)));
  }

  draw(look) {
    const { t, mono } = look;
    const problem = this.problem ? [statusLine(look, { id: "campfire-approval-problem", text: this.problem })] : [];
    const approval = this.current();
    if (!approval) return problem;
    const count = this.open().length;
    const ground = cardGround(t);
    const asker = [approval.tool, approval.agent && APPROVAL_TEXT.from(approval.agent)].filter(Boolean).join(" · ");
    const inputId = `campfire-approval-input-${approval.id}`;
    const verbatim = (text) => div().flex_none().w_full().px(12).pt(9).pb(10).rounded(8).bg(t.canvas)
      .font_family(mono).text_size(12.5).line_height("20px").text_color(t.foreground).child(text);
    // Not overflow_y_scrollbar: herdr wraps that area in a frame that takes max_h, and the area inside grows with its text.
    const input = v_flex().id(inputId).w_full().gap(9).max_h(APPROVAL_INPUT_HEIGHT).overflow_y_scroll()
      .child(verbatim(approval.command).id("campfire-approval-command"))
      .when(Boolean(approval.description), (el) => el.child(div().id("campfire-approval-description").flex_none().text_size(13).line_height("19px").text_color(t.muted).child(approval.description)))
      .children((approval.fields ?? []).map(({ name, text }, i) => v_flex().id(`campfire-approval-field-${i}`).flex_none().gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child(name))
        .child(verbatim(text))));
    const head = h_flex().id("campfire-approval-head").w_full().gap(10).items_center()
      .child(div().flex_none().text_size(11).font_semibold().text_color(blockedText(t)).child(APPROVAL_TEXT.label))
      .child(div().flex_1().min_w(0).font_family(mono).text_size(11.5).text_color(t.muted).child(asker))
      .when(count > 1, (el) => el.child(div().flex_none().font_family(mono).text_size(11.5).text_color(t.dim).child(APPROVAL_TEXT.place(1, count))));
    const box = v_flex().id("campfire-approval").relative().overflow_hidden().w_full().gap(9).pl(14 + STRIPE + 1).pr(14).pt(13).pb(12).rounded(CARD_RADIUS).border(1).border_color(t.border).bg(ground)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .children(edgeStripe(t.blocked, CARD_RADIUS - 1))
      .child(head)
      .child(div().relative().w_full().child(input).child(Scrollbar.vertical(inputId).absolute().inset_0()))
      .child(div().id("campfire-approval-question").text_size(14).font_medium().line_height("21px").text_color(t.foreground).child(APPROVAL_TEXT.question))
      .child(v_flex().w_full().gap(2).children(approval.choices.map((choice, i) => this.answer(look, ground, approval, choice, i))));
    return [...problem, box];
  }
}
