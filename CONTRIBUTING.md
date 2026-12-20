# Contributing

1. Open an issue first: [bug](../../issues/new?template=bug_report.md) or [feature](../../issues/new?template=feature_request.md).
2. Branch from `main`.
3. Run the checks:
   ```sh
   npm test && npm run typecheck               # backend
   cd frontend && bun run test && bun run build  # frontend
   ```
4. Open a pull request. Merging to `main` deploys to production.

Setup: see the [README](README.md). Never commit `.env` files.
