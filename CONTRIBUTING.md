# Contributing to RuleBridge

Contributions, new lint rules, and format adapters are welcome.

## Guidelines

1. Keep `index.html` 100% self-contained with inline CSS and Vanilla JS (zero external CDN URLs).
2. Keep `cli/rulebridge.mjs` zero-dependency (Node.js built-ins only, Node >= 18.18).
3. Never commit literal synthetic secret tokens in source or test files; build test fixtures dynamically.
4. Run `npm test` (or `node --test tests/rulebridge.test.mjs`) before opening a pull request.
