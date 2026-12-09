# Learner quality verification

The workflow is prepared for the future `ci/dh-ci-01-lr` push only. A separate PO decision is required before hosted qualification. Production Release remains HOLD.

## Local run

Use a fresh isolated checkout with Node 24.19.0, npm 11.9.0, Python 3 and Git. Node and npm are checked independently because Node's official distribution may bundle a different npm version. The workflow uses the pinned setup-node action for Node and verifies the official npm tarball before exposing the npm executable from runner-local storage.

From the checkout root, supply an expected commit and a new evidence directory outside the checkout.

```sh
scripts/ci/frontend-verify.sh /tmp/learner-quality "$(git rev-parse HEAD)"
```

Verification uses a fresh scratch npm cache and the existing dependency lockfile. It runs the existing lint, full non-watch Vitest with two workers, and build scripts. It uses Vitest's separate file and case discovery commands and the JSON and JUnit outputs from the same test execution. There is no Learner typecheck script. The application API base is the existing loopback constant. No backend or deployment is part of this workflow.

## Quality gate and evidence

The accepted snapshot requires 1,665 passed tests and zero failures, errors, skips or todos. Review any intentional baseline change before updating it. JUnit suites correspond to test files. Vitest's JSON suite counters include the file root and nested suite groups. The report checks each count in its own representation and reconciles discovered paths and case identities between reporters. Parameterized cases that share a name and source location are matched against independently collected multiplicity before assigning unique hashed identities. It also requires every command to exit successfully and checks the built HTML and its local JavaScript and CSS entries.

The success artifact contains counts, source-relative paths, hashed case identities, warning metadata, command timings and build file digests. The acceptance manifest hashes every evidence file. Raw logs and reports stay in private scratch storage and are never uploaded. Successful checks delete that scratch. On failure the step exits nonzero, leaves private diagnostics on the local machine or ephemeral runner, and can upload only the sanitized failure summary. Lint warnings preserve their rule and location. Build warnings are grouped by category. These are frontend checks. Three-stream integration and release gates remain separate.
