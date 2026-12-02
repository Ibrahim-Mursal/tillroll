# Security

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately instead: on the [Security tab](https://github.com/Ibrahim-Mursal/tillroll/security), press **Report a vulnerability**.

Say what you found, how to reproduce it, and which version you used (`npx tillroll --version`). You'll get a reply within a week. Once it's fixed, you'll be credited in the release notes if you'd like to be.

## Supported versions

Only the latest release gets security fixes.

## How tillroll is meant to be run

tillroll is a development tool, so a few things are open on purpose:

- **It listens on your computer only**, on 127.0.0.1, unless you pass `--host`. With `--host 0.0.0.0`, anyone on your network can send it print jobs.
- **The viewer is never shared**, even with `--host`. It only answers requests from your own computer, and only from its own page.
- **Web printing accepts requests from any website**, like a real Epson or Star printer does. A page you visit could print to tillroll while it runs. It can't read anything back.
- **Prints stay in memory** and are gone when tillroll stops. Prints can hold customer data, so use test data where you can.

Things worth reporting: a website reading prints or changing settings, the viewer answering another device, a print job crashing tillroll or reading files, or anything that runs code.
