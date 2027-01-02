// A full-viewport development entry. The host owns the flat map and data.
// Keep the flat subtree alive through startup, context loss and unmount.
export function mountDowntown(flat, { unavailable = () => {}, outages = [] } = {}) {
  const frame = document.createElement("iframe");
  frame.title = "Downtown San Francisco transit";
  frame.src = new URL("./map/index.html", import.meta.url).href;
  const hidden = flat.hidden;
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;visibility:hidden";
  let timer;
  function close() {
    clearTimeout(timer);
    window.removeEventListener("message", receive);
    frame.remove();
    flat.hidden = hidden;
  }
  function fail() {
    close();
    unavailable();
  }
  function receive(event) {
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    if (event.data === "downtown-unavailable") return fail();
    if (event.data !== "downtown-ready") return;
    clearTimeout(timer);
    frame.contentWindow.postMessage({ type: "downtown-outages", outages }, location.origin);
    frame.style.visibility = "visible";
    flat.hidden = true;
  }
  window.addEventListener("message", receive);
  flat.after(frame);
  timer = setTimeout(fail, 20000);
  return close;
}
