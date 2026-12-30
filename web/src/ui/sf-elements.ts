export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

export function button(text: string, action: () => void, cls = "", label?: string) {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = action;
  if (label) b.setAttribute("aria-label", label);
  return b;
}
