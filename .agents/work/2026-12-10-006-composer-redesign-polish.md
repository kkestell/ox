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
