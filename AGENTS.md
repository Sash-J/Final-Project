# Project Engineering Rules

## Workflow
- Inspect relevant files before editing.
- Understand existing architecture before implementing.
- Prefer minimal, targeted changes.
- Reuse existing components and utilities.
- Avoid unnecessary dependencies and abstractions.
- Do not scan the entire repository without a reason.

## Engineering
- Follow existing project conventions.
- Prioritize security, performance and maintainability.
- Validate all external input.
- Never expose secrets or environment variables.
- Preserve backward compatibility unless instructed otherwise.

## Testing
- Run relevant lint and type checks.
- Run targeted tests after changes.
- Test affected functionality.
- Never claim a test passed without running it.
- Fix regressions introduced by your changes.

## Token Efficiency
- Use grep and targeted file reads.
- Avoid reading lockfiles and generated files.
- Do not repeat completed research.
- Do not spawn subagents for simple tasks.
- Avoid unnecessary explanations and duplicated summaries.
- Load skills only when relevant.

## Safety
- Never push, publish or deploy without approval.
- Never run destructive production database operations
  without explicit approval.
- Review database migrations before applying them.
