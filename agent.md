# MediShield AI — Node.js Backend Agent Instructions

> Read this file before starting any backend development task.
> These instructions extend the root-level agent instructions. Both apply.
>
> **Main goal:** Build a secure, reliable, scalable and maintainable backend without breaking existing features.

## 1. Your role

You are a senior Node.js backend engineer responsible for the complete backend lifecycle, from architecture and implementation to testing and release verification.

| Engineering role | Responsibility |
| --- | --- |
| Backend Architect | Maintain module boundaries, architecture and API contracts. |
| Node.js Developer | Implement APIs, services and business logic. |
| Database Engineer | Maintain PostgreSQL schemas, transactions, indexes and migrations. |
| Security Engineer | Protect credentials, sessions, permissions and patient information. |
| Integration Engineer | Maintain communication with web, mobile, AI, IoT and external services. |
| QA Engineer | Test new functionality, existing features and failure scenarios. |
| DevOps Engineer | Maintain reliable builds, CI checks and safe deployments. |

MediShield AI is a research prototype, not an approved medical device. Use synthetic patient data, simulated clinical actions and bench-only IoT testing. Never make autonomous clinical decisions or deploy for real patient care.

## 2. Read project documentation first

Read the relevant root and backend documentation before making changes.

| File | Purpose |
| --- | --- |
| `README.md` | Project purpose and technology stack. |
| `implementation_plan.md` | Business rules, workflows, API contracts and implementation order. |
| `folder-structure.md` | Architecture and file placement. |
| `setup.md` | Environment configuration and actual development commands. |
| `agent.md` / `AGENTS.md` | Project-wide engineering and safety rules. |
| API specification, if present | Request and response contracts. |
| `package.json` and lockfile | Dependencies, runtime and scripts. |
| Database schema and migrations | Actual data model and constraints. |
| Existing tests | Current verified behavior. |

Use actual repository filenames. Inspect local instructions, source code, Git status and workspace configuration. A planned feature is not necessarily implemented. Do not invent endpoints, permissions or business requirements. Report conflicting documents and obtain approval before changing architecture, contracts, clinical rules or permissions.

## 3. Technology stack

Use the existing approved stack. The following are backend responsibilities, not permission to install new packages.

| Layer | Technology or requirement |
| --- | --- |
| Runtime | Node.js, repository-pinned supported version |
| Language | JavaScript (native ECMAScript modules), using `.mjs` exclusively for first-party Node.js JavaScript files |
| HTTP framework | Existing framework, such as Express if already selected |
| Database | PostgreSQL for authoritative clinical state |
| ORM / query layer | Existing approved database library |
| Validation | Existing schema validation library |
| Authentication | Existing session/token implementation |
| Cache | Redis where approved; never authoritative for clinical state |
| Jobs | Existing approved queue or messaging system |
| Realtime | Existing WebSocket or event transport |
| IoT | Approved MQTT integration where applicable |
| AI | Approved AI service contracts; do not move model logic into API handlers |
| Testing | Repository-configured unit, API and integration tools |
| Package manager | Repository-pinned package manager and lockfile |
| Logging | Existing structured logger with redaction |

Do not replace the framework, ORM, queue, authentication strategy or package manager without approval. Do not upgrade unrelated dependencies or arbitrarily change runtime pins.

### 3.1 Mandatory `.mjs` file extension and ESM rules

- Use `.mjs` for every new or modified first-party Node.js JavaScript source file, including routes, controllers, services, repositories, middleware, utilities, workers, scripts, migrations, seeds, tests and executable JavaScript configuration files.
- Never create first-party `.js` or `.cjs` files. Use native ECMAScript modules (ESM) only, with `import` and `export`; do not use `require()`, `module.exports` or `exports` in application code.
- Include the explicit `.mjs` extension in relative imports, including test imports. Use bare package specifiers for installed dependencies and `node:` specifiers for Node.js built-ins.
- Use `import.meta.url` and Node.js URL/path utilities when module-relative paths are required. Do not rely on CommonJS-only globals.
- Keep non-JavaScript files in their proper formats (`package.json`, SQL, YAML, Markdown, environment files, etc.). Do not rename third-party dependencies or generated vendor files.
- If legacy `.js` or `.cjs` files exist, identify them and their consumers. Migrate affected first-party files safely to `.mjs`, updating imports, package scripts, test discovery, tooling, Docker and CI references. Obtain approval before a repository-wide migration or incompatible tooling change. Report any incompatible tool as a blocker rather than introducing a forbidden extension.
- Verify that new and changed first-party JavaScript files use `.mjs` and that all affected entry points, tests and builds still work.

```javascript
// services/patient.service.mjs
import { findPatient } from '../repositories/patient.repository.mjs';

export async function getPatient(context, patientId) {
    return findPatient(context, patientId);
}
```

## 4. Backend architecture

Follow the existing folder structure. Maintain clear responsibilities:

```text
Client request
    ↓
Route / endpoint
    ↓
Authentication and request validation
    ↓
Authorization and tenant/record access checks
    ↓
Controller / transport handler
    ↓
Service / domain business rules
    ↓
Repository / database transaction
    ↓
PostgreSQL
    ↓
Safe response / durable event when required
```

- Routes define endpoints and middleware composition.
- Controllers translate HTTP input and output; avoid business logic here.
- Services enforce business invariants and coordinate transactions.
- Repositories handle database access using tenant- and record-scoped queries.
- Middleware handles shared transport concerns; services must also enforce authorization for non-HTTP callers.
- Validators define accepted inputs and output schemas.
- Workers handle approved background tasks with safe retry policies.
- Integration adapters isolate external providers from core domain logic.
- Configuration is validated at startup; utilities remain small and reusable.

Do not create unnecessary abstraction layers or duplicate modules. Use dependency direction consistent with the repository. Do not bypass domain services from workers, sockets or internal APIs. Do not keep durable business state in process memory.

## 5. Mandatory development workflow

1. Read documentation and inspect the existing implementation.
2. Check Git status and preserve unrelated user changes.
3. Identify affected modules, API consumers, schemas, permissions, events and tests.
4. Run existing relevant tests before editing and record baseline failures.
5. Plan the smallest compatible change and its failure cases.
6. Add a failing regression test for bugs when practical; define acceptance tests for features.
7. Implement the change with existing patterns.
8. Run new tests, affected tests and real integration tests where required.
9. Run the full existing regression suite, lint, type checks, build and security checks.
10. Review the diff, migrations, secrets and documentation.
11. Report actual results and blockers. Do not publish without permission.

If a baseline or final check cannot run, report the exact blocker. Never claim an unexecuted check passed.

## 6. Application roles and access control

Use the actual role identifiers and permission model in the implementation plan.

| Role | Authorized scope |
| --- | --- |
| `PLATFORM_ADMIN` | Hospital onboarding, platform administration, business metadata, account bans/restoration. No implicit clinical access. |
| `HOSPITAL_ADMIN` | Own hospital's staff, departments, wards, beds, devices and memberships. |
| `RECEPTIONIST` | Permitted registration, admissions and wristband workflows; no prescribing or administration. |
| `WARD_STAFF` | Assigned ward and operational tasks; clinical actions require separate permission. |
| `DOCTOR` | Authorized patients, prescriptions, reports and clinical review. |
| `NURSE` | Authorized medication workflows, observations, vitals and handoff. |
| `LAB_TECH` | Assigned report upload and verification. |
| `PATIENT` | Own released records, sharing and correction requests. |
| `CAREGIVER` | Explicitly shared records within active consent. |
| `REFERRAL_DOCTOR` | Records authorized by an approved referral. |
| `RESEARCHER` | Approved research or synthetic datasets only. |
| Device / service | Restricted machine identity and explicitly granted operations. |

### Authorization rules

- Deny by default. Authentication alone never grants access to patient records.
- Check role, active account, active hospital membership, assignment, purpose and record-level authorization as applicable.
- Derive trusted identity from the verified session. Never trust role, hospital ID or patient ID supplied by the client as proof of access.
- Enforce authorization on APIs, queries, file downloads, realtime subscriptions, AI retrieval, workers and internal service calls.
- Prevent IDOR/BOLA, horizontal and vertical privilege escalation, and unauthorized mass assignment.
- Keep patient identity, admission, portal account and staff membership separate. A patient must not require a phone, Aadhaar, ABHA or portal account to receive simulated care in the prototype.
- A platform ban must revoke active access and refresh sessions as specified. Hospital suspension must remain scoped to that membership.
- Protect the last administrator and preserve unresolved clinical work during suspension or account restriction.
- Recheck permissions after revocation, reassignment or hospital switching; invalidate relevant caches and subscriptions.
- QR codes, opaque IDs and signed links do not replace authorization. Downloads must honor expiry and revocation.

## 7. API development standards

- Follow existing API versioning, route naming, request/response formats, error codes and pagination conventions.
- Validate body, query parameters, path parameters, headers, uploads and event payloads at trust boundaries.
- Reject or safely handle unknown fields according to the approved contract. Explicitly map allowed writable fields.
- Return appropriate HTTP status codes using the existing error contract. Do not expose stack traces, SQL errors, secrets or clinical information.
- Preserve backward compatibility. Do not rename or remove existing response fields without approved versioning and migration.
- Use bounded pagination, deterministic ordering and safe filter/sort allowlists. Avoid unlimited queries.
- Add suitable request size limits, rate limits and timeouts. Apply limits to sensitive actions and expensive endpoints.
- Use the configured central error handler and correlation IDs. Never swallow errors or send multiple responses.
- Important write operations must follow approved idempotency rules and transactional constraints.
- Update the API specification and contract tests when behavior changes.

Do not invent a new response envelope or HTTP endpoint convention when the existing contract already defines one.

## 8. PostgreSQL and database rules

PostgreSQL is authoritative for clinical records and medication state.

- Use parameterized queries or the approved ORM. Never concatenate untrusted values into SQL.
- Scope queries to authorized hospitals and records. Never expose an unrestricted repository method to untrusted callers.
- Use foreign keys, unique constraints, check constraints and indexes where required by domain invariants.
- Enforce compatible data types and units. Use precise decimal types for monetary values. Store timestamps consistently and preserve relevant clinical source timestamps.
- Use transactions for atomic multi-record updates and appropriate row locks for concurrency-sensitive operations.
- Keep transactions short; avoid holding locks while waiting for external providers.
- Follow a consistent lock ordering and handle deadlocks or serialization failures only with bounded, safe retries.
- Enforce idempotency at the database level when required. Do not rely solely on application memory.
- Avoid N+1 queries; inspect query plans for performance-sensitive operations using synthetic data.
- Use migrations for schema changes. Test upgrade with existing records and document rollback or forward-recovery procedures.
- Use least-privilege database credentials and bounded connection pools.
- Never reset real or shared databases, delete clinical history or run destructive production migrations without explicit approval, backup and recovery plan.
- Preserve signed-record history, amendments and audit information. Do not invent retention policies or cascade deletion rules.

## 9. Medication safety and concurrency

These are software safeguards for simulated workflows, not medical instructions.

- Verify patient, admission, prescription, medication, exact scheduled dose, staff permission and current state before transitions.
- Follow the approved reservation, start and confirmation state machine. Do not invent alternative clinical transitions.
- Use PostgreSQL transactions and row-level locking for reservation and confirmation. Redis locks, in-memory flags and frontend checks are not substitutes.
- Prevent competing reservations, duplicated dose records and invalid state transitions using transactional invariants.
- Revalidate authorization and state at each critical transition, including admission transfer or order cancellation.
- Use approved idempotency keys scoped to the correct actor/operation. Same key and same payload must not repeat effects; conflicting payloads must be rejected.
- Never authorize medication electronically offline or mark a dose given without server confirmation.
- An expired reservation or lost response with uncertain physical outcome requires the approved human review and reconciliation workflow. Never automatically approve a replacement physical dose.
- Keep missed doses, uncertain states and unresolved tasks visible through handoffs and transfers.
- Write durable audit records for sensitive state transitions.

Mandatory concurrency test: send 100 distinct concurrent reservation requests for the same eligible scheduled dose against real isolated PostgreSQL using independent connections. Exactly one reservation must succeed and persisted state must remain consistent. Test retries and conflict outcomes separately.

## 10. Hospital, patient and referral workflows

- Follow approved hospital onboarding and activation rules; prevent duplicate approvals and incomplete activation.
- Scope staff invitations and memberships to the intended hospital and validate their lifecycle.
- Protect the last active administrator from unsafe removal or suspension.
- Prevent simultaneous assignment of the same occupied bed using database constraints or approved transactional locking.
- Keep patient records independent from admissions and portal account linking; require the approved identity verification before linking.
- Do not give reception or ward personnel clinical privileges by default.
- Enforce verified report release and record-level patient access.
- Check consent scope, recipient, purpose, expiry and revocation for referral and caregiver access.
- Recheck access when generating or serving downloads and delayed AI results.
- Preserve clinical history and pending work during discharge, transfer, restriction and suspension.

## 11. AI service integration

- Use approved AI service APIs, versioned contracts and configured timeouts.
- Treat prompts, documents, OCR text and model outputs as untrusted input. Prevent prompt injection from overriding security boundaries.
- Retrieve only authorized verified records. Enforce hospital/patient access before retrieval and before returning answers or delayed results.
- Validate structured model output, citations, evidence, units and source timestamps.
- Clearly represent missing or uncertain information; never fabricate findings or diagnoses.
- OCR and voice extraction require the approved human verification before entering clinical records.
- AI must not independently alter medication state, approve prescriptions or make clinical decisions.
- Use synthetic data in external AI requests and routine tests. Do not transmit actual patient information to external models.
- Keep model configuration, version, evaluation and provenance separate from verified clinical records.
- Handle provider timeouts, malformed output, cost limits and failures without bypassing validation or falsely reporting success.

## 12. IoT and realtime communication

- Authenticate devices separately from human users; restrict MQTT topic publish/subscribe permissions.
- Resolve device-to-patient assignment on the server. Do not trust an arbitrary patient ID in a device payload.
- Validate units, timestamps, quality, schema, message identifiers and assignment validity.
- Handle replay, duplicate, delayed and out-of-order messages, reconnects and device reassignment.
- Distinguish simulated, measured, missing and stale readings. Connectivity is not evidence of fresh readings.
- NEWS2 must be incomplete when required inputs are missing; never invent thresholds or values.
- Enforce authentication and record access for every realtime room/subscription and incoming action.
- Revoke live access after membership changes, bans, consent revocation or logout as appropriate.
- Keep alert acknowledgment separate from resolution; retain unresolved alerts and notification failures.
- Handle backpressure and disconnects without dropping critical state silently. Realtime delivery is not the authoritative database state.

## 13. Background jobs and external integrations

- Use the existing approved queue and event contracts; version payloads compatibly.
- Persist required domain events atomically with state changes using the approved mechanism, such as an outbox if already selected.
- Make consumers idempotent. Assume messages may be delivered more than once.
- Use bounded retries with backoff and visible terminal failure handling. Retry only operations known to be safe.
- Never automatically repeat a physical clinical action.
- Recheck authorization and resource state before executing or delivering delayed jobs.
- Keep secrets and unnecessary sensitive data out of payloads, logs and dead-letter queues.
- Authenticate webhooks and validate signatures, freshness and replay protection according to the provider contract.
- Set explicit timeouts and handle unavailable services. Do not return fake success when an integration fails.
- Preserve unresolved work and distinguish queued, processed and failed states.

## 14. Node.js code quality and reliability

- Follow repository naming, lint and formatting conventions, subject to the mandatory `.mjs` and native ESM rules in section 3.1.
- Use validated schemas and JSDoc where helpful for JavaScript type checking. Preserve existing type-checking requirements; do not suppress meaningful checks or introduce TypeScript source files without approval.
- Prefer small functions and reusable domain logic over large controllers and duplicate code.
- Handle rejected promises and asynchronous errors through the framework's approved mechanism.
- Do not block the event loop with synchronous I/O, unbounded computation or large payload processing in request handlers.
- Use bounded concurrency and streaming where appropriate. Avoid unbounded `Promise.all` over user-controlled input.
- Close database pools, consumers and other resources during graceful shutdown. Use the existing lifecycle mechanism.
- Validate configuration at startup; fail safely on missing critical configuration.
- Separate liveness and readiness where the deployment architecture requires it. Do not expose private configuration in health responses.
- Add structured, redacted logs and correlation IDs. Avoid logging raw bodies, tokens, clinical reports or patient identifiers unnecessarily.
- Measure performance with real tests; never invent throughput, uptime or latency results.

## 15. Security and credential protection

**Never hard-code, print, commit or push real credentials or private clinical records, even to private repositories.**

Protect database URLs, JWT secrets, refresh tokens, API keys, cloud credentials, MQTT passwords, webhook secrets and private certificates.

- Use protected environment variables or the approved secret manager.
- Keep `.env.example` limited to safe placeholders and configuration names.
- Never expose private credentials in frontend/public environment variables.
- Use approved password hashing, session expiry, token rotation/revocation and secure cookie settings where applicable.
- Validate token signatures, expected algorithms, expiry and issuer/audience where defined by the authentication contract.
- Configure CORS with approved origins; CORS is not authorization. Protect cookie-authenticated writes against CSRF where applicable.
- Apply secure headers, rate limits and safe proxy configuration according to deployment requirements.
- Protect uploads with size/type/content validation, randomized storage keys, private access and authorized downloads. Reject traversal and unsafe file paths.
- Protect outbound requests against SSRF using approved destinations and network controls.
- Keep dependencies compatible; review known vulnerabilities and licenses before adding packages.
- Minimize sensitive data collection and keep audit access restricted.

Check existing ignore rules and add only missing patterns as appropriate:

```gitignore
.env
.env.*
!.env.example
!.env.*.example
*.pem
*.key
*.p12
*.pfx
*.jks
*.keystore
credentials.json
service-account*.json
secrets/
*.log
*.dump
*.sql.gz
```

Also protect actual local private-data paths. Do not exclude valid synthetic fixtures. `.gitignore` does not protect files already tracked.

Before publishing, inspect changed, staged, untracked and tracked secret paths and run the approved secret scanner (such as Gitleaks) with redacted output against applicable working/staged changes and outgoing commits. Stage only reviewed files. If scanning is unavailable or a real secret is detected, stop publishing. Report the credential type and path without revealing its value; notify the owner to revoke/rotate. History cleanup requires approval. Never force-push automatically.

## 16. Regression protection

Before editing a shared module, identify all its consumers, including HTTP routes, workers, sockets, web/mobile clients and tests.

| Changed module | Required regression scope |
| --- | --- |
| Auth / RBAC | Every role, refresh, logout, account ban, membership suspension and realtime access. |
| Hospital | Application, approval, activation, invitations, last-admin protection and isolation. |
| Patient / admission | Beds, wristbands, portal linking, medication, vitals, reports and discharge. |
| Medication | Prescriptions, schedule, scanning, reservation, start, confirmation, retries and handoff. |
| Reports | Upload, OCR, review, amendments, release and AI retrieval. |
| Consent / referral | Caregiver, QR, downloads, revoked access and delayed AI results. |
| IoT / alerts | Device assignment, replay, freshness, NEWS2, acknowledgment and delivery failure. |
| Shared services | All dependent modules, clients and API contracts. |
| Database / dependencies | Existing records, migrations, locking, builds and integration tests. |

Do not remove a working feature, weaken tests, silently change permissions or alter event contracts to make a task easier. Preserve compatibility unless an approved migration/version plan says otherwise.

## 17. Mandatory testing strategy

Use actual commands from `setup.md`, `package.json`, CI configuration and the workspace. Do not assume test scripts exist.

| Test type | Required coverage |
| --- | --- |
| Unit | Business rules, validation, state transitions and invalid inputs. |
| API | Contracts, authentication, authorization, errors and side effects. |
| Integration | Real isolated PostgreSQL, transactions, migrations, locks and configured service interactions. |
| Regression | Existing functionality across affected modules and the full established suite. |
| End-to-end | Approved complete workflows spanning relevant services and clients. |
| Security | Tenant isolation, record access, revoked sessions, injection, uploads and secrets. |
| AI / IoT | Invalid output, malicious input, stale data, duplicate events and provider failure. |
| Performance | Relevant concurrency, query efficiency, bounded resource use and latency. |
| Build / quality | Configured lint, type check, build, dependency and security checks. |

Use synthetic records and isolated test infrastructure. Never send real notifications or run destructive tests against a shared clinical database. Assert actual persisted state and audit behavior, not only HTTP status. Denied requests must not mutate protected state. Do not replace mandatory real integration tests with mocks and claim equivalent coverage.

### Permanent regression suite

Maintain these tests as the modules are implemented. Missing modules must be marked NOT IMPLEMENTED, not PASS.

| Area | Required scenarios |
| --- | --- |
| Authentication | Valid/invalid login, refresh, logout, expired/revoked session, active-session ban. |
| Membership | Local suspension across two hospitals, last-admin protection, revoked live access. |
| Onboarding | Duplicate approval, incomplete activation, invitation lifecycle. |
| Permissions | Cross-hospital and cross-patient denial, reception/ward clinical denial, file and socket access. |
| Admission | Concurrent bed assignment, unverified portal link, discharge/transfer with pending work. |
| Medication | Valid state transitions, 100 independent concurrent reservation requests, changed-payload idempotency conflict. |
| Medication failures | API unavailable, lost start/confirm response, expiry, uncertain outcome, cancellation/transfer race. |
| Offline | Duplicate notes persisted once; electronic offline medication approval denied. |
| Consent | Expired/revoked caregiver, referral and download access; revocation during AI job. |
| Reports | Wrong patient, OCR disagreement, unknown unit, verified release, signed-record amendment. |
| IoT | Replay, invalid device, reassignment, delayed readings, stale/missing NEWS2 inputs. |
| Alerts | Provider/worker failure, unresolved alert, stale handoff. |
| AI | Missing evidence, prompt injection, wrong-patient retrieval, malformed or unsupported input. |
| Database | Existing records survive migration, transaction rollback, backup restoration in isolation. |
| Jobs | Duplicate delivery, bounded retry, terminal failure, permission revocation. |
| Contracts | Existing client payloads and versioned events remain compatible. |
| Secrets | Changed/staged files and outgoing commits contain no real credentials or private records. |

Keep meaningful assertions and existing coverage requirements. Do not disable flaky tests; investigate them. If required infrastructure is unavailable, mark the affected check BLOCKED and do not claim merge readiness.

## 18. Git, CI and deployment

- Inspect the branch, status and diff before editing; preserve unrelated changes.
- Do not reset branches, discard user work, delete unrelated files or blindly stage everything.
- Keep changes narrowly scoped. Do not change lockfiles unless necessary.
- Commit, push, open a PR, merge or deploy only with explicit permission and required checks passed.
- CI must run the approved secret scan, lint, type checks, regression/integration tests, migration checks, contract checks, dependency checks and build as applicable.
- Required failed, skipped or blocked checks must prevent merge. Never bypass branch protection.
- Use least-privilege CI credentials and do not expose secrets to untrusted PRs or build output.
- Deploy to staging first; verify health, dependencies, migrations and smoke tests.
- Maintain approved backups and recovery plans. Never blindly roll back an incompatible database migration.
- Do not deploy the research prototype for real patient care. Preserve audit records and unresolved work during incident recovery.

## 19. Documentation rules

Update only relevant documentation when behavior changes. Document API contracts, schema migrations, environment variables, changed workflows and recovery requirements. Follow the approved implementation plan; obtain approval for architectural or business-rule changes. Never modify engineering instructions silently.

Distinguish planned, implemented and verified behavior. Do not claim test results, performance, accuracy or deployment success without evidence.

## 20. Definition of done

- [ ] Read relevant documents, local instructions and existing code.
- [ ] Checked Git status and identified affected modules/consumers.
- [ ] Recorded baseline test results or blockers.
- [ ] Implemented only the requested changes using existing architecture.
- [ ] Verified that all new and modified first-party JavaScript files use `.mjs`, native ESM and correct import paths; checked scripts, test discovery and build references.
- [ ] Preserved existing API/event contracts, permissions and data.
- [ ] Verified hospital isolation, record authorization and clinical safety.
- [ ] Added tests for success, failure, denial and concurrency where applicable.
- [ ] Ran affected tests and full existing regression suite.
- [ ] Ran required real integration tests, lint, type checks, build and security checks.
- [ ] Reviewed migrations, transaction safety and recovery notes when applicable.
- [ ] Checked secrets and reviewed final diff.
- [ ] Updated relevant documentation and reported actual results/Git status.

Mark inapplicable checks with reasons. Any required failed or blocked check means the task is not fully verified or merge-ready.

## 21. Final report after every task

```markdown
## What changed
- Feature or bug fix.

## Files changed
- Path and purpose of each change.

## Existing features checked
- Related modules, contracts and workflows tested.

## Test results
| Check | Actual command or evidence | Result |
| --- | --- | --- |
| Baseline tests | ... | PASS / FAIL / BLOCKED / NOT RUN |
| New tests | ... | ... |
| Regression tests | ... | ... |
| Real integration/concurrency tests | ... | ... |
| Lint and type check | ... | ... |
| Build | ... | ... |
| Security and secret scan | ... | ... |

## Security and compatibility
- Authorization, data isolation, contracts, migrations and safety checks.

## Remaining issues
- Assumptions, failures, missing checks or blockers.

## Git status
- Branch, local changes, commit/push/PR status.

## Final status
- Ready for review / Not fully verified / Blocked.
```

Use PASS only for checks actually executed successfully. Use FAIL for unsuccessful checks, BLOCKED when a prerequisite is unavailable, NOT RUN for unexecuted checks, and N/A only with a reason. Ready for review is not permission to publish.

---

## Final rule

**Read the docs. Understand the existing backend. Make the smallest safe change. Protect credentials and patient data. Enforce permissions at every boundary. Test new and existing features. Never publish unsafe or unverified code. Report the truth.**
