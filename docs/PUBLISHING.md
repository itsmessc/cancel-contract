# Publishing CancelContract

**0.2.0 is already published.** Do not publish it again. For a future release,
update the version and checklist on a release branch before building a new artifact.

This is a maintainer checklist. Preparing, packing and dry-running do not
publish. The npm version and public dist-tag change only after an authorized
maintainer runs the final publish command.

## 1. Freeze and verify the source

Use the reviewed release commit on a clean checkout. Commit changes first; the
release gate rejects dirty trees and artifacts built from another commit.
Use Node 22.24+ (22.x) or 24.14+ (24.x).

~~~bash
git status --short
git rev-parse HEAD
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:docs
npm run verify:examples
npm run verify:pnpm-consumer
npm audit --audit-level=low
~~~

The pnpm check is optional locally if pnpm is unavailable, but required in
hosted CI. Run the separate real PostgreSQL tests against a **dedicated disposable
loopback database**, following [POSTGRES.md](POSTGRES.md). Never point them at
a production database. Review all Windows/Linux/macOS, PostgreSQL and pnpm jobs
for the exact commit in GitHub Actions.

## 2. Build and inspect the exact artifact

~~~bash
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
npm run verify:release
~~~

The pack step creates `artifacts/publishable/cancel-contract-0.2.0.tgz` and
`manifest.json` with its SHA-256, SHA-512 integrity, file allowlist and Git
commit. The consumer check installs the archive in an unrelated project.
The release gate checks a clean matching commit and hashes, then invokes
**npm publish --dry-run** with the latest tag and public access. It never
publishes. Review the archive contents and manifest before proceeding.

If source changes, commit them and repeat all checks. Keep the verified
tarball unchanged between the dry run and publication.

## 3. Check npm and authenticate

~~~bash
npm view cancel-contract dist-tags versions --json --registry=https://registry.npmjs.org/
npm view cancel-contract@0.2.0 version --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
~~~

An E404 for 0.2.0 means that version is not published yet. If it exists,
**stop**: npm versions are immutable. Do not retry the same version. If needed,
run `npm login --registry=https://registry.npmjs.org/` with your own account
and complete npm's interactive authorization. Never paste tokens or OTPs into
code, logs or chat. See [npm publishing](https://docs.npmjs.com/cli/publish/).

## 4. Publish only with explicit approval

From the clean verified checkout, re-run `npm run verify:release`, then:

~~~bash
npm publish ./artifacts/publishable/cancel-contract-0.2.0.tgz --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm view cancel-contract@0.2.0 version dist.integrity --registry=https://registry.npmjs.org/
npm dist-tag ls cancel-contract --registry=https://registry.npmjs.org/
~~~

Confirm the registry integrity matches `manifest.json` and `latest` points to
0.2.0. If npm says processing is pending, wait and check; do not republish.
Install the registry version in a fresh project and run healthy and broken
controls. Only then record the release and tag the corresponding Git commit.
