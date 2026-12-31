# Publishing CancelContract

Version 0.2.0 is already published. npm versions are immutable. Publish a new
stable version for any changes to the package or its npm README.

## Prepare a release

1. Choose the next version on a release branch. Update the changelog and commit
   all intended changes. Do not include local artifacts or credentials.
2. Use Node 22.24+ (22.x) or 24.14+ (24.x). From a clean checkout run:

~~~powershell
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:docs
npm run verify:examples
npm run verify:pnpm-consumer
npm audit --audit-level=low
~~~

The pnpm check requires pnpm. Run the real PostgreSQL tests against a dedicated
disposable loopback database as described in [POSTGRES.md](POSTGRES.md).
Review the hosted CI jobs for the exact release commit.

## Verify the artifact

~~~powershell
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
npm run verify:release
~~~

The first command builds the tarball and manifest. The second installs that
exact tarball into an isolated consumer. The last checks the clean commit and
hashes, then runs **npm publish --dry-run** only. Review the file allowlist and
hashes. If source changes, commit them and rebuild the artifact.

## Publish only with explicit approval

Check the current registry version and your account:

~~~powershell
$version = (node -p "require('./package.json').version").Trim()
npm view cancel-contract dist-tags versions --json --registry=https://registry.npmjs.org/
npm view "cancel-contract@$version" version --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
~~~

If the target version already exists, stop. An E404 for that exact version
means it has not been published. Authenticate interactively if needed; never
paste tokens or OTPs into code, logs or chat.

After approval, publish only the unchanged verified tarball:

~~~powershell
npm publish "./artifacts/publishable/cancel-contract-$version.tgz" --tag latest --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm view "cancel-contract@$version" version dist.integrity --registry=https://registry.npmjs.org/
npm dist-tag ls cancel-contract --registry=https://registry.npmjs.org/
~~~

Compare the registry integrity with the manifest, then install into a fresh
project and run healthy and broken controls. If npm says processing is pending,
wait and check; do not republish. Tag the matching Git commit after verification.
