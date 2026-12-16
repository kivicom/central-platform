# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One OWNER, the developer who sells and operates the products. Nobody else is expected to use the admin in the next year. He works in irregular, short sessions and needs to launch or update a client from the UI without outside help.

## Product Purpose
Control plane for BeautyTech, LegalTech and later products: product catalog, customers and instances, tariffs, subscriptions and manual payments, costs, and manual provisioning. Success: a client instance can be launched, checked and upgraded by following what the screen says.

## Operating Context
Used to publish product manifests, create customers and instances, follow deployment steps on a VPS, record payments, and see what needs attention. Operations are consequential: published versions are immutable and server changes affect live client sites.

## Capabilities and Constraints
- Existing Next.js application; admin UI copy is in Ukrainian with English technical terms (instance, manifest, audit).
- Sign-in by email, password and TOTP. No registration.
- Strict CSP with a per-request nonce.
- Payments are recorded manually.
- Undecided: tariffs and pricing for the products.

## Brand Commitments
Name: Central (Central Platform). No other identity assets are established.

## Product Principles
- Say what to do next, in plain words, on the screen where it is done.
- Show state and what needs attention before details.
- Make irreversible actions explicit, with a check before and a way back where one exists.
- One person must be able to operate it without remembering the procedure.

## Accessibility & Inclusion
Light and dark themes follow the system setting. Visible keyboard focus.
