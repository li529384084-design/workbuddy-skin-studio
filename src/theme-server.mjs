#!/usr/bin/env node
// theme-server.mjs — 本地主题 CSS 服务
// 页面皮肤菜单点击主题时，通过 fetch 从这里按需拉取该主题的完整 CSS（含 hero base64）
// 避免把全部主题的 base64 图片塞进一次 CDP evaluate 导致连接被撑断
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { loadTheme } from "./theme-schema.mjs";
import { listThemes } from "./theme-store.mjs";
import { buildSkinCss } from "./skin-css.mjs";

const PORT = Number(process.env.WBSKIN_SERVER_PORT ?? 9224);
const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundledThemesRoot = join(sourceRoot, "themes");
const userThemesRoot =
  process.env.WBSKIN_USER_THEMES ??
  `${process.env.HOME}/Library/Application Support/WorkBuddySkinStudio/themes`;

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const cache = new Map(); // id -> css 文本

async function cssFor(id) {
  if (cache.has(id)) return cache.get(id);
  const themes = await listThemes({ roots: [bundledThemesRoot, userThemesRoot] });
  const theme = themes.find((t) => t.id === id);
  if (!theme) return null;
  const loaded = await loadTheme(theme.path);
  const bytes = await readFile(loaded.heroPath);
  const mime = MIME[extname(loaded.heroPath).toLowerCase()] ?? "image/jpeg";
  const heroDataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
  const css = buildSkinCss({ theme: loaded.manifest, heroDataUrl });
  cache.set(id, css);
  return css;
}

const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  let url;
  try {
    url = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    res.writeHead(400); res.end("bad request"); return;
  }
  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }
  if (url.pathname === "/theme") {
    const id = url.searchParams.get("name");
    if (!id) { res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }); res.end("missing name"); return; }
    try {
      const css = await cssFor(id);
      if (!css) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`theme not found: ${id}`);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "max-age=3600",
      });
      res.end(css);
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(error?.message ?? error));
    }
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`WorkBuddy Skin theme server listening on 127.0.0.1:${PORT}`);
});
server.on("error", (error) => {
  console.error(`theme server failed: ${error?.message ?? error}`);
  process.exit(1);
});
