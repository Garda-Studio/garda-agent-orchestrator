---
name: nextjs-app
description: >
  Specialist skill for production Next.js applications. Guides correct
  server/client component boundaries, App Router and Pages Router conventions,
  route handlers, server actions, data-fetching and caching semantics, static
  vs dynamic rendering decisions, middleware behaviour, metadata API usage,
  environment-variable safety, and deployment-safe changes.
  Trigger phrases: "Next.js", "app router", "pages router", "server component",
  "route handler", "server action", "ISR", "revalidate", "middleware",
  "generateMetadata", "RSC", "SSR", "SSG".
  Do NOT use for generic React component work that has no Next.js routing,
  rendering-mode, or data-fetching implications.
license: MIT
allowed-tools:
  - Read
  - Grep
  - Glob
  - Bash(*)
  - Write
metadata:
  author: garda-agent-orchestrator
  version: 1.0.0
  domain: frontend
  triggers: Next.js, App Router, Pages Router, server component, client component, route handler, server action, ISR, revalidate, middleware, metadata, RSC
  role: specialist
  scope: implementation-and-review
  output-format: code-and-review
  related-skills: code-review, frontend-accessibility, dependency-review
---

# Next.js App

## Core Workflow

1. **Detect router mode.** Check for `app/` directory with `layout.tsx` (App Router) vs `pages/` directory with `_app.tsx` (Pages Router). A project may use both; identify which router owns the changed paths. All subsequent guidance adapts to the active router.
2. **Classify component boundaries.** In App Router, every file is a Server Component by default. Add `'use client'` only when the component uses browser APIs, React state, effects, or event handlers. Never add `'use client'` to a `layout.tsx`, `page.tsx`, or `route.ts` unless strictly required; push client interactivity to the smallest leaf component.
3. **Validate data fetching.** Use App Router Server Components for server-side data access. On Next.js 15+ use async access to App Router request APIs such as `cookies()` and `headers()` and request props such as page `params` and `searchParams`. Next.js 16 removes the synchronous compatibility path. In the Pages Router, check that `getServerSideProps`, `getStaticProps`, or `getStaticPaths` return shapes match the route contract.
4. **Audit caching and revalidation.** From Next.js 15, App Router `fetch()` is uncached in the persistent Data Cache by default. A static route can still be prerendered at build time. With Next.js 16 `cacheComponents: true`, review `"use cache"` boundaries, `cacheLife`, `cacheTag` and `Suspense` around request-time work. Use `updateTag` in Server Actions for read-your-own-writes and `refresh` there to refresh the client router without invalidating tagged data. With Cache Components disabled, check explicit fetch caching and segment settings where they affect behavior. Check invalidation scope for `revalidatePath` and `revalidateTag`.
5. **Review route handlers and server actions.** Route handlers (`route.ts`) must validate input, return correct status codes, and set appropriate headers. Server actions (`'use server'`) must validate and sanitize every argument because they are publicly callable endpoints; never trust client-sent IDs or payloads without authorization checks.
6. **Check proxy and middleware.** In Next.js 16, `proxy.ts` replaces the deprecated middleware convention and runs on Node.js. For existing middleware, verify the runtime supported and configured by the installed version. Keep request interception lightweight and verify matcher coverage, redirects and rewrites. Enforce authorization in server handlers, actions and data access even when proxy or middleware performs an early check.
7. **Validate metadata and SEO.** Confirm `generateMetadata` or static `metadata` exports produce correct `title`, `description`, `openGraph`, and canonical URL. Check that `robots` and `sitemap.ts` align with intended crawl behaviour. Verify dynamic OG images use `ImageResponse` correctly.
8. **Enforce environment-variable safety.** Next.js 16 removes `serverRuntimeConfig` and `publicRuntimeConfig`. Use server-side environment variables for secrets. Both `NEXT_PUBLIC_` values referenced by client code and values configured in `next.config.*` under `env` can be bundled for the browser.
9. **Confirm rendering and deployment safety.** Verify `output` mode and route runtimes match the deployment target. Confirm `generateStaticParams` covers expected slugs. Next.js 16 uses Turbopack by default for development and builds. Verify custom bundler configuration matches the chosen bundler.
10. **Check React Server Components advisories.** In affected apps, verify the resolved Next.js release and any directly installed `react-server-dom-*` packages are patched for React2Shell (CVE-2025-55182) and applicable follow-up advisories.

## Reference Guide

| Topic | Reference | Load When |
|---|---|---|
| Next.js delivery checklist | `references/checklist.md` | Any Next.js feature, route, or rendering change |

## Constraints

- Do not add `'use client'` to a file that can remain a Server Component; push interactivity to the smallest leaf.
- Do not use `fetch()` inside `useEffect` for data that can be fetched in a Server Component or `getServerSideProps`.
- Do not trust arguments in server actions or route handlers without validation and authorization checks.
- Keep Edge-runtime code compatible with the Edge runtime.
- Do not expose secrets via `NEXT_PUBLIC_` environment-variable prefix.
- Treat changes to `next.config.*`, `proxy.ts`, legacy middleware, root `layout.tsx`, and segment-level configs as high-risk. Verify existing routes and caching behaviour.

See the [Next.js 15 caching notes](https://nextjs.org/blog/next-15#caching-semantics), [fetch reference](https://nextjs.org/docs/app/api-reference/functions/fetch), [Next.js 16 upgrade guide](https://nextjs.org/docs/app/guides/upgrading/version-16), [authorization guide](https://nextjs.org/docs/app/guides/authentication#optimistic-checks-with-proxy-optional), [bundled environment variable reference](https://nextjs.org/docs/app/api-reference/config/next-config-js/env), and [React](https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components) and [Next.js](https://nextjs.org/blog/CVE-2025-66478) security advisories.
- Do not mix App Router and Pages Router patterns for the same route path.
