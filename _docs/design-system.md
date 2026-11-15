# Design system

Status: placeholder. Visual decisions (colors, type, components) are not yet made. Record them here once they are, and keep UI work consistent with this file.

## Rules already fixed by the product

- Currency is GHS. Store integer pesewas and format only at display time.
- Cashier screens must never reveal cost, margin or purchase history. Stock is shown only as "low" or "out".
- The close-shift screen never shows the expected cash amount (blind count).
- Buyers can only capture live photos in Makola mode; there is no gallery picker.
- Mobile screens work fully offline. Show a header indicator with online/offline state, last sync time and pending upload count.
- Admin screens need a connection. When offline, show a clear "you need an internet connection" message.
- Hide routes and screens from roles that aren't allowed to use them.
- The mobile Admin section and the Phase 2 web dashboard share the same navigation: Approvals, Items, Stock, Flags, Shifts, Reports, Users, Audit.
- GHS is formatted only by `formatGhs` at display time and stored as integer pesewas; the shift screens (open float, counted cash) follow this.
- Opening and closing a shift work fully offline: no connection is needed for either.
- The close screen never shows the expected amount, a variance or any sales total. The only amount it shows is the cashier's own count, on the confirmation step.
- The mobile Admin home is a list of the eight entries (not tabs), each opening its own screen with a `Back` button.
- Admin count badges show nothing at 0, the number up to 99 and `99+` from 100; a request that failed shows no badge at all, never an old number.
