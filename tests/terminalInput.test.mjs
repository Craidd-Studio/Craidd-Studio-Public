import test from "node:test";
import assert from "node:assert/strict";
import { handleCommittedText } from "../src/lib/terminalInput.ts";

function setup() {
  const node = new EventTarget(), sent = [];
  const skip = handleCommittedText(node, text => sent.push(text));
  const fire = (type, fields = {}) => {
    const event = Object.assign(new Event(type), fields);
    let stopped = false;
    event.stopPropagation = () => { stopped = true; };
    node.dispatchEvent(event);
    return stopped;
  };
  const key = (keyCode, value = "Unidentified") => skip({ type: "keydown", keyCode, key: value });
  const symbol = data => [key(229), fire("input", { data, inputType: "insertFromComposition" }), fire("compositionend", { data })];
  return { sent, fire, key, symbol };
}

test("each symbol from IBus is sent once and hidden from xterm", () => {
  const { sent, symbol } = setup();
  for (const text of ["£", "£", "€", "¬"]) assert.deepEqual(symbol(text), [true, true, true]);
  assert.deepEqual(sent, ["£", "£", "€", "¬"]);
});

test("AltGr alone is skipped so the next Enter is not swallowed", () => {
  const { sent, key } = setup();
  assert.equal(key(0, "AltGraph"), true);
  assert.equal(key(13, "Enter"), false);
  assert.deepEqual(sent, []);
});

test("ordinary keys and real compositions stay with xterm", () => {
  const { sent, fire, key } = setup();
  assert.equal(key(65, "a"), false);
  assert.equal(fire("input", { data: "a", inputType: "insertText" }), false);
  key(229);
  fire("compositionstart");
  assert.equal(key(229), false, "keys inside a composition");
  assert.equal(fire("input", { data: "ni", inputType: "insertCompositionText" }), false);
  assert.equal(fire("input", { data: "你", inputType: "insertFromComposition" }), false);
  assert.equal(fire("compositionend", { data: "你" }), false);
  assert.deepEqual(sent, []);
});

test("text committed without a key, such as an emoji picker, is still sent", () => {
  const { sent, fire } = setup();
  assert.equal(fire("input", { data: "🙂", inputType: "insertFromComposition" }), true);
  assert.deepEqual(sent, ["🙂"]);
});
