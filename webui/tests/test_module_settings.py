"""Module settings LOGDB_<MODULE>_<NAME>: read with Core.setting, accepted by `config.py check` for loaded modules,
secret-looking values never printed."""
import contextlib
import io
import os
import unittest
from unittest.mock import patch

from core import config


class ModuleSettingTests(unittest.TestCase):
    def check(self, file_values, modules="github"):
        out = io.StringIO()
        values = dict(file_values, MODULES=modules)
        with patch.dict(config.FILE_VALUES, values, clear=False), patch.dict(os.environ, {}, clear=False), \
                patch("modules.problems", return_value=[]), contextlib.redirect_stdout(out):
            for key in [k for k in os.environ if k.startswith("LOGDB_")]:
                os.environ.pop(key)
            try:
                config.check()
            except SystemExit:
                pass
        return out.getvalue()

    def test_settings_of_a_loaded_module_are_accepted_and_secrets_hidden(self):
        text = self.check({"GITHUB_APP_ID": "42", "GITHUB_CLIENT_SECRET": "s3cr3t-value"})
        self.assertNotIn("unknown setting LOGDB_GITHUB_APP_ID", text)
        self.assertIn("LOGDB_GITHUB_APP_ID", text)
        self.assertNotIn("s3cr3t-value", text)
        self.assertIn("(hidden)", text)

    def test_settings_of_a_module_not_loaded_are_still_unknown(self):
        text = self.check({"GITHUB_APP_ID": "42"}, modules="agenda")
        self.assertIn("unknown setting LOGDB_GITHUB_APP_ID", text)

    def test_module_setting_reads_environment_then_file(self):
        with patch.dict(config.FILE_VALUES, {"GITHUB_ORG": "from-file", "GITHUB_EMPTY": " "}):
            self.assertEqual(config.module_setting("github", "org"), "from-file")
            self.assertIsNone(config.module_setting("github", "empty"))
            with patch.dict(os.environ, LOGDB_GITHUB_ORG="from-env"):
                self.assertEqual(config.module_setting("github", "ORG"), "from-env")
