# Next.js Delivery Checklist

## Router & Routing

- [ ] Active router mode identified (App Router / Pages Router / hybrid).
- [ ] New routes use the correct router's file conventions (`page.tsx` vs `pages/*.tsx`).
- [ ] Dynamic segments (`[slug]`, `[...catchAll]`, `[[...optional]]`) are validated and typed.
- [ ] Parallel routes (`@slot`) and intercepting routes (`(.)`, `(..)`) do not shadow existing routes.
- [ ] Proxy or legacy middleware matcher covers intended paths without redirect loops.

## Server & Client Components

- [ ] `'use client'` is added only where browser APIs, state, effects, or event handlers are required.
- [ ] Layouts, pages, and route handlers remain Server Components unless strictly necessary.
- [ ] Client interactivity is pushed to the smallest leaf component.
- [ ] No server-only imports (`fs`, `db`, secrets) leak into client component module graph.

## Data Fetching & Caching

- [ ] App Router fetch and route prerendering behavior match the installed Next.js version.
- [ ] With Cache Components enabled, `"use cache"`, `cacheLife`, `cacheTag` and `Suspense` boundaries match the data's freshness and visibility requirements. Otherwise check the effective fetch and segment settings.
- [ ] Revalidation targets the correct paths or tags. When a Server Action needs immediate read-your-own-writes, check `updateTag`.
- [ ] App Router request APIs and request props are accessed asynchronously in Next.js 16.
- [ ] Pages Router: `getServerSideProps` / `getStaticProps` / `getStaticPaths` return shapes match page props.
- [ ] `generateStaticParams` covers expected slugs for statically generated dynamic routes.

## Server Actions & Route Handlers

- [ ] Server actions (`'use server'`) validate and sanitize every argument.
- [ ] Authorization checks are present; client-sent IDs and payloads are never trusted directly.
- [ ] Route handlers (`route.ts`) return correct status codes and set appropriate headers.
- [ ] `POST` / `PUT` / `DELETE` handlers confirm CSRF-safe invocation context.

## Proxy and Middleware

- [ ] Proxy is lightweight and Node.js-compatible. Existing middleware matches its configured runtime.
- [ ] Protected server handlers, actions and data access enforce authorization independently.
- [ ] Redirects and rewrites do not create loops or break existing routes.
- [ ] Matcher patterns are specific; avoid overly broad `/(.*)`-style matchers.

## Metadata & SEO

- [ ] `generateMetadata` or static `metadata` exports produce correct `title`, `description`, and `openGraph`.
- [ ] Canonical URLs and `robots` config align with intended crawl and indexing behaviour.
- [ ] Dynamic OG images using `ImageResponse` render correctly and have alt text.

## Environment Variables

- [ ] Secrets (API keys, DB URLs, tokens) never use the `NEXT_PUBLIC_` prefix.
- [ ] Client-needed values use `NEXT_PUBLIC_` and are available at build time.
- [ ] `env` entries in `next.config.*` contain only public values. Next.js 16 uses environment variables in place of legacy runtime config.

## Rendering & Deployment

- [ ] `output` mode in `next.config.*` matches deployment target (`standalone`, `export`, or default).
- [ ] `edge` vs `nodejs` runtime annotations match infrastructure capabilities.
- [ ] Static exports do not reference APIs that require a running server (`revalidate`, route handlers).
- [ ] Image domains / `remotePatterns` in `next.config.*` include all referenced external image hosts.
- [ ] Build produces no unexpected warnings about dynamic usage in static-intended pages.
- [ ] Bundler configuration matches the selected bundler (Turbopack by default in Next.js 16).
- [ ] Resolved Next.js and relevant React Server Components packages include applicable security fixes.
