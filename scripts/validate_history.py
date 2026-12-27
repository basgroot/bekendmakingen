"""Validate staged history JSON before the unattended workflow commits it."""

import json
import re
import subprocess
import sys
from datetime import date

from fetch_history import DATE_SUFFIX, DEADLINE_FIELD, FIELDS


def validate_content(content, filepath):
    """Check the history schema and that publication dates belong to the file's month."""
    month_match = re.search(r"-(\d{4}-\d{2})\.json$", filepath)
    if month_match is None:
        raise ValueError("not a monthly history JSON filename")
    data = json.loads(content)
    if not isinstance(data, dict) or not isinstance(data.get("publications"), list):
        raise ValueError("expected an object with a publications array")
    for index, pub in enumerate(data["publications"]):
        if not isinstance(pub, dict):
            raise ValueError(f"publication {index}: expected an object")
        for field in FIELDS:
            value = pub.get(field)
            if field == "location":
                valid = isinstance(value, list) and all(isinstance(coord, str) for coord in value)
            else:
                valid = isinstance(value, str)
            if not valid:
                raise ValueError(f"publication {index}: invalid or missing {field}")
        if DEADLINE_FIELD in pub and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(pub[DEADLINE_FIELD])):
            raise ValueError(f"publication {index}: invalid {DEADLINE_FIELD}")
        timestamp = pub["date"]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}" + re.escape(DATE_SUFFIX), timestamp):
            raise ValueError(f"publication {index}: invalid history date format")
        date.fromisoformat(timestamp[:10])
        if timestamp[:7] != month_match[1]:
            raise ValueError(f"publication {index}: date does not belong to {month_match[1]}")


def find_shared_publications(matches):
    """Return {url: files} for every publication of a single government found in more than one file.

    The input consists of "path:url" lines of a single month. A publication in the
    Gemeenteblad (gmb), Provinciaal blad (prb) or Waterschapsblad (wsb) belongs to one
    location; finding it twice means that a query also matched another name, like
    "Bergen" in "Bergen op Zoom". Joint publications of municipalities are in the
    Staatscourant (stcrt) and the Blad gemeenschappelijke regeling (bgr), so not checked.
    """
    files = {}
    for line in matches:
        path, url = line.split(":", 1)
        files.setdefault(url, set()).add(path)
    return {url: sorted(paths) for url, paths in files.items() if len(paths) > 1}


def check_shared_publications(paths):
    """Print an error for every pair of files with shared publications; return their number.

    Compares the staged files with all files of the same month in the index.
    """
    months = sorted({match.groups() for path in paths if (match := re.search(r"-((\d{4})-\d{2})\.json$", path))})
    pairs = {}
    for month, year in months:
        result = subprocess.run([
            "git", "-c", "core.quotePath=false", "grep", "--cached", "-oE", r'"urlDoc":"[^"]*/(gmb|prb|wsb)-[^"]*"', "--", f"history/{year}/*-{month}.json",
        ], capture_output=True)
        if result.returncode > 1:  # 1 means no matches
            raise subprocess.CalledProcessError(result.returncode, result.args, stderr=result.stderr)
        for shared in find_shared_publications(result.stdout.decode("utf-8").splitlines()).values():
            pairs[tuple(shared)] = pairs.get(tuple(shared), 0) + 1
    for shared, count in pairs.items():
        print(f"ERROR: {count} publications are in more than one file: {', '.join(shared)}", file=sys.stderr)
    return len(pairs)


def main():
    paths = subprocess.check_output([
        "git", "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z", "--", "history/",
    ]).decode("utf-8").split("\0")
    paths = [path for path in paths if path]
    checked = 0
    invalid = 0
    for filepath in paths:
        try:
            # Inspect the index, not the working tree: these are the bytes being committed.
            content = subprocess.check_output(["git", "show", ":" + filepath])
            validate_content(content, filepath)
        except (ValueError, UnicodeError, subprocess.CalledProcessError) as error:
            print(f"ERROR: {filepath}: {error}", file=sys.stderr)
            invalid += 1
        checked += 1
    if invalid:
        print(f"ERROR: {invalid} of {checked} staged history files are invalid; commit aborted.", file=sys.stderr)
        return 1
    if check_shared_publications(paths):
        print("ERROR: a publication belongs to one location, check \"creators\" and \"type\" in locations.json; commit aborted.", file=sys.stderr)
        return 1
    print(f"Validated {checked} staged history JSON files.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
