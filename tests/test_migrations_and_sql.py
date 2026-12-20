from __future__ import annotations

import re
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "supabase" / "migrations"


def _combined_migration_sql() -> str:
    files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    assert files, f"No SQL migration files found in {MIGRATIONS_DIR}"
    return "\n\n".join(path.read_text(encoding="utf-8") for path in files)


def _strip_sql_comments(sql: str) -> str:
    sql = re.sub(r"/\*.*?\*/", "", sql, flags=re.DOTALL)
    sql = re.sub(r"--[^\n]*", "", sql)
    return sql


def _tables_in_foreach_blocks(sql: str, required_snippet: str) -> set[str]:
    """Find table names listed in `foreach <var> in array array[...]` blocks containing snippet."""
    covered: set[str] = set()
    block_pattern = re.compile(
        r"foreach\s+\w+\s+in\s+array\s+array\s*\[([^\]]+)\]\s*loop(.*?)end\s+loop",
        re.IGNORECASE | re.DOTALL,
    )
    for match in block_pattern.finditer(sql):
        array_body, loop_body = match.group(1), match.group(2)
        if re.search(required_snippet, loop_body, re.IGNORECASE | re.DOTALL):
            covered.update(re.findall(r"'([a-zA-Z_][a-zA-Z0-9_]*)'", array_body))
    return covered


def test_every_public_table_has_rls_enabled_and_forced() -> None:
    sql = _strip_sql_comments(_combined_migration_sql())
    tables = set(
        re.findall(
            r"create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-zA-Z_][a-zA-Z0-9_]*)",
            sql,
            re.IGNORECASE,
        )
    )
    assert tables, "Expected at least one `create table public.<name>` statement"

    direct_enable = set(
        re.findall(
            r"alter\s+table\s+public\.([a-zA-Z_][a-zA-Z0-9_]*)\s+enable\s+row\s+level\s+security",
            sql,
            re.IGNORECASE,
        )
    )
    loop_enable = _tables_in_foreach_blocks(
        sql, r"alter\s+table\s+public\.%I\s+enable\s+row\s+level\s+security"
    )
    assert tables <= (direct_enable | loop_enable), (
        f"Tables missing ENABLE ROW LEVEL SECURITY: {tables - (direct_enable | loop_enable)}"
    )

    direct_force = set(
        re.findall(
            r"alter\s+table\s+public\.([a-zA-Z_][a-zA-Z0-9_]*)\s+force\s+row\s+level\s+security",
            sql,
            re.IGNORECASE,
        )
    )
    loop_force = _tables_in_foreach_blocks(
        sql, r"alter\s+table\s+public\.%I\s+force\s+row\s+level\s+security"
    )
    assert tables <= (direct_force | loop_force), (
        f"Tables missing FORCE ROW LEVEL SECURITY: {tables - (direct_force | loop_force)}"
    )


def test_revoke_all_from_untrusted_roles_present() -> None:
    sql = _strip_sql_comments(_combined_migration_sql())
    tables = set(
        re.findall(
            r"create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-zA-Z_][a-zA-Z0-9_]*)",
            sql,
            re.IGNORECASE,
        )
    )
    direct_revoked = set(
        re.findall(
            r"revoke\s+all\s+on\s+public\.([a-zA-Z_][a-zA-Z0-9_]*)\s+from\s+"
            r"public\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role",
            sql,
            re.IGNORECASE,
        )
    )
    loop_revoked = _tables_in_foreach_blocks(
        sql,
        r"revoke\s+all\s+on\s+public\.%I\s+from\s+"
        r"public\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role",
    )
    assert tables <= (direct_revoked | loop_revoked), (
        f"Tables missing REVOKE ALL: {tables - (direct_revoked | loop_revoked)}"
    )


def test_app_store_id_tenant_rls_policy_present() -> None:
    sql = _strip_sql_comments(_combined_migration_sql())
    assert re.search(
        r"create\s+policy\s+\w+\s+on\s+public\.(?:%I|[a-zA-Z_][a-zA-Z0-9_]*).*?"
        r"current_setting\s*\(\s*''?app\.store_id''?",
        sql,
        re.IGNORECASE | re.DOTALL,
    ), "Expected RLS tenant policy referencing current_setting('app.store_id', ...)"


def test_bhashacart_app_role_privileges() -> None:
    sql = _strip_sql_comments(_combined_migration_sql())
    match = re.search(
        r"create\s+role\s+bhashacart_app\s+([^;]+);",
        sql,
        re.IGNORECASE,
    )
    assert match is not None, "Expected `create role bhashacart_app ...;` statement"
    flags = set(match.group(1).lower().split())
    assert {"nologin", "nosuperuser", "nobypassrls"} <= flags
