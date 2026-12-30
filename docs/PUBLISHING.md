# Maintainer publishing checklist

The repository contains source and a release-candidate manifest. Creating a tarball or running the verification workflow does not publish an npm package. Only an authorized maintainer should publish the exact reviewed artifact.

## Verify

~~~bash
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:examples
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
npm audit --audit-level=low
~~~

Review the GitHub CI results, actual archive allowlist, integrity and checksum in artifacts/publishable/manifest.json. Confirm npm name, version and distribution tag. Package names and versions are immutable after publication; use a new version for changes rather than overwriting.

## Authenticate and dry-run

Use your own npm account with two-factor authentication. Do not paste credentials, tokens or OTPs into issue reports, code or automation logs.

~~~bash
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
npm view cancel-contract name version --registry=https://registry.npmjs.org/
npm publish ./artifacts/publishable/cancel-contract-0.1.0-beta.2.tgz --dry-run --tag beta --access public --ignore-scripts --registry=https://registry.npmjs.org/
~~~

A registry 404 does not reserve a name. Dry-run does not create a package. Do not use staging as a substitute for permission.

## Publish only after approval

~~~bash
npm publish ./artifacts/publishable/cancel-contract-0.1.0-beta.2.tgz --tag beta --access public --ignore-scripts --registry=https://registry.npmjs.org/
npm view cancel-contract@0.1.0-beta.2 version dist.integrity --registry=https://registry.npmjs.org/
npm dist-tag ls cancel-contract --registry=https://registry.npmjs.org/
~~~

Confirm integrity and tag match the inspected package; freshly install the registry version and rerun healthy and broken demos. Do not claim publication until verified. Consult [npm publish](https://docs.npmjs.com/cli/publish/) and [npm 2FA requirements](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/).
