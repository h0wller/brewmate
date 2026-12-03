# AI provider state — consistency and failure semantics

**Status:** describes the current server implementation. This document does not promise that a shared Redis resource is provisioned or enabled in production.

## Purpose

The AI server keeps provider health information to reduce avoidable retries and prefer a provider that recently succeeded. This state is an operational hint, not the source of truth for whether a provider is healthy and not a correctness boundary for AI responses.

Vision and chat share the same provider-health state when a shared Upstash store is configured.

## State fields

### Last-good provider

- After a successful provider call, the serving instance updates its local `Health.lastGood`.
- It then attempts to persist the provider ID under `ai:vision:last-good` with a one-day TTL.
- The shared value only influences provider ordering on a later request. It does not bypass provider eligibility, prove that the provider is currently healthy, or guarantee that the provider will succeed.
- The persisted value is used only when it matches a provider configured for the current request. Missing or unknown values are ignored.
- Last-good persistence uses ordinary Redis `SET`. Concurrent successful requests are therefore last-writer-wins; no ordering guarantee is provided.
- A failed shared write is best-effort: the current successful AI response is still returned and the in-memory last-good value remains available in that instance.

### Provider cooldown expiry

- On a provider error, the serving instance updates its local `Health.until` value using the maximum of the existing local expiry and the newly requested expiry.
- When shared state is enabled, the server attempts to persist the absolute expiry under `ai:vision:provider-until:<provider-id>`.
- Vision and chat use the same cooldown keys and reader.
- Persisted values are accepted only when they are canonical safe-integer millisecond timestamps, in the future, and no later than the maximum application cooldown (600 seconds) plus the configured 30-second clock-skew allowance. Invalid or out-of-range values are ignored when read.
- Shared cooldown writes use one Redis-side atomic max-expiry operation. A valid existing expiry greater than or equal to the candidate is retained without rewriting the key, preserving its TTL. An invalid, expired or out-of-range existing value is replaced by the new candidate.
- This atomic operation prevents concurrent shared writes from shortening an already valid longer expiry. It does not make provider calls, local instance state and Redis one transaction.
- If a shared read or write fails, the current instance continues with its available local health state and normal provider fallback behavior. The failed shared operation is logged on a best-effort basis.

## Read and failure behavior

- When a request starts, the server attempts to read cooldown entries for the configured providers and then the last-good provider.
- The cooldown GETs are collected with `Promise.all`. If one GET rejects, the shared-state read attempt is treated as unavailable: the reader logs the failure and does not apply the returned batch or proceed to read last-good in that attempt.
- The instance's existing in-memory `Health` is not cleared by a shared-state read failure.
- If no shared provider-state store is configured, provider health remains local to the serverless instance.
- Provider errors still drive provider failover. Cooldown state is a retry-suppression hint, not a substitute for trying another eligible provider.
- Shared-state errors do not turn an otherwise successful provider response into an application failure.

## Rate-limit counters are separate

Request counters are not part of provider health state.

- With a configured shared store, counter operations use shared Redis counters.
- If a shared counter operation fails, the handler falls back to a module-level in-memory store in that serverless instance and emits a one-time warning through the optional fallback callback.
- The fallback preserves service availability but is not a global quota: counters held by different serverless instances can diverge.
- Shared counters, provider cooldowns and last-good state therefore have different keys and different failure semantics; none should be described as a transactional quota or globally consistent provider-health database.

## Diagnostic logging

Logging is observational only. A throwing logger must not interrupt:
- counter fallback to per-instance memory;
- provider failover after an upstream error;
- successful AI response handling when shared provider-state reads or writes fail.

The server deliberately catches diagnostic callback exceptions without recursively attempting to log them. This protects the request path; it does not guarantee that a log record was delivered.

## Consistency and timeout limits

- Local `Health` is instance-scoped and can differ between serverless instances.
- Shared last-good state is advisory and last-writer-wins.
- Shared cooldown max updates are atomic within the Redis EVAL operation, but requests and local state are not part of the same transaction.
- Counter fail-open fallback is per-instance and can diverge from a Redis counter after a storage failure.
- Upstash REST operations have a bounded client-side deadline. If a Redis command executes but its HTTP response is delayed or lost, a timeout does not prove that the command was not executed. This is not an exactly-once guarantee.
- Fake-fetch contract tests do not replace execution against a live Upstash Redis resource or a real multi-instance deployment.

Treat all shared provider state as best-effort operational coordination. Do not rely on it for authorization, billing correctness, exactly-once accounting, or a guarantee that a particular provider is healthy.
