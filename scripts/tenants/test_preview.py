#!/usr/bin/env python3
"""Tests of preview.py (run: python3 scripts/tenants/test_preview.py, Python >= 3.11)."""
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import preview  # noqa: E402

BASE = """
slug = "acme"
name = "Acme"
modules = ["arconte"]

[[permission_sets]]
key = "admin"
label = "Admin"
managed = true
grants = ["setup:manage", "orders:read", "orders:create"]

[[permission_sets]]
key = "agent"
label = "Agent"
grants = ["orders:read", "customers:read"]

[[users]]
email = "a@x.test"
display_name = "A"
"""


def doc(text):
    return preview.parse(text)


def sets_of(change):
    return {s["key"]: s for s in change["sets"]}


class DiffTests(unittest.TestCase):
    def test_a_change_free_file_has_no_changes(self):
        change = preview.diff_tenant(doc(BASE), doc(BASE))
        self.assertEqual(change["sets"], [])
        self.assertFalse(preview.has_changes(change))

    def test_added_and_removed_grants_of_a_managed_set(self):
        head = BASE.replace(
            '"setup:manage", "orders:read", "orders:create"]',
            '"setup:manage", "orders:read", "customers:read"]',
        )
        s = sets_of(preview.diff_tenant(doc(BASE), doc(head)))["admin"]
        self.assertEqual(s["added"], ["customers:read"])
        self.assertEqual(s["removed"], ["orders:create"])
        self.assertTrue(s["managed"])
        self.assertFalse(s["managed_changed"])
        self.assertFalse(s["created"])

    def test_removing_a_grant_of_an_unmanaged_set_is_flagged_as_not_applied(self):
        head = BASE.replace('["orders:read", "customers:read"]', '["orders:read"]')
        change = preview.diff_tenant(doc(BASE), doc(head))
        s = sets_of(change)["agent"]
        self.assertEqual(s["removed"], ["customers:read"])
        self.assertFalse(s["managed"])
        text = preview.render([("deploy/tenants/acme.toml", change)])
        self.assertIn("- customers:read", text)
        self.assertIn("no se quita en producción", text)

    def test_a_new_set_lists_all_its_grants_as_added(self):
        head = BASE + """
[[permission_sets]]
key = "auditor"
label = "Auditor"
managed = true
grants = ["orders:read"]
"""
        s = sets_of(preview.diff_tenant(doc(BASE), doc(head)))["auditor"]
        self.assertTrue(s["created"])
        self.assertTrue(s["managed"])
        self.assertEqual(s["added"], ["orders:read"])
        self.assertEqual(s["removed"], [])

    def test_a_removed_set_is_reported_and_never_deleted_by_provision(self):
        head = BASE[: BASE.index('[[permission_sets]]\nkey = "agent"')] + BASE[BASE.index("[[users]]"):]
        change = preview.diff_tenant(doc(BASE), doc(head))
        self.assertEqual(change["removed_sets"], ["agent"])
        text = preview.render([("deploy/tenants/acme.toml", change)])
        self.assertIn("`agent`", text)
        self.assertIn("`provision` no borra conjuntos", text)

    def test_toggling_managed_is_a_change_even_with_the_same_grants(self):
        head = BASE.replace('label = "Agent"\n', 'label = "Agent"\nmanaged = true\n')
        change = preview.diff_tenant(doc(BASE), doc(head))
        s = sets_of(change)["agent"]
        self.assertTrue(s["managed_changed"])
        self.assertTrue(s["managed"])
        self.assertEqual((s["added"], s["removed"]), ([], []))
        text = preview.render([("deploy/tenants/acme.toml", change)])
        self.assertIn("pasa a gestionado", text)
        off = preview.diff_tenant(doc(head), doc(BASE))
        self.assertIn("deja de ser gestionado", preview.render([("f.toml", off)]))

    def test_a_new_tenant_file_is_all_new(self):
        change = preview.diff_tenant(None, doc(BASE))
        self.assertTrue(change["new_file"])
        self.assertEqual(sorted(sets_of(change)), ["admin", "agent"])
        self.assertTrue(all(s["created"] for s in change["sets"]))
        self.assertIn("Archivo nuevo", preview.render([("deploy/tenants/acme.toml", change)]))

    def test_modules_and_users_changes_are_listed(self):
        head = BASE.replace('modules = ["arconte"]', 'modules = ["arconte", "media"]') + (
            '\n[[users]]\nemail = "b@x.test"\ndisplay_name = "B"\n'
        )
        change = preview.diff_tenant(doc(BASE), doc(head))
        self.assertEqual(change["modules_added"], ["media"])
        self.assertEqual(change["users_added"], ["b@x.test"])
        text = preview.render([("deploy/tenants/acme.toml", change)])
        self.assertIn("media", text)
        self.assertIn("b@x.test", text)

    def test_render_carries_the_marker_and_says_when_nothing_changes(self):
        empty = preview.render([])
        self.assertTrue(empty.startswith(preview.MARKER))
        self.assertIn("Sin cambios", empty)

    def test_an_invalid_toml_is_a_clear_error(self):
        with self.assertRaises(preview.PreviewError) as e:
            preview.parse('managed = "yes\n')
        self.assertIn("TOML", str(e.exception))


class GitTests(unittest.TestCase):
    def git(self, cwd, *args):
        subprocess.run(
            ["git", "-c", "user.email=t@t", "-c", "user.name=t", *args],
            cwd=cwd, check=True, capture_output=True,
        )

    def test_files_are_compared_with_the_base_branch(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "deploy", "tenants"))
            path = os.path.join(d, "deploy", "tenants", "acme.toml")
            self.git(d, "init", "-q", "-b", "main")
            with open(path, "w") as f:
                f.write(BASE)
            self.git(d, "add", "-A")
            self.git(d, "commit", "-q", "-m", "base")
            self.git(d, "checkout", "-q", "-b", "feature")
            with open(path, "w") as f:
                f.write(BASE.replace('"orders:create"]', '"orders:create", "orders:delete"]'))
            with open(os.path.join(d, "deploy", "tenants", "new.toml"), "w") as f:
                f.write(BASE.replace("acme", "new"))
            self.git(d, "add", "-A")
            self.git(d, "commit", "-q", "-m", "change")
            out = preview.build_preview(d, "main")
            self.assertIn("deploy/tenants/acme.toml", out)
            self.assertIn("+ orders:delete", out)
            self.assertIn("deploy/tenants/new.toml", out)
            self.assertIn("Archivo nuevo", out)


if __name__ == "__main__":
    unittest.main()
