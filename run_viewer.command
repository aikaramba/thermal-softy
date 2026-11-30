#!/bin/zsh
# Double-click (or `open run_viewer.command`) to start the thermal viewer in Terminal.app,
# which has macOS camera permission.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/Caskroom/miniforge/base/bin:/opt/homebrew/bin:$PATH"
exec .venv/bin/python thermal_viewer.py "$@"
