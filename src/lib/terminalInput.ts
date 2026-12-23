/**
 * Send text committed by an input method (IBus) to the terminal exactly once.
 *
 * WebKitGTK reports a symbol such as £ from IBus as keydown 229, an input event
 * and a compositionend that had no compositionstart. xterm.js 6 sends the text
 * for the keydown and again for the stray compositionend. AltGr also leaves it
 * waiting for a keypress that never comes, which swallows the next Enter.
 * Real compositions, which do have a compositionstart, stay with xterm.
 *
 * Returns a check for the custom key handler: true means xterm must skip the key.
 */
export function handleCommittedText(node: EventTarget, send: (text: string) => void) {
  let composing = false;
  let committed = false; // The last key was handed to the input method.
  // Capture runs before xterm's own listeners on the textarea inside node.
  node.addEventListener("compositionstart", () => { composing = true; }, true);
  node.addEventListener("compositionend", (event) => {
    if (!composing) event.stopPropagation();
    composing = false;
  }, true);
  node.addEventListener("input", (event) => {
    const { data, inputType } = event as InputEvent;
    if (composing || !data || !(committed || inputType === "insertFromComposition")) return;
    event.stopPropagation();
    send(data);
  }, true);
  return (event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return false;
    committed = event.keyCode === 229 && !composing;
    return committed || event.key === "AltGraph";
  };
}
