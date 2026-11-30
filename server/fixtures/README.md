# CLI output fixtures

Used by `server/forgeRead.test.ts` to pin the parsers for `glab api` and `gh --json`.

**Provenance:** these were written by hand from the documented GitLab REST and GitHub CLI/GraphQL
response shapes, trimmed to the fields the parsers read. They were *not* captured from a live
instance. When you have a real `glab`/`gh` session, re-record them (for example
`glab api projects/:id/merge_requests/<iid> > gitlab-mr.json`) and re-run the tests; a shape change
in a newer CLI should show up there first. Supported CLI versions are listed in `server/forgeRead.ts`.
