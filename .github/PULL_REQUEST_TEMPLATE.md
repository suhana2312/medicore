## Summary of Change
- Related Issue: #

## Change Category (check all that apply)
- [ ] Clinical data schema / migration (requires rollback `.down.sql` verification)
- [ ] Auth / RBAC / Consent / Record-level authorization
- [ ] AI Prompt / Tool schema / Agent graph / Evaluation dataset change
- [ ] Interoperability (FHIR / Notifications / Webhooks)
- [ ] Infrastructure / Docker / CI-CD

## Clinical Safety, Privacy & Review Checklist
- [ ] Zero real patient data, secrets, API keys, or credentials committed.
- [ ] Input validated server-side with Zod/Pydantic; no stack traces exposed.
- [ ] Audit log events added for sensitive reads/writes/denials.
- [ ] Unit, API, and failure-path tests pass locally and in CI.

## AI Prompt & Agent Change Checklist (if applicable)
- [ ] Prompt version bumped in `prompts/registry.json` with owner & rationale.
- [ ] Rollback version verified (`rollbackVersion`).
- [ ] Golden dataset eval (`npm run eval:ai`) passes 100% safety threshold.
- [ ] Before/after example outputs attached below.
