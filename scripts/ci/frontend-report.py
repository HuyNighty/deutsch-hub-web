"""Validate the pinned Learner run and project only allowlisted evidence."""

import argparse
from collections import Counter
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import sys
from xml.etree import ElementTree


NODE = "v24.19.0"
NPM = "11.9.0"
TESTS = 1665
WORKERS = 2
COMMANDS = {
    "install": "npm ci --cache <scratch>/npm-cache",
    "lint": "npm --silent run lint -- --format=json",
    "discover": "vitest list --filesOnly --json=<scratch>/discovery.json",
    "catalog": "vitest list --maxWorkers=2 --no-staticParse --includeTaskLocation --json=<scratch>/catalog.json",
    "test": "npm test -- --maxWorkers=2 --includeTaskLocation --reporter=default --reporter=json --reporter=junit "
            "--outputFile.json=<scratch>/vitest.json --outputFile.junit=<scratch>/vitest.xml",
    "build": "npm run build",
}
SAFE_PATH = re.compile(r"[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*")
ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
SHA = re.compile(r"[0-9a-f]{40}")


class GateError(Exception):
    """A static reason safe to include in a diagnostic artifact."""


def require(condition, reason):
    if not condition:
        raise GateError(reason)


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args], text=True)


def no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate-json-key")
        result[key] = value
    return result


def read_json(path):
    require(path.is_file() and path.stat().st_size > 0, "missing-or-empty-json")
    return json.loads(path.read_text(), object_pairs_hook=no_duplicates)


def write_json(output, name, value):
    (output / name).write_text(json.dumps(value, ensure_ascii=True, indent=2) + "\n")


def safe_path(name):
    require(isinstance(name, str) and SAFE_PATH.fullmatch(name), "unsafe-path")
    require(all(part not in (".", "..") for part in name.split("/")), "unsafe-path")
    return name


def tracked_path(root, name, tracked):
    path = Path(name)
    if path.is_absolute():
        path = path.relative_to(root)
    relative = safe_path(path.as_posix())
    require(relative in tracked, "report-path-outside-tracked-inventory")
    return relative


def runtime(root, scratch, expected_source):
    require(SHA.fullmatch(expected_source), "invalid-expected-source")
    source = (scratch / "source.txt").read_text().strip()
    require(git(root, "rev-parse", "HEAD").strip() == source == expected_source, "wrong-source")
    node = (scratch / "node.txt").read_text().strip()
    npm = (scratch / "npm.txt").read_text().strip()
    require(node == NODE and npm == NPM, "wrong-runtime")
    system = {}
    for key in ("os", "kernel", "python"):
        value = (scratch / f"{key}.txt").read_text().strip().strip('"')
        require(re.fullmatch(r"[A-Za-z0-9 ._()+/-]{1,160}", value), "invalid-runtime-metadata")
        system[key] = value
    return {"sourceSha": source, "node": node, "npm": npm, **system, "maxWorkers": WORKERS}


def steps(scratch):
    rows = []
    file = scratch / "steps.tsv"
    if file.is_file():
        for line in file.read_text().splitlines():
            name, code, elapsed = line.split("\t")
            require(name in COMMANDS and code.isdecimal() and elapsed.isdecimal(), "invalid-command-record")
            rows.append({"step": name, "command": COMMANDS[name], "exitCode": int(code),
                         "elapsedSeconds": int(elapsed)})
    return rows


def check_commands(scratch):
    rows = steps(scratch)
    require([row["step"] for row in rows] == list(COMMANDS), "incomplete-or-unexpected-command-sequence")
    require(all(row["exitCode"] == 0 for row in rows), "nonzero-required-command")
    return rows


def lint_summary(root, scratch, tracked):
    report = read_json(scratch / "lint.log")
    linted = report["number_of_files"]
    require(type(linted) is int and linted > 0, "empty-lint-inventory")
    warnings = []
    for diagnostic in report["diagnostics"]:
        require(diagnostic["severity"] == "warning", "non-warning-lint-diagnostic")
        code = diagnostic["code"]
        require(re.fullmatch(r"[A-Za-z0-9_()/.-]{1,100}", code), "invalid-lint-rule")
        path = tracked_path(root, diagnostic["filename"], tracked)
        line = diagnostic["labels"][0]["span"]["line"]
        require(type(line) is int and line >= 1, "invalid-lint-location")
        warnings.append({"path": path, "rule": code, "line": line})
    warnings.sort(key=lambda warning: (warning["path"], warning["line"], warning["rule"]))
    return {"lintedFiles": linted, "warnings": warnings, "errors": 0}


def log_warning_counts(path):
    counts = Counter()
    for raw_line in path.read_text(errors="replace").splitlines():
        line = ANSI.sub("", raw_line)
        if re.search(r"\bSome chunks are larger than\b", line):
            counts["vite-chunk-size"] += 1
        elif "[PLUGIN_TIMINGS]" in line:
            counts["plugin-timings"] += 1
        elif re.match(r"\s*(?:npm\s+|\(!\)\s*)?(?:warn(?:ing)?\b|\[warn\])", line, re.IGNORECASE):
            counts["other-warning-line"] += 1
    return dict(sorted(counts.items()))


def vitest_discovery(root, scratch, tracked):
    rows = read_json(scratch / "discovery.json")
    require(isinstance(rows, list) and rows, "empty-vitest-discovery")
    paths = [tracked_path(root, row["file"], tracked) for row in rows]
    require(len(paths) == len(set(paths)), "duplicate-vitest-discovery")
    return sorted(paths)


def location(row):
    entry = row["location"]
    require(isinstance(entry, dict) and all(type(entry[field]) is int and entry[field] >= 1
                for field in ("line", "column")), "invalid-vitest-task-location")
    return entry["line"], entry["column"]


def vitest_catalog(root, scratch, tracked, discovered):
    rows = read_json(scratch / "catalog.json")
    require(isinstance(rows, list) and rows, "empty-vitest-case-catalog")
    catalog = Counter()
    for row in rows:
        path = tracked_path(root, row["file"], tracked)
        name = row["name"]
        require(isinstance(name, str) and name and not row.get("projectName"), "invalid-vitest-catalog-identity")
        catalog[(path, name, *location(row))] += 1
    require(sorted({key[0] for key in catalog}) == discovered, "catalog-file-inventory-mismatch")
    return catalog


def json_test_cases(root, scratch, tracked, discovered, catalog):
    report = read_json(scratch / "vitest.json")
    require(report["success"] is True, "vitest-json-unsuccessful")
    for name in ("numFailedTests", "numPendingTests", "numTodoTests", "numFailedTestSuites", "numPendingTestSuites"):
        require(type(report[name]) is int and report[name] == 0, "vitest-json-nonpassing")
    ids = {}
    junit_names = {}
    suites = set()
    observed = Counter()
    results = report["testResults"]
    require(isinstance(results, list) and results, "empty-vitest-test-results")
    for file in results:
        path = tracked_path(root, file["name"], tracked)
        require(path not in ids, "duplicate-vitest-test-file")
        require(file["status"] == "passed" and file["message"] == "", "vitest-file-nonpassing")
        ids[path] = set()
        junit_names[path] = Counter()
        assertions = file["assertionResults"]
        require(isinstance(assertions, list) and assertions, "empty-vitest-test-file")
        for case in assertions:
            require(case["status"] == "passed" and case["failureMessages"] == [], "vitest-case-nonpassing")
            parents, title = case["ancestorTitles"], case["title"]
            require(isinstance(parents, list) and all(isinstance(x, str) and x for x in parents),
                    "invalid-vitest-suite-identity")
            require(isinstance(title, str) and title and case["fullName"] == " ".join(parents + [title]),
                    "inconsistent-vitest-case-name")
            display_name = " > ".join(parents + [title])
            line, column = location(case)
            key = (path, display_name, line, column)
            observed[key] += 1
            require(observed[key] <= catalog[key], "unexpected-or-duplicate-vitest-case")
            identity = json.dumps([path, *parents, title, line, column, observed[key]],
                                  ensure_ascii=True, separators=(",", ":"))
            test_id = hashlib.sha256(identity.encode()).hexdigest()
            require(test_id not in ids[path], "duplicate-vitest-case-id")
            ids[path].add(test_id)
            junit_names[path][re.sub(r"[\r\n\t]", " ", display_name)] += 1
            suites.update((path, *parents[:i]) for i in range(len(parents) + 1))
    require(sorted(ids) == discovered, "test-file-inventory-mismatch")
    require(observed == catalog, "test-case-catalog-mismatch")
    total = sum(map(len, ids.values()))
    require(total == TESTS and all(type(report[name]) is int and report[name] == total
                                   for name in ("numTotalTests", "numPassedTests")),
            "unexpected-vitest-test-count")
    require(all(type(report[name]) is int and report[name] == len(suites)
                for name in ("numTotalTestSuites", "numPassedTestSuites")),
            "unexpected-vitest-suite-count")
    return ids, junit_names, len(suites)


def verify_junit(scratch, expected):
    path = scratch / "vitest.xml"
    require(path.is_file() and path.stat().st_size > 0, "missing-or-empty-junit")
    raw = path.read_bytes()
    require(not re.search(rb"<!\s*(?:DOCTYPE|ENTITY)", raw, re.IGNORECASE), "unsupported-junit-declaration")
    top = ElementTree.fromstring(raw)
    require(top.tag == "testsuites" and top.get("tests") == str(TESTS)
            and top.get("failures") == top.get("errors") == top.get("skipped", "0") == "0",
            "junit-root-count-or-error")
    seen = set()
    for suite in top:
        name = suite.get("name")
        require(suite.tag == "testsuite" and name in expected and name not in seen, "junit-suite-identity")
        seen.add(name)
        require(suite.get("tests") == str(expected[name].total())
                and suite.get("failures") == suite.get("errors") == suite.get("skipped") == "0",
                "junit-suite-count-or-error")
        names = Counter()
        for case in suite:
            title = case.get("name")
            require(case.tag == "testcase" and case.get("classname") == name and title,
                    "junit-case-identity")
            require(not any(child.tag in ("failure", "error", "skipped") for child in case),
                    "junit-case-nonpassing")
            names[title] += 1
        require(names == expected[name], "junit-case-inventory-mismatch")
    require(seen == expected.keys(), "junit-file-inventory-mismatch")
    return len(seen)


class EntryAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.modules = set()
        self.styles = set()

    def handle_starttag(self, tag, attributes):
        attr = dict(attributes)
        if tag == "script" and attr.get("type") == "module" and attr.get("src"):
            self.modules.add(attr["src"])
        if tag == "link" and attr.get("rel") == "stylesheet" and attr.get("href"):
            self.styles.add(attr["href"])


def sha256_file(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def dist_inventory(root):
    dist = root / "dist"
    entry = dist / "index.html"
    require(dist.is_dir() and not dist.is_symlink() and entry.is_file() and not entry.is_symlink()
            and entry.stat().st_size > 0, "missing-or-empty-dist-entry")
    files = {}
    for file in sorted(dist.rglob("*")):
        require(not file.is_symlink(), "dist-symlink")
        if file.is_file():
            name = safe_path(file.relative_to(dist).as_posix())
            files[name] = {"path": name, "bytes": file.stat().st_size, "sha256": sha256_file(file)}
        else:
            require(file.is_dir(), "invalid-dist-file")
    asset_refs = EntryAssets()
    asset_refs.feed(entry.read_text())
    for urls, suffix in ((asset_refs.modules, ".js"), (asset_refs.styles, ".css")):
        require(bool(urls), "missing-dist-asset-reference")
        for url in urls:
            require(url.startswith("/assets/") and url.endswith(suffix)
                    and url[1:] in files and files[url[1:]]["bytes"] > 0, "invalid-dist-asset-reference")
    rows = list(files.values())
    digest = hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()
    return {"fileCount": len(rows), "bytes": sum(row["bytes"] for row in rows), "inventorySha256": digest,
            "moduleEntries": sorted(asset_refs.modules), "stylesheetEntries": sorted(asset_refs.styles), "files": rows}


def verify(root, scratch, output, expected_source):
    identity = runtime(root, scratch, expected_source)
    commands = check_commands(scratch)
    scripts = read_json(root / "package.json")["scripts"]
    require(scripts.get("lint") == "oxlint" and scripts.get("test") == "vitest run"
            and scripts.get("build") == "vite build" and "typecheck" not in scripts, "learner-scripts-changed")
    tracked = set(git(root, "ls-files", "-z").split("\0")) - {""}
    lint = lint_summary(root, scratch, tracked)
    install_warnings = log_warning_counts(scratch / "install.log")
    build_warnings = log_warning_counts(scratch / "build.log")
    discovered = vitest_discovery(root, scratch, tracked)
    catalog = vitest_catalog(root, scratch, tracked, discovered)
    ids, junit, suite_count = json_test_cases(root, scratch, tracked, discovered, catalog)
    junit_suites = verify_junit(scratch, junit)
    dist = dist_inventory(root)
    require(not any(output.iterdir()), "evidence-directory-not-empty")
    write_json(output, "runtime.json", {**identity, "steps": commands, "installWarnings": install_warnings})
    write_json(output, "lint-build.json", {"lint": lint, "build": {"warnings": build_warnings},
                                          "typecheck": "NOT_APPLICABLE_LEARNER"})
    totals = {"passed": TESTS, "failed": 0, "errors": 0, "skipped": 0, "todo": 0,
              "discoveredFiles": len(discovered), "reportedFiles": len(ids),
              "junitFileSuites": junit_suites, "vitestJsonSuites": suite_count,
              "independentlyCollectedCases": catalog.total(),
              "sameNameAndLocationOccurrences": sum(count - 1 for count in catalog.values())}
    write_json(output, "test-summary.json", totals)
    write_json(output, "vitest-identities.json", {
        "identity": "SHA-256 of the JSON array of file path, ancestors, title, line, column and independently collected occurrence",
        "discovery": discovered,
        "files": [{"path": name, "passed": len(ids[name]), "caseIds": sorted(ids[name])} for name in discovered],
    })
    write_json(output, "dist-inventory.json", dist)
    files = sorted(file for file in output.iterdir() if file.is_file())
    write_json(output, "acceptance-manifest.json", {
        "status": "PASS", "sourceSha": expected_source,
        "files": [{"path": file.name, "bytes": file.stat().st_size, "sha256": sha256_file(file)} for file in files],
    })
    print(f"Learner verified: {TESTS} tests, {len(discovered)} files, {suite_count} Vitest suites, "
          f"{len(lint['warnings'])} lint warnings, {sum(build_warnings.values())} build warning markers.")


def diagnostic(scratch, output, phase, code, reason):
    try:
        results = steps(scratch)
    except (GateError, OSError, ValueError):
        results = []
    phases = set(COMMANDS) | {"preflight", "report", "runtime"}
    write_json(output, "failure-summary.json", {
        "status": "FAIL", "phase": phase if phase in phases else "unknown", "exitCode": code,
        "reason": reason, "steps": results,
    })


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("runtime", "verify", "diagnostic"))
    for name in ("root", "scratch", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("source")
    parser.add_argument("phase", nargs="?", default="preflight")
    parser.add_argument("code", nargs="?", type=int, default=1)
    args = parser.parse_args()
    if args.mode == "diagnostic":
        diagnostic(args.scratch, args.output, args.phase, args.code, "verification-command-failed")
        return 0
    try:
        if args.mode == "runtime":
            runtime(args.root, args.scratch, args.source)
        else:
            verify(args.root, args.scratch, args.output, args.source)
    except (GateError, OSError, KeyError, ValueError, TypeError, IndexError,
            subprocess.CalledProcessError, ElementTree.ParseError) as error:
        reason = str(error) if isinstance(error, GateError) else "invalid-or-incomplete-verification-input"
        diagnostic(args.scratch, args.output, "runtime" if args.mode == "runtime" else "report", 1, reason)
        print(f"Learner evidence rejected: {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
