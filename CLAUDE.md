# LookBuy backend

The API of a marketplace with two sections: **Campus** (students buy and sell used things within a university) and **Spaces** (rent
places by the hour or day). Express, Mongoose, zod. The website is a separate repository, lookbuy-frontend. See `README.md` to run it.

## Product rules
- Campus and Spaces feel like two separate sites with one shared account. Each shows only its own navigation. Never ask for a
  university in Spaces; ask for it the first time someone needs it in Campus.
- Listings go live at once. Admins can switch on approval for items or spaces in Settings; three reports hide a listing until an admin looks. Addresses of spaces, and phone numbers of guests, appear only after a booking is confirmed. On Campus, chat comes first; a seller's phone and email are shown to signed-in people on request.
- Star ratings are for Spaces only, one per booking, after it has ended.
- Pay buttons show only when Razorpay is set up; until then only prices. Money is held until the buyer confirms (3 days for items, 1 day after a booking). Wallets change only through `src/lib/pay.js`, inside a transaction, with a history line. Test and live money never mix.
- Uploads: images up to 2 MB (the browser shrinks larger ones), one video up to 5 MB.
- Secrets live in `.env` or the host's dashboard, never in code or chat. Brevo, R2 and Razorpay keys can also be saved in Admin > Settings: encrypted, super admins only, password asked, tested first, never sent back to the browser. Without Brevo, codes show only on this computer.

## Working here
- This repository and the website are deployed separately and meet only at the HTTP API. Never import files from the other.
- The website's demo mode (`src/api/mock` there) answers the same requests. When a request or answer changes here, change it there too.
- Words people see are plain and short, also in error messages, notifications and emails.
- Run `npm test` after changes.
