# RecoverX

Failed-payment recovery agent for Razorpay AI Builders / Buildathon **Track 03 (AI Revenue Recovery)**.

It runs entirely in the browser. Reviewers can click it. There is **no OpenAI key**, so the live link will not break.

## What it does

On a batch of 56 synthetic Indian payments:

1. **Detect** failed payments  
2. **Classify** root cause (funds, bank down, timeout, abandoned checkout, expired mandate, duplicate, expired card, blocked account)  
3. **Decide** with hard gates (max 3 charge retries, no double-debit, no auto-charge on abandon/mandate, DND, quiet hours)  
4. **Act** (retry, wait, message, escalate, stop)  
5. **Measure** ₹ at risk vs ₹ recovered, plus an audit trail per payment  

## Try locally

Double-click `index.html`  
or drag that file into Chrome.

Then: **Run recovery pass** → click a row → **Advance 24 hours** → **Run recovery pass** again.

## Submit this (live link)

The form wants a URL they can open. Use **Netlify Drop** (no Git, no Node, no terminal):

1. Open https://app.netlify.com/drop  
2. Sign in (free)  
3. Drag the whole `RecoverX` folder onto the page  
4. Copy the URL they give you, e.g. `https://something.netlify.app`  
5. Paste that URL into **Show us the magic**

### Other platforms (same files)

- **Vercel:** https://vercel.com/new → Add New → Project → upload the `RecoverX` folder (static).  
- **Replit:** Create a **HTML/CSS/JS** repl → upload `index.html`, `styles.css`, `app.js` → Run → copy the repl URL.  
- **GitHub Pages:** if you later install Git, push this folder and enable Pages on `main`.

If deploy fails, record a 2-minute screen demo (the form allows that) while you click through locally, upload to YouTube unlisted / Drive, and paste that link.

## What to say in a 2-minute video

1. Open the live site. Show 56 failed payments and ₹ at risk.  
2. Run recovery pass. Show recovered ₹ and that duplicates/mandates were **not** charged.  
3. Open `pay_1000` (or any insufficient-funds row): audit shows wait → retry, not a blind debit.  
4. Open a **mandate expired** row: escalate, no auto-charge.  
5. Advance 24 hours, run again: scheduled retries fire, metrics move.  
6. Point at **Hard gates**. Say every money action is bounded and logged.

## Not a real money system

Retries are **simulated** with published success probabilities. That is enough to show the agent loop. Do not connect live Razorpay keys for this demo.
