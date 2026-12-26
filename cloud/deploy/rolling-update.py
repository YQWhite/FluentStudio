#!/usr/bin/env python3
"""Deploy immutable API/site/admin builds behind nginx without stopping live workers."""
import argparse, base64, fcntl, hashlib, inspect, json, os, pathlib, re, subprocess, tarfile, time, urllib.request

ROOT = pathlib.Path('/opt/fluentstudio')
STATE = pathlib.Path('/var/lib/fluentstudio/deploy')
COMPONENTS = {'api': ('api.mjs', 0, 'fluentapi.shamirocloud.cn'), 'admin': ('admin.mjs', 1, 'fluentadmin.shamirocloud.cn'), 'website': ('site.mjs', 2, 'fluent.shamirocloud.cn')}
ORIGINAL = {'api': 32100, 'admin': 32101, 'website': 32102}

def run(args, **options):
    return subprocess.run(args, check=True, text=True, capture_output=True, **options).stdout.strip()

def atomic(file, text, mode=0o600):
    file = pathlib.Path(file)
    temporary = file.with_name(file.name + '.next')
    temporary.write_text(text, encoding='utf-8')
    os.chmod(temporary, mode)
    os.replace(temporary, file)

def health(port, revision=None):
    try:
        with urllib.request.urlopen('http://127.0.0.1:' + str(port) + '/healthz', timeout=3) as response:
            data = json.load(response)
        return data.get('ok') is True and (revision is None or data.get('buildId') == revision)
    except Exception:
        return False

def ready(ports, revision=None, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(health(port, revision) for port in ports.values()):
            return
        time.sleep(0.25)
    raise RuntimeError('Candidate health checks did not pass; live configuration is unchanged')

def nginx_files():
    result = subprocess.run(['nginx', '-T'], text=True, capture_output=True, check=True)
    return [pathlib.Path(match) for match in re.findall(r'^# configuration file (.+):$', result.stdout + result.stderr, re.M)]

def nginx_workers():
    output = run(['ps', '-eo', 'pid=,args='])
    return {int(line.strip().split(None, 1)[0]) for line in output.splitlines() if 'nginx: worker process' in line and 'awk' not in line}

def drain_workers(pids, timeout=90):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not any(pathlib.Path('/proc/' + str(pid)).exists() for pid in pids):
            return True
        time.sleep(0.25)
    return False

def proxy_health(revision, timeout=30):
    deadline = time.monotonic() + timeout
    last_failure = None
    while time.monotonic() < deadline:
        try:
            for _, _, domain in COMPONENTS.values():
                data = json.loads(run(['curl', '--noproxy', '*', '--fail', '--silent', '--show-error', '--max-time', '5', '--resolve', domain + ':443:127.0.0.1', 'https://' + domain + '/healthz']))
                if data.get('ok') is not True or data.get('buildId') != revision:
                    raise RuntimeError('Proxy is still switching: ' + domain)
            return
        except Exception as failure:
            last_failure = failure
            time.sleep(0.25)
    raise RuntimeError('Proxy readiness did not reach build ' + revision) from last_failure

def inherited_environment(service):
    values = run(['systemctl', 'show', service, '-p', 'EnvironmentFiles', '--value'])
    files = re.findall(r'(/[^\s]+)\s+\(ignore_errors=(yes|no)\)', values)
    if not files or any(not re.fullmatch(r'/etc/fluentstudio/[A-Za-z0-9._-]+', file) for file, _ in files):
        raise RuntimeError('Cannot safely inherit the complete service environment: ' + service)
    inline = run(['systemctl', 'show', service, '-p', 'Environment', '--value'])
    return {'files': files, 'inline': ' '.join(inline.splitlines())}

def unit(name, directory, entry, port, api_port, environment):
    variable = 'FLUENT_' + ('SITE' if name == 'website' else name.upper()) + '_PORT'
    return '\n'.join([
        '[Unit]', 'Description=Fluent Studio ' + name + ' rolling deployment', 'After=network.target',
        '[Service]', 'Type=simple', 'User=fluentstudio', 'Group=fluentstudio', 'WorkingDirectory=' + str(directory),
        *(['Environment=' + environment['inline'].replace('%', '%%')] if environment['inline'] else []),
        *['EnvironmentFile=' + ('-' if optional == 'yes' else '') + file for file, optional in environment['files']],
        'ExecStart=/usr/bin/env ' + variable + '=' + str(port) + ' ' + variable.replace('_PORT', '_HOST') + '=127.0.0.1 FLUENT_DATA_DIR=/var/lib/fluentstudio FLUENT_SITE_API_BASE=http://127.0.0.1:' + str(api_port) + ' /opt/fluentstudio/runtime/node ' + str(directory / entry),
        'Restart=on-failure', 'RestartSec=3', 'KillSignal=SIGTERM', 'TimeoutStopSec=infinity', 'SendSIGKILL=no',
        'NoNewPrivileges=true', 'PrivateTmp=true', 'ProtectSystem=strict', 'ProtectHome=true', 'ReadWritePaths=/var/lib/fluentstudio',
        '[Install]', 'WantedBy=multi-user.target', '',
    ])

def install_updater():
    code = pathlib.Path(__file__).read_text(encoding='utf-8')
    tools = ROOT / 'tools'; tools.mkdir(exist_ok=True); os.chmod(tools, 0o755)
    atomic(tools / 'rolling-update.py', code, 0o755)
    legacy = ROOT / 'cloud' / 'deploy'; legacy.mkdir(parents=True, exist_ok=True)
    atomic(legacy / 'rolling-update.py', code, 0o755)
    atomic(legacy / 'upgrade-cloud.sh', '#!/usr/bin/env bash\nset -euo pipefail\nexec python3 "$(dirname -- "$0")/rolling-update.py" "$@"\n', 0o755)

def rollback(journal):
    current_file = STATE / 'current.json'
    current = json.loads(current_file.read_text()) if current_file.exists() else None
    if current and current['revision'] not in (journal['previous']['revision'], journal['candidate']['revision']):
        raise RuntimeError('This journal is no longer current; refusing to change a newer deployment')
    for service in journal['previous']['units']:
        run(['systemctl', 'start', service])
        run(['systemctl', 'enable', service])
    ready(journal['previous']['ports'])
    for file, text in journal['nginx'].items():
        atomic(file, base64.b64decode(text).decode(), 0o644)
    run(['nginx', '-t'])
    workers = nginx_workers()
    run(['nginx', '-s', 'reload'])
    drained = drain_workers(workers)
    for service in journal['candidate']['units']:
        run(['systemctl', 'disable', service])
        if drained:
            run(['systemctl', 'stop', '--no-block', service])
    atomic(STATE / 'current.json', json.dumps(journal['previous'], indent=2))
    journal['phase'] = 'rolled-back'
    atomic(STATE / ('journal-' + journal['revision'] + '.json'), json.dumps(journal, indent=2))

def deploy(archive, revision, dry_run=False):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}', revision):
        raise ValueError('Invalid build identifier')
    current_file = STATE / 'current.json'
    previous = json.loads(current_file.read_text()) if current_file.exists() else {'slot': 'legacy', 'ports': ORIGINAL, 'units': ['fluentstudio-api.service', 'fluentstudio-admin.service', 'fluentstudio-site.service'], 'revision': 'legacy'}
    slot = 'green' if previous['slot'] == 'blue' else 'blue'
    ports = {name: (32300 if slot == 'green' else 32200) + value[1] for name, value in COMPONENTS.items()}
    units = ['fluentstudio-' + ('site' if name == 'website' else name) + '-' + slot + '.service' for name in COMPONENTS]
    release = ROOT / 'releases' / revision
    plan = {'revision': revision, 'slot': slot, 'ports': ports, 'units': units, 'release': str(release)}
    environments = {name: inherited_environment(next(service for service in previous['units'] if service.startswith('fluentstudio-' + ('site' if name == 'website' else name) + '.service') or service.startswith('fluentstudio-' + ('site' if name == 'website' else name) + '-'))) for name in COMPONENTS}
    if dry_run:
        print(json.dumps({'plan': plan, 'previous': previous, 'environmentFiles': {name: settings['files'] for name, settings in environments.items()}, 'inlineEnvironmentPreserved': {name: bool(settings['inline']) for name, settings in environments.items()}, 'liveChanges': False})); return
    if release.exists():
        raise RuntimeError('Build directory already exists; use a unique immutable build identifier')
    for service in units:
        active = subprocess.run(['systemctl', 'show', service, '-p', 'ActiveState', '--value'], capture_output=True, text=True).stdout.strip()
        if active in ('active', 'activating', 'deactivating', 'reloading'):
            raise RuntimeError('The candidate slot is still serving requests: ' + service)
    release.mkdir(parents=True)
    os.chmod(release.parent, 0o755)
    os.chmod(release, 0o755)
    with tarfile.open(archive, 'r:gz') as package:
        for member in package.getmembers():
            path = pathlib.PurePosixPath(member.name)
            if path.is_absolute() or '..' in path.parts or member.issym() or member.islnk() or not (member.isdir() or member.isfile()):
                raise ValueError('Invalid deployment archive entry')
            member.mode &= 0o777
        if 'filter' in inspect.signature(package.extractall).parameters:
            package.extractall(release, filter='data')
        else:
            package.extractall(release)  # All paths, types and modes were checked above.
    for name, (entry, _, _) in COMPONENTS.items():
        directory = release / name
        manifest = json.loads((directory / 'component-build.json').read_text())
        if manifest.get('buildId') != revision:
            raise RuntimeError('Build metadata does not match candidate identifier')
        for filename, digest in manifest['files'].items():
            file = (directory / filename).resolve()
            if not file.is_relative_to(directory.resolve()) or not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != digest:
                raise RuntimeError('Incomplete deployment artifact: ' + name + '/' + filename)
        run(['npm', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], cwd=directory)
        run(['/opt/fluentstudio/runtime/node', '--input-type=module', '-e', 'import(' + json.dumps((directory / entry).as_uri()) + ')'], cwd=directory)
        for file in directory.rglob('*'):
            if file.is_dir(): os.chmod(file, 0o755)
            elif file.is_file(): os.chmod(file, file.stat().st_mode | 0o444)
    files = {}; switched = False
    journal = {'revision': revision, 'previous': previous, 'candidate': plan, 'nginx': files, 'phase': 'prepared'}
    try:
        for name, (entry, _, _) in COMPONENTS.items():
            service = 'fluentstudio-' + ('site' if name == 'website' else name) + '-' + slot + '.service'
            atomic('/etc/systemd/system/' + service, unit(name, release / name, entry, ports[name], ports['api'], environments[name]), 0o600)
        run(['systemctl', 'daemon-reload'])
        for service in units: run(['systemctl', 'start', service])
        ready(ports, revision)
        counts = {name: 0 for name in COMPONENTS}
        replacements = {}
        for file in nginx_files():
            text = file.read_text(); updated = text
            for name in COMPONENTS:
                pattern = r'(proxy_pass\s+http://127\.0\.0\.1:)(?:' + '|'.join(str(value) for value in [ORIGINAL[name], 32200 + COMPONENTS[name][1], 32300 + COMPONENTS[name][1]]) + r')(?=[;/])'
                updated, count = re.subn(pattern, lambda match: match.group(1) + str(ports[name]), updated)
                counts[name] += count
            if updated != text:
                if not str(file.resolve()).startswith(('/etc/nginx/', '/www/server/')): raise RuntimeError('Unexpected nginx configuration path')
                files[str(file)] = base64.b64encode(text.encode()).decode(); replacements[file] = updated
        if any(count == 0 for count in counts.values()): raise RuntimeError('Could not locate every Fluent Studio proxy')
        atomic(STATE / ('journal-' + revision + '.json'), json.dumps(journal, indent=2))
        for file, text in replacements.items(): atomic(file, text, 0o644)
        run(['nginx', '-t'])
        workers = nginx_workers(); run(['nginx', '-s', 'reload']); switched = True
        proxy_health(revision)
        install_updater()
        for service in units: run(['systemctl', 'enable', service])
        atomic(current_file, json.dumps(plan, indent=2)); journal['phase'] = 'active'
        atomic(STATE / ('journal-' + revision + '.json'), json.dumps(journal, indent=2))
        drained = drain_workers(workers)
        for service in previous['units']:
            run(['systemctl', 'disable', service])
        if drained:
            # The old website may still be using its old API upstream; stop it first.
            for service in sorted(previous['units'], key=lambda value: 'api' in value):
                run(['systemctl', 'stop', '--no-block', service])
        journal['phase'] = 'complete' if drained else 'active-draining'
        atomic(STATE / ('journal-' + revision + '.json'), json.dumps(journal, indent=2))
        print(json.dumps({'ok': True, **plan, 'oldRequestsDrained': drained, 'clientReleaseChanged': False}))
    except BaseException:
        if switched:
            rollback(journal)
        else:
            for file, text in files.items(): atomic(file, base64.b64decode(text).decode(), 0o644)
            for service in units: subprocess.run(['systemctl', 'stop', '--no-block', service], capture_output=True)
        raise

if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('archive', nargs='?'); parser.add_argument('--revision'); parser.add_argument('--dry-run', action='store_true'); parser.add_argument('--rollback')
    args = parser.parse_args()
    if os.geteuid() != 0: raise SystemExit('Run as root')
    STATE.mkdir(parents=True, exist_ok=True); os.chmod(STATE, 0o700)
    with (STATE / 'deployment.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.rollback:
            file = pathlib.Path(args.rollback).resolve()
            if file.parent != STATE.resolve() or not file.name.startswith('journal-'): raise SystemExit('Invalid rollback journal')
            rollback(json.loads(file.read_text()))
        else:
            if not args.archive or not args.revision: parser.error('archive and --revision are required')
            deploy(pathlib.Path(args.archive).resolve(), args.revision, args.dry_run)
