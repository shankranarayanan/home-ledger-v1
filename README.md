# Home Ledger (Vercel edition) — Updated with Credit/Debit & Reports

A family expense website that lives online, so no laptop or phone has to stay switched on. Everyone opens the same link, enters the shared PIN, and adds expenses as they happen. Entries show up for the whole family within about 20 seconds.

Your fixed monthly bills (EMI, Children SIP, milk, vegetables, petrol, metro card, **salary credits**) are counted in every month automatically. Family members add anything else with an amount, a type, transaction type (**Debit/Expense** or **Credit/Income**), the bank it was debited from/credited to, **date picker for previous days**, and an optional note.

## New Features (v2.2)

- ✅ **Credit & Debit support** — Track both income (salary, freelance, investment returns) and expenses
- ✅ **Cash withdrawals** — Record a withdrawal from a bank as a bank debit and Cash credit; Cash-paid entries stay on the Cash account
- ✅ **Bank transfers** — Record a transfer between two different bank accounts as a source debit and destination credit
- ✅ **Expense drill-down** — Admin dashboard cards group ledger entries by bank and expense type and open a table with date, amount, payment type, and payer
- ✅ **Date picker for any past date** — Add expenses for previous days, not just today
- ✅ **Month-on-month report** — One-click **View Report** (HTML/PDF) and **Download CSV** from Admin Dashboard
- ✅ **Net position per bank** — See Credits, Debits, and Net balance for each bank/cash
- ✅ **Savings insights** — Automatic analysis of spending patterns, savings rate, and actionable tips
- ✅ **Fixed bills as credits** — Set salary/income as "Credit" type in Fixed Bills panel

## How it fits together

- **Vercel** hosts the page and the small server code in the `api` folder.
- **Neon** (a Postgres database you create from inside Vercel) stores the entries. The tables are created automatically the first time someone logs in.
- **The PIN** and a signing key live in Vercel's Environment Variables. They are never in the code.

## Step 1: Sign up for Vercel (about 5 minutes)

1. Open https://vercel.com/signup in your browser.
2. When it asks what kind of account, choose **Hobby**. That is the free plan for personal projects.
3. Enter your name, then pick how you want to sign in: email, Google or GitHub. Use an account you will still have in a year, because the project belongs to it.
4. Check your email for the verification code or link and confirm it. Vercel may also ask for a phone number to send a text code. This is normal.
5. When you land on the Vercel dashboard, sign-up is done.

## Step 2: Put the project on Vercel (about 10 minutes)

You need Node.js on your laptop (you already have it).

1. Unzip `home-ledger-vercel.zip`. Open a terminal inside the `home-ledger-vercel` folder.
2. Log in from the terminal:

   ```
   npx vercel login
   ```

   Choose the same sign-in method you used in Step 1. It opens a browser tab to confirm.

3. Deploy:

   ```
   npx vercel
   ```

   Answer the questions like this:
   - Set up and deploy? **Y**
   - Which scope? choose your own account
   - Link to existing project? **Y** (a project named `home-ledger` was already created for you in your account)
   - What's the name of your existing project? **home-ledger**
   - If it asks about changing settings, say **N**

   If your account does not show an existing `home-ledger` project, answer **N** to "Link to existing project?" and use the name `home-ledger` for a new one. In that case you also need to add `SESSION_SECRET` in Step 4.

   It finishes with a test address. The site won't work yet because it has no database or PIN. That is next.

## Step 3: Add the free database (about 3 minutes)

1. On vercel.com open your project, then the **Storage** tab.
2. Choose **Create Database**, pick **Neon** (Postgres), and accept the free plan.
3. When it asks which project to connect, select your Home Ledger project and keep all environments ticked.

Vercel now adds a `DATABASE_URL` setting to your project by itself. You don't copy anything.

## Step 4: Set the family PIN (about 2 minutes)

1. Open the project's **Settings**, then **Environment Variables**.
2. Add `FAMILY_PIN` with the PIN you want to share (6 or more characters).
3. Check whether `SESSION_SECRET` is already listed. If Claude created the project for you, it is. If it is missing, add it with any long random text. To make one, run this in a terminal and copy the result:

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   If you would rather not use the one Claude created (it appeared in your chat with Claude), replace its value with a new random one. This is optional, because it is only one part of the signing key and the PIN is the other part.

4. **Optional — Admin access:** Add `ADMIN_EMAIL` (default: `shankranarayanan@gmail.com`) and `ADMIN_PASSWORD` for the Admin Dashboard (reports, fixed bills management, insights).
5. Keep all environments ticked and save.

## Step 5: Publish it for real

Settings only take effect on a new deployment. Run this in the terminal:

```
npx vercel --prod
```

It prints your permanent address, something like `https://home-ledger-yourname.vercel.app`. Open it, enter the PIN, and add a test expense. Delete the test entry afterwards with **Remove**.

If the address shows a Vercel login page instead of the PIN screen, open the project's **Settings**, find **Deployment Protection**, and turn off Vercel Authentication for production. The PIN is the lock you want, not a Vercel login.

## Step 6: Share with the family

Send the address and the PIN on WhatsApp, in two separate messages.

To make it open like an app:
- **Android (Chrome):** open the address, tap the three dots, then **Add to Home screen** or **Install app**.
- **iPhone (Safari):** open the address, tap the Share button, then **Add to Home Screen**.

Each person types their name once in the form. It is remembered on that phone.

## Using the Features

### Adding Expenses / Income
1. Open the ledger, enter the family PIN.
2. Tap **Add an expense**.
3. Pick a **Date** (defaults to today, but you can choose any past date).
4. Enter **Amount**.
5. Choose **Type of expense** (including Cash withdrawal, Bank transfer, Provision, Milk, and Vegetable; or "Other" for custom).
6. Choose **Transaction type**: **Debit (Expense)** or **Credit (Income)**.
7. Choose **Bank / Cash**. For Cash withdrawal, choose the source bank and the amount is credited to Cash. For Bank transfer, choose the source and a different destination bank; the amount is credited to the destination.
8. Choose **Your name**.
9. Optional **Note**.
10. Tap **Add to ledger**.

### Viewing Month-on-Month Report (Admin)
1. Open `/dashboard.html` (link in footer or from ledger header).
2. Sign in with admin email & password.
3. Use the **month filter** to pick a specific month or "All months".
4. Select a bank/expense card to see its ledger dates, amounts, payment type, and who added each entry.
5. Click **📊 View Report** for a beautiful HTML report (printable to PDF).
6. Click **📥 CSV** to download a spreadsheet with all data.

### Managing Fixed Bills (Admin)
- In the Admin Dashboard, scroll to **Manage fixed monthly bills**.
- Each row shows: Name, Type (Debit/Credit), Amount, Bank.
- Change amounts, banks, or toggle between Debit/Credit.
- Click **Save** — changes apply to **all months automatically**.

### Savings Insights
The dashboard automatically analyzes your data and shows:
- Month-on-month spending changes
- Top spending categories
- Discretionary spend warnings
- Savings rate (credits vs debits)
- Cash usage tips
- Fixed bill configuration reminders

### Vercel Web Analytics
Enable **Web Analytics** for the project from the Vercel dashboard. The ledger and admin dashboard load Vercel's browser analytics script from `/_vercel/insights/script.js`; analytics data appears in the project's **Analytics** tab after deployment and visits.

## Things to know

- The first request after the database has been idle for a while can take a second or two. This is normal on the free plan.
- Anyone who has the address and the PIN can add and delete entries. Share them only with family.
- Five wrong PIN tries from one device lock it out for 15 minutes.
- The site never asks for bank logins or card numbers. Don't add any.
- Free plans have usage limits. A family ledger is tiny compared with them, but check Vercel and Neon's current plan pages if you ever see errors about limits.

## Everyday tasks

- **Change a fixed amount** (for example the EMI): in the Admin Dashboard, edit the amount and click Save. Or in Neon SQL editor: `UPDATE recurring SET amount = 80000 WHERE expense_type = 'EMI';`
- **Add a salary credit as fixed:** In Admin Dashboard, find the salary row, set Type to "Credit", enter amount, click Save.
- **Change the PIN:** edit `FAMILY_PIN` under Environment Variables, then run `npx vercel --prod` again. Everyone is signed out and must use the new PIN.
- **Back up the data:** use the export option in the Neon dashboard, or download CSV from Admin Dashboard Report.
- **See errors:** the project's **Logs** tab on vercel.com.

## Default Fixed Bills (seeded on first run)

| Expense Type | Amount | Type | Bank | Sort |
|---|---:|---|---|---:|
| EMI | ₹76,000 | Debit | ICICI Bank | 1 |
| Children SIP | ₹12,000 | Debit | ICICI Bank | 2 |
| Milk | ₹3,000 | Debit | ICICI Bank | 3 |
| Vegetables | ₹3,000 | Debit | ICICI Bank | 4 |
| Petrol | ₹2,000 | Debit | ICICI Bank | 5 |
| Metro card recharges | ₹2,000 | Debit | ICICI Bank | 6 |
| Salary - Shankra | ₹1,20,000 | Credit | ICICI Bank | 10 |
| Salary - Usha | ₹80,000 | Credit | SBI Bank | 11 |

Edit these in the Admin Dashboard or Neon SQL editor as needed.

---

**Built for the Shankra family — private, simple, and shared.**