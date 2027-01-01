# Sprint 7.5 • Body check-in, Phase 1 (#179)

Two separate tests answer different questions. The local Stunna screen simulates the handoff. The phone test checks whether one Shortcut can assemble one real weigh-in entirely on the device. **There is no connection between these tests, no upload and no save.**

## Local Stunna test

Use a clean checkout without deployment secrets or .env files. Install dependencies with pnpm install --frozen-lockfile and install Python Playwright. From the repository root run `CHROMIUM_BIN="$(command -v google-chrome)" python tests/checkin-browser.py`. The harness starts a loopback development server, supplies an isolated fixture session and database adapter, exercises Body composition at 402px, captures a test screenshot and stops. Only use invented test inputs in this harness. The local flag disables Next server function argument logging.

- Check date defaults to the athlete's local today. Type waist in inches, tap **Find weigh-in**, reload the same tab and deny. Waist and date should remain.
- Retry and allow the simulated return with each example. Check both choices, missing lean mass, conflicts and no matching weight. Check waist-only review and cancel. No action writes a measurement or changes charts.
- The action accepts a scenario name only. It rechecks origin and owner, simulates the approved POST in memory and reads back separately. One draft per owner expires after five minutes or on server restart. Only a reference goes in tab storage. A new draft invalidates the last one. Denial and submission are terminal for that reference, apart from read or cancel. Reload cannot prove recovery in a new Safari tab.
- Run pnpm test, pnpm typecheck, pnpm build and the existing Performance browser suite. The optimized application must hide the prototype even with the flag set.

## One iPhone Shortcut • device only

Keep the existing navigation probe separate. Build **StunnaHealth** in Shortcuts and run it manually from the editor. Do not add Open URLs, Get Contents of URL, clipboard, file, notification, sharing or network actions. Never run this test through a callback. Allow only read access to the four types below.

1. Add **Ask for Input** (Date) for the test day. Use **Adjust Date** to get Start of Day, then add one calendar day for the end. Use the same local zone as Stunna. Stop if the phone and athlete zones differ.
2. Add **Find Health Samples** for Weight, unit lbs, Start Date between these bounds, Group by None, Limit off. Repeat with Each result. Use **Get Details of Health Samples** on **Repeat Item** separately for Source, Start Date and Value. Check start ≤ sample < end and Source equals Weight Gurus inside the loop. Avoid typing a source filter in Find. Filtering after a one-item limit can hide the correct reading.
3. Keep the original start date. Use **Format Date** with a Gregorian calendar, POSIX locale where available and custom format `yyyy-MM-dd'T'HH:mm:ss.SSSXXX` for the instant key. Include the offset across daylight saving changes. Confirm the action actually exposes the precision needed. Formatting zeros cannot establish precision. Leave ambiguous values unavailable.
4. Use **Dictionary** for each qualifying item (instant, value, unit, source), then **Add to Variable** for the weight list. Collapse identical duplicates. Flag different values at one instant as conflicting. If there are several distinct instants, **Choose from List** using the time including offset and weight. Keep the chosen instant. With no unambiguous weight, show “No matching weight” locally and end with constant output as below.
5. Duplicate the Find and Repeat block three times with separate lists. Use **Body Fat Percentage** (%) directly in percentage points, **Body Mass Index** (Count), and **Lean Body Mass** (lbs). Point every detail action at its own Repeat Item. Keep only the chosen weight's exact instant and source. For each list use the sole distinct value or show “Unavailable” for missing, conflicting or uncertain matches. Never substitute a nearby reading or multiply body fat by 100.
6. Use **Show Alert** for a local review of date, time, source and all four values. Waist belongs to Stunna and stays out of the Shortcut. End every normal path with **Text** containing only **OK**, then **Stop and Output** that constant. Cancellation must stop without returning any sample. Do not share the review or run history.

### Device checks still required

- Compare the four timestamps, units and values with Health for one check-in. Check a day without data, multiple readings if available, denied access and cancellation. Do not create fake Health entries. Record only pass/fail or unavailable.
- Separately, the existing **StunnaTest** probe must do nothing except return constant OK. Fixed navigation probe only: `shortcuts://x-callback-url/run-shortcut?name=StunnaTest&x-success=https%3A%2F%2Feric-health-hub.vercel.app%2Fapp%2Fperformance%3Fview%3Dbody`. Check signed-in Safari and Home Screen separately, including cancellation and whether a new tab opens. Returning to Body composition alone proves navigation only.

## Stop before live transport

The proposed fixed sink is HTTPS POST to `https://eric-health-hub.vercel.app/api/training/check-in` (design only, no route here). The return is always the signed-in Body composition page. Never accept a caller-supplied destination. No readings, identifiers, secrets or credentials in URLs. A callback or opaque reference alone cannot authenticate a Shortcut. The Shortcut cannot assume access to the Safari session. Before any live transfer, separately design and verify owner and device binding, one-use expiry, explicit confirmation on the phone before sending, redaction, and authenticated readback after interrupted or new-tab returns. This phase grants no hosted testing, deployment, write, migration or import authority.
