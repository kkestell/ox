# Composer redesign, task 6: question card

Do not commit as staged. A last-step digit followed by Return can send **Decline** instead of the answers. There are six open findings: one high, two medium and three low. All fixes are simple; none needs a product decision.

## Scope and coverage

Reviewed only staged task 6 against `.agents/plans/2026-12-10-006-composer-redesign.md`, the handoff brief, D23/D28, phone G (P23/P24), the rationale and the task 6 work log. The quiet leading Decline and the digit rules are settled. Traced arrival, replacement, keyboard, selection, navigation and submission through `SessionDetail`, `SessionApproval`, the draft rules and the approval flight guard. Compared the shared form and styles against committed task 5; no permission-card behavior change found. Guide changes belong to task 9.

**Coverage limit:** Chromium desktop, WebKit phone, supplied dark screenshots, and the existing Safari keyboard-up capture; no fresh Simulator or Home Screen run. No lint or suite run. No product code or tests changed.

## Summary

| ID | Severity | Category | Fix | Finding |
| --- | --- | --- | --- | --- |
| F1 | High | Correctness | Open · simple | Return after a last-step digit can decline the questionnaire |
| F2 | Medium | Correctness | Open · simple | Other's visible selection disagrees with the answer after clearing |
| F3 | Medium | Correctness | Open · simple | Holding Return can advance and submit on the same keystroke |
| F4 | Low | Intent | Open · simple | The question uses permission-panel spacing instead of the drawn question spacing |
| F5 | Low | Intent | Open · simple | Choice markers and labels start too far in on both layouts |
| F6 | Low | Intent | Open · simple | The Other outline encloses the marker and desktop keycap |

## F1. Return after a last-step digit can decline the questionnaire

High · Correctness · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:221–229,308–317`

Digits work with a button focused, but `setDraft(picked)` does not move focus on a step that stays mounted. Return then exempts button targets from `advance` and activates the previously focused button. This loses all answers if that button is Decline. The same sequence on Back navigates backward instead of submitting.

**Evidence:** On the last Name step, focused Decline, pressed `1`, observed Field notes checked and Decline still focused, then pressed Return. Both Chromium and phone WebKit sent `session/approve` with `{behavior: "deny", message: "User declined to answer"}`. The existing test at `cmd/ox/web/tests/approvals.spec.ts:307–319` reaches the last digit with the *form* focused, so sees the expected allow response instead.

**Fix:** After a digit changes an answer on the current step, place focus on the picked choice or the form so the advertised next Return advances/submits. Preserve ordinary keyboard activation when someone deliberately tabs to Back or Decline. Extend the existing interaction case from button focus and assert the payload.

## F2. Other's visible selection disagrees with the answer after clearing

Medium · Correctness · Open · simple · `cmd/ox/web/src/approval.ts:124–136,152–155`; `cmd/ox/web/src/ApprovalCard.tsx:287–304`

`typeof value === "string" || value` selects Other even for `""`. The radio/checkbox reads `a.other`; validation and submission read the trimmed answer. The inverse is also visible now that the input is always rendered: deselecting a typed Other keeps its text in a normal-looking editable field, but omits it from the response.

**Evidence:** In both browsers, on Extras with Cache and Search selected, typed into Other and cleared it. The checkbox remained **checked** and Next **enabled**; `answer()` serializes only `Cache, Search`. With no named choice, the checked blank answer instead disables Next. Then typed `Metrics` and unchecked Other: the input still displayed `Metrics`, the checkbox read false, and `answer()` excluded it. `approval.test.ts:119–126` even expects a whitespace-only selected Other.

**Fix:** When editing empties the field, clear its selection; keep the other multi-select choices. Make deselecting Other or choosing a different radio clear its active text, or present any retained draft unambiguously as inactive. Cover entering, clearing and deselecting in the existing draft test, including what would be sent.

## F3. Holding Return can advance and submit on the same keystroke

Medium · Correctness · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:70–76,88–97,214–225`

The new page takes focus so shortcuts keep working across steps. The question's Enter branch runs **before** the repeated-key guard. On a revisited questionnaire this lets the OS's key repeat submit a previously answered final page without a fresh Return there.

**Evidence:** In Chromium, answered Name, went Back to Extras, held Return (`keyboard.down('Enter')`), and observed Name. A repeat keydown before keyup produced an allow RPC for `Postgres`, `Cache` and `Field notes`. The user issued one physical press to leave Extras, not a second press to submit Name.

**Fix:** Consume repeated Return without invoking the question action or implicit submission. Keep the composition guard and intentional button activation. Exercise a previously answered final page in the navigation case.

## Visual comparison

Geometry is **CSS px** unless marked image px. Drawing coordinates come from the original 1× PNGs and their source at the PNG widths (1100 desktop, 1200 phone), not from reflowing the drawing at the device width. Application captures are 2× desktop, 3× phone. Measured both `question.png` and `question-single.png`, and the task 5 `permission.png` captures. Origins are outer card edges unless stated otherwise; right and bottom edges are exclusive.

| Shell measure | D23 → desktop app | G → phone app |
| --- | --- | --- |
| Card x, y; width × height (multi) | 408, 2103.05; 340 × 192.59 → 460.5, 615.20; 800 × 240.80 | 63, 1957.75; 300 × 308.89 → 16, 404; 370 × 318 |
| Single-choice app | 460.5, 604.19; 800 × 251.81 (+11.01 high vs multi) | 16, 399.02; 370 × 322.98 (+4.98 high vs multi) |
| Content width | 312 → 771 (+459) | 272 → 341 (+69) |
| Insets left / right / top / bottom | 14/14/12/12 → 15/14/15/13 (+1/0/+3/+1) | 14/14/14/14 → 15/14/15/13 (+1/0/+1/−1) |
| Card border / radius | 2/14 → 1/18 | 2/22 → 1/18 |
| Header icon x; size; title x; count end inset | 14; 18; 40; 14 → 15; 18; 41; 14 | 14; 20; 42; 14 → 15; 20; 43; 14 |

The app replaces the full-width message box; these aren't fixed-size miniature cards. In particular, the **1 px left/right and 2 px top/bottom asymmetries** are present in task 5, not a new shift. Compared with permission, both question states have **0 px difference** in outer width, content edges, four insets, icon size, and card bottom (desktop y=856, phone y=722). Permission itself is 205.8/290 px high. The question's multi/single card adds 35.0/46.0 px on desktop, 28.0/33.0 px on phone. Desktop permission has a footer; phone permission ends at the same button bottom, y=709. Keep the shared box alignment; address the differences *inside* it below. G's first mode-chip ink is 13 px below the card, versus 8 px on the phone, unchanged from task 5. D23 has a note, not a strip, beneath the illustration.

The example data also differ: D23 has two described choices; G and the app's Extras have three plain choices. The single-choice capture has two described radios, one with a code preview; D23 gives a note, not a second illustration. A 42% meter, the app font/theme, request-specific headings, selected states, and the approved Decline/count wording are not defects.

## F4. The question uses permission-panel spacing instead of the drawn question spacing

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.module.css:13–29,39–47,102–119,143–144`; `cmd/ox/web/src/ApprovalCard.tsx:252–257,316–323`

The prompt is closer to the header, but farther from the first choice. This is visible on both layouts even after accounting for the wider cards and different question strings. D23 and G deliberately use **different gaps above and below the prompt** (`desktop.html:409–411`, `phone.html:418–420`); a uniform permission gap cannot match both.

| Measure | D23 → desktop | G → phone |
| --- | --- | --- |
| Header to prompt / prompt to first row | 8/2 → 6/6 (−2/+4) | 10/4 → 8/8 (−2/+4) |
| Prompt top / first row top from card top | 38/56.19 → 39/61 | 44/66.89 → 43/71 |
| Header title / prompt / choice / secondary type | 13/12/12/12 → 13/13/13/12 | 14/14/14/11 → 17/17/17/15 |
| Prompt line box height | 16.19 → 16 | 18.89 → 20 |
| Other **row** to buttons | 6 → 8 (+2) | 8 → 10 (+2) |
| Back / Next size | 50.91 × 24.19 / 72.53 × 25.84 → 55.75 × 26 / 90.80 × 26 | 98.67 × 44 / 165.33 × 44 → 92.30 × 44 / 156.58 × 44 |
| Between buttons; border / radius | 6; 2/8 → 6; 2/8 | 8; 2/12 → 8; 2/12 |

Decline occupies a new 70.16 × 26 / 76.13 × 44 target by decision. On desktop button padding is 12 px inline versus D23's 9, and Next reserves Submit's longer label; on phone the new third target explains the width difference. The phone header count ends at the correct inset but is 39.78 px wide versus G's 19.88 (`2 of 3` vs `1/3`, with larger type). The 42% strip and the card's trailing edge did not move.

**Fix:** Give the question its own prompt and action-row gaps rather than changing permission styling. Bring question-specific type and desktop action spacing toward the drawing using tokens; keep 44 px phone targets, stable navigation and the approved quiet Decline.

## F5. Choice markers and labels start too far in on both layouts

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.module.css:146–167,220–225`; `cmd/ox/web/src/tokens.css:178,233`

The app uses the *text field's* horizontal gutter on every choice. G places the checkbox on the same leading edge as the header and row divider. In the phone capture the checkbox starts **12 px inside that divider**. D23 uses a 4 px gutter vs the app's 8. The markers themselves are 2 px smaller on both layouts (`desktop.html:64,139,411–413`; `phone.html:152–154,420–423`).

| Measure | D23 → desktop | G → phone |
| --- | --- | --- |
| Marker x / width / height | 18/16/16 → 23/14/14 (+5/−2/−2) | 14/22/22 → 27/20/20 (+13/−2/−2) |
| Marker-to-label gap; label x | 8; 42 → 8; 45 (+3 from card edge) | 10; 46 → 12; 59 (+13 from edge) |
| Plain/described row | 32.19 with a mock description → 32 plain; first described radio 62.61 (3 text lines) | 44 → 44 plain; first described radio 80.39 (3 lines) |
| Option badge size; inset from card right | 16.63 × 17.84; 18 → 17 × 18; 22 (+4 inset) | Absent in both |

D23 centers the marker and keycap in the **whole** described row. The app centers them on the **first line**: for the first desktop radio the marker center is 18.22 px above row center (phone: 23.31 px; no described row drawn in G). The plain rows center to within a pixel. The radio and checkbox columns agree between the two app captures; the displacement is from the design, not between steps. G's dividers are 1 px as implemented, but G also draws one before Other (F6).

**Fix:** Use question-row gutters and marker dimensions, not the permission field's text padding; align the leading marker, label and desktop badge columns for *all* choices. Center the desktop controls against the drawn row. Keep the full label a hit target.

## F6. The Other outline encloses the marker and desktop keycap

Low · Intent · Open · simple · `cmd/ox/web/src/ApprovalCard.tsx:287–306`; `cmd/ox/web/src/ApprovalCard.module.css:175–197,220–226`

D23 and G draw a marker, then a separate **text field** starting in the option-label column. D23 draws the keycap outside it. The app overlays both controls on a full-row input border. It reads as one boxed choice rather than an editable subfield, and the leading edge moves past both the label and marker columns.

| Measure | D23 → desktop | G → phone |
| --- | --- | --- |
| Field x relative to card | 42 → 15 (−27) | 46 → 15 (−31) |
| Field width × height | 255.38 × 22.19 → 771 × 32.8 | 240 × 36 → 341 × 44 |
| Content-row width **not** occupied by field | 56.62 → 0 | 32 → 0 |
| Field right inset from card edge | 42.62 → 14 | 14 → 14 |
| Text start x (including border + padding) | 50 → 45 (−5) | 60 → 59 (−1) |
| Border / radius | 2/7 → 2/7 | 2/12 → 2/12 |
| Gap before Other row; row height | 0; 28.19 → 4; 32.8 | 0; 44 → 4; 44, missing 1 px top divider |
| Field bottom to top of primary button | 9 → 8 | 11.5 → 10 |

**Raster check:** In D23 the field paints at y=2227–2249; in G at y=2161–2197. In **both** app question states the field paints at y=1552–1618 desktop image px and 1833–1965 phone image px. On phone the button border starts at y=1995: 30 image px below the field. The question's field is exactly the full width and height of the **permission reply** (771 × 32.8 / 341 × 44), which is correct for a standalone reply but not how either drawing positions Other.

**Fix:** Put the selector, field and desktop digit in the same columns as the option rows. Keep the phone row and both touch areas 44 px high while distinguishing the drawn 36 px field. Restore the divider/row gap rather than adding margin before a full-width outlined field.

## Checks run

- Read the staged diff, including `git diff --cached -- cmd/ox/web/src/ApprovalCard.tsx`, the draft/response unit tests, browser tests, affected callers, architecture state owners and web-client rules. The permission branch still checks active/disabled/modifiers/composition/repeat, excludes its reply from digits, and allows focus transfer only from `body`.
- Focused stand-in probes with the current built bundle confirmed F1–F3. Typing digits in Other stayed text. On a remotely replaced front question, Model search kept focus: `5.` + `1` became `5.1`, and the new card's radio remained unchecked in **both** browsers. Multi-select digits toggle without advancing; the next available digit focuses Other.
- With Other focused in a 402 × 420 WebKit viewport, hit-tested Decline, Back and Next, then Decline, Back and Submit. All centers hit their buttons; all targets occupied y=307–351. The real Safari `safari-up.png` also shows Decline, Back, Next and the strip above the keyboard. The smaller viewport is not a substitute for that device capture.
- Measured cropped D23, G, and both question states against task 5 with ImageMagick pixel runs and browser rectangles. All four supplied question-card crops also match their corresponding Playwright output pixel-for-pixel. Temporary browser probes and relay lived outside the checkout.

## Verdict

Fix the two Return paths and Other's selection state before merging. Restore the question-specific spacing, columns and inline field without changing the permission card. All six findings remain open for the fix session.
