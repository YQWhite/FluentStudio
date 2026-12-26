#!/usr/bin/env bash
set -euo pipefail
# Compatibility entry. The candidate must be ready before traffic moves.
exec python3 "$(dirname -- "$0")/rolling-update.py" "$@"
