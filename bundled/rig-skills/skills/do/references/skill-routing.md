# Skill Routing

> Load the right skill before the work starts, not after the first draft looks generic. Routing is part of exploration in `/do`, and applies to ad-hoc requests too. These skills come from other plugins: use the ones the developer has installed, and skip the rest.

## Planning

- Multi-step plan files: `planning-with-files:planning-with-files` (files in `.plans/`)

## Design and taste skills (UI, frontend, visual)

For UI, page, component or visual work, load **`design-taste-frontend`** (baseline) and **`high-end-visual-design`** (fonts, spacing, cards), then add:

- Redesign / upgrade an existing product: `redesign-existing-projects` (audit first)
- Component engineering, state, a11y, layout in React: `frontend-ui-engineering`
- Editorial / calm / warm monochrome brief: `minimalist-ui`
- Raw, mechanical, dashboard / blueprint brief: `industrial-brutalist-ui`
- Motion-heavy, scroll-driven, GSAP: `gpt-taste`
- Visually important page; generate reference images then build: `image-to-code` with `imagegen-frontend-web` (one image per section)
- Mobile app screens as image concepts: `imagegen-frontend-mobile`
- Brand identity, logo system, guidelines board: `brandkit`
- Design tokens, component docs, system audit: `design-system`
- Google Stitch DESIGN.md: `stitch-design-taste`
- Charts, dashboards, any data visual: `dataviz`
- Publishing a page as an artifact: `artifact-design` (+ `artifact-capabilities` when runtime state is useful)

Ask the design-direction question (style family, density, motion, references) before building. One question, four options, recommended first.

## Marketing skills (marketing-skills plugin)

For copy, growth, positioning, or go-to-market work, route to the matching `marketing-skills:*` skill. Most common:

- Page copy, headlines, CTAs, value prop: `marketing-skills:copywriting`; existing copy to tighten → `copy-editing`
- Landing page conversion: `marketing-skills:cro` (pair with the design skills above)
- SEO: audit, ranking drops, technical: `marketing-skills:seo-audit`; AI answer engines → `ai-seo`; structured data → `schema`
- Launch planning: `marketing-skills:launch`
- Pricing, offers, paywalls: `pricing`, `offers`, `paywalls`
- Email: lifecycle → `emails`; cold outbound → `cold-email`
- Positioning, messaging, ICP: `marketing-skills:product-marketing`, `customer-research`
- Strategy with no obvious single skill: `marketing-skills:marketing-council`
- Ads, ad creative: `ads`, `ad-creative`
- Analytics, tracking, attribution: `analytics`, `attribution`, `ab-testing`

## Quality and platform skills

- Accessibility pass: `accessibility`
- Performance, Core Web Vitals: `performance`, `core-web-vitals`, `web-quality-audit`
- Security / modern web hygiene: `best-practices`
- Monitoring, logging, alerting: `monitoring-expert`
- Pulumi IaC: `pulumi-typescript`, `pulumi-best-practices`
- Kubernetes: `kubernetes-specialist`, `k8s-security-policies`
- Long generated output must be complete: `full-output-enforcement`
