# Non-US accounts: agreements inside a frame

**Date:** 2026-10-19
**Status:** accepted
**Author:** collaborative

## Context

On the Lenox Canada account the popup listed "Review Co-op agreements … await acceptance",
"Amazon Vendor Central Site Terms", "IRAS' CES Invoice guidelines" and "Accept agreement"
instead of agreements. The `<body>` the user copied shows why: there the agreements are not
part of the VC Next page. They load in an embedded frame, `<iframe name="vendor-central-content"
src="https://vendorcentral.amazon.com/gp/vendor/members/contracts/start">`, which is the
older contracts page. Copying from DevTools doesn't include that frame's document, so its
table markup is still unknown.

The scanner runs in every frame. It didn't find a "Title" + "Agreement ID" table in the
contracts frame, so it fell back to its generic PDF link and button heuristics. Those
heuristics match any button whose label contains "agreement", so **"Accept agreement" would
have been clicked during a run.**

## Decision

- **Safety first.** Never offer or click controls labelled
  accept/sign/approve/agree/decline/reject/withdraw/delete/remove/submit. Ignore anything
  inside the Action Center (`[data-testid="action-card"]`, `action-center*`) and the page
  footer. A user's custom selector still overrides this.
- **Wider column names.** Table detection also accepts "Contract Title/Name" and
  "Contract ID/Number/No./#". "Parent" and "Original" ID columns are excluded, like
  "Related".
- **Capture what we can't see.** A **Save page HTML for support** button in the popup saves
  one text file with every frame's HTML, including open shadow roots, with script and style
  bodies removed. The user can send it so the contracts page can be supported exactly,
  instead of guessed.

## Alternatives Considered

- **Guess the legacy contracts markup now.** Its table, link and Print flow are unknown, and
  a wrong guess would still list the wrong things or click the wrong controls.
- **Ask the user to open the frame URL in its own tab and copy it from DevTools.** That's
  more steps and easy to get wrong. The button also captures shadow DOM, which DevTools
  copying leaves out.

## Consequences

- The US flow is unchanged.
- Canada (and any account that shows the legacy contracts frame) still needs one round of
  real HTML before its agreements are detected. Until then the popup lists fewer bogus
  items and never offers state-changing buttons.
