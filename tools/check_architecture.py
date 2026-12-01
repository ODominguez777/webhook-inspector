"""Check the Rust package boundaries against Cargo's resolved dependency graph."""

import json
import subprocess
import sys
from collections import deque
from pathlib import Path


WORKSPACE = Path(__file__).resolve().parents[1] / "backend"
INTERNAL_DEPENDENCIES = {
    "webhook-core": set(),
    "webhook-infra": {"webhook-core"},
    "webhook-server": {"webhook-core", "webhook-infra"},
}
FORBIDDEN_IN_CORE = {
    "axum",
    "axum-core",
    "axum-extra",
    "axum-macros",
    "sqlx",
    "sqlx-core",
    "sqlx-macros",
    "sqlx-macros-core",
    "sqlx-mysql",
    "sqlx-postgres",
    "sqlx-sqlite",
    "hyper",
    "hyper-util",
    "reqwest",
    "ureq",
}


def violations(metadata: dict) -> list[str]:
    names = {package["id"]: package["name"] for package in metadata["packages"]}
    members = {names[package_id]: package_id for package_id in metadata["workspace_members"]}
    if members.keys() != INTERNAL_DEPENDENCIES.keys():
        expected = ", ".join(sorted(INTERNAL_DEPENDENCIES))
        actual = ", ".join(sorted(members))
        return [f"Expected workspace packages {expected}; found {actual}."]

    edges = {node["id"]: node["deps"] for node in metadata["resolve"]["nodes"]}
    member_ids = set(members.values())
    errors = []
    for name, allowed in INTERNAL_DEPENDENCIES.items():
        internal = {names[dep["pkg"]] for dep in edges[members[name]] if dep["pkg"] in member_ids}
        for dependency in sorted(internal - allowed):
            errors.append(f"Forbidden workspace dependency: {name} -> {dependency}")

    core = members["webhook-core"]
    visited = {core}
    pending = deque([(core, ("webhook-core",))])
    while pending:
        package_id, path = pending.popleft()
        for edge in edges[package_id]:
            dependency = edge["pkg"]
            if dependency in visited:
                continue
            # A dependency's own dev dependencies do not build as part of core.
            if package_id != core and all(kind["kind"] == "dev" for kind in edge["dep_kinds"]):
                continue
            visited.add(dependency)
            name = names[dependency]
            dependency_path = (*path, name)
            if name in FORBIDDEN_IN_CORE:
                errors.append(f"Forbidden core dependency: {' -> '.join(dependency_path)}")
            pending.append((dependency, dependency_path))

    return errors


def main() -> int:
    try:
        result = subprocess.run(
            ["cargo", "metadata", "--format-version", "1", "--all-features", "--locked"],
            cwd=WORKSPACE,
            check=True,
            stdout=subprocess.PIPE,
            encoding="utf-8",
        )
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"Could not resolve the Rust workspace with Cargo: {error}", file=sys.stderr)
        return 1

    errors = violations(json.loads(result.stdout))
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1

    print("Rust architecture checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
