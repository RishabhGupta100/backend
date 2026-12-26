# LookBuy backend

The API of LookBuy: a campus marketplace and space rental with one account. The website is a separate repository, lookbuy-frontend.
Express 5, MongoDB (Mongoose), zod, JWT, Brevo email codes, Cloudflare R2, Razorpay. Deploys to Render.

## Run it

```
npm install
npm run dev       # http://localhost:4000, restarts when code changes
npm test          # on a throwaway database
npm start         # production
```

Settings are listed in `.env.example`; copy it to `.env`. No accounts are needed for local work, each service has a stand-in:

| Service | Without keys |
| --- | --- |
| MongoDB Atlas | A real MongoDB runs on this computer, with its data in `.data`. The first start downloads it (about 880 MB, once) |
| Brevo | Codes are shown on screen (`OTP_DEV_ECHO=true`) |
| Cloudflare R2 | Files are kept in `.uploads` |
| Razorpay | Prices only, no pay buttons |

Brevo, R2 and Razorpay can be set in the admin panel (Settings > Services) or in `.env`; the panel wins. Keys saved in the panel are
tested first, then encrypted with a key made from `JWT_SECRET`. If that changes, enter them again.

In production the server starts without Brevo and R2, but until they are set only the owner can sign up and nobody can add photos.

First-time data:

```
npm run seed                          # 1,400+ universities (the server also loads them if there are none)
npm run seed -- --demo                # also fictional listings, local only
npm run make-admin -- you@example.com # after signing up; or set SUPER_ADMIN_EMAIL instead
```

`make-admin` and `seed` act on the database in `MONGODB_URI`, or the local one if that is empty.

## Go live

1. **MongoDB Atlas**: create a cluster and a database user, allow Render's addresses, copy the connection string. Bookings use transactions, which Atlas supports.
2. **Brevo**: verify a sender address or domain, create an API key. If Brevo limits the key to known IP addresses, allow Render's.
3. **Cloudflare R2**: create a bucket, connect a public domain, create an API token with object read and write for that bucket only. Add this CORS rule, with your own site address:

   ```json
   [{ "AllowedOrigins": ["https://YOUR-SITE"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
   ```

4. **Render**: new Blueprint from this repository (`render.yaml`), then fill in the values it asks for. `CLIENT_URL` is the address of the website.
5. Deploy the website, then sign up on the live site with the address in `SUPER_ADMIN_EMAIL`. Email isn't set up yet, so your code is in Render's **Logs**. Then open
   Admin > Settings > Services and enter the Brevo and R2 keys.
6. **Razorpay** (optional, see Payments below): add the keys in the same place.

After the first deploy, check that rate limits see real visitor addresses. If unrelated people get "Too many tries",
`TRUST_PROXY` has to match the number of proxies in front of the server. Limits are counted in memory, so they need a
shared store (such as Redis) before running more than one server. The same goes for keys changed in the panel, which other servers pick up only after a restart, and for live messages: with several servers,
messages are still saved, but the other person sees them after up to a minute instead of at once.

## How it works

| Path | What |
| --- | --- |
| `src/routes` | Endpoints, one file per area |
| `src/middleware` | Login checks, rate limits, input rules |
| `src/models` | Database models |
| `src/lib` | Mail, storage, codes, live updates and other services |
| `scripts` | Local database, first-time data, making an admin |
| `data` | The national list of universities |
| `test` | API tests |
| `src/lib/live.js` | Live updates to open pages, notifications and their email copies |
| `data/universities.json` | The national list. Edits made in the admin panel are kept when it is loaded again |
| `src/middleware/validate.js` | Every input rule |
| `src/lib/otp.js` | Codes: 5 minutes, 5 tries, 30 seconds between sends, 10 a day |
| `src/lib/storage.js` | Uploads straight to R2, ownership checks, clean-up of unused files |
| `src/lib/pay.js` | Every change to a wallet: paying, holding, releasing, refunds |
| `src/lib/views.js` | What each viewer may see. Addresses and phone numbers are released here |

**Messages** are private to the two people. Admins can read a conversation only while it has an open report, and that is logged.

**Payments.** Create API keys in Razorpay and enter them in Admin > Settings > Services. Start with test keys (`rzp_test_`): everything
works with play money, kept apart from real money. In Razorpay, add a webhook for `order.paid` with the address the form shows, and enter
its secret, so a payment counts even if the buyer closes the page. Without it the server still checks every 5 minutes.

- A payment shows in the seller's wallet at once, on hold. It is free to use when the buyer confirms, or after 3 days (items) or a day
  after the booking ends. A reported problem stops that clock until the seller refunds, the buyer confirms or a super admin decides.
- Refunds go to the buyer's LookBuy wallet. Razorpay's fee is paid by you; no commission is taken from sellers.
- Withdrawals are paid by hand: Admin > Payments shows the UPI ID or bank account. Send the money, then enter the reference. Automatic
  payouts need a RazorpayX account and a server with a fixed IP address, and are not built.
- **Before live keys, ask a lawyer.** Holding other people's money, and a wallet that people can load, spend with several sellers and withdraw
  from, is regulated by the RBI. "Let people add money" is therefore off for live keys until you tick it. Razorpay Route is the
  marketplace product to ask them about.

**Admin panel** (`/admin`). Admins handle listings, users, universities and bookings, and see the activity log. Super admins
also get Payments, Team and Settings: listing approval, site notice, support contact, pausing sign-ups, categories, amenities and service checks.
The owner in `SUPER_ADMIN_EMAIL` can't be demoted from the panel.
