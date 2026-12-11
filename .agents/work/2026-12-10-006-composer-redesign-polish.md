# Composer redesign: final polish

The user's notes for the pass before the pull request.

## Across the composer

- The new surfaces read as overly designed and out of place in the rest of the app's design language. Too many borders: boxes inside boxes, outlined fields, outlined buttons, outlined panels. Use the app's existing components and their styling, and drop borders that separate nothing.
- Basic layout and alignment come first: shared left edges, equal padding on opposite sides, controls inset the same as the box's controls.

## Question card (task 6)

- Decline's text sits inside the shared left edge of the title, prompt, and choices: about 18 px on desktop and 40 px on the phone.
- The phone's checked boxes use WebKit's default cyan, not the app's accent.
- Outlined Other field, outlined Back button, and row dividers on the phone: candidates for the border cut above.

## Permission card (task 5)

- Outlined reply field, outlined Deny, and the command panel: candidates for the border cut above.

## Final inspection — task 9

- In the final Chromium desktop and WebKit phone captures (light and dark), the question prompt, first choice marker and Decline text start at x=477.5 and x=33 CSS px respectively. Both cards have 17 px insets. The previously noted offsets are gone. Other has no outline, the option rows no separators, and Back uses a quiet fill.
- On the Ox iPhone, a checked box uses the same blue as Next in both appearances, not native cyan. With Other focused, the choices scroll and the prompt and actions remain visible. The phone permission card uses one surface, no command panel, a filled reply and full-width actions. Its command, reply and actions share x=33; the two action targets are 336×44. With the keyboard up the command detail can scroll while Deny remains reachable.
- The screenshot driver, not the client, placed point menus at (0,0). A targeted right-click anchors the example beside Queue. No product polish remains from these notes. Measurements and new captures: `.state/composer-task9/polish.json`, `*-question.png`, `*-permission.png`, and `safari/{E,E-reply,G,G-up,G-light}.png`.
