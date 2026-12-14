![logo](img/logo.png)

# FakedIn

A Chrome extension that checks LinkedIn profiles to see how likely it is that their profile picture is AI-generated.

## Why

Fake LinkedIn profiles often use AI-generated headshots. These photos look real to a person, but detection tools can often identify them. FakedIn runs this check for you when you open a profile.

## How it works

When you open a LinkedIn profile page FakedIn finds the profile photo and sends it to the **[ZeroGPT](https://zerogpt.com) AI Image Detector API**, returns an AI-likelihood score from 0% to 100%. The profile gets an overlay according to the following:

| Score | Badge |
|---|---|
| 0–20% | green |
| 20–40% | lime |
| 40–60% | orange |
| 60–80% | orange-red |
| 80–100% | red |

Hover over the badge to see the exact score and the time of the check.

FakedIn keeps each result per profile. When you visit the same profile again, it shows the saved result and does not call ZeroGPT again. This saves API credits.

## Setup

### 1. Get a ZeroGPT API key

1. Create an account at [zerogpt.com](https://zerogpt.com).
2. Get an API key from the ZeroGPT API dashboard. API documentation: <https://api.zerogpt.com/docs>.
3. Add credits to the account. Each image check uses credits. A key without credits gets the error "Not enough credits".

### 2. Add the key to the extension

Copy `.env-example` to `.env`:

```
cp .env-example .env
```

Open `.env` and replace the example value with your key:

```
app_api_key=<your ZeroGPT API key>
```

Keep `.env` private. Do not commit it to git or share it.

### 3. Install in Chrome

FakedIn is not on the Chrome Web Store. Install it as an unpacked extension:

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**, then select this `fakedin/` folder.

After you change `.env`, click the reload button for FakedIn on `chrome://extensions`.

## Things to know

- **The score is a probability, not proof.** Use it as one signal together with other checks on the profile, such as its history, connections and activity.
- **Your API key is used from your browser.** Each user needs their own key and credits.
- **Photos go to a third party.** FakedIn sends each profile photo it checks to ZeroGPT, and ZeroGPT may store the image.
- **LinkedIn can change its page layout at any time.** If that happens, FakedIn may not find the profile photo until the extension is updated. (Raise an issue here if that's the case.)