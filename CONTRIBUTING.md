# Contributing

Glassbox Hoops exists so the rating formula can be read, questioned and improved in public. Disagreement is the point.

## Ways to weigh in

- **Comment or ask:** [open an issue](../../issues/new). Say which player, team or weight looks wrong and why.
- **See why a line is the way it is:** use GitHub's *Blame* view on [`public/formula.js`](public/formula.js). Each line links to the commit that last changed it.
- **Propose a change:** open a pull request. Small, focused PRs are easiest to review.

## Pull requests that change the formula

`public/formula.js` is the entire formula, and both the website and the API run this one file. A change to it should come with evidence:

1. **A test** in `test/` covering the new behavior (`npm test`).
2. **A backtest rerun** (see [BACKTEST.md](BACKTEST.md) for the scripts), with BACKTEST.md updated to show the before/after numbers.
3. **The why** in the PR description: what's wrong today, and which players or teams move and by how much.

Changes to weights are welcome even without a backtest improvement, as long as the PR says plainly what they trade off.

## Running it locally

    npm install
    npm test
    npm run dev        # http://localhost:8787, serves demo data

The site has no build step and no dependencies. Please keep it that way.
