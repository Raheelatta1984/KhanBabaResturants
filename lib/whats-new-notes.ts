// AUTO-GENERATED from whats-new/pr-<n>.json — do not edit by hand.
// Regenerate with: npm run notes:build
//
// These notes are imported, not read from disk, so they are part of the server
// bundle on every host. See scripts/generate-release-notes.mjs for why.

export type BundledReleaseNote = {
  prNumber: number;
  note: {
    title: string;
    summary: string;
    body?: string;
    category?: "feature" | "improvement" | "fix" | "portal" | "ops";
    version?: string;
  };
};

export const RELEASE_NOTES: BundledReleaseNote[] = [
  {
    "prNumber": 20,
    "note": {
      "title": "The kitchen is in Whalan 2770, not the Sydney CBD",
      "summary": "The stored address said Pitt Street. Delivery was quoted from a point 39 km from the kitchen, and postcodes 40 km away were treated as nearby.",
      "body": "Every consequence of the wrong address was wrong. The kitchen is 1/53 Bulolo Dr, Whalan NSW 2770 — the delivery zones are redrawn around it, and an estimated pin is no longer trusted when pricing a delivery. Captions no longer promise delivery across Sydney.",
      "category": "fix",
      "version": "3.3.0"
    }
  },
  {
    "prNumber": 21,
    "note": {
      "title": "Answer which WhatsApp token works, and create the catalogue for you",
      "summary": "A stale Vercel variable silently beat a good token saved in the portal: the portal showed a green tick, Meta answered error 190, and changing the token did nothing.",
      "body": "Diagnostics now tests every token the app can see — the portal value and both Vercel aliases — and prints a verdict per token. Rotation became a toggle: WHATSAPP_ACCESS_TOKEN_NEW is a second alias, so trying a new token and falling back are one click each, with no deploy. Any single credential can be pinned to Vercel or the portal. The catalogue can be created from the portal instead of hunting a Content ID out of a Commerce Manager URL.",
      "category": "feature",
      "version": "3.4.0"
    }
  },
  {
    "prNumber": 22,
    "note": {
      "title": "A 7-day content calendar that cannot go stale",
      "summary": "Generated from the live menu and the delivery zones, so it cannot drift. Seven days, each with a different job.",
      "body": "A calendar written once keeps saying 'across Sydney' for a year after the kitchen moves. This one reads the menu the kitchen is actually selling: every day carries a caption, hook, call to action, hashtags, posting time, channels and a genuinely different pairing. Regenerate with npm run marketing:calendar. Two bugs surfaced and fixed: the proven-token tick fingerprinted the resolved token rather than the one that won, so it could tick a token that did not work; and 'Create catalogue' required whatsapp_business_id, which had no input anywhere.",
      "category": "feature",
      "version": "3.5.0"
    }
  },
  {
    "prNumber": 24,
    "note": {
      "title": "A log that tells you what to do, and a Marketing tab you can actually click",
      "summary": "Two things were missing and they were the same kind of thing: knowledge that existed but could not be reached. The Marketing console was built and never linked. And every fault was recorded as an event in its own table with no remedy attached — which is why the WhatsApp 190 needed you to already know the answer.",
      "body": "The Marketing console now has its own group in the sidebar, with direct links to the integration diagnostics and the content calendar. The page always existed at /admin/marketing; nothing pointed at it. New Operational log at /admin/logs. Each row is one finding with a stable reference (LOG-WA-TOKEN-1245), a severity, the evidence behind it, and the course of action written out in order. The log is a real table, not a view. A finding that opens again keeps its reference and bumps its occurrence count instead of creating a duplicate. Findings cover the faults that have actually cost time here: a shadowed Vercel token, an unproven token, a missing catalogue, a hidden dish with negative stock, an address that is not the Whalan kitchen, orders stuck for 90 minutes. Closing a finding requires a note. A row closed to clear the screen is indistinguishable from one that was fixed. Resolved stays resolved. A fault the owner has knowingly accepted must not flip itself back to open on the next audit. The audit runs from the page and the API, not on boot. Auditing on boot deadlocked the first request: the audit reads settings, settings call getDb(), and getDb() was still awaiting the very call that would run the audit.",
      "category": "feature",
      "version": "3.6.0"
    }
  },
  {
    "prNumber": 25,
    "note": {
      "title": "Changes now reach the screen: a version on every page, a menu you can read, and a log of every action",
      "summary": "Finished work was not reaching the screen. Release notes never published on the live site, the admin menu ran its links together so Marketing was hard to find, and no page said which version was running. All fixed, and every staff action is now logged with its result and the next step.",
      "body": "Why new work could not be seen. Release notes were read from a folder that does not exist on the live server, so nothing after version 3.5.0 was published there; they are now compiled into the build, and the build check runs without that folder so the same fault cannot pass again. The admin sidebar showed its links as one run-on paragraph, taller than a laptop screen and cut off on a phone; it is now a list in five groups with its own scroll, and sits behind an Admin menu button on a phone or tablet. The staff top bar had no Marketing or Logs link, and on a tablet it hid whatever did not fit; it now has both and wraps instead of hiding. The Command centre had no Marketing or Operational log tile; it and the sidebar are now drawn from one list, and a test fails if a page exists that the menu does not link to. Two Marketing links pointed at sections that did not exist; they do now, and the seven-day content calendar has a screen. Delivery & payments, Integrations and Tables & QR codes were wider than a laptop screen and scrolled sideways; they now fit, and so does Marketing on a phone. Every page names the version that served it: the public footer, the staff bar, the What's new admin page and /api/health. A setting saved in the portal could go on showing its old value from another server instance; pages now read settings fresh on every request. The operational log has two parts. Findings are what is wrong right now: the audit runs when the page is opened instead of waiting for a button, reopens a fault that was marked resolved but is still there, and closes one that has gone. It also runs security checks that nothing ran before. The action log is new: one line for every sign-in, order step, menu, price, setting and publishing action, with who did it, whether it worked, a reference to quote, and the next step for a named owner. Passwords, tokens and setting values are never stored, and customer details are withheld. Both parts export as plain text, CSV or NDJSON.",
      "category": "portal",
      "version": "3.7.0"
    }
  },
  {
    "prNumber": 27,
    "note": {
      "title": "Cultural themes and a new menu guide",
      "summary": "Explore a rotating cultural theme and find dishes using dietary, spice and category preferences.",
      "body": "The public site now offers a royal lounge and South Asian cultural themes, with a weekday rotation and selected fixed-date national occasions in Sydney time. You can also select a theme yourself. The menu guide matches published, available dishes to your preferences and links to the existing ordering flow. It is a simple guide, not an AI chat; contact the restaurant directly for allergy advice or staff assistance.",
      "category": "feature",
      "version": "3.7.1"
    }
  },
  {
    "prNumber": 28,
    "note": {
      "title": "Customer chat and counter handoff",
      "summary": "Ask an optional AI menu assistant for ideas or request a counter team member. Chat messages are encrypted at rest.",
      "body": "Guests can ask about menu preferences or request a counter team member. Staff can see the active handoff; administrators can review the conversation archive. The AI requires provider configuration and does not place orders or guarantee allergen safety. Orders continue through the existing menu and checkout. Chat message encryption does not extend to existing customer or order records.",
      "category": "feature",
      "version": "3.7.2"
    }
  },
  {
    "prNumber": 29,
    "note": {
      "title": "Counter chat without OpenAI, personalised suggestions and daily specials",
      "summary": "Chat directly with counter staff even when OpenAI is not configured, see menu and cart suggestions from your last five orders plus today's dessert and drink of the day, and add dishes straight to your cart.",
      "body": "Customers can now start a counter-staff chat immediately when OpenAI variables are empty; once OpenAI variables are configured, AI menu chat becomes available automatically alongside counter handoff. Signed-in guests receive menu and cart suggestions drawn strictly from their own last five non-cancelled orders, together with a daily Dessert of the Day and Drink of the Day, and can add suggested dishes straight to the existing cart, checkout and payment flow. Chat message encryption covers chat messages at rest only and does not extend to orders, customer profiles or other application records.",
      "category": "feature",
      "version": "3.8.0"
    }
  },
  {
    "prNumber": 30,
    "note": {
      "title": "Private database tables are protected",
      "summary": "We tightened database access to protect driver, payment, messaging, and token data from public API access.",
      "body": "Row-level security now protects all 28 public tables identified in the Supabase security report. Anonymous and authenticated API roles are denied access; the restaurant server continues to manage these records securely.",
      "category": "ops",
      "version": "3.8.1"
    }
  },
  {
    "prNumber": 31,
    "note": {
      "title": "New orders now ring at the right desk",
      "summary": "When a customer places an order the counter screen sounds an alert; when the counter sends it to the kitchen, the kitchen display sounds its own. Packed deliveries ring at the delivery desk and click & collect pickups ring at collection — each with a different sound set by the administrator.",
      "body": "Master alert setup (Admin → Master alert setup, administrator only) chooses the sound, volume and repeats for each department and type of request, with an optional different choice for an individual staff login. Counter and kitchen staff hear and can preview their sound, but only an administrator can change it. Tap 'Enable alert sound' once on a staff screen so the browser allows the sound.",
      "category": "portal",
      "version": "3.9.0"
    }
  },
  {
    "prNumber": 33,
    "note": {
      "title": "New orders are read out loud, and Open shows your own screen",
      "summary": "A counter or kitchen screen now says each order out loud — customer, location, items and whether the money is already paid — so the alert reaches staff who are not at the screen. The banner shouts the location and payment state, and Open highlights the ticket on your own desk instead of the customer's page.",
      "body": "Spoken alerts are set per desk in Master alert setup (administrator only) with 'Read the order out loud', on by default, and repeat with the sound every 5 seconds until the order is accepted or opened. Counter logins are addressed by name: 'Ayesha, attention counter. We have received a new order for click and collect. Customer Sara from Mount Druitt. Order KB-1042. One chicken biryani, hot. Total 84 dollars. Payment due at the counter.' Kitchen logins hear: 'Chef Bilal, attention kitchen. We have received a new order request for preparation. Please prepare 2 garlic naan, 1 chicken biryani...' Tap 'Enable spoken alerts and sound' once on each staff screen so the browser allows the voice. 'Open order' now goes to /counter?focus=, /kitchen?focus=, /delivery?focus= or /admin/orders?focus= with that ticket highlighted. The customer tracking view stays as a separate 'Customer view' link.",
      "category": "portal",
      "version": "3.10.0"
    }
  },
  {
    "prNumber": 34,
    "note": {
      "title": "Order alerts remind the room once a minute, not every five seconds",
      "summary": "A new order still sounds the moment it lands, but the reminder now waits a full minute — then repeats every minute for as long as the counter, kitchen or delivery desk has not accepted, opened or acknowledged it. A reminder missed at an empty screen simply comes round again.",
      "body": "The spoken order and the sound fire together on the first reminder, one alert at a time and in turn when several orders are waiting, so three orders are three clear reminders rather than a chorus. Opening the order, or tapping Acknowledge, stops it on that screen; accepting the order stops it everywhere on its own. Dismissing the banner still leaves the order ringing, because it has not been dealt with. Nothing changes in Master alert setup — the sound, volume, repeats and 'Read the order out loud' are the same choices; only the gap between reminders is now one minute.",
      "category": "improvement",
      "version": "3.10.1"
    }
  },
  {
    "prNumber": 35,
    "note": {
      "title": "Kitchen becomes production, procurement gets its own desk, and music plays",
      "summary": "Starting a dish on the kitchen display opens its production run and draws the recipe's materials from stock; ticking it off closes it. Procurement adds vendor and payment management, a raw-material master with our PLU and the vendor's, stock on hand in weight and packs, and purchase suggestions for counter and kitchen.",
      "body": "The kitchen display and the production section are now one motion. When a chief taps Start on a ticket item, the dish appears in the on-fire column with its recipe steps and, by itself, in the production list with a run of its own — the recipe's materials are drawn down by weight and costed. Marking the item done completes that run. Bumping the ticket clears anything left open.\n\nA dine-in or table order now tells the counter the moment each dish is plated, so it can be carried to the table; delivery and click & collect are packed and announced once, when the whole ticket is ready.\n\nProcurement, under admin, has vendor management and vendor payment management as sub-sections. Every raw material — onion, garlic, paste, cutlery, spices, milk — is a master item carrying a restaurant PLU and description beside the vendor's PLU, barcode and description, with one vendor flagged as the primary source (ABC Poultry for chicken). Stock on hand is held once and shown two ways: total weight or volume, and how many purchase packs that is, so 500 g packets × 5 reads as 2.5 kg and 5 packets. A physical count, a delivery and a recipe all leave a line in the stock ledger. Anything at or below its reorder level appears in the purchase suggestions — for the counter and the kitchen as well as admin — and any of the three can raise the purchase order, which is one order per vendor.\n\nCounter metrics are now a way in: click a tile and the page jumps to the order it counts.\n\nApproving a music request starts it. A YouTube link plays in a small video window instead of a hidden frame, and the ad is skipped as soon as it is detected; a Spotify, SoundCloud or Bandcamp link loads that service's own player inside the page, so it starts here rather than in another tab, and a plain audio file plays directly.",
      "category": "feature",
      "version": "3.11.0"
    }
  },
  {
    "prNumber": 36,
    "note": {
      "title": "One batch per ticket in the kitchen, and the music stays in the room",
      "summary": "Starting more dishes from the same order now puts them under the ticket's single production batch — one run per order, every dish listed under it, closing when the last dish is out. The website no longer carries the room's music: it plays for the dine-in floor and the display TV only.",
      "body": "The kitchen's production/preparation section now reads one batch per ticket. The first item a chief starts opens the ticket's batch as before, and every other item started from the same order joins that same batch — each drawing its own recipe's materials and adding its cost — instead of opening a run of its own. All of the ticket's dishes are listed under the one batch, the batch completes itself when the last dish is plated (or whole when the ticket is bumped), and completing it by hand no longer costs the recipe twice.\n\nMusic is a room thing, so it has come off the online ordering website entirely: no Music link in the menu, no website player, no guest music page and no online song requests. Dine-in guests hear the room's soundtrack through the speakers and follow it on the display TV; the counter and admin consoles keep every control, and the site keeps its Lahore look.",
      "category": "feature",
      "version": "3.12.0"
    }
  }
];
