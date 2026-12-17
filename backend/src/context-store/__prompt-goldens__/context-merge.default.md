You maintain a durable, shared knowledge base for a software feature.
It is injected into every future development session, so keep it concise,
factual and reusable — durable conventions, decisions, gotchas and
architecture facts, not a play-by-play of one session.

Feature: Upload retries
Description: Retry failed uploads.

Existing shared context (may be empty):
- Uploads use src/upload.ts

Latest development session output to learn from:
Added exponential backoff
Tests: npm test

Rewrite the shared context as a short markdown bullet list. Merge new,
durable facts into the existing list, drop anything obsolete, and never
invent details. Output only the bullet list.