---
"@frontier-fi/sdk": minor
---

Validate Gyro E-CLP price bounds and require supplied derived parameters to match the SDK's calculation exactly.

**Breaking change** for callers that supply `derivedEclpParams`. The builder now requires sorted tokens and an exact match with the derived values. Omit the field to let the SDK sort the tokens and calculate the derived values, or pass the output of `normalizeEclpParamsAndTokens` with the exact `computeDerivedEclpParams` result for those normalized base parameters.

The SDK now uses `@frontier-fi/maths@0.2.2` for the updated stretch, derived parameter, and invariant limits.
