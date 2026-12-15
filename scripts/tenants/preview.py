#!/usr/bin/env python3
"""Human preview of a pull request that changes tenant files (tenants.yml).

Compares every changed `deploy/tenants/<slug>.toml` and `tenants/<slug>/tenant.toml` with the
base branch and prints a Markdown comment: per permission set the `+` / `-` grants, new sets, the
`managed` flag, plus licence and user changes. It reads only files of the repository (no
database, no secrets), so it runs on `pull_request` without production access. The real plan,
computed against the data, is `provision --dry-run`.

    python3 scripts/tenants/preview.py --base origin/main > preview.md

Needs Python >= 3.11 (tomllib); the Ubuntu runners have it. Tests: test_preview.py.
"""
import argparse
import re
import subprocess
import sys

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - old interpreter
    sys.exit("preview.py needs Python >= 3.11 (tomllib)")

MARKER = "<!-- tenants-preview -->"
TENANT_FILE = re.compile(r"^(deploy/tenants/[^/]+\.toml|tenants/[^/]+/tenant\.toml)$")


class PreviewError(Exception):
    pass


def parse(text):
    try:
        return tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise PreviewError(f"TOML inválido: {e}") from e


def _sets(doc):
    out = {}
    for s in doc.get("permission_sets", []):
        out[s["key"]] = {
            "managed": s.get("managed", False) is True,
            "grants": set(s.get("grants", [])),
        }
    return out


def diff_tenant(base, head):
    """What changed between two parsed tenant files (`base` None = new file, `head` None = deleted)."""
    change = {
        "new_file": base is None,
        "deleted": head is None,
        "sets": [],
        "removed_sets": [],
        "modules_added": [],
        "modules_removed": [],
        "users_added": [],
        "users_removed": [],
    }
    b, h = base or {}, head or {}
    bs, hs = _sets(b), _sets(h)
    for key, new in hs.items():
        old = bs.get(key)
        created = old is None
        added = sorted(new["grants"] - (old["grants"] if old else set()))
        removed = sorted((old["grants"] if old else set()) - new["grants"])
        managed_changed = (not created) and old["managed"] != new["managed"]
        if created or added or removed or managed_changed:
            change["sets"].append(
                {
                    "key": key,
                    "created": created,
                    "managed": new["managed"],
                    "managed_changed": managed_changed,
                    "added": added,
                    "removed": removed,
                }
            )
    change["removed_sets"] = sorted(set(bs) - set(hs))
    bm, hm = set(b.get("modules") or []), set(h.get("modules") or [])
    change["modules_added"] = sorted(hm - bm)
    change["modules_removed"] = sorted(bm - hm)
    bu = {u["email"] for u in b.get("users", [])}
    hu = {u["email"] for u in h.get("users", [])}
    change["users_added"] = sorted(hu - bu)
    change["users_removed"] = sorted(bu - hu)
    return change


def has_changes(change):
    return bool(
        change["new_file"]
        or change["deleted"]
        or change["sets"]
        or change["removed_sets"]
        or change["modules_added"]
        or change["modules_removed"]
        or change["users_added"]
        or change["users_removed"]
    )


def _render_file(path, change):
    lines = [f"### `{path}`"]
    if change.get("error"):
        return "\n".join(lines + [f"No se pudo leer el archivo: {change['error']}"])
    if change["new_file"]:
        lines.append("_Archivo nuevo._")
    if change["deleted"]:
        lines.append("_Archivo eliminado: `provision` no borra nada del cliente._")
    if change["modules_added"] or change["modules_removed"]:
        parts = [f"+ `{m}`" for m in change["modules_added"]] + [
            f"- `{m}`" for m in change["modules_removed"]
        ]
        lines.append("Licencias: " + ", ".join(parts))
    if change["users_added"] or change["users_removed"]:
        parts = [f"+ `{u}`" for u in change["users_added"]] + [
            f"- `{u}`" for u in change["users_removed"]
        ]
        lines.append("Usuarios: " + ", ".join(parts) + " _(los usuarios existentes no se tocan)_")
    for s in change["sets"]:
        flags = []
        if s["created"]:
            flags.append("nuevo")
        flags.append("gestionado" if s["managed"] else "no gestionado")
        if s["managed_changed"]:
            flags.append("pasa a gestionado" if s["managed"] else "deja de ser gestionado")
        lines.append("")
        lines.append(f"**Conjunto `{s['key']}`** ({', '.join(flags)})")
        if s["added"] or s["removed"]:
            lines.append("```diff")
            lines += [f"+ {g}" for g in s["added"]]
            lines += [f"- {g}" for g in s["removed"]]
            lines.append("```")
        if s["removed"] and not s["managed"]:
            lines.append(
                "_Este conjunto no es gestionado: lo que se quita del archivo no se quita en producción "
                "(`managed = true` lo sincroniza exacto)._"
            )
        if s["managed"] and s["managed_changed"]:
            lines.append(
                "_Al aplicar, lo que tenga el conjunto en producción y no esté en el archivo se quita._"
            )
    if change["removed_sets"]:
        names = ", ".join(f"`{k}`" for k in change["removed_sets"])
        lines.append("")
        lines.append(f"Conjuntos que salen del archivo: {names}. `provision` no borra conjuntos.")
    return "\n".join(lines)


def render(items):
    """Markdown comment for `[(path, change)]`; `change` may be `{"error": ...}`."""
    out = [MARKER, "## Vista previa de los archivos de clientes", ""]
    shown = [(p, c) for p, c in items if c.get("error") or has_changes(c)]
    if not shown:
        out.append("Sin cambios de permisos, licencias ni usuarios en este PR.")
    else:
        out.append(
            "Comparado con la rama base, sin secretos ni base de datos. Al mergear, `provision` "
            "aplica esto (el plan real se ve en el log del workflow `provision`)."
        )
        for p, c in shown:
            out += ["", _render_file(p, c)]
    return "\n".join(out) + "\n"


def _git(repo, *args, check=True):
    return subprocess.run(
        ["git", *args], cwd=repo, check=check, capture_output=True, text=True
    )


def build_preview(repo, base_ref):
    merge_base = _git(repo, "merge-base", base_ref, "HEAD").stdout.strip()
    names = _git(
        repo, "diff", "--name-only", "--diff-filter=ACMRD", merge_base, "HEAD", "--",
        "deploy/tenants", "tenants",
    ).stdout.split()
    items = []
    for path in sorted(p for p in names if TENANT_FILE.match(p)):
        try:
            show = _git(repo, "show", f"{merge_base}:{path}", check=False)
            base = parse(show.stdout) if show.returncode == 0 else None
            try:
                with open(f"{repo}/{path}", encoding="utf-8") as f:
                    head = parse(f.read())
            except FileNotFoundError:
                head = None
            items.append((path, diff_tenant(base, head)))
        except PreviewError as e:
            items.append((path, {"error": str(e)}))
    return render(items)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", required=True, help="base ref to compare with, e.g. origin/main")
    ap.add_argument("--repo", default=".")
    args = ap.parse_args(argv)
    sys.stdout.write(build_preview(args.repo, args.base))


if __name__ == "__main__":
    main()
