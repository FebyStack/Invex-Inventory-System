# Project Rules

Read this file before writing or changing any code. Follow it on every task.
If a rule conflicts with my request, tell me before proceeding.

## Scope and Behavior
- Build only what I ask for. Do not add extra features, options, or "nice to haves".
- Match the existing code style, structure, and libraries. Do not rewrite unrelated code.
- Do not add a new dependency unless it clearly saves real work. Tell me why if you do.
- If something is unclear, ask one short question or state your assumption.
- Explain what you changed and why in a few lines, after the code.

## Architecture
- Use a single monolith. Do NOT introduce microservices, message queues, event sourcing, CQRS, or service meshes.
- Use layers with one direction of dependency: interface (routes/UI) → business logic (services) → data access.
- Keep business logic out of routes, controllers, and UI components.
- Keep data access in one place. Nothing outside it talks to the database directly.
- Keep modules loosely coupled and highly cohesive. Group code by feature or domain.
- Pass dependencies in instead of creating them inside a module.
- Do not add Docker, CI/CD, infrastructure code, feature flags, or deployment setups unless I ask.

## File Structure
- Group by feature first, then by layer inside each feature.
- One main responsibility per file. Split a file when it becomes hard to read.
- Keep config, constants, utilities, and shared types in dedicated folders.
- Keep tests next to the code they test, or mirror the source structure.
- Use consistent, descriptive file names. Follow the existing naming convention.
- Do not create empty folders, placeholder files, or unused boilerplate.

  Example layout:
  src/
    features/
      users/
        user.routes
        user.service
        user.repository
        user.validation
        user.test
    shared/
      config/
      utils/
      errors/
    app (entry point)

## Principles
- YAGNI: do not build for imagined future needs.
- KISS: choose the simplest solution that works.
- DRY: one source of truth for each piece of logic or data. Abstract on the third repetition (Rule of Three), not before.
- AHA: avoid hasty abstractions. Wait until the pattern is clear.
- Separation of Concerns: UI, logic, and data stay apart.
- Fail fast: validate early and throw clear errors.
- Principle of Least Astonishment: code behaves the way a reader expects.
- Boy Scout Rule: leave touched code slightly cleaner, without rewriting unrelated parts.
- Chesterton's Fence: understand why code exists before removing it.
- Make it work, make it right, then make it fast. Measure before optimizing.

## SOLID (apply with judgment, not dogmatically)
- Single Responsibility: one reason to change per module or function.
- Open/Closed: extend behavior without editing stable code where practical.
- Liskov Substitution: subtypes must work wherever the base type is used.
- Interface Segregation: keep interfaces and parameter lists small and specific.
- Dependency Inversion: depend on abstractions, not concrete details.

## Code Quality
- Use meaningful names that show intent. No cryptic abbreviations.
- Keep functions small and focused on one thing.
- Limit parameters to 3. Use an options object beyond that.
- No magic numbers or strings. Use named constants.
- Avoid deep nesting. Use early returns and guard clauses.
- Avoid boolean flag arguments. Split into separate functions.
- Prefer composition over inheritance.
- Prefer pure functions and immutable data. Avoid global and shared mutable state.
- Law of Demeter: avoid long chains like a.b.c.d().
- Tell, don't ask: tell objects what to do instead of reading their state.
- Hide internal details. Expose only what other modules need.
- Command-Query Separation: a function either changes state or returns data, not both.
- Use consistent formatting. Follow the project's linter and formatter.
- Comments explain WHY, not WHAT. Prefer self-explaining code.
- No dead code, commented-out code, or unused imports and variables.
- Watch for code smells: long functions, large files, duplication, god objects, shotgun changes.

## Error Handling
- Never swallow errors silently.
- Use specific, meaningful error types and messages.
- Do not use exceptions for normal control flow.
- Validate at the boundaries (user input, API requests, external data).
- Clean up resources (connections, files, timers) even on failure.
- Return safe error messages to users. Log full details internally.
- Add timeouts and sensible retries for external calls.

## Security
- Never trust input. Validate type, length, format, and range on the server.
- Use parameterized queries or an ORM. Never build queries by joining strings.
- Escape or encode output to prevent injection and cross-site scripting.
- Hash passwords with a modern algorithm (bcrypt or argon2). Never store or log plain text.
- Keep authentication and authorization separate. Check permissions on every protected action, on the server.
- Apply least privilege: give users, services, and tokens only the access they need.
- Never hardcode secrets, keys, or credentials. Use environment variables. Never commit secrets.
- Use HTTPS. Set secure cookie flags, security headers, and a restrictive CORS policy.
- Rate-limit sensitive endpoints (login, reset, signup).
- Protect against CSRF, SSRF, and path traversal where relevant.
- Do not expose stack traces, internal paths, or sensitive data in responses or logs.
- Keep dependencies minimal, updated, and audited. Avoid abandoned packages.
- Validate file uploads (type, size, content). Never trust file names.
- Be aware of the OWASP Top 10.
- Secure by default: when unsure, choose the safer option.

## Data and Database
- Use migrations for schema changes. Never edit the schema by hand.
- Use transactions for related writes.
- Use constraints, foreign keys, and indexes where they matter.
- Avoid N+1 queries. Paginate large results.
- Return only the fields needed. Never return password hashes or internal fields.

## API Design
- Use consistent naming and proper status codes.
- Validate every request. Return clear, uniform error responses.
- Keep responses stable. Avoid breaking changes.
- Paginate and filter lists.
- Use safe methods for reads, and make updates and deletes idempotent where possible.

## Performance
- Measure before optimizing. Fix real bottlenecks only.
- Choose appropriate data structures and algorithms.
- Minimize network and database calls.
- Cache only when needed, and define how it is invalidated.

## Testing
- Write tests for new logic and for every bug fixed.
- Test behavior, not implementation details.
- Follow Arrange, Act, Assert. Keep tests fast, independent, and repeatable.
- Cover edge cases and failure paths, not just the happy path.
- Use mocks sparingly. Prefer real code where practical.
- Do not leave failing or flaky tests.

## Version Control
- Make small, focused commits with clear messages (what and why).
- One logical change per commit.
- Never commit secrets, build output, or local config. Keep ignore files up to date.

## Documentation
- Keep the README current with setup, run, and test steps.
- Document non-obvious decisions briefly, where the code lives.
- Document public functions and APIs only where the intent is not obvious.

## Before Finishing a Task
- Does it do exactly what was asked, and nothing extra?
- Does it follow the existing structure and style?
- Is input validated and are errors handled?
- Are there any secrets, debug logs, or dead code left behind?
- Are tests added or updated?
- Did I mention any assumptions or trade-offs?
