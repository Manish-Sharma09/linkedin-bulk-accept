# LinkedIn Bulk Actions

Accept, ignore, or send LinkedIn connection requests in bulk. When the loaded items are done, it scrolls, clicks "Load more", or goes to the next page by itself.

**Website:** https://bulk-actions-extension.vercel.app · [Privacy Policy](https://bulk-actions-extension.vercel.app/#privacy-policy) · [Terms of Use](https://bulk-actions-extension.vercel.app/#terms) · [LinkedIn Policy Notice](https://bulk-actions-extension.vercel.app/#linkedin-policy)

> [!WARNING]
> LinkedIn does not permit browser extensions that automate activity on its website ([User Agreement §8.2](https://www.linkedin.com/legal/user-agreement), [Prohibited software and extensions](https://www.linkedin.com/help/linkedin/answer/a1341387)). Using this extension breaches LinkedIn's User Agreement and can get your account restricted or shut down. Use it at your own risk. This is an independent project, not affiliated with, endorsed by, or sponsored by LinkedIn.

## Install (Chrome, Edge, Brave)
1. Unzip this folder.
2. Go to `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `linkedin-bulk-accept` folder. If you're updating, click the reload icon (↻) on the extension instead, then refresh the LinkedIn tab.

## Actions
| Action | Where to use it | What it does |
|---|---|---|
| **Accept requests** | My Network → Invitations | Accepts every pending request. Requests with a note are skipped and outlined in orange. |
| **Ignore requests** | My Network → Invitations | Ignores every pending request and skips requests with a note. Asks you to confirm first. |
| **Send connection requests** | My Network ("People you may know") or a People search | Clicks **Connect** and chooses "Send without a note". Skips people who need an email address. Stops when LinkedIn shows its invitation limit. Asks you to confirm first. |

## Settings (saved automatically)
- **Speed**:
  - **Turbo** accepts or ignores in a quick burst, about 0.1 s apart.
  - **Fast** does about 1 per second.
  - **Safe** waits 2–4 s between actions.
  - Connect never runs faster than **Fast**.
- **Max per run**: set separately for each action. Defaults are 500 for Accept and Ignore, and 25 for Connect.
- **Skip requests with a note**: on by default. Applies to Accept and Ignore.
- **Auto-click "Send without a note"**: on by default. Closes LinkedIn's "Add a note to your invitation?" pop-up as soon as it appears, during a bulk run and when you click Connect yourself (profiles, search, My Network).

## Privacy
The extension has one permission (`storage`), runs only on `https://www.linkedin.com/*`, makes no network requests of its own, and has no analytics. Settings stay in your browser's local extension storage. Full details: [Privacy Policy](https://bulk-actions-extension.vercel.app/#privacy-policy).

## Website
The `website/` folder is the static site: one page with Features, PRO, Pricing and FAQ, and the full Privacy Policy, Terms of Use and LinkedIn Policy Notice at the bottom. The old `/privacy`, `/terms` and `/linkedin-policy` addresses redirect to those sections. It is deployed to Vercel using `vercel.json` at the repo root, which serves `website/` with clean URLs and security headers. No build step.

## Notes
- LinkedIn limits how many invitations you can send each week and doesn't publish the exact number. Going over the limit, or sending invites very fast, can get your account restricted.
- If anything stops working, click **Copy debug info** in the panel and paste the result to Claude.
