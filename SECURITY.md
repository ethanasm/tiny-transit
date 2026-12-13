# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's private
vulnerability reporting: the **Report a vulnerability** button on this
repository's [Security tab](https://github.com/ethanasm/tiny-transit/security/advisories/new).
Don't open a public issue or pull request for them.

Include what you found, how to reproduce it, and what an attacker could do
with it.

## In scope

- The live site, https://tiny-transit.ethanasm.me.
- The Cloudflare Worker and its API (`/api/static`, `/api/snapshot` and
  anything else it serves), in `worker/`.
- The iPhone app, in `ios/`.
- This repository's GitHub Actions workflows.

Bugs in the transit data itself (a wrong stop, a late feed) are not security
problems; open an ordinary issue for those. Please don't run load tests or
automated scanners against the live site: it shares a small rate limit with
the transit data providers.

## What to expect

This is a personal project, maintained in spare time. I'll acknowledge a
report as soon as I can, usually within a week, keep you posted while I
look into it, and credit you in the fix if you'd like. There is no bug
bounty.
