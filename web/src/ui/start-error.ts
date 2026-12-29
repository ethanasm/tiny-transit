import "./start-error.css";

/**
 * What a visitor sees when the page could not start, such as a dropped connection while the map
 * description or the sprites were loading. Without it the page stays blank with no way on.
 */
export function showStartError(err: unknown): void {
  console.error("start:", err);
  if (document.querySelector(".start-error")) return;
  const box = document.createElement("div");
  box.className = "start-error";
  box.setAttribute("role", "alert");
  const title = document.createElement("h1");
  title.textContent = "The map didn’t load";
  const text = document.createElement("p");
  text.textContent = "Check your connection, then try again.";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => location.reload());
  const help = document.createElement("a");
  help.href = "/support";
  help.textContent = "Get help";
  box.append(title, text, retry, help);
  document.body.append(box);
}
