// HermesBot side of the remote-cua take-over lease (hermes-plugins/remote-cua, from hermes-bot-kit, MIT).
// Take over / hand back for a Mac a bot drives over SSH (a remote Mac). The lease file and its flock
// protocol are implemented directly here (mirroring hermes-plugins/remote-cua/lease.py) and run in
// `python3 -I`; HermesBot never imports or executes Python code from a bot's profile directory.
// Nothing here touches the remote Mac.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const HOST = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,252}$/
const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/
/** One HermesBot per Mac: a stable viewer id, so a hand back still works after the app restarts. */
export const REMOTE_CUA_VIEWER = 'hermesbot'

export const profileHome = (root, profile) => (profile === 'default' ? root : path.join(root, 'profiles', profile))

const scalar = (text) => {
  let value = String(text).split(' #')[0].trim()
  if (value.length >= 2 && value[0] === value.at(-1) && `'"`.includes(value[0])) value = value.slice(1, -1)
  return value
}

/** `computer_use` and `remote_cua`, flat `key: value` lines only (no YAML library in the app). */
export function readRemoteCuaConfig(home) {
  let lines
  try { lines = readFileSync(path.join(home, 'config.yaml'), 'utf8').split(/\r?\n/) } catch { return null }
  const blocks = {}
  let current = null
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) {
      const key = line.split(':')[0].trim()
      current = (key === 'computer_use' || key === 'remote_cua') && line.trimEnd().endsWith(':') ? key : null
      if (current) blocks[current] = {}
      continue
    }
    if (current && /^ {2}[^ ]/.test(line) && line.includes(':')) {
      const at = line.indexOf(':')
      blocks[current][line.slice(0, at).trim()] = scalar(line.slice(at + 1))
    }
  }
  const selected = blocks.computer_use?.backend === 'remote-cua'
  const raw = blocks.remote_cua
  if (!raw) return { configured: false, machine: null, problem: 'no_remote_cua_block' }
  const machine = { host: raw.host || '', user: raw.user || '', os: (raw.os || 'macos').toLowerCase() }
  if (!HOST.test(machine.host) || !USER.test(machine.user) || machine.os !== 'macos') return { configured: false, machine: null, problem: 'invalid_remote_cua_block' }
  return { configured: selected, machine, problem: selected ? '' : 'backend_not_remote_cua' }
}

// Runs in `python3 -I`: self-contained lease.json reader/writer using the same flock protocol as
// hermes-plugins/remote-cua/lease.py without executing any file from the bot's profile directory.
const DRIVER = `
import contextlib, json, os, re, sys, tempfile, time
from pathlib import Path

AGENT, HUMAN = "agent", "human"
VIEWER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")

class ForceNeedsEpoch(ValueError):
    code = "force_needs_epoch"

class LeaseConflict(Exception):
    def __init__(self, code, lease):
        super().__init__(code)
        self.code = code
        self.lease = lease

def lease_dict(holder=AGENT, viewer=None, since=0.0, epoch=0):
    return {"holder": holder, "viewer": viewer if holder == HUMAN else None, "since": since, "epoch": epoch}

def lease_path(home):
    return home / "remote-cua" / "lease.json"

def parse_lease(data):
    if not isinstance(data, dict) or data.get("holder") not in (AGENT, HUMAN):
        raise ValueError("invalid_lease")
    holder = data["holder"]
    viewer = data.get("viewer") if isinstance(data.get("viewer"), str) else None
    try:
        since = float(data.get("since") or 0.0)
    except (TypeError, ValueError):
        since = 0.0
    try:
        epoch = int(data.get("epoch") or 0)
    except (TypeError, ValueError):
        epoch = 0
    return lease_dict(holder=holder, viewer=viewer, since=since, epoch=epoch)

def read_lease(home):
    path = lease_path(home)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return lease_dict()
    except (OSError, UnicodeDecodeError):
        return lease_dict(holder=HUMAN)
    try:
        return parse_lease(json.loads(raw))
    except ValueError:
        return lease_dict(holder=HUMAN)

def write_lease(path, lease):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".lease-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(lease, fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise

@contextlib.contextmanager
def locked(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        import fcntl
    except ImportError:
        yield
        return
    with open(path.with_suffix(".lock"), "a+") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)

def valid_viewer(viewer):
    return isinstance(viewer, str) and bool(VIEWER_RE.match(viewer))

def take_lease(viewer, home):
    if not valid_viewer(viewer):
        raise ValueError("bad_request")
    path = lease_path(home)
    with locked(path):
        current = read_lease(home)
        if current["holder"] == HUMAN:
            if current["viewer"] == viewer:
                return current
            raise LeaseConflict("held_by_other_viewer", current)
        nxt = lease_dict(holder=HUMAN, viewer=viewer, since=time.time(), epoch=current["epoch"] + 1)
        write_lease(path, nxt)
        return nxt

def release_lease(viewer, home, force=False, expect_epoch=None):
    if viewer is not None and not valid_viewer(viewer):
        raise ValueError("bad_request")
    if force and expect_epoch is None:
        raise ForceNeedsEpoch("force_needs_epoch")
    path = lease_path(home)
    with locked(path):
        current = read_lease(home)
        if current["holder"] == AGENT:
            return current
        if not force and current["viewer"] != viewer:
            raise LeaseConflict("not_holder", current)
        if force and current["epoch"] != expect_epoch:
            raise LeaseConflict("stale_force", current)
        nxt = lease_dict(holder=AGENT, viewer=None, since=time.time(), epoch=current["epoch"] + 1)
        write_lease(path, nxt)
        return nxt

home_arg, action, viewer, force, epoch = sys.argv[1:6]
home = Path(home_arg)
try:
    if action == "take":
        out = {"ok": True, "lease": take_lease(viewer, home)}
    elif action == "release":
        out = {"ok": True, "lease": release_lease(viewer or None, home, force=force == "1", expect_epoch=int(epoch) if epoch != "" else None)}
    else:
        out = {"ok": True, "lease": read_lease(home)}
except LeaseConflict as exc:
    out = {"ok": False, "error": exc.code, "lease": exc.lease}
except ValueError as exc:
    out = {"ok": False, "error": getattr(exc, "code", "bad_request")}
print(json.dumps(out))
`

function runDriver(python, args) {
  return new Promise((resolve, reject) => {
    execFile(python, ['-I', '-c', DRIVER, ...args], { timeout: 8_000, env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || '' } }, (error, stdout) => {
      if (error) return reject(Object.assign(new Error('remote_cua_unavailable'), { status: 502 }))
      try { resolve(JSON.parse(String(stdout).trim().split('\n').pop())) } catch { reject(Object.assign(new Error('remote_cua_unavailable'), { status: 502 })) }
    })
  })
}

/** `{ configured, installed, machine, lease }` for a bot, and take / release via the embedded lease driver. */
export function createRemoteCua({ hermesRoot, python = process.env.HERMESBOT_PYTHON || '/usr/bin/python3' }) {
  const target = (profile) => {
    if (!PROFILE.test(String(profile || ''))) throw Object.assign(new Error('invalid_request'), { status: 400 })
    const home = profileHome(hermesRoot, profile)
    const plugin = path.join(home, 'plugins', 'remote-cua')
    return { home, installed: existsSync(path.join(plugin, 'lease.py')) }
  }
  async function status(profile) {
    const { home, installed } = target(profile)
    const config = readRemoteCuaConfig(home) || { configured: false, machine: null, problem: 'no_profile' }
    const answer = installed ? await runDriver(python, [home, 'get', '', '0', '']) : { ok: true, lease: { holder: 'agent', viewer: null, since: 0, epoch: 0 } }
    return { ...config, configured: config.configured && installed, installed, lease: answer.lease, mine: answer.lease?.viewer === REMOTE_CUA_VIEWER }
  }
  async function setControl(profile, active, { force = false, epoch = null } = {}) {
    const { home, installed } = target(profile)
    const config = readRemoteCuaConfig(home)
    if (!installed || !config?.configured) throw Object.assign(new Error('not_configured'), { status: 409 })
    const answer = await runDriver(python, [home, active ? 'take' : 'release', REMOTE_CUA_VIEWER, force ? '1' : '0', Number.isInteger(epoch) ? String(epoch) : ''])
    return { ...config, installed, ok: answer.ok, error: answer.error || '', lease: answer.lease, mine: answer.lease?.viewer === REMOTE_CUA_VIEWER }
  }
  return { status, setControl }
}
