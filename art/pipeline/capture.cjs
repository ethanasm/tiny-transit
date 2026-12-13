// Capture Google Earth frames at a 3136x3300 viewport. usage: node capture.cjs captures.json [name ...]
const { chromium } = require("playwright");
const fs = require("fs"); const path = require("path");
(async () => {
  const caps = JSON.parse(fs.readFileSync(process.argv[2])).caps;
  const want = process.argv.slice(3);
  const outDir = path.join(path.dirname(process.argv[2]), "cap"); fs.mkdirSync(outDir, { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.join(path.dirname(process.argv[2]), ".profile"), {
    headless: false, args: ["--use-angle=metal", "--enable-gpu"], viewport: { width: 3136, height: 3300 }, deviceScaleFactor: 1 });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const dismiss = async () => {
    for (const t of ["Dismiss"]) {
      const l = page.getByText(t, { exact: true });
      const n = await l.count().catch(() => 0);
      for (let i = 0; i < n; i++) { try { if (await l.nth(i).isVisible()) { await l.nth(i).click({ timeout: 2000 }); console.log("  dismissed toast"); } } catch {} }
    }
    for (const name of [/^close$/i, /dismiss/i, /no thanks/i, /got it/i, /not now/i]) {
      const b = page.getByRole("button", { name });
      const n = await b.count().catch(() => 0);
      for (let i = 0; i < n; i++) { try { if (await b.nth(i).isVisible()) { await b.nth(i).click({ timeout: 2000 }); console.log("  dismissed", String(name)); } } catch {} }
    }
  };
  for (const c of caps) {
    if (want.length && !want.includes(c.name)) continue;
    const out = path.join(outDir, `cap_${c.name}.png`);
    if (fs.existsSync(out)) continue;
    await page.goto(c.url, { waitUntil: "load" });
    await page.waitForTimeout(10000);
    await dismiss(); await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(22000);
    await dismiss();
    await page.mouse.move(3135, 1650);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: out });
    console.log("captured", c.name);
  }
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
