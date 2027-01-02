# Contributing to Shopstr

Welcome to Shopstr! 🛒⚡ We're excited to have you contribute to our global, permissionless Nostr marketplace for Bitcoin commerce.

## Age-restricted listings

Sellers can mark a listing as 18+ or 21+. The listing event uses NIP-36
`["content-warning","age-restricted"]` together with
`["age-restriction","18"]` or `["age-restriction","21"]`. Parsers treat a
content warning without an age tag as 18+. The UI blurs restricted images until
the visitor confirms the required age. That confirmation is self-attestation
stored in local storage; it is not identity verification. Keep parser, form,
display, MCP, and policy docs in sync when changing this convention.

## Understanding the Codebase

Before diving into development, it's helpful to get familiar with how Shopstr is structured.

Explore our interactive architecture diagram generated using [GitDiagram](https://gitdiagram.com/shopstr-eng/shopstr). It provides a high-level visual overview of the project's structure, major components, and how they relate to each other.

[Explore Shopstr Architecture →](https://gitdiagram.com/shopstr-eng/shopstr)

> **Note**: This diagram is intended as a starting point for understanding the codebase. For accurate implementation details, always refer to the actual source code.

## Table of Contents

1. [Age-restricted listings](#age-restricted-listings)
2. [Understanding the Codebase](#understanding-the-codebase)
3. [Prerequisites](#prerequisites)
4. [Fork and Clone](#fork-and-clone)
5. [Local Development Setup](#local-development-setup)
6. [Development Workflow](#development-workflow)
7. [Code Quality Standards](#code-quality-standards)
8. [Testing](#testing)
9. [Creating a Pull Request](#creating-a-pull-request)
10. [Docker Development](#docker-development)

## Prerequisites

Before you begin, ensure you have the following installed on your system:

- **Node.js**: Version 22.19.0 or higher
- **npm**: Version 9.6.7 or higher
- **Git**: Latest version
- **Docker** (optional, for containerized development)

### Check Your Versions

```bash
node --version  # Should be >=22.19.0
npm --version   # Should be >=9.6.7
git --version
```

## Fork and Clone

### 1. Fork the Repository

1. Visit [https://github.com/shopstr-eng/shopstr](https://github.com/shopstr-eng/shopstr)
2. Click the "Fork" button in the top-right corner
3. Select your GitHub account to create the fork

### 2. Clone Your Fork

```bash
# Clone your forked repository
git clone https://github.com/YOUR-USERNAME/shopstr.git

# Navigate to the project directory
cd shopstr

# Add the original repository as upstream
git remote add upstream https://github.com/shopstr-eng/shopstr.git

# Verify remotes
git remote -v
```

You should see:

```
origin    https://github.com/YOUR-USERNAME/shopstr.git (fetch)
origin    https://github.com/YOUR-USERNAME/shopstr.git (push)
upstream  https://github.com/shopstr-eng/shopstr.git (fetch)
upstream  https://github.com/shopstr-eng/shopstr.git (push)
```

## Local Development Setup

### 1. Install Dependencies

```bash
# Install all project dependencies
npm ci
```

> **Note**: We use `npm ci` instead of `npm install` for consistent, reproducible installations based on the `package-lock.json` file.

### 2. Start Development Server

```bash
# Start the development server
npm run dev
```

### 3. Database Setup

This application requires a PostgreSQL database. You can run it locally using Docker Compose:

1. Start PostgreSQL:

   ```bash
   docker compose up -d
   ```

2. Create a `.env` file in the root directory by copying the template:

   ```bash
   cp .env.example .env
   ```

   Or create it manually with:

   ```
   DATABASE_URL=postgresql://shopstr:shopstr@localhost:5432/shopstr
   ```

3. The database tables will be automatically created on first connection.

4. To stop the database:

   ```bash
   docker compose down
   ```

5. To remove all data and start fresh:
   ```bash
   docker compose down -v
   ```

The application will be available at `http://localhost:5000`

### 4. Verify Installation

- Open your browser to `http://localhost:5000`
- Check that the application loads without errors
- Check the browser console for any warnings or errors

## Development Workflow

### 1. Stay Updated

Before starting new work, always sync with the upstream repository:

```bash
# Fetch upstream changes
git fetch upstream

# Switch to main branch
git checkout main

# Merge upstream changes
git merge upstream/main

# Push updates to your fork
git push origin main
```

### 2. Create a Feature Branch

```bash
# Create and switch to a new branch
git checkout -b feature/your-feature-name

# Or for bug fixes
git checkout -b fix/bug-description
```

### 3. Make Your Changes and Commit

Make your changes and commit them to your feature branch.

## Code Quality Standards

### 1. ESLint

Run ESLint to check for code issues:

```bash
# Check for linting errors
npm run lint

# Fix auto-fixable issues
npx eslint . --ext .ts,.tsx --fix
```

### 2. TypeScript

Ensure your code passes TypeScript checks:

```bash
# Run type checking
npm run type-check
```

### 3. Prettier

Format your code with Prettier:

```bash
# Check formatting
npx prettier --check .

# Fix formatting issues
npx prettier --write .
```

### 4. Run All Checks

Before committing, run all quality checks:

```bash
# Run linting and type checking together
npm run lint-all
```

## Git Hooks & Pre-commit Checks

This project uses [Husky](https://typicode.github.io/husky/) to run quality
checks before each commit.

The pre-commit hook runs staged-file checks for fast feedback, then runs the
full lint and formatting checks:

- ESLint fixes staged TypeScript files
- Prettier formats staged TypeScript, CSS, Markdown, JSON, and YAML files
- Jest runs tests related to staged JavaScript and TypeScript files

If a check fails, fix the issue and commit again. To run the hook manually:

```bash
npm run pre-commit
npm run lint
npm run format:check
```

Only bypass hooks when absolutely necessary:

```bash
git commit --no-verify -m "your commit message"
```

## Testing

Jest CI runs on every PR and enforces the coverage thresholds described in
`TESTING.md`.

To find and run tests near what you changed:

```bash
# Run everything
npm test

# Run the CI test command locally
npm run test:ci

# Run tests with coverage thresholds
npm run test:coverage

# Run tests in watch mode during development
npm run test:watch

# Run one file to stay focused
npx jest utils/nostr/__tests__/fetch-service.test.ts --runInBand
npx jest utils/parsers/__tests__/product-parser-functions.test.ts --runInBand

# See what's not covered
npm test -- --coverage
```

- Write tests for new features and bug fixes
- Place test files next to the components they test or in a `__tests__` directory
- Use descriptive test names
- Follow existing test patterns
- See `TESTING.md` for what CI runs and the coverage it expects.

## Creating a Pull Request

Before creating a pull request, ensure your code meets quality standards by running:

```bash
# Run the full build process
npm run build

# Run all linting and type checks
npm run lint-all

# Run tests
npm run test:coverage

# Format code
npx prettier --write .
```

Once all checks pass, push your changes and create a pull request.

## Docker Development

### 1. Build Docker Image

```bash
# Build the Docker image
docker build -t shopstr .
```

`NEXT_PUBLIC_*` settings (see `.env.example`) are written into the app during the build, so pass them to `docker build`; setting them on `docker run` has no effect. The `Dockerfile` lists the ones it accepts.

```bash
docker build --build-arg NEXT_PUBLIC_BASE_URL=https://shop.example.com -t shopstr .
```

`.env` files are left out of the image.

### 2. Run with Docker

The app needs PostgreSQL. With the database from `docker compose up -d` running on the same machine:

```bash
docker run -p 3000:3000   --add-host=host.docker.internal:host-gateway   -e DATABASE_URL=postgresql://shopstr:shopstr@host.docker.internal:5432/shopstr   shopstr
```

Pass other server settings the same way, with `-e` or `--env-file`.

### 3. Docker Compose (Optional)

The repository's `docker-compose.yml` starts the PostgreSQL database used for local development (see [Database Setup](#3-database-setup)). It does not start the app.

---

Thank you for contributing to Shopstr! 🚀 Your contributions help build the future of decentralized Bitcoin commerce.

## Questions?

Join our [Discord server](https://discord.gg/sUcS8CWvpS) to ask questions and get help directly from the maintainers and community!
