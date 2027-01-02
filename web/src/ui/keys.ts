/** Keys typed into a field, or meant for an open dialog, are not ours. */
export function keysBelongElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return true;
  const t = e.target instanceof Element ? e.target : null;
  if (t && (t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") || t.closest("[role='dialog'], dialog"))) return true;
  return document.querySelector(".picker-back") !== null;
}
