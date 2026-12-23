/**
 * Ask before a risky action. Resolves true only when the user presses `action`.
 * Do not use window.confirm: the Tauri dialog plugin replaces it with a function
 * that returns a Promise, so `if (!confirm(...))` never stops anything.
 */
export function confirmAction(message: string, action: string): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-action";
    const form = document.createElement("form");
    form.method = "dialog";
    const text = document.createElement("p");
    text.id = "confirm-action-text";
    text.textContent = message;
    dialog.setAttribute("aria-labelledby", text.id);
    const button = (label: string, value: string) => {
      const element = document.createElement("button");
      element.textContent = label;
      element.value = value;
      return element;
    };
    const cancel = button("Cancel", "");
    const confirm = button(action, "yes");
    form.append(text, cancel, confirm);
    dialog.append(form);
    // IDE shortcuts and the terminal must not act on keys meant for this question.
    dialog.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key !== "Escape") return;
      // Left to the browser, closing gives focus back before this key's keypress, which types an Escape into the terminal.
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      resolve(dialog.returnValue === "yes");
    });
    document.body.append(dialog);
    dialog.showModal();
    // Enter and Escape both keep things as they are.
    cancel.focus();
  });
}
