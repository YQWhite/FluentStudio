import contextlib
import importlib.util
import io
import json
import os
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

if os.name == 'nt':
    sys.modules.setdefault('fcntl', types.ModuleType('fcntl'))
spec = importlib.util.spec_from_file_location('rolling_update', pathlib.Path(__file__).with_name('rolling-update.py'))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class RollingUpdateTests(unittest.TestCase):
    def test_environment_preserves_all_files_and_literal_percent_values(self):
        environment = {'inline': '"TOKEN=example%name%%value" "ROLE=main"', 'files': [('/etc/fluentstudio/service.env', 'no'), ('/etc/fluentstudio/logto.env', 'no'), ('/etc/fluentstudio/logto-user-only.env', 'yes')]}
        unit = deploy.unit('api', pathlib.Path('/opt/fluentstudio/releases/test/api'), 'api.mjs', 32200, 32200, environment)
        self.assertIn('Environment="TOKEN=example%%name%%%%value" "ROLE=main"', unit)
        files = [line for line in unit.splitlines() if line.startswith('EnvironmentFile=')]
        self.assertEqual(files, ['EnvironmentFile=/etc/fluentstudio/service.env', 'EnvironmentFile=/etc/fluentstudio/logto.env', 'EnvironmentFile=-/etc/fluentstudio/logto-user-only.env'])
        self.assertIn('FLUENT_API_HOST=127.0.0.1', unit)
        self.assertIn('TimeoutStopSec=infinity', unit)

    def test_dry_run_leaves_state_and_service_configuration_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with patch.object(deploy, 'ROOT', root), patch.object(deploy, 'STATE', root), patch.object(deploy, 'inherited_environment', return_value={'files': [('/etc/fluentstudio/service.env', 'no')], 'inline': 'ROLE=main'}), patch.object(deploy, 'run') as run, contextlib.redirect_stdout(io.StringIO()) as output:
                deploy.deploy(root / 'backend.tar.gz', 'test-build', dry_run=True)
            result = json.loads(output.getvalue())
            self.assertFalse(result['liveChanges'])
            self.assertEqual(result['plan']['ports']['api'], 32200)
            self.assertEqual(list(root.iterdir()), [])
            run.assert_not_called()

    def test_failed_readiness_does_not_report_success(self):
        with patch.object(deploy, 'health', return_value=False):
            with self.assertRaisesRegex(RuntimeError, 'health checks'):
                deploy.ready({'api': 32200}, 'test-build', timeout=0)

    def test_proxy_checks_wait_for_nginx_reload_to_reach_new_workers(self):
        responses = iter([{'ok': True, 'buildId': 'previous-build'}] + [{'ok': True, 'buildId': 'test-build'}] * 3)
        with patch.object(deploy, 'run', side_effect=lambda args: json.dumps(next(responses))) as run, patch.object(deploy.time, 'sleep') as sleep:
            deploy.proxy_health('test-build')
            self.assertEqual(run.call_count, 4)
            sleep.assert_called_once_with(0.25)

    def test_old_journal_cannot_replace_a_newer_deployment(self):
        with tempfile.TemporaryDirectory() as directory:
            state = pathlib.Path(directory)
            (state / 'current.json').write_text(json.dumps({'revision': 'newest-build'}))
            journal = {'previous': {'revision': 'previous-build'}, 'candidate': {'revision': 'old-build'}}
            with patch.object(deploy, 'STATE', state), patch.object(deploy, 'run') as run:
                with self.assertRaisesRegex(RuntimeError, 'no longer current'):
                    deploy.rollback(journal)
                run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
