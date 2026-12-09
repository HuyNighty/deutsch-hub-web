#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 2 ]]; then
  printf 'Usage: %s NEW_OUTPUT_DIRECTORY EXPECTED_SOURCE_SHA\n' "$0" >&2
  exit 2
fi

root=$(git rev-parse --show-toplevel)
cd "$root"
output=$(realpath -m -- "$1")
expected_source=$2
report=scripts/ci/frontend-report.py
case "$output/" in
  "$root/"*) printf 'Evidence directory must be outside the checkout.\n' >&2; exit 2 ;;
esac
mkdir -- "$output"
scratch=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/frontend-verify.XXXXXX")
case "$scratch/" in
  "$root/"*) rmdir -- "$scratch"; printf 'Scratch directory must be outside the checkout.\n' >&2; exit 2 ;;
esac

phase=preflight
cleanup() {
  local code=$?
  if (( code != 0 )); then
    if [[ ! -f "$output/failure-summary.json" ]]; then
      python3 "$report" diagnostic "$root" "$scratch" "$output" "$expected_source" "$phase" "$code" || true
    fi
    printf 'Learner verification failed during %s (exit %s). Private diagnostics: %s\n' "$phase" "$code" "$scratch" >&2
  else
    rm -rf -- "$scratch"
  fi
}
trap cleanup EXIT

run() {
  local label=$1 status=0 start=$SECONDS
  shift
  phase=$label
  "$@" > "$scratch/$label.log" 2>&1 || status=$?
  printf '%s\t%s\t%s\n' "$label" "$status" "$((SECONDS - start))" >> "$scratch/steps.tsv"
  printf '%s finished with exit %s in %ss\n' "$label" "$status" "$((SECONDS - start))"
  return "$status"
}

export CI=true GIT_OPTIONAL_LOCKS=0
git rev-parse HEAD > "$scratch/source.txt"
node --version > "$scratch/node.txt"
npm --version > "$scratch/npm.txt"
python3 --version > "$scratch/python.txt"
uname -smr > "$scratch/kernel.txt"
sed -n 's/^PRETTY_NAME=//p' /etc/os-release > "$scratch/os.txt"
python3 "$report" runtime "$root" "$scratch" "$output" "$expected_source"
git diff --quiet --no-ext-diff HEAD --
if [[ -e node_modules || -L node_modules || -e dist || -L dist ]]; then
  printf 'Use a fresh checkout without node_modules or dist.\n' >&2
  exit 2
fi

run install npm ci --cache "$scratch/npm-cache"
run lint npm --silent run lint -- --format=json
run discover ./node_modules/.bin/vitest list --filesOnly --json="$scratch/discovery.json"
run catalog ./node_modules/.bin/vitest list --maxWorkers=2 --no-staticParse --includeTaskLocation \
  --json="$scratch/catalog.json"
run test npm test -- --maxWorkers=2 --includeTaskLocation --reporter=default --reporter=json --reporter=junit \
  --outputFile.json="$scratch/vitest.json" --outputFile.junit="$scratch/vitest.xml"
run build npm run build

phase=report
git diff --quiet --no-ext-diff HEAD --
python3 "$report" verify "$root" "$scratch" "$output" "$expected_source"
