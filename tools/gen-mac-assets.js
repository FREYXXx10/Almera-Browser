/* Genere les ressources macOS depuis le logo ALM (aucune dependance externe) :
   - build/icon.icns  : icone multiresolution (16 -> 1024 px), coin arrondi macOS
   - build/dmg-background.png : fond du DMG 540 x 380 (glisser vers Applications)
   Lancement : npx electron tools/gen-mac-assets.js  (ou npm run mac:assets)
   Le rendu se fait dans une fenetre Electron invisible : le SVG reste net. */
const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const BUILD = path.join(ROOT, "build");
const LOGO = fs.readFileSync(path.join(ROOT, "assets", "logo.svg"), "utf8");

function logoSvg(color, width) {
  return LOGO.replace("<svg ", `<svg fill="${color}" width="${width}" `);
}

function iconHtml() {
  // 1024 px, marge transparente puis carre noir arrondi (style macOS).
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:1024px;height:1024px;background:transparent;overflow:hidden}
    .plate{position:absolute;left:82px;top:82px;width:860px;height:860px;border-radius:196px;background:#000;
           display:flex;align-items:center;justify-content:center;overflow:hidden}
    .plate svg{width:660px;height:auto;display:block}
  </style></head><body><div class="plate">${logoSvg("#fff", 660)}</div></body></html>`;
}

function dmgHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:540px;height:380px;background:#000;overflow:hidden;
              font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;color:#fff}
    .wrap{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:34px}
    .wrap svg{width:190px;height:auto;display:block}
    .hint{margin-top:14px;font-size:13px;font-weight:800;letter-spacing:.01em;color:#fff}
    .arrow{position:absolute;left:252px;top:168px;font-size:28px;font-weight:900;color:#fff}
    .rule{position:absolute;left:40px;right:40px;bottom:34px;height:1.5px;background:#262626}
    .foot{position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:10px;font-weight:700;color:#8c8c8c;letter-spacing:.06em}
  </style></head><body>
    <div class="wrap">${logoSvg("#fff", 190)}<div class="hint">glisser alm dans Applications</div></div>
    <div class="arrow">&#8594;</div>
    <div class="rule"></div>
    <div class="foot">ALM BROWSER</div>
  </body></html>`;
}

async function capture(win, html, width, height) {
  const tmp = path.join(BUILD, `render-${width}x${height}.html`);
  fs.mkdirSync(BUILD, { recursive: true });
  fs.writeFileSync(tmp, html, "utf8");
  win.setContentSize(width, height);
  const url = require("node:url").pathToFileURL(tmp).href;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await win.loadURL(url);
      await new Promise((r) => setTimeout(r, 450));
      const image = await win.webContents.capturePage();
      const png = image.toPNG();
      if (png.length) { try { fs.unlinkSync(tmp); } catch {} return png; }
    } catch (e) { lastError = e; }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw lastError || new Error("capture vide " + width + "x" + height);
}

function icnsEntry(type, png) {
  const head = Buffer.alloc(8);
  head.write(type, 0, 4, "ascii");
  head.writeUInt32BE(png.length + 8, 4);
  return Buffer.concat([head, png]);
}

function buildIcns(base) {
  const image = nativeImage.createFromBuffer(base);
  const sizes = [
    [16, "icp4"], [32, "icp5"], [64, "icp6"],
    [128, "ic07"], [256, "ic08"], [512, "ic09"], [1024, "ic10"],
    [32, "ic11"], [64, "ic12"], [256, "ic13"], [512, "ic14"]
  ];
  const entries = sizes.map(([size, type]) => {
    const resized = image.resize({ width: size, height: size, quality: "best" });
    return icnsEntry(type, resized.toPNG());
  });
  const body = Buffer.concat(entries);
  const head = Buffer.alloc(8);
  head.write("icns", 0, 4, "ascii");
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

app.whenReady().then(async () => {
  fs.mkdirSync(BUILD, { recursive: true });
  const win = new BrowserWindow({
    width: 1024, height: 1024, show: true, x: -20000, y: -20000, frame: false, transparent: true,
    skipTaskbar: true, focusable: false, backgroundColor: "#00000000",
    webPreferences: { backgroundThrottling: false }
  });
  const icon1024 = await capture(win, iconHtml(), 1024, 1024);
  const icns = buildIcns(icon1024);
  fs.writeFileSync(path.join(BUILD, "icon.icns"), icns);
  fs.writeFileSync(path.join(BUILD, "icon-1024.png"), icon1024);
  const dmg = await capture(win, dmgHtml(), 540, 380);
  fs.writeFileSync(path.join(BUILD, "dmg-background.png"), dmg);
  win.destroy();
  console.log("icon.icns", icns.length, "octets");
  console.log("icon-1024.png", icon1024.length, "octets");
  console.log("dmg-background.png", dmg.length, "octets");
  app.quit();
}).catch((e) => { console.error("ECHEC", e); app.exit(1); });
