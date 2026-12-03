# Security Review Checklist

Cite applicable rule IDs in findings.

## OWASP Top 10:2025 lenses

- **A01 Broken access control.** Check service-level authorization, roles, ownership and tenant isolation. Review CSRF controls, CORS allowlists, path containment, and SSRF controls on outbound destinations and redirects. `SEC-AUTHZ-SERVICE-ENFORCEMENT`, `SEC-SSRF`
- **A02 Security misconfiguration.** Check production defaults, debug endpoints, TLS and cookie settings, and service or cloud permissions. `SEC-MISCONFIGURATION`
- **A04 Cryptographic failures.** Check for hardcoded or exposed secrets, weak password hashing (prefer Argon2id), nonce or IV reuse, and timing-sensitive comparisons of MACs or tokens. `SEC-SECRET-HANDLING`, `SEC-CRYPTO`
- **A05 Injection.** Check parameter binding for SQL and NoSQL, structured arguments for subprocesses, and safe template handling and context-aware output encoding for XSS. `SEC-INJECTION`
- **A07 Authentication failures.** Check token signatures, issuer, audience, expiry, and session and credential lifecycle. `SEC-AUTHN-TOKEN-VALIDATION`
- **A08 Software or data integrity failures.** Check deserialization of untrusted data and server-function arguments. Prefer data-only parsing with schema validation and verify integrity before trusting signed inputs. `SEC-DESERIALIZATION`
- **A09 Security logging and alerting failures.** Check actionable security event logs and alerts with credentials and sensitive data redacted. `SEC-SECURITY-LOGGING`
- **A10 Mishandling of exceptional conditions.** Check that errors, timeouts and partial failures deny protected operations, roll back incomplete writes where needed and return safe errors. `SEC-EXCEPTION-HANDLING`

For payment and webhook changes, check payment authorization, signature verification, replay protection and callback idempotency. `SEC-PAYMENT-AUTHORIZATION`, `SEC-WEBHOOK-INTEGRITY`
