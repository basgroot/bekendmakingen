# Contributing to Bouwmelding.nl

Thank you for your interest in contributing! This project displays Dutch government publications (vergunningen) on an interactive map at [bouwmelding.nl](https://bouwmelding.nl/).

## Ways to Contribute

- **Bug reports** -- something broken or displaying incorrectly? Open an issue.
- **Feature requests** -- have an idea to improve the map or data display? Open an issue to discuss it first.
- **Code contributions** -- bug fixes and improvements are welcome via pull request.
- **Data corrections** -- if a municipality, province or water board in `locations.json` or period data in `periods.json` is outdated, a PR is the fastest fix.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (LTS version recommended) -- needed for linting, formatting, and rebuilding minified assets
- A modern web browser
- A Google Maps API key (domain-restricted) if you want to run the app locally with the map

### Local Setup

1. Fork the repository and clone your fork:

   ```bash
   git clone https://github.com/<your-username>/bekendmakingen.git
   cd bekendmakingen
   ```

2. Install development dependencies:

   ```bash
   npm install
   ```

3. Open `index.html` directly in a browser, or serve it with any static file server:

   ```bash
   npx serve .
   ```

   > **Note:** The Google Maps API key in `index.html` is domain-restricted. Locally it only allows `http://127.0.0.1:8765` (`python -m http.server 8765 --bind 127.0.0.1`), not `localhost` or another port. Anywhere else the map does not load unless you substitute your own key for local development. Do not commit your personal API key.

## Development Workflow

### Code Style

This project uses [ESLint](https://eslint.org/) and [Prettier](https://prettier.io/) to enforce consistent style.

Before opening a pull request, run:

```bash
npm run check
```

This runs both the linter and the formatter check. To auto-fix formatting issues:

```bash
npm run format
```

To auto-fix lint issues:

```bash
npm run lint:fix
```

### Tests

```bash
npm test
```

This runs the objection period (bezwaartermijn) code of `map.js` on real publications stored in `test/fixtures/`. When you add a wording to `map.js`, save the XML of a publication that uses it there and add a line to `test/bezwaartermijn.test.mjs`. The choice of the marker icon (`getIconName`) is tested with real titles in `test/iconen.test.mjs`. How the live API response becomes publications (`addPublications`) is tested in `test/publicaties.test.mjs`. Which history files and which days the map loads, also around New Year, is tested in `test/periodes.test.mjs`. How many markers a publication gets, and where, is tested in `test/markers.test.mjs`. Which municipality a link opens, and how it is requested from the API, is tested in `test/gemeentes.test.mjs` with the real `locations.json`. The same for provinces and water boards, and whether their markers stay clear of all others, is tested in `test/locaties.test.mjs`, as are the links between municipalities, provinces and water boards and the files in `boundaries/`.

### Build Artifacts

The deployed JavaScript and CSS are committed as `map.min.js` and `map.min.css`. If you change `map.js` or `map.css`, rebuild them before committing:

```bash
npm run build
```

The pre-commit hook installed by `npm install` also rebuilds the matching minified file when `map.js` or `map.css` is staged.

### Making Changes

1. Create a new branch from `main`:

   ```bash
   git checkout -b fix/your-descriptive-branch-name
   ```

2. Make your changes in the relevant files (`map.js`, `index.html`, `map.css`, JSON data files, etc.).

3. Run the quality checks and rebuild generated assets if needed:

   ```bash
   npm run check
   npm test
   npm run build
   ```

4. Commit your changes with a clear, descriptive message:

   ```bash
   git commit -m "fix: correct marker icon for event permits"
   ```

5. Push your branch and open a pull request against `main`.

## Pull Request Guidelines

- Keep pull requests focused -- one logical change per PR.
- Describe **what** you changed and **why** in the PR description.
- Reference any related issues using `Closes #123` syntax.
- Ensure `npm run check` and `npm test` pass before requesting review.
- PRs that introduce new external dependencies will require discussion first (the project intentionally has zero runtime dependencies).

## Reporting Bugs

Please open a [GitHub issue](https://github.com/basgroot/bekendmakingen/issues) and include:

- A clear description of the problem
- Steps to reproduce
- Expected vs. actual behavior
- Browser and OS version

For **security vulnerabilities**, please follow the [Security Policy](SECURITY.md) instead of opening a public issue.

## Code of Conduct

This project follows a [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to abide by its terms.
