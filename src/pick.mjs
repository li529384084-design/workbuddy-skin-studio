#!/usr/bin/env node
// pick.mjs — 弹出 macOS 原生列表，选择皮肤并应用
// 用法: node pick.mjs   (选择后自动 apply)
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const THEMES = `${HOME}/Library/Application Support/WorkBuddySkinStudio/themes`;
const STUDIO = process.env.WORKBUDDY_SKIN_STUDIO_DIR || `${HOME}/workbuddy-skin-studio`;
const NODE = process.env.WORKBUDDY_NODE || "node";

// ---------- 1. 读取主题库 ----------
const items = [];
if (fs.existsSync(THEMES)) {
  for (const d of fs.readdirSync(THEMES)) {
    const tf = path.join(THEMES, d, "theme.json");
    if (!fs.existsSync(tf)) continue;
    try {
      const t = JSON.parse(fs.readFileSync(tf, "utf8"));
      items.push({ id: t.id || d, name: t.name || d });
    } catch { /* 忽略损坏主题 */ }
  }
}
if (items.length === 0) {
  console.error("没有找到任何主题（主题库为空）");
  process.exit(1);
}
items.sort((a, b) => a.name.localeCompare(b.name, "zh"));

// ---------- 2. 当前主题 ----------
let currentId = null;
try {
  const out = execFileSync(NODE, [`${STUDIO}/src/cli.mjs`, "current"], { encoding: "utf8", timeout: 15000 });
  currentId = JSON.parse(out).activeThemeId;
} catch { /* ignore */ }

// ---------- 3. 生成列表 JSON + JXA 脚本 ----------
const listJson = path.join(os.tmpdir(), `wbskin-picker-${process.pid}.json`);
fs.writeFileSync(listJson, JSON.stringify(items.map(i => `${i.name}  ⚡${i.id}`)), "utf8");

const jxa = path.join(os.tmpdir(), `wbskin-picker-${process.pid}.jxa`);
fs.writeFileSync(jxa, `
const file = $.NSString.stringWithContentsOfFileEncodingError("${listJson}", $.NSUTF8StringEncoding, null).js;
if (!file) { "ERR_READ_LIST"; }
const list = JSON.parse(file);
const app = Application("System Events");
const opts = { withTitle: "🎨 WorkBuddy 换肤", withPrompt: "选择一个皮肤，点 OK 立即切换：", multipleSelectionsAllowed: false, emptySelectionAllowed: true };
const picked = app.chooseFromList(list, opts);
if (!picked || picked.length === 0) { "CANCELLED" } else { picked[0] }
`);

// ---------- 4. 执行原生选择框 ----------
const res = spawnSync("osascript", ["-l", "JavaScript", jxa], { encoding: "utf8", timeout: 300000 });
fs.unlinkSync(listJson); fs.unlinkSync(jxa);
if (res.status !== 0) {
  console.error("选择框执行失败:", (res.stderr || "").trim().split("\n")[0]);
  process.exit(1);
}
const chosen = (res.stdout || "").trim();
if (!chosen || chosen === "CANCELLED" || chosen === "ERR_READ_LIST") {
  console.log("已取消");
  process.exit(0);
}

// ---------- 5. 映射主题 id ----------
const m = chosen.match(/⚡(.+?)\s*$/);
if (!m) { console.error("无法解析选择结果"); process.exit(1); }
const id = m[1].trim();

// ---------- 6. 应用 ----------
console.log(`正在应用「${chosen.replace(/⚡.*$/, "").trim()}」...`);
const apply = spawnSync(NODE, [`${STUDIO}/src/cli.mjs`, "apply", id], { encoding: "utf8", timeout: 60000 });
if (apply.stdout) process.stdout.write(apply.stdout);
if (apply.stderr) process.stderr.write(apply.stderr);
process.exit(apply.status ?? 0);
