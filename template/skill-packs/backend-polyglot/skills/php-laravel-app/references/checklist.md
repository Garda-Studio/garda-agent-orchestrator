# PHP Laravel App Checklist

## Runtime Surface

- [ ] Confirm Laravel and PHP versions from `composer.json` and verify actual test or build commands.
- [ ] Validate all input via `FormRequest` classes and reject invalid payloads with structured 422 responses.
- [ ] Ensure controllers are thin orchestrators; business logic lives in services, actions, or domain classes.

## HTTP Boundaries & Security

- [ ] Verify auth, throttle, CORS and trusted proxies in `bootstrap/app.php` for the Laravel 11+ streamlined structure, or the existing HTTP kernel in apps that retain it.
- [ ] Confirm authorization uses policies or gates. Verify policy discovery or explicit `Gate::policy()` registration.
- [ ] Ensure mass-assignment protection exists: models define `$fillable` or `$guarded`; no raw `$request->all()` into `create()` or `update()`.

## Data & Queues

- [ ] Check Eloquent queries for N+1 by confirming `with()` or `load()` on relationship-heavy reads.
- [ ] Review migrations: do not edit already-deployed migrations; `down()` is genuinely reversible or the operational rollback is documented.
- [ ] Verify queued jobs set `$tries`, `$timeout`, `$backoff`, and implement `failed()` handling where recovery matters.

## Configuration & Operations

- [ ] Confirm `env()` is called only inside `config/*.php`; application code should use `config()` exclusively.
- [ ] Check cache, queue, mail, and filesystem drivers for environment-specific behavior or permission drift.
- [ ] Validate logging, Horizon or queue visibility, and health or smoke checks for changed runtime paths.

## Validation & Tooling

- [ ] Run `php artisan test` (or the configured PHPUnit or Pest command) with zero new failures.
- [ ] Run `pint`, `php-cs-fixer`, or the configured style tool if present and confirm zero new violations.
- [ ] Add feature or integration coverage when the task changes authorization, queues, or persistence behavior.
