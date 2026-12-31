# B106: German subject prefixes

**Size:** XS. In 3.1. **Base:** B108.

A reply to `AW: Budget` got the subject `Re: AW: Budget`, and a forward of `WG: Budget` got `Fwd: WG: Budget`.

- **A reply** adds no `Re:` to a subject that starts with `Re:`, `AW:`, `SV:` or `Antw:`. **A forward** adds no `Fwd:` to one with `Fwd:`, `Fw:` or `WG:`. Any letter
  case counts, also with a space before the colon.
- **Only the same kind counts:** `Fwd: AW: Budget`, `Re: WG: Budget`.
- **`get_thread`** leaves out `WG:` too when it compares subjects.
- **`trim`** cuts nothing from an email with `WG:`, as with `Fw:`: what is forwarded is what the reader wants. That goes beyond the plan.

**Step 0:** `SV:` (Swedish, Danish, Norwegian) and `Antw:` (Dutch, and GroupWise in German) count as `Re:`. Mail programs write both only for a reply, and `get_thread` takes
them as such already. Without them, the same fault would stay for those languages. Their forwards (`VB:`, `VS:`, `Doorst:`) aren't in the plan and still get `Fwd:`.

## Tests

`test/subjects.test.ts`.

## Tried on the owner's mail servers

On Gmail and on a cPanel web host, 2026-12-30, with test emails in test folders. No other email changed.

- A reply draft to `AW: …` keeps that subject, and a forward has `Fwd: AW: …`. Nothing was sent.

## Review

**omp's full review** (3c63708): approved. It had five nits, all in documents, and all are fixed.
