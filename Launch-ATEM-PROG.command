#!/bin/bash
# =========================================================================
# ATEM-PROG macOS Command Launcher (Double-click in Finder)
# Starts background service silently, opens Launcher UI & closes Terminal.
# =========================================================================
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/versions/node/$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
APP_DIR="$SCRIPT_DIR"
BRIDGE_DIR="$APP_DIR/bridge"
LAUNCHER_URL="http://127.0.0.1:8993/launcher.html"
INSTALL_LOG="/tmp/atem-prog-npm.log"

case "$SCRIPT_DIR" in
    */AppTranslocation/*)
        osascript -e 'display dialog "macOS is running ATEM-PROG from a temporary Gatekeeper folder, which hides its bridge files. Quit, open Terminal in the original extracted ATEM-PROG folder, and run: xattr -dr com.apple.quarantine \"ATEM-PROG.app\". Then relaunch." with title "ATEM-PROG" buttons {"Quit"} default button "Quit"' >/dev/null 2>&1 || true
        exit 0
        ;;
esac

open_standalone() {
    open "$APP_DIR/ATEM-PROG.html"
}

prompt_missing_node() {
    local answer
    answer="$(osascript -e 'set answer to button returned of (display dialog "The ATEM-PROG Launcher needs Node.js to start its local service. Install Node.js LTS, then open ATEM-PROG again, or continue in offline mode." with title "ATEM-PROG" buttons {"Quit", "Offline Mode", "Get Node.js"} default button "Get Node.js")')" || return 1
    case "$answer" in
        "Get Node.js") open "https://nodejs.org/en/download/" ;;
        "Offline Mode") open_standalone ;;
    esac
}

prompt_install_failure() {
    local answer
    answer="$(osascript -e 'set answer to button returned of (display dialog "ATEM-PROG could not install its service packages. Review /tmp/atem-prog-npm.log for the app and bridge paths and the exact error." with title "ATEM-PROG" buttons {"Quit", "Offline Mode", "Open Install Log"} default button "Open Install Log")')" || return 1
    case "$answer" in
        "Open Install Log") open "$INSTALL_LOG" ;;
        "Offline Mode") open_standalone ;;
    esac
}

# Ensure the bundled macOS .app is also executable
chmod +x "$APP_DIR/ATEM-PROG.app/Contents/MacOS/ATEM-PROG" 2>/dev/null || true

if ! command -v node >/dev/null 2>&1; then
    prompt_missing_node || true
    exit 0
fi

if [ ! -d "$BRIDGE_DIR/node_modules/ws" ] || [ ! -d "$BRIDGE_DIR/node_modules/atem-connection" ]; then
    echo "First-time setup: installing ATEM-PROG service dependencies..."
    {
        printf 'ATEM-PROG dependency installation\nAPP_DIR=%s\nBRIDGE_DIR=%s\n' "$APP_DIR" "$BRIDGE_DIR"
        printf 'Node: '
        node --version
        printf 'npm: '
        npm --version
    } > "$INSTALL_LOG" 2>&1
    if [ -f "$BRIDGE_DIR/package-lock.json" ]; then
        (cd "$BRIDGE_DIR" && npm ci --no-audit --no-fund) >> "$INSTALL_LOG" 2>&1
    else
        (cd "$BRIDGE_DIR" && npm install --no-audit --no-fund) >> "$INSTALL_LOG" 2>&1
    fi
    if [ $? -ne 0 ]; then
        prompt_install_failure || true
        exit 0
    fi
fi

if ! curl -sf --max-time 1 "http://127.0.0.1:8993/api/status" >/dev/null 2>&1; then
    (cd "$BRIDGE_DIR" && nohup node server.js >/tmp/atem-prog-bridge.log 2>&1 &)
    for i in $(seq 1 25); do
        sleep 0.15
        if curl -sf --max-time 1 "http://127.0.0.1:8993/api/status" >/dev/null 2>&1; then
            break
        fi
    done
fi

if ! curl -sf --max-time 1 "http://127.0.0.1:8993/api/status" >/dev/null 2>&1; then
    echo "Bridge service could not start — opening ATEM-PROG in standalone offline mode."
    open_standalone
    exit 0
fi

if [ -d "/Applications/Google Chrome.app" ]; then
    open -na "Google Chrome" --args --app="$LAUNCHER_URL" --window-size=640,740
elif [ -d "/Applications/Microsoft Edge.app" ]; then
    open -na "Microsoft Edge" --args --app="$LAUNCHER_URL" --window-size=640,740
elif [ -d "/Applications/Brave Browser.app" ]; then
    open -na "Brave Browser" --args --app="$LAUNCHER_URL" --window-size=640,740
else
    open "$LAUNCHER_URL"
fi

# Cleanly close the macOS Terminal window that spawned this script
osascript -e 'tell application "Terminal" to close (every window whose name contains "Launch-ATEM-PROG")' >/dev/null 2>&1 || true
exit 0
