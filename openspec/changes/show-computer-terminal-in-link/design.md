# Design

The work window already makes redacted, bounded rows from the durable mission events and the tool executors. It now also keeps the latest 500 in memory, numbered. The terminal in Link reads those rows, so there is one source and no second feed.

Opening the terminal sends one read. For 90 seconds after it, the computer pushes new rows. The page repeats the read each minute while the terminal is open and the page is visible. This costs one counted call a minute; an idle page sends none. The relay checks and bounds each row, stores nothing and sends it only to the account's own pages.

The person sees one name, Aura Eyes & Hands, and plain words for each outcome: done and checked, or done but not checked. JACO Witness, HandsOff and Nova stay as technical names in code, tools and receipts.

Known limits: the output of a mission's own shell step appears when the step ends. Rows are kept in memory only, so they are gone after a restart. An older JACO on the computer has no such read, and the page then asks for an update.
