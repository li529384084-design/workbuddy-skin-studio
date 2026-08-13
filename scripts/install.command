#!/bin/bash
# ============================================================
# WorkBuddy Skin Studio — 一键安装
# 部署引擎 + 编译菜单栏 App + 生成桌面启动器
# ============================================================
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
INSTALL_ROOT="$HOME/.workbuddy/workbuddy-skin-studio"
MENUBAR_APP_SRC="$SRC_DIR/menubar/build/WorkBuddySkinStudio.app"
MENUBAR_APP_DEST="$HOME/Applications/WorkBuddySkinStudio.app"
DESKTOP="$HOME/Desktop"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

say()  { echo -e "${GREEN}✓${NC} $1"; }
warn() { echo -e "${YELLOW}⚠${NC} $1"; }
fail() { echo -e "${RED}✗${NC} $1"; exit 1; }

echo ""
echo -e "${CYAN}  ┌──────────────────────────────────────┐${NC}"
echo -e "${CYAN}  │  🎨 WorkBuddy Skin Studio 一键安装   │${NC}"
echo -e "${CYAN}  └──────────────────────────────────────┘${NC}"
echo ""

# 1. 环境检查
echo "[1/6] 环境检查..."
[ -d "/Applications/WorkBuddy.app" ] || fail "未找到 WorkBuddy.app（/Applications/WorkBuddy.app）"
NODE=""
for candidate in "$HOME"/.workbuddy/binaries/node/versions/*/bin/node; do
  [ -x "$candidate" ] && NODE="$candidate" && break
done
[ -z "$NODE" ] && command -v node >/dev/null 2>&1 && NODE="$(command -v node)"
[ -z "$NODE" ] && fail "未找到 Node.js（需要 18+）"
say "WorkBuddy 已安装，Node: $NODE"

# 2. 语法自检
echo "[2/6] 引擎自检..."
for f in "$SRC_DIR"/src/*.mjs; do
  "$NODE" --check "$f" || fail "语法错误: $f"
done
say "引擎语法 OK（$(ls "$SRC_DIR"/src/*.mjs | wc -l | tr -d ' ') 个模块）"

# 3. 部署引擎
echo "[3/6] 部署引擎到 $INSTALL_ROOT ..."
mkdir -p "$INSTALL_ROOT"
/usr/bin/rsync -a --delete \
  --exclude '.git/' --exclude '.DS_Store' \
  --exclude 'menubar/build/' --exclude 'menubar/WorkBuddySkinStudio' \
  --exclude 'logs/' --exclude 'backups/' \
  "$SRC_DIR/" "$INSTALL_ROOT/"
chmod +x "$INSTALL_ROOT"/scripts/*.command "$INSTALL_ROOT"/scripts/*.sh 2>/dev/null || true
say "引擎已部署"

# 4. 菜单栏 App
echo "[4/6] 安装菜单栏 App..."
if [ ! -d "$MENUBAR_APP_SRC" ]; then
  warn "未找到编译好的菜单栏 App，尝试现场编译..."
  (cd "$SRC_DIR/menubar" && swiftc -O -target arm64-apple-macosx13.0 \
    -o WorkBuddySkinStudio main.swift -framework AppKit -framework Cocoa >/dev/null 2>&1) \
    || fail "菜单栏 App 编译失败"
  mkdir -p "$MENUBAR_APP_SRC/Contents/MacOS"
  cp "$SRC_DIR/menubar/WorkBuddySkinStudio" "$MENUBAR_APP_SRC/Contents/MacOS/"
fi
mkdir -p "$HOME/Applications"
rm -rf "$MENUBAR_APP_DEST"
cp -R "$MENUBAR_APP_SRC" "$MENUBAR_APP_DEST"
say "菜单栏 App → ~/Applications/WorkBuddySkinStudio.app"

# 5. 桌面启动器
echo "[5/6] 生成桌面启动器..."
mkdir -p "$DESKTOP"
cat > "$DESKTOP/🎨 启动 WorkBuddy（换肤模式）.command" <<LAUNCHER
#!/bin/bash
# WorkBuddy Skin Studio launcher — 以换肤模式启动 WorkBuddy
exec "$INSTALL_ROOT/scripts/apply.command"
LAUNCHER
cat > "$DESKTOP/🎨 暂停皮肤.command" <<PAUSER
#!/bin/bash
# WorkBuddy Skin Studio — 恢复原生外观
exec "$INSTALL_ROOT/scripts/pause.command"
PAUSER
chmod +x "$DESKTOP/🎨 启动 WorkBuddy（换肤模式）.command" "$DESKTOP/🎨 暂停皮肤.command"
say "桌面已生成启动器"

# 6. 启动菜单栏 App
echo "[6/6] 启动菜单栏 App..."
if ! pgrep -f "WorkBuddySkinStudio" >/dev/null 2>&1; then
  open "$MENUBAR_APP_DEST" 2>/dev/null && say "菜单栏 App 已启动" || warn "请手动打开 ~/Applications/WorkBuddySkinStudio.app"
else
  say "菜单栏 App 已在运行"
fi

echo ""
echo -e "${GREEN}══════════════════════════════════════════════${NC}"
echo -e "${GREEN}  🎉 WorkBuddy Skin Studio 安装完成！${NC}"
echo -e "${GREEN}══════════════════════════════════════════════${NC}"
echo ""
echo "  菜单栏出现 🎨 图标："
echo "    · 切换主题 / 导入 ZIP / 恢复原生"
echo "    · 「重启 WorkBuddy 并应用皮肤」一键换肤"
echo ""
echo "  桌面启动器："
echo "    · 🎨 启动 WorkBuddy（换肤模式）.command"
echo "    · 🎨 暂停皮肤.command"
echo ""
echo "  首次使用：双击「🎨 启动 WorkBuddy（换肤模式）.command」"
echo "  或在菜单栏选「重启 WorkBuddy 并应用皮肤」（当前任务请先保存）"
echo ""
