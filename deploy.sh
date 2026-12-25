#!/usr/bin/env bash
set -euo pipefail

UUID="dynamic-island@desktop"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_DIR="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
FILES=(extension.js eyes.js helpers.js prayer.js claude_usage.py icons/claude-symbolic.svg icons/devices/CREDITS.txt icons/devices/earbuds.svg icons/devices/gamepad.png icons/devices/headphones.png icons/devices/keyboard.png icons/devices/mouse.png icons/devices/phone.png icons/devices/speaker.png icons/devices/watch.png stylesheet.css metadata.json)
for d in ui sites; do for f in "${SRC_DIR}/icons/$d"/*; do FILES+=("icons/$d/${f##*/}"); done; done
FONT_FILE="${SRC_DIR}/fonts/KFGQPC-Hafs-V30.ttf"
FONT_DIR="${HOME}/.local/share/fonts"

usage() {
    cat <<EOF
Usage: ./deploy.sh [--link | --copy | --zip | --uninstall]
  --link       Symlink this folder into GNOME Shell extensions (default, live dev)
  --copy       Copy extension files into ~/.local/share/gnome-shell/extensions/
  --zip        Package a distributable ${UUID}.shell-extension.zip
  --uninstall  Disable and remove the extension
EOF
}

validate() {
    if command -v node >/dev/null 2>&1; then
        node --check "${SRC_DIR}/helpers.js"
        node --check "${SRC_DIR}/eyes.js"
        node --check "${SRC_DIR}/prayer.js"
        node --check "${SRC_DIR}/extension.js"
        node "${SRC_DIR}/test_helpers.js"
    fi
}

install_font() {
    if [[ -f "${FONT_FILE}" ]]; then
        mkdir -p "${FONT_DIR}"
        if [[ ! -f "${FONT_DIR}/KFGQPC-Hafs-V30.ttf" ]] || ! cmp -s "${FONT_FILE}" "${FONT_DIR}/KFGQPC-Hafs-V30.ttf"; then
            cp "${FONT_FILE}" "${FONT_DIR}/KFGQPC-Hafs-V30.ttf"
            command -v fc-cache >/dev/null 2>&1 && fc-cache -f "${FONT_DIR}" >/dev/null 2>&1 || true
            echo "Installed KFGQPC Hafs Uthmanic font."
        fi
    fi
}

reload_shell() {
    if ! command -v gnome-extensions >/dev/null 2>&1; then
        echo "Installed to ${EXT_DIR}. Enable '${UUID}' in GNOME Extensions."
        return
    fi
    gnome-extensions enable "${UUID}" 2>/dev/null || true

    if [[ "${XDG_SESSION_TYPE:-}" == "x11" ]]; then
        if command -v busctl >/dev/null 2>&1; then
            local eval_out
            eval_out="$(busctl --user call org.gnome.Shell /org/gnome/Shell org.gnome.Shell Eval s 'Meta.restart("Reloading Dynamic Island")' 2>/dev/null || true)"
            if [[ "${eval_out}" == "bs true "* ]]; then
                echo "Deployed and reloaded ${UUID}."
                return
            fi
        fi
        if command -v killall >/dev/null 2>&1 && pgrep -x gnome-shell >/dev/null 2>&1; then
            echo "Reloading GNOME Shell (X11 SIGQUIT)..."
            killall -3 gnome-shell
            sleep 2
            echo "Deployed and reloaded ${UUID}."
            return
        fi
    fi
    echo "Deployed ${UUID}."
    echo "To activate changes: press Alt+F2 -> type 'r' -> Enter (X11), or log out and back in (Wayland)."
}

MODE="${1:---link}"
case "${MODE}" in
    --help|-h)
        usage
        exit 0
        ;;
    --uninstall)
        gnome-extensions disable "${UUID}" 2>/dev/null || true
        rm -rf "${EXT_DIR}"
        echo "Removed ${UUID}."
        exit 0
        ;;
    --zip)
        validate
        OUT="${SRC_DIR}/${UUID}.shell-extension.zip"
        rm -f "${OUT}"
        if command -v zip >/dev/null 2>&1; then
            (cd "${SRC_DIR}" && zip -q "${OUT}" "${FILES[@]}" fonts/KFGQPC-Hafs-V30.ttf fonts/KFGQPC-LICENSE.txt)
        else
            (cd "${SRC_DIR}" && python3 -c 'import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    for f in sys.argv[2:]: z.write(f)' "${OUT}" "${FILES[@]}" fonts/KFGQPC-Hafs-V30.ttf fonts/KFGQPC-LICENSE.txt)
        fi
        echo "Built package: ${OUT}"
        exit 0
        ;;
    --copy)
        validate
        install_font
        mkdir -p "$(dirname "${EXT_DIR}")"
        rm -rf "${EXT_DIR}"
        mkdir -p "${EXT_DIR}"
        for f in "${FILES[@]}"; do
            mkdir -p "$(dirname "${EXT_DIR}/${f}")"
            cp "${SRC_DIR}/${f}" "${EXT_DIR}/${f}"
        done
        reload_shell
        ;;
    --link)
        validate
        install_font
        mkdir -p "$(dirname "${EXT_DIR}")"
        if [[ -L "${EXT_DIR}" ]]; then
            ln -sfn "${SRC_DIR}" "${EXT_DIR}"
        elif [[ -e "${EXT_DIR}" ]]; then
            rm -rf "${EXT_DIR}"
            ln -s "${SRC_DIR}" "${EXT_DIR}"
        else
            ln -s "${SRC_DIR}" "${EXT_DIR}"
        fi
        reload_shell
        ;;
    *)
        usage
        exit 1
        ;;
esac
