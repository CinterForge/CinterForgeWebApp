# Python and Pyenv Config/Settings

## Kevin's System

### ZSH Shell Scripts .zshrc

This is my .zshrc file that I use for my system. It contains the Homebrew setup, my local bin, python version management, pip alias, and ollama helper commands.

```sh
# Homebrew
export PATH="/opt/homebrew/bin:$PATH"
export PATH="/opt/homebrew/opt/libtool/libexec/gnubin:$PATH"
export LIBRARY_PATH=$(brew --prefix openssl@3)/lib:/usr/local/lib:/usr/lib:$LIBRARY_PATH
export LDFLAGS="-L/opt/homebrew/opt/curl/lib -L/opt/homebrew/opt/openssl/lib"
export CPPFLAGS="-I/opt/homebrew/opt/curl/include -I/usr/local/opt/openssl/include"

LD_LIBRARY_PATH=/usr/local/opt/openssl/lib:"${LD_LIBRARY_PATH}"                    
CPATH=/usr/local/opt/openssl/include:"${CPATH}"                                    
PKG_CONFIG_PATH=/usr/local/opt/openssl/lib/pkgconfig:"${PKG_CONFIG_PATH}"          
export LD_LIBRARY_PATH CPATH PKG_CONFIG_PATH       

#CPPFLAGS=-I/usr/local/opt/openssl/include
#LDFLAGS=-L/usr/local/opt/openssl/lib PKG_CONFIG_PATH=/usr/local/opt/openssl/lib/pkgconfig cmake -DWITH_PROCPS=OFF -DWITH_SUPERCOP=OFF ..
export PATH="$HOME/.local/bin:$PATH"


# ------------------------------------------------------------
# Python version management via pyenv
# - Keeps Apple system Python untouched (/usr/bin/python3)
# - Provides project/global Python via pyenv shims
# - Safe for Xcode, Homebrew, Ollama, and build scripts
# ------------------------------------------------------------

export PYENV_ROOT="$HOME/.pyenv"

# Make pyenv available
if [[ -d "$PYENV_ROOT/bin" ]]; then
  export PATH="$PYENV_ROOT/bin:$PATH"
fi

# Initialize pyenv (login + interactive shells)
if command -v pyenv >/dev/null 2>&1; then
  eval "$(pyenv init --path)"
  eval "$(pyenv init -)"
fi


# ------------------------------------------------------------
# Safe pip wrapper
# Forces pip to always run under the active `python`
# (i.e. pyenv-managed Python, not system Python)
# ------------------------------------------------------------

pip() {
  python -m pip "$@"
}


# ------------------------------------------------------------
# ---- Ollama helpers (manual control) ----
# Foreground server, background server (session-only), stop, status
# Port/log/pidfile are configurable below.
# ------------------------------------------------------------

export OLLAMA_PORT="${OLLAMA_PORT:-11434}"
export OLLAMA_LOG="${OLLAMA_LOG:-/tmp/ollama.log}"
export OLLAMA_PIDFILE="${OLLAMA_PIDFILE:-$HOME/.ollama/run.pid}"

_ollama_is_running() {
  lsof -i :"$OLLAMA_PORT" >/dev/null 2>&1
}

_ollama_pid_is_alive() {
  [ -f "$OLLAMA_PIDFILE" ] && kill -0 "$(cat "$OLLAMA_PIDFILE" 2>/dev/null)" 2>/dev/null
}

ollama-status() {
  if _ollama_is_running; then
    echo "✅ Ollama is running on http://localhost:$OLLAMA_PORT"
    ps -o pid,ppid,etime,command -p "$(lsof -ti tcp:$OLLAMA_PORT)" | sed -n '1,2p'
  else
    echo "⛔ Ollama is NOT running."
  fi
  if [ -f "$OLLAMA_PIDFILE" ]; then
    echo "(pidfile: $OLLAMA_PIDFILE -> $(cat "$OLLAMA_PIDFILE" 2>/dev/null))"
  fi
}

ollama-start() {
  if _ollama_is_running; then
    echo "ℹ️  Ollama already running on port $OLLAMA_PORT."
    ollama-status
    return 0
  fi
  mkdir -p "$(dirname "$OLLAMA_PIDFILE")"
  echo "▶️  Starting Ollama in FOREGROUND… (Ctrl+C to stop)"
  # Foreground server (blocks this shell)
  exec ollama serve
}

ollama-temp() {
  if _ollama_is_running; then
    echo "ℹ️  Ollama already running on port $OLLAMA_PORT."
    ollama-status
    return 0
  fi
  mkdir -p "$(dirname "$OLLAMA_PIDFILE")"
  echo "▶️  Starting Ollama in BACKGROUND (session-only)…"
  nohup ollama serve >>"$OLLAMA_LOG" 2>&1 &
  bg_pid=$!
  disown "$bg_pid" 2>/dev/null || true
  echo "$bg_pid" > "$OLLAMA_PIDFILE"
  sleep 0.6
  if _ollama_is_running; then
    echo "✅ Started (pid $bg_pid). Log: $OLLAMA_LOG"
    ollama-status
  else
    echo "❌ Failed to start. Check log: $OLLAMA_LOG"
  fi
}

ollama-stop() {
  stopped=0
  # Prefer pidfile if valid
  if _ollama_pid_is_alive; then
    pid="$(cat "$OLLAMA_PIDFILE")"
    echo "🛑 Stopping Ollama (pid $pid)…"
    kill "$pid" 2>/dev/null || true
    # gentle wait, then force
    for i in 1 2 3; do
      sleep 0.4
      kill -0 "$pid" 2>/dev/null || { stopped=1; break; }
    done
    [ "$stopped" -eq 1 ] || kill -9 "$pid" 2>/dev/null || true
    rm -f "$OLLAMA_PIDFILE"
  fi
  # Fallback: kill any remaining serve process bound to the port
  if _ollama_is_running; then
    echo "🧹 Cleaning up any remaining server…"
    pkill -f "ollama serve" 2>/dev/null || true
    sleep 0.4
  fi
  if _ollama_is_running; then
    echo "❌ Could not stop Ollama."
    ollama-status
    return 1
  else
    echo "✅ Ollama stopped."
    return 0
  fi
}
# ---- end helpers ----
```

### ZSH Shell Scripts .zshrc

This is my cinter command (~/.local/bin/). I use this to set the pyenv and launch cinter (from any terminal's working directory)
```sh
#!/bin/zsh
# Wrapper for Cinter — always run from its project folder

APP_DIR="$HOME/Projects/CollectibleIntelligence/CIIDev/Cinter/CinterServer/python"
ENV_ACTIVATE="$APP_DIR/cinterenv/bin/activate"
APP_ENTRY="$APP_DIR/libs/CinterCore.py"

# Fail clearly if the dir is missing
if [[ ! -d "$APP_DIR" ]]; then
  echo "Cinter project directory not found: $APP_DIR" >&2
  exit 1
fi

if [[ ! -f "$ENV_ACTIVATE" ]]; then
  echo "Python environment activation script not found: $ENV_ACTIVATE" >&2
  exit 1
fi

if [[ ! -f "$APP_ENTRY" ]]; then
  echo "Cinter entrypoint not found: $APP_ENTRY" >&2
  exit 1
fi

cd "$APP_DIR" || exit 1

# Activate the local virtual environment
source "$ENV_ACTIVATE"

# Show a quick status message before running
echo "🚀 Launching Cinter from $APP_DIR..."

# Default args start the discord bot; allow overrides from CLI
if [[ $# -eq 0 ]]; then
  exec python "$APP_ENTRY" --discord_bot=True
else
  exec python "$APP_ENTRY" "$@"
fi
```

